# Arbitrage Backtester

Replays historical Kalshi × Polymarket top-of-book snapshots via the Oddpool API to estimate
cross-venue arbitrage P&L over a configurable window.

## ⚠️ Important disclaimer

**Historical top-of-book is the best Oddpool offers at this granularity, but it's not the full
book. Real fills depend on size and may be worse than top-of-book by several cents on thin markets.
Treat these numbers as an upper bound, not a forecast.**

## Setup

```bash
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS/Linux:
source .venv/bin/activate

pip install -r requirements.txt
cp .env.example .env
# edit .env and add your ODDPOOL_API_KEY
```

## Workflow

```bash
# 1. Discover real market IDs and fill config/pairs.yaml
python -m src.cli discover --query "fed rate"
python -m src.cli discover --query "bitcoin"

# 2. Run the full pipeline (last 30 days)
python -m src.cli all --last 30d

# Or step by step:
python -m src.cli fetch    --last 30d       # download raw snapshots
python -m src.cli align                    # time-join Kalshi + Polymarket
python -m src.cli simulate --bankroll 100  # detect arbs + compute P&L
python -m src.cli report                   # render data/results/index.html
```

Open `data/results/index.html` in any browser to see the report.

## Configuration — `config/pairs.yaml`

Each entry pairs one Kalshi market with one Polymarket outcome. Use `discover` to find real IDs.
Kalshi data is available from **2026-03-19**, Polymarket from **2026-03-20**.

## Simulation parameters

| Flag | Default | Meaning |
|------|---------|---------|
| `--bankroll` | 100 | USD deployed per arb |
| `--min-profit-cents` | 0.5 | Minimum net ¢/contract after fees+slippage |
| `--slippage-cents` | 0.5 | Added to each leg's ask to model execution slippage |
| `--reinvest` | off | Compound bankroll after each closed arb |

## Kalshi fee formula

```
fee_per_contract = 0.07 × price × (1 − price)
```

Source: https://kalshi.com/docs/kalshi-fee-schedule — verify before trading real money.
Polymarket charges no maker/taker fees (only gas on withdrawals — ignored here).
