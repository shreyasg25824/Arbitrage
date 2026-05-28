import math
from dataclasses import asdict, dataclass
from pathlib import Path

import pandas as pd

from .pairs import Pair, safe_name

RAW_DIR     = Path(__file__).parent.parent / "data" / "raw"
RESULTS_DIR = Path(__file__).parent.parent / "data" / "results"

# Kalshi fee schedule approximation.
# Formula: fee_per_contract = taker_rate × price × (1 − price)
# Reference: https://kalshi.com/docs/kalshi-fee-schedule
# Verify against current docs before placing real money — the schedule can change.
_KALSHI_TAKER_RATE = 0.07


def _kalshi_fee(price: float) -> float:
    return _KALSHI_TAKER_RATE * price * (1 - price)


@dataclass
class Trade:
    pair_name: str
    open_ts: str
    close_ts: str
    duration_minutes: float
    direction: str        # "A" = YES on Kalshi, NO on Poly; "B" = opposite
    buy_yes_venue: str
    buy_no_venue: str
    yes_ask: float
    no_ask: float
    sum_asks: float
    kalshi_fee_amt: float
    slippage_cents: float
    bankroll: float
    stake_yes: float
    stake_no: float
    payout: float
    realized_profit: float
    roi_pct: float


def _make_trade(
    pair: Pair,
    open_ts,
    close_ts,
    best: dict,
    bankroll: float,
    slippage_cents: float,
) -> Trade:
    p_yes   = best["p_yes"]
    p_no    = best["p_no"]
    arb_sum = best["sum"]
    fee     = best["fee"]

    stake_yes        = bankroll * p_yes / arb_sum
    stake_no         = bankroll * p_no  / arb_sum
    payout           = bankroll / arb_sum
    realized_profit  = payout - bankroll - fee * payout

    dur = max(
        (pd.Timestamp(close_ts) - pd.Timestamp(open_ts)).total_seconds() / 60,
        1.0,
    )

    return Trade(
        pair_name       = pair.name,
        open_ts         = str(open_ts),
        close_ts        = str(close_ts),
        duration_minutes= round(dur, 1),
        direction       = best["direction"],
        buy_yes_venue   = best["yes_venue"],
        buy_no_venue    = best["no_venue"],
        yes_ask         = round(p_yes,  4),
        no_ask          = round(p_no,   4),
        sum_asks        = round(arb_sum, 4),
        kalshi_fee_amt  = round(fee,    4),
        slippage_cents  = slippage_cents,
        bankroll        = bankroll,
        stake_yes       = round(stake_yes,       4),
        stake_no        = round(stake_no,        4),
        payout          = round(payout,          4),
        realized_profit = round(realized_profit, 4),
        roi_pct         = round(realized_profit / bankroll * 100, 4),
    )


def simulate_pair(
    pair: Pair,
    df: pd.DataFrame,
    bankroll: float,
    min_profit_cents: float,
    slippage_cents: float,
    reinvest: bool,
) -> list[Trade]:
    trades: list[Trade] = []
    slip    = slippage_cents / 100.0
    current = bankroll

    state    = "idle"
    open_ts  = None
    best_row = None

    for _, row in df.iterrows():
        # Direction A: buy YES on Kalshi, NO on Polymarket
        ya = float(row["kalshi_yes_ask"])   + slip
        na = float(row["polymarket_no_ask"]) + slip
        sa = ya + na
        fa = _kalshi_fee(ya)

        # Direction B: buy YES on Polymarket, NO on Kalshi
        yb = float(row["polymarket_yes_ask"]) + slip
        nb = float(row["kalshi_no_ask"])       + slip
        sb = yb + nb
        fb = _kalshi_fee(nb)

        qualifying = []
        if (1 - sa - fa) * 100 >= min_profit_cents:
            qualifying.append(
                dict(direction="A", yes_venue="kalshi",     no_venue="polymarket",
                     p_yes=ya, p_no=na, sum=sa, fee=fa, net=(1-sa-fa))
            )
        if (1 - sb - fb) * 100 >= min_profit_cents:
            qualifying.append(
                dict(direction="B", yes_venue="polymarket", no_venue="kalshi",
                     p_yes=yb, p_no=nb, sum=sb, fee=fb, net=(1-sb-fb))
            )

        if not qualifying:
            if state == "open":
                t = _make_trade(pair, open_ts, row["timestamp"], best_row, current, slippage_cents)
                trades.append(t)
                if reinvest:
                    current += t.realized_profit
                state    = "idle"
                open_ts  = None
                best_row = None
            continue

        best = max(qualifying, key=lambda x: x["net"])

        if state == "idle":
            state   = "open"
            open_ts = row["timestamp"]
            best_row = best
        elif best["net"] > best_row["net"]:
            best_row = best

    # Close any arb still open at end of data
    if state == "open" and best_row is not None:
        t = _make_trade(
            pair, open_ts, df["timestamp"].iloc[-1], best_row, current, slippage_cents
        )
        trades.append(t)

    return trades


def _summarize(pair: Pair, trades: list[Trade]) -> dict:
    if not trades:
        return dict(
            pair_name="", total_arbs=0, total_profit=0.0,
            total_volume_traded=0.0, mean_duration_minutes=0.0,
            max_single_profit=0.0, win_rate_pct=0.0, sharpe_ish_score=0.0,
        ) | {"pair_name": pair.name}

    profits   = [t.realized_profit  for t in trades]
    volumes   = [t.stake_yes + t.stake_no for t in trades]
    durations = [t.duration_minutes  for t in trades]
    mean_p    = sum(profits) / len(profits)
    var_p     = sum((p - mean_p) ** 2 for p in profits) / max(len(profits) - 1, 1)
    sharpe    = mean_p / math.sqrt(var_p) if var_p > 0 else float("inf")

    return dict(
        pair_name             = pair.name,
        total_arbs            = len(trades),
        total_profit          = round(sum(profits), 4),
        total_volume_traded   = round(sum(volumes), 4),
        mean_duration_minutes = round(sum(durations) / len(durations), 1),
        max_single_profit     = round(max(profits), 4),
        win_rate_pct          = 100.0,   # every triggered arb pays off by construction
        sharpe_ish_score      = round(sharpe, 4),
    )


def simulate_all(
    pairs: list[Pair],
    bankroll: float,
    min_profit_cents: float,
    slippage_cents: float,
    reinvest: bool,
) -> tuple[list[Trade], list[dict]]:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)

    all_trades: list[Trade] = []
    summaries:  list[dict]  = []

    for pair in pairs:
        aligned_path = RAW_DIR / f"{safe_name(pair.name)}__aligned.parquet"
        if not aligned_path.exists():
            print(f"  [{pair.name}]: no aligned data — run align first.")
            summaries.append(_summarize(pair, []))
            continue

        df = pd.read_parquet(aligned_path)
        if df.empty:
            summaries.append(_summarize(pair, []))
            continue

        df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
        df = df.sort_values("timestamp").reset_index(drop=True)

        trades = simulate_pair(pair, df, bankroll, min_profit_cents, slippage_cents, reinvest)

        # Sanity check: if we see far more arbs than minutes of data, dedup may be broken
        expected_upper = max(len(df) / 5, 1)
        if len(trades) > 5 * expected_upper:
            print(
                f"  WARNING [{pair.name}]: {len(trades)} arbs detected vs "
                f"~{expected_upper:.0f} expected — possible deduplication bug."
            )

        total = sum(t.realized_profit for t in trades)
        print(f"  [{pair.name}]: {len(trades)} arbs, total profit ${total:.2f}")

        all_trades.extend(trades)
        summaries.append(_summarize(pair, trades))

    trades_rows = [asdict(t) for t in all_trades]
    pd.DataFrame(trades_rows).to_csv(RESULTS_DIR / "trades.csv", index=False)
    pd.DataFrame(summaries).to_csv(RESULTS_DIR / "summary.csv", index=False)

    return all_trades, summaries
