"""
Entry point: python -m src.cli <command> [options]
"""
import os
import sys
from pathlib import Path

import click
from dotenv import load_dotenv

load_dotenv(Path(__file__).parent.parent / ".env")


def _require_api_key() -> str:
    key = os.environ.get("ODDPOOL_API_KEY", "").strip()
    if not key:
        click.echo("ERROR: ODDPOOL_API_KEY is not set. Add it to .env or export it.", err=True)
        sys.exit(1)
    return key


def _parse_days(s: str) -> int:
    s = s.strip().lower()
    if s.endswith("d"):
        return int(s[:-1])
    if s.endswith("h"):
        return max(1, int(s[:-1]) // 24)
    return int(s)


@click.group()
def cli() -> None:
    """Kalshi × Polymarket arbitrage backtester."""


@cli.command()
@click.option("--last", default="30d", show_default=True,
              help="Lookback window, e.g. 30d, 7d, 1d.")
def fetch(last: str) -> None:
    """Download raw top-of-book snapshots for all pairs in pairs.yaml."""
    from .client import OddpoolClient
    from .pairs  import load_pairs
    from .fetch  import fetch_all

    client = OddpoolClient(_require_api_key())
    pairs  = load_pairs()
    if not pairs:
        click.echo("No pairs configured in config/pairs.yaml.", err=True)
        sys.exit(1)
    fetch_all(client, pairs, _parse_days(last))


@cli.command()
def align() -> None:
    """Build aligned parquet files from raw Kalshi + Polymarket snapshots."""
    from .pairs import load_pairs
    from .align import align_all

    pairs = load_pairs()
    align_all(pairs)


@cli.command()
@click.option("--bankroll",          default=100.0,  show_default=True,
              help="USD deployed per arb.")
@click.option("--min-profit-cents",  default=0.5,    show_default=True,
              help="Minimum net ¢/contract after fees + slippage to count as an arb.")
@click.option("--kalshi-fee-bps",    default=700,    show_default=True,
              help="Informational only — fee rate is derived from Kalshi's schedule inline.")
@click.option("--slippage-cents",    default=0.5,    show_default=True,
              help="Added to each leg's ask to model execution slippage (¢).")
@click.option("--reinvest",          is_flag=True,   default=False,
              help="Compound the bankroll after each closed arb.")
def simulate(
    bankroll: float,
    min_profit_cents: float,
    kalshi_fee_bps: int,
    slippage_cents: float,
    reinvest: bool,
) -> None:
    """Run the arbitrage backtest and write CSVs to data/results/."""
    from .pairs    import load_pairs
    from .simulate import simulate_all

    pairs = load_pairs()
    simulate_all(pairs, bankroll, min_profit_cents, slippage_cents, reinvest)


@cli.command()
def report() -> None:
    """Render data/results/index.html from the latest simulation output."""
    from .report import render_report
    render_report(cli_args=" ".join(sys.argv))


@cli.command("all")
@click.option("--last",             default="30d",  show_default=True)
@click.option("--bankroll",         default=100.0,  show_default=True)
@click.option("--min-profit-cents", default=0.5,    show_default=True)
@click.option("--slippage-cents",   default=0.5,    show_default=True)
@click.option("--reinvest",         is_flag=True,   default=False)
def run_all(
    last: str,
    bankroll: float,
    min_profit_cents: float,
    slippage_cents: float,
    reinvest: bool,
) -> None:
    """Run the full pipeline: fetch → align → simulate → report."""
    from .client   import OddpoolClient
    from .pairs    import load_pairs
    from .fetch    import fetch_all
    from .align    import align_all
    from .simulate import simulate_all
    from .report   import render_report

    key    = _require_api_key()
    pairs  = load_pairs()
    client = OddpoolClient(key)

    click.echo("=== fetch ===")
    fetch_all(client, pairs, _parse_days(last))

    click.echo("\n=== align ===")
    align_all(pairs)

    click.echo("\n=== simulate ===")
    simulate_all(pairs, bankroll, min_profit_cents, slippage_cents, reinvest)

    click.echo("\n=== report ===")
    render_report(cli_args=" ".join(sys.argv))


@cli.command()
@click.option("--query", "-q", required=True,
              help='Search term, e.g. "fed rate" or "bitcoin".')
@click.option("--limit", default=25, show_default=True)
def discover(query: str, limit: int) -> None:
    """Search Oddpool markets — copy/paste results into config/pairs.yaml."""
    from .client import OddpoolClient

    client  = OddpoolClient(_require_api_key())
    results = client.search_markets(query, limit)

    if not results:
        click.echo("No results found. Try a broader query.")
        return

    # Determine columns dynamically from the first result
    sample  = results[0]
    columns = [
        ("venue",       lambda r: r.get("venue", r.get("source", "—"))),
        ("market_id",   lambda r: r.get("market_id", r.get("id", "—"))),
        ("question",    lambda r: r.get("question", r.get("title", "—"))[:70]),
        ("resolution",  lambda r: str(r.get("resolution_time", r.get("end_date", "—")))[:20]),
    ]

    col_widths = {name: max(len(name), max(len(str(fn(r))) for r in results))
                  for name, fn in columns}

    header = "  ".join(name.upper().ljust(col_widths[name]) for name, _ in columns)
    sep    = "  ".join("-" * col_widths[name]              for name, _ in columns)
    click.echo(header)
    click.echo(sep)
    for r in results:
        row = "  ".join(str(fn(r)).ljust(col_widths[name]) for name, fn in columns)
        click.echo(row)


if __name__ == "__main__":
    cli()
