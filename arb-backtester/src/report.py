import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
from jinja2 import Environment

RESULTS_DIR = Path(__file__).parent.parent / "data" / "results"

# ---------------------------------------------------------------------------
# HTML template (single self-contained file, Chart.js from CDN)
# ---------------------------------------------------------------------------
_TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Arbitrage Backtest Report</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.2/dist/chart.umd.min.js"></script>
<style>
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
:root {
  --bg: #0b0f14; --surface: #141a22; --surface2: #1c2330; --border: #21262d;
  --text: #e6edf3; --muted: #8b949e; --green: #3fb950; --red: #f85149;
  --kalshi: #00d4aa; --poly: #8b5cf6;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
body { background: var(--bg); color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;
  font-size: 14px; padding-bottom: 40px; }
header { background: var(--surface); border-bottom: 1px solid var(--border); padding: 20px 28px; }
header h1 { font-size: 22px; font-weight: 600; }
header p  { color: var(--muted); font-size: 13px; margin-top: 4px; }
.container { max-width: 1400px; margin: 0 auto; padding: 24px 28px; }
h2 { font-size: 16px; font-weight: 600; margin: 32px 0 14px; }
.kpis { display: flex; flex-wrap: wrap; gap: 14px; margin: 24px 0; }
.kpi { background: var(--surface); border: 1px solid var(--border); border-radius: 8px;
  padding: 16px 22px; min-width: 160px; }
.kpi .label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .5px; }
.kpi .value { font-size: 24px; font-weight: 700; font-family: var(--mono);
  color: var(--green); margin-top: 4px; }
.kpi .value.neutral { color: var(--text); }
table { width: 100%; border-collapse: collapse; }
th { background: var(--surface); padding: 9px 12px; text-align: left; font-size: 12px;
  font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: .4px;
  border-bottom: 1px solid var(--border); cursor: pointer; user-select: none; white-space: nowrap; }
th::after { content: ' ⇅'; opacity: .35; }
th.sort-asc::after  { content: ' ▲'; opacity: 1; }
th.sort-desc::after { content: ' ▼'; opacity: 1; }
td { padding: 9px 12px; border-bottom: 1px solid var(--border); }
tr:hover td { background: rgba(88,166,255,.05); }
tr:nth-child(even) td { background: rgba(255,255,255,.015); }
tr:nth-child(even):hover td { background: rgba(88,166,255,.05); }
.mono { font-family: var(--mono); }
.green { color: var(--green); }
.chip { display: inline-block; border-radius: 4px; padding: 2px 8px;
  font-size: 11px; font-weight: 600; }
.chip-k { background: var(--kalshi); color: #0b0f14; }
.chip-p { background: var(--poly);   color: #fff; }
.table-wrap { overflow-x: auto; border-radius: 8px; border: 1px solid var(--border); }
.empty { text-align: center; padding: 60px; color: var(--muted); }
.chart-row { display: grid; grid-template-columns: 2fr 1fr; gap: 20px; }
.chart-box { background: var(--surface); border: 1px solid var(--border);
  border-radius: 8px; padding: 20px; }
.chart-box canvas { max-height: 300px; }
.filter-row { display: flex; gap: 12px; align-items: center; margin-bottom: 12px; }
.filter-row input { background: var(--surface); border: 1px solid var(--border);
  color: var(--text); border-radius: 6px; padding: 7px 12px; font-size: 13px;
  width: 260px; outline: none; }
.filter-row input:focus { border-color: #58a6ff; }
.pages { display: flex; gap: 8px; margin-top: 14px; align-items: center; }
.pages button { background: var(--surface); border: 1px solid var(--border);
  color: var(--text); border-radius: 5px; padding: 5px 12px; cursor: pointer;
  font-size: 13px; }
.pages button:disabled { opacity: .35; cursor: default; }
.pages span { color: var(--muted); font-size: 13px; }
footer { margin-top: 48px; border-top: 1px solid var(--border); padding-top: 18px;
  color: var(--muted); font-size: 12px; line-height: 1.7; }
@media (max-width: 900px) {
  .chart-row { grid-template-columns: 1fr; }
  .kpis .kpi { min-width: 130px; }
}
</style>
</head>
<body>
<header>
  <h1>Arbitrage Backtest Report</h1>
  <p>Generated {{ generated_at }} &nbsp;·&nbsp; {{ total_pairs }} pair(s) configured</p>
</header>
<div class="container">

<div class="kpis">
  {% for k in kpis %}
  <div class="kpi">
    <div class="label">{{ k.label }}</div>
    <div class="value {{ '' if k.green else 'neutral' }}">{{ k.value }}</div>
  </div>
  {% endfor %}
</div>

<h2>Per-Pair Summary</h2>
{% if summaries %}
<div class="table-wrap">
<table id="sum-table">
  <thead><tr>
    <th>Pair</th><th>Arbs</th><th>Total Profit</th><th>Volume Traded</th>
    <th>Mean Duration</th><th>Max Single Profit</th><th>Sharpe-ish</th>
  </tr></thead>
  <tbody>
  {% for r in summaries %}
  <tr>
    <td>{{ r.pair_name }}</td>
    <td class="mono">{{ r.total_arbs }}</td>
    <td class="mono green">${{ "%.4f"|format(r.total_profit) }}</td>
    <td class="mono">${{ "%.2f"|format(r.total_volume_traded) }}</td>
    <td class="mono">{{ r.mean_duration_minutes }} min</td>
    <td class="mono green">${{ "%.4f"|format(r.max_single_profit) }}</td>
    <td class="mono">{{ r.sharpe_ish_score }}</td>
  </tr>
  {% endfor %}
  </tbody>
</table>
</div>
{% else %}
<div class="empty">No simulation results yet — run <code>simulate</code> first.</div>
{% endif %}

<h2>Equity Curve &amp; Net-Cents Distribution</h2>
<div class="chart-row">
  <div class="chart-box">
    <canvas id="equity-chart"></canvas>
  </div>
  <div class="chart-box">
    <canvas id="hist-chart"></canvas>
  </div>
</div>

<h2>All Trades</h2>
{% if trades %}
<div class="filter-row">
  <input id="pair-filter" type="text" placeholder="Filter by pair name…" />
  <span id="trade-count" style="color:var(--muted);font-size:13px;"></span>
</div>
<div class="table-wrap">
<table id="trades-table">
  <thead><tr>
    <th>Pair</th><th>Open</th><th>Close</th><th>Dur (min)</th>
    <th>Dir</th><th>YES on</th><th>NO on</th>
    <th>YES ask</th><th>NO ask</th><th>Sum</th>
    <th>Profit</th><th>ROI %</th>
  </tr></thead>
  <tbody id="trades-tbody"></tbody>
</table>
</div>
<div class="pages">
  <button id="prev-btn" onclick="changePage(-1)">← Prev</button>
  <span id="page-info"></span>
  <button id="next-btn" onclick="changePage(1)">Next →</button>
</div>
{% else %}
<div class="empty">Zero arbitrage opportunities found in this backtest window.</div>
{% endif %}

<footer>
  <p><strong>CLI:</strong> {{ cli_args }}</p>
  <p><strong>API endpoints:</strong> {{ endpoints | join(' &nbsp;|&nbsp; ') }}</p>
  <p>⚠️ Historical top-of-book is an upper bound on real performance. Fills depend on
     depth and may be several cents worse on thin markets. Not financial advice.</p>
</footer>

</div><!-- /container -->
<script>
// ── equity curve ────────────────────────────────────────────────────────────
const TRADES   = {{ trades_json }};
const PAIRS    = {{ pairs_json }};
const PALETTE  = ['#00d4aa','#8b5cf6','#3fb950','#f0883e','#58a6ff','#ff7b72'];

function buildEquity() {
  if (!TRADES.length) return;
  // collect sorted close timestamps
  const ts = [...new Set(TRADES.map(t => t.close_ts))].sort();
  // cumulative profit per pair
  const pairMap = {};
  PAIRS.forEach((p, i) => { pairMap[p] = { data: new Array(ts.length).fill(0), color: PALETTE[i % PALETTE.length] }; });
  let totalData = new Array(ts.length).fill(0);

  TRADES.forEach(t => {
    const idx = ts.indexOf(t.close_ts);
    for (let i = idx; i < ts.length; i++) {
      if (pairMap[t.pair_name]) pairMap[t.pair_name].data[i] += t.realized_profit;
      totalData[i] += t.realized_profit;
    }
  });

  // cumsum
  const csum = arr => arr.reduce((acc, v, i) => { acc.push((acc[i-1]||0)+v); return acc; }, []);

  const datasets = PAIRS.map((p, i) => ({
    label: p,
    data: pairMap[p].data,
    borderColor: pairMap[p].color,
    borderWidth: 1.5,
    pointRadius: 0,
    tension: 0.2,
    fill: false,
  }));
  datasets.push({
    label: 'Total',
    data: totalData,
    borderColor: '#e6edf3',
    borderWidth: 2.5,
    pointRadius: 0,
    tension: 0.2,
    fill: false,
  });

  new Chart(document.getElementById('equity-chart'), {
    type: 'line',
    data: { labels: ts.map(s => s.slice(0,10)), datasets },
    options: {
      animation: false,
      plugins: { legend: { labels: { color: '#8b949e', boxWidth: 12 } } },
      scales: {
        x: { ticks: { color: '#8b949e', maxTicksLimit: 8 }, grid: { color: '#21262d' } },
        y: { ticks: { color: '#8b949e', callback: v => '$'+v.toFixed(2) }, grid: { color: '#21262d' } },
      },
    },
  });
}

function buildHistogram() {
  if (!TRADES.length) return;
  const nets = TRADES.map(t => (1 - t.sum_asks - t.kalshi_fee_amt) * 100);
  const min = Math.min(...nets), max = Math.max(...nets);
  const bins = 12;
  const step = (max - min) / bins || 1;
  const counts = new Array(bins).fill(0);
  nets.forEach(v => {
    const i = Math.min(Math.floor((v - min) / step), bins - 1);
    counts[i]++;
  });
  const labels = counts.map((_, i) => (min + i * step).toFixed(2) + '¢');

  new Chart(document.getElementById('hist-chart'), {
    type: 'bar',
    data: {
      labels,
      datasets: [{ label: 'Trade count', data: counts, backgroundColor: '#3fb950' }],
    },
    options: {
      animation: false,
      plugins: { legend: { display: false },
        title: { display: true, text: 'Net ¢/contract at entry', color: '#8b949e' } },
      scales: {
        x: { ticks: { color: '#8b949e' }, grid: { color: '#21262d' } },
        y: { ticks: { color: '#8b949e' }, grid: { color: '#21262d' } },
      },
    },
  });
}

buildEquity();
buildHistogram();

// ── table sorting ───────────────────────────────────────────────────────────
function makeSortable(tableId) {
  const table = document.getElementById(tableId);
  if (!table) return;
  let sortCol = -1, sortDir = 1;
  table.querySelectorAll('th').forEach((th, ci) => {
    th.addEventListener('click', () => {
      if (sortCol === ci) sortDir = -sortDir; else { sortCol = ci; sortDir = 1; }
      table.querySelectorAll('th').forEach(h => h.classList.remove('sort-asc','sort-desc'));
      th.classList.add(sortDir === 1 ? 'sort-asc' : 'sort-desc');
      const tbody = table.querySelector('tbody');
      [...tbody.rows].sort((a, b) => {
        const av = a.cells[ci].textContent.replace(/[$%,]/g,'');
        const bv = b.cells[ci].textContent.replace(/[$%,]/g,'');
        const an = parseFloat(av), bn = parseFloat(bv);
        if (!isNaN(an) && !isNaN(bn)) return sortDir * (an - bn);
        return sortDir * av.localeCompare(bv);
      }).forEach(r => tbody.appendChild(r));
    });
  });
}
makeSortable('sum-table');

// ── trades table (paginated + filtered) ─────────────────────────────────────
const PAGE_SIZE = 50;
let page = 0;
let filteredTrades = TRADES.slice();

function chip(v) {
  return v === 'kalshi'
    ? '<span class="chip chip-k">Kalshi</span>'
    : '<span class="chip chip-p">Polymarket</span>';
}

function renderTrades() {
  const tbody = document.getElementById('trades-tbody');
  if (!tbody) return;
  const start = page * PAGE_SIZE;
  const slice = filteredTrades.slice(start, start + PAGE_SIZE);
  tbody.innerHTML = slice.map(t => `<tr>
    <td>${t.pair_name}</td>
    <td class="mono">${t.open_ts.slice(0,16).replace('T',' ')}</td>
    <td class="mono">${t.close_ts.slice(0,16).replace('T',' ')}</td>
    <td class="mono">${t.duration_minutes}</td>
    <td class="mono">${t.direction}</td>
    <td>${chip(t.buy_yes_venue)}</td>
    <td>${chip(t.buy_no_venue)}</td>
    <td class="mono">${t.yes_ask.toFixed(4)}</td>
    <td class="mono">${t.no_ask.toFixed(4)}</td>
    <td class="mono">${t.sum_asks.toFixed(4)}</td>
    <td class="mono green">$${t.realized_profit.toFixed(4)}</td>
    <td class="mono green">${t.roi_pct.toFixed(3)}%</td>
  </tr>`).join('');

  const total = filteredTrades.length;
  const pages = Math.ceil(total / PAGE_SIZE) || 1;
  document.getElementById('page-info').textContent =
    `Page ${page+1} of ${pages} (${total} trades)`;
  document.getElementById('prev-btn').disabled = page === 0;
  document.getElementById('next-btn').disabled = page >= pages - 1;
  const cnt = document.getElementById('trade-count');
  if (cnt) cnt.textContent = `${total} trade${total !== 1 ? 's' : ''}`;
}

function changePage(delta) {
  const pages = Math.ceil(filteredTrades.length / PAGE_SIZE) || 1;
  page = Math.max(0, Math.min(page + delta, pages - 1));
  renderTrades();
}

const filterInput = document.getElementById('pair-filter');
if (filterInput) {
  filterInput.addEventListener('input', () => {
    const q = filterInput.value.toLowerCase();
    filteredTrades = q ? TRADES.filter(t => t.pair_name.toLowerCase().includes(q)) : TRADES.slice();
    page = 0;
    renderTrades();
  });
}

renderTrades();
</script>
</body>
</html>"""


def render_report(cli_args: str = " ".join(sys.argv)) -> Path:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)

    trades_path  = RESULTS_DIR / "trades.csv"
    summary_path = RESULTS_DIR / "summary.csv"

    trades_df  = pd.read_csv(trades_path)  if trades_path.exists()  else pd.DataFrame()
    summary_df = pd.read_csv(summary_path) if summary_path.exists() else pd.DataFrame()

    trades   = trades_df.to_dict("records")  if not trades_df.empty  else []
    summaries= summary_df.to_dict("records") if not summary_df.empty else []
    pairs    = list(dict.fromkeys(t["pair_name"] for t in trades))

    # KPIs
    total_profit  = sum(t["realized_profit"] for t in trades)
    total_arbs    = len(trades)
    total_volume  = sum(t.get("stake_yes", 0) + t.get("stake_no", 0) for t in trades)
    avg_roi       = (
        sum(t["roi_pct"] for t in trades) / len(trades) if trades else 0
    )
    durations = [t["duration_minutes"] for t in trades] if trades else [0]

    kpis = [
        {"label": "Total profit",        "value": f"${total_profit:.4f}", "green": True},
        {"label": "Total arbs",           "value": str(total_arbs),        "green": False},
        {"label": "Capital deployed",     "value": f"${total_volume:.2f}", "green": False},
        {"label": "Avg ROI",              "value": f"{avg_roi:.3f}%",      "green": True},
        {"label": "Longest arb",          "value": f"{max(durations):.0f} min", "green": False},
        {"label": "Shortest arb",         "value": f"{min(durations):.0f} min", "green": False},
    ]

    env    = Environment()
    tmpl   = env.from_string(_TEMPLATE)
    html   = tmpl.render(
        generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        total_pairs  = len(summaries),
        kpis         = kpis,
        summaries    = summaries,
        trades       = trades,
        trades_json  = json.dumps(trades),
        pairs_json   = json.dumps(pairs),
        cli_args     = cli_args,
        endpoints    = [
            "GET /historical/kalshi/top-of-book",
            "GET /historical/polymarket/top-of-book",
            "GET /search/markets",
        ],
    )

    out = RESULTS_DIR / "index.html"
    out.write_text(html, encoding="utf-8")
    print(f"Report written to {out}")
    return out
