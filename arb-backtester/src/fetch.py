import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd

from .client import OddpoolClient
from .pairs import Pair, safe_name

RAW_DIR = Path(__file__).parent.parent / "data" / "raw"

# Earliest dates for which Oddpool has data
_KALSHI_AVAIL_MS  = int(datetime(2026, 3, 19, tzinfo=timezone.utc).timestamp() * 1000)
_POLY_AVAIL_MS    = int(datetime(2026, 3, 20, tzinfo=timezone.utc).timestamp() * 1000)


def _load_parquet(path: Path) -> pd.DataFrame | None:
    return pd.read_parquet(path) if path.exists() else None


def _last_ts_ms(df: pd.DataFrame | None) -> int | None:
    if df is None or df.empty:
        return None
    return int(df["timestamp"].max())


def _save(df: pd.DataFrame, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(path, index=False)


def _fetch_kalshi(
    client: OddpoolClient,
    pair: Pair,
    fetch_from: int,
    end_ms: int,
    path: Path,
    existing: pd.DataFrame | None,
) -> int:
    if fetch_from < _KALSHI_AVAIL_MS:
        print(
            f"    WARNING: Kalshi data available from 2026-03-19; clamping start time."
        )
        fetch_from = _KALSHI_AVAIL_MS

    rows = list(client.kalshi_top_of_book(pair.kalshi_market_id, fetch_from, end_ms))
    if not rows:
        return len(existing) if existing is not None else 0

    new_df = pd.DataFrame(rows)
    combined = (
        pd.concat([existing, new_df], ignore_index=True)
        if existing is not None and not existing.empty
        else new_df
    )
    combined = combined.drop_duplicates(subset=["timestamp"]).sort_values("timestamp")
    _save(combined, path)
    return len(combined)


def _fetch_poly(
    client: OddpoolClient,
    pair: Pair,
    asset_id: str,
    fetch_from: int,
    end_ms: int,
    path: Path,
    existing: pd.DataFrame | None,
    label: str,
) -> int:
    if fetch_from < _POLY_AVAIL_MS:
        print(
            f"    WARNING: Polymarket data available from 2026-03-20; clamping start time."
        )
        fetch_from = _POLY_AVAIL_MS

    rows = list(
        client.polymarket_top_of_book(
            pair.polymarket_condition_id, asset_id, fetch_from, end_ms
        )
    )
    if not rows:
        return len(existing) if existing is not None else 0

    new_df = pd.DataFrame(rows)
    combined = (
        pd.concat([existing, new_df], ignore_index=True)
        if existing is not None and not existing.empty
        else new_df
    )
    combined = combined.drop_duplicates(subset=["timestamp"]).sort_values("timestamp")
    _save(combined, path)
    return len(combined)


def fetch_pair(
    client: OddpoolClient,
    pair: Pair,
    start_ms: int,
    end_ms: int,
) -> dict[str, int]:
    n = safe_name(pair.name)
    paths = {
        "kalshi":   RAW_DIR / f"{n}__kalshi.parquet",
        "poly_yes": RAW_DIR / f"{n}__poly_yes.parquet",
        "poly_no":  RAW_DIR / f"{n}__poly_no.parquet",
    }

    existing = {k: _load_parquet(p) for k, p in paths.items()}
    last_ts  = {k: _last_ts_ms(df) for k, df in existing.items()}

    def from_ms(key: str) -> int:
        return max(start_ms, last_ts[key] + 1) if last_ts[key] else start_ms

    counts: dict[str, int] = {}
    counts["kalshi"] = _fetch_kalshi(
        client, pair, from_ms("kalshi"), end_ms,
        paths["kalshi"], existing["kalshi"],
    )
    counts["poly_yes"] = _fetch_poly(
        client, pair, pair.polymarket_yes_asset_id,
        from_ms("poly_yes"), end_ms,
        paths["poly_yes"], existing["poly_yes"], "poly_yes",
    )
    counts["poly_no"] = _fetch_poly(
        client, pair, pair.polymarket_no_asset_id,
        from_ms("poly_no"), end_ms,
        paths["poly_no"], existing["poly_no"], "poly_no",
    )
    return counts


def fetch_all(client: OddpoolClient, pairs: list[Pair], last_days: int) -> None:
    end_ms   = int(time.time() * 1000)
    start_ms = int(
        (datetime.now(timezone.utc) - timedelta(days=last_days)).timestamp() * 1000
    )
    for i, pair in enumerate(pairs, 1):
        print(f"[{i}/{len(pairs)}] {pair.name}")
        c = fetch_pair(client, pair, start_ms, end_ms)
        print(
            f"    kalshi: {c['kalshi']:,} rows  "
            f"poly_yes: {c['poly_yes']:,} rows  "
            f"poly_no: {c['poly_no']:,} rows"
        )
