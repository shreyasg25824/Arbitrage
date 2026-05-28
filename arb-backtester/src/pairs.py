from dataclasses import dataclass
from pathlib import Path

import yaml

CONFIG_PATH = Path(__file__).parent.parent / "config" / "pairs.yaml"

_REQUIRED = [
    "name",
    "kalshi_market_id",
    "polymarket_condition_id",
    "polymarket_yes_asset_id",
    "polymarket_no_asset_id",
]


@dataclass
class Pair:
    name: str
    kalshi_market_id: str
    polymarket_condition_id: str
    polymarket_yes_asset_id: str
    polymarket_no_asset_id: str
    kalshi_yes_means_polymarket_yes: bool


def load_pairs(path: Path = CONFIG_PATH) -> list[Pair]:
    with open(path) as fh:
        raw = yaml.safe_load(fh)

    pairs: list[Pair] = []
    for i, entry in enumerate(raw.get("pairs", [])):
        for field in _REQUIRED:
            if not entry.get(field):
                raise ValueError(
                    f"pairs.yaml entry {i} ('{entry.get('name', '?')}'): missing '{field}'"
                )
        pairs.append(
            Pair(
                name=entry["name"],
                kalshi_market_id=entry["kalshi_market_id"],
                polymarket_condition_id=entry["polymarket_condition_id"],
                polymarket_yes_asset_id=entry["polymarket_yes_asset_id"],
                polymarket_no_asset_id=entry["polymarket_no_asset_id"],
                kalshi_yes_means_polymarket_yes=entry.get(
                    "kalshi_yes_means_polymarket_yes", True
                ),
            )
        )
    return pairs


def safe_name(name: str) -> str:
    """Filesystem-safe version of a pair name."""
    return name.replace("/", "_").replace(" ", "_").replace("&", "and")
