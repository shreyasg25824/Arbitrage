from pathlib import Path

import pandas as pd

from .pairs import Pair, safe_name

RAW_DIR = Path(__file__).parent.parent / "data" / "raw"

# Warn when forward-fill spans more than this many minutes of stale data.
_MAX_FILL_MINUTES = 60


def _to_datetime(series: pd.Series) -> pd.Series:
    if pd.api.types.is_integer_dtype(series):
        return pd.to_datetime(series, unit="ms", utc=True)
    return pd.to_datetime(series, utc=True)


def _warn_stale_fills(df: pd.DataFrame, label: str, pair_name: str) -> None:
    if df.empty:
        return
    ts = _to_datetime(df["timestamp"]).sort_values()
    max_gap_min = ts.diff().dt.total_seconds().max() / 60
    if max_gap_min > _MAX_FILL_MINUTES:
        print(
            f"  WARNING [{pair_name}]: {label} has a {max_gap_min:.0f}-minute gap between "
            f"snapshots — forward-fill will propagate stale prices across this gap. "
            f"Results in that window are unreliable."
        )


def align_pair(pair: Pair) -> pd.DataFrame | None:
    n = safe_name(pair.name)
    paths = {
        "kalshi":   RAW_DIR / f"{n}__kalshi.parquet",
        "poly_yes": RAW_DIR / f"{n}__poly_yes.parquet",
        "poly_no":  RAW_DIR / f"{n}__poly_no.parquet",
    }

    for key, path in paths.items():
        if not path.exists():
            print(
                f"  WARNING [{pair.name}]: missing raw file '{path.name}' — run fetch first."
            )
            return None

    kalshi_df   = pd.read_parquet(paths["kalshi"])
    poly_yes_df = pd.read_parquet(paths["poly_yes"])
    poly_no_df  = pd.read_parquet(paths["poly_no"])

    if any(df.empty for df in [kalshi_df, poly_yes_df, poly_no_df]):
        print(f"  WARNING [{pair.name}]: one or more raw files are empty.")
        return None

    for df in [kalshi_df, poly_yes_df, poly_no_df]:
        df["timestamp"] = _to_datetime(df["timestamp"])

    _warn_stale_fills(kalshi_df,   "Kalshi",          pair.name)
    _warn_stale_fills(poly_yes_df, "Polymarket YES",  pair.name)
    _warn_stale_fills(poly_no_df,  "Polymarket NO",   pair.name)

    # Kalshi: yes_ask = best_yes_ask.
    # kalshi_no_ask is derived as (1 - best_yes_bid).
    # NOTE: this is an approximation — "sell YES at bid" ≈ "buy NO at 1-bid".
    # Full precision requires the complete orderbook endpoint, not top-of-book.
    kalshi_s = (
        kalshi_df.set_index("timestamp")[["best_yes_ask", "best_yes_bid"]]
        .rename(columns={"best_yes_ask": "kalshi_yes_ask"})
        .assign(kalshi_no_ask=lambda d: (1 - d["best_yes_bid"]).clip(0, 1))
        .drop(columns=["best_yes_bid"])
    )

    # Polymarket has separate YES and NO token order books — no derivation needed.
    if pair.kalshi_yes_means_polymarket_yes:
        poly_yes_s = (
            poly_yes_df.set_index("timestamp")[["best_ask"]]
            .rename(columns={"best_ask": "polymarket_yes_ask"})
        )
        poly_no_s = (
            poly_no_df.set_index("timestamp")[["best_ask"]]
            .rename(columns={"best_ask": "polymarket_no_ask"})
        )
    else:
        # Kalshi YES maps to Polymarket NO: flip the assignment.
        poly_yes_s = (
            poly_no_df.set_index("timestamp")[["best_ask"]]
            .rename(columns={"best_ask": "polymarket_yes_ask"})
        )
        poly_no_s = (
            poly_yes_df.set_index("timestamp")[["best_ask"]]
            .rename(columns={"best_ask": "polymarket_no_ask"})
        )

    # Outer join on the union of all timestamps, then forward-fill each column
    # independently. This mirrors live trading: use the last known quote.
    combined = (
        kalshi_s
        .join(poly_yes_s, how="outer")
        .join(poly_no_s, how="outer")
        .sort_index()
        .ffill()
    )

    overlap = (
        combined["kalshi_yes_ask"].notna()
        & combined["polymarket_yes_ask"].notna()
    )
    if not overlap.any():
        print(
            f"  WARNING [{pair.name}]: zero overlapping timestamps between Kalshi and "
            f"Polymarket. Check for ID typos in pairs.yaml."
        )
        return None

    before = len(combined)
    combined = combined.dropna(
        subset=["kalshi_yes_ask", "kalshi_no_ask", "polymarket_yes_ask", "polymarket_no_ask"]
    )
    if combined.empty:
        print(
            f"  WARNING [{pair.name}]: all {before} rows dropped after removing nulls — "
            f"no usable aligned data."
        )
        return None

    combined = combined.reset_index()
    out_path = RAW_DIR / f"{n}__aligned.parquet"
    combined.to_parquet(out_path, index=False)
    print(f"  [{pair.name}] aligned: {len(combined):,} rows → {out_path.name}")
    return combined


def align_all(pairs: list[Pair]) -> None:
    for pair in pairs:
        align_pair(pair)
