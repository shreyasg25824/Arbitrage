import 'dotenv/config';
import { createServer } from 'http';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

import express from 'express';
import { Server as SocketIO } from 'socket.io';

import { OddpoolWsClient }  from './lib/oddpool-ws.js';
import { ArbEngine }        from './lib/arb-engine.js';
import { EventDiscovery }   from './lib/event-discovery.js';
import { initDb, insertOrder, listOrders, getOrder, updateOrder, deleteOrder, summaryStats, latestCandidates, listSources, getSource, confirmSource, rejectSource, toggleSource, deleteSource, searchQuota } from './lib/db.js';
import { runAggregatorPass, getSourceHealth, getCoverage, bootPhaseStatus } from './lib/aggregator-feed.js';
import { addRuntimeBlacklist, discoveryStatus, runDiscoveryNow, runDiscovery, scheduleDiscovery } from './lib/source-discovery.js';
import { extractWithLLM, llmStatus } from './lib/llm/index.js';
import { isActionableMatch } from './lib/market-matcher.js';
import { kalshiAuthHeaders, hasKalshiAuth } from './lib/kalshi-auth.js';
import { polyAuthHeaders, hasPolyAuth } from './lib/polymarket-auth.js';
import { kalshiTakerFee, polymarketFeeRate, polymarketTakerFee } from './lib/fees.js';
import pLimit from 'p-limit';

const __dirname = dirname(fileURLToPath(import.meta.url));

const API_KEY = process.env.ODDPOOL_API_KEY;
if (!API_KEY) {
  console.warn('[boot] ODDPOOL_API_KEY is not set; WebSocket and upstream REST are disabled, local REST fallback remains available.');
}

const PORT = process.env.PORT || 3000;
const app  = express();
const httpServer = createServer(app);
const io   = new SocketIO(httpServer);

app.use(express.static(join(__dirname, 'public')));
app.use(express.json());

const db = initDb();
let candidateCache = {
  rows: [],
  updatedAt: null,
  error: null,
};
const phaseStatus = bootPhaseStatus();
console.log(`[boot] Phase 1 (curated seed): ACTIVE — ${phaseStatus.phase1Sources} sources loaded`);
console.log(`[boot] Phase 2 (discovery):    ${phaseStatus.searchBackend === 'none' ? 'DISABLED — SEARCH_BACKEND=none' : `ACTIVE — SEARCH_BACKEND=${phaseStatus.searchBackend}`}`);
const llm = llmStatus();
console.log(`[boot] Phase 3 (LLM extract):  ${llm.enabled ? `ACTIVE — LLM_BACKEND=${llm.backend}` : `DISABLED — LLM_BACKEND=${phaseStatus.llmBackend}${llm.missing?.length ? ` missing ${llm.missing.join(', ')}` : ''}`}`);

// ── Arbs endpoints — returns confirmed candidates from cache ──────────────
function getArbsHandler(req, res) {
  const arbs = candidateCache.rows.filter(isConfirmedAskArb);
  res.json({ arbs, count: arbs.length, updatedAt: candidateCache.updatedAt });
}

app.get('/api/arbs', getArbsHandler);
app.get('/api/arbitrage', getArbsHandler);

// ── Health endpoint ───────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  const orders = listOrders(db, { limit: 100000 });
  const confirmedArbs = candidateCache.rows.filter(isConfirmedAskArb);
  res.json({
    ok: true,
    serverTime: new Date().toISOString(),
    database: 'ok',
    websocket: API_KEY ? (wsClient.isConnected ? 'connected' : 'disconnected') : 'disabled',
    kalshiAuth: hasKalshiAuth(),
    polyAuth: hasPolyAuth(),
    candidatesCount: candidateCache.rows.length,
    confirmedArbsCount: confirmedArbs.length,
    candidatesUpdatedAt: candidateCache.updatedAt,
    ordersCount: orders.length,
  });
});

// ── Arb engine + WebSocket client ─────────────────────────────────────────
const engine = new ArbEngine();

function broadcastChangedRow(event_key) {
  const rows = engine.computeArbForEvent(event_key);
  if (rows.length > 0) {
    for (const row of rows) {
      io.emit('arb:update', row);
      console.log(
        `[arb] OPEN  event=${event_key} outcome=${row.outcome_key} ` +
        `profit=${row.net_cents?.toFixed(2)}c roi=${row.net_cents != null && row.buy_yes_market ? '' : ''}`
      );
    }
  } else {
    // No arb for this event any more — tell browsers to remove it
    io.emit('arb:remove', { event_key });
    console.log(`[arb] CLOSE event=${event_key} (sum≥1 or missing side)`);
  }
}

const wsClient = new OddpoolWsClient({
  apiKey: API_KEY || '',
  onBook(msg) {
    engine.ingestBook(msg);
    if (msg.event_key) broadcastChangedRow(msg.event_key);
  },
  onAuth(info) {
    io.emit('ws:status', { connected: true, tier: info.tier ?? '?' });
    // Launch discovery after auth so we know our tier limits
    if (API_KEY) discovery.start().catch(err => console.warn('[discovery] start warning:', err.message));
  },
  onError(err) {
    io.emit('ws:status', { connected: false, error: err.message });
  },
});

const discovery = new EventDiscovery({ apiKey: API_KEY, wsClient });

// ── Socket.IO connections ─────────────────────────────────────────────────
io.on('connection', (socket) => {
  socket.emit('arb:snapshot', engine.getSnapshot());
  socket.emit('ws:status', { connected: wsClient.isConnected });
  const confirmedArbs = candidateCache.rows.filter(isConfirmedAskArb);
  socket.emit('arbs', confirmedArbs);

  socket.on('request_snapshot', () => {
    socket.emit('arb:snapshot', engine.getSnapshot());
    const arbs = candidateCache.rows.filter(isConfirmedAskArb);
    socket.emit('arbs', arbs);
  });
});

// ── Order log routes ──────────────────────────────────────────────────────
const REQUIRED_ORDER = ['event_title','buy_yes_venue','buy_no_venue','yes_ask','no_ask','bankroll','stake_yes','stake_no'];
const NUMERIC_ORDER  = ['yes_ask','no_ask','sum_asks','bankroll','stake_yes','stake_no','expected_payout','expected_profit','expected_roi_pct'];

app.post('/api/orders', (req, res) => {
  const b = req.body;
  for (const f of REQUIRED_ORDER) {
    if (b[f] == null) return res.status(400).json({ error: `Missing required field: ${f}` });
  }
  for (const f of NUMERIC_ORDER) {
    if (b[f] != null && (!isFinite(b[f]) || b[f] < 0))
      return res.status(400).json({ error: `Field ${f} must be finite and non-negative` });
  }
  if ((b.yes_ask + b.no_ask) >= 1)
    return res.status(400).json({ error: 'Not an arbitrage (sum of asks >= 1)' });
  try {
    res.status(201).json(insertOrder(db, b));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/orders/summary', (_req, res) => {
  res.json(summaryStats(db));
});

app.get('/api/orders', (req, res) => {
  const { status, limit } = req.query;
  res.json(listOrders(db, { status, limit: limit ? parseInt(limit) : 500 }));
});

app.get('/api/orders/:id', (req, res) => {
  const order = getOrder(db, parseInt(req.params.id));
  if (!order) return res.status(404).json({ error: 'Order not found' });
  res.json(order);
});

app.patch('/api/orders/:id', (req, res) => {
  try {
    const order = updateOrder(db, parseInt(req.params.id), req.body);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    res.json(order);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/orders/:id', (req, res) => {
  if (!deleteOrder(db, parseInt(req.params.id)))
    return res.status(404).json({ error: 'Order not found' });
  res.status(204).end();
});

// ── Aggregator candidates routes ──────────────────────────────────────────
app.get('/api/candidates/raw', (req, res) => {
  res.json({ rows: candidateCache.rows, count: candidateCache.rows.length });
});

app.get('/api/candidates', (req, res) => {
  const cleanRows = candidateCache.rows.filter(row => {
    if (!row) return false;
    if (!row.kalshi && !row.polymarket) return false;

    // Title must exist and not be a known bad value or numeric fragment
    const title = row.kalshi?.title || row.polymarket?.title || row.eventTitle || '';
    if (!title || title === 'missing' || title === 'Market title unavailable' || title === 'Needs manual title review') return false;
    if (/^\d{1,3}[,\s]/.test(title) || /^\d{3,}/.test(title)) return false; // "000 or above", "50000 outcome"

    // Drop resolved/settled markets (displayed chance ≥ 97% or ≤ 3%)
    const polyChance = row.polymarket?.displayedChance;
    const kalshiChance = row.kalshi?.displayedChance;
    if (polyChance != null && (polyChance >= 0.97 || polyChance <= 0.03)) return false;
    if (kalshiChance != null && (kalshiChance >= 0.97 || kalshiChance <= 0.03)) return false;

    // Only show real direct API rows that are executable ask-price arbitrage candidates.
    if (!isConfirmedAskArb(row)) return false;

    return true;
  });
  res.json({
    ok: !candidateCache.error,
    updatedAt: candidateCache.updatedAt,
    count: cleanRows.length,
    rows: cleanRows,
    candidates: cleanRows,
    error: candidateCache.error || undefined,
  });
});

function safeLatestCandidates() {
  try {
    return latestCandidates(db, { minGrossEdgeCents: -2, limit: 500 });
  } catch {
    return [];
  }
}

async function buildAllCandidates(db) {
  const directRows = await buildDirectCandidates();
  const dbRows = buildStoredCandidateCards(db);
  return dedupeCandidateCards([...directRows, ...dbRows]).slice(0, 100);
}

function isConfirmedAskArb(row) {
  return row?.sourceType === 'direct-api' &&
    row.status === 'confirmed' &&
    row.review?.matchConfidence === 'high' &&
    row.review?.isExecutable === true &&
    row.betPlan?.canCalculate === true &&
    Number.isFinite(row.betPlan.askSum) &&
    row.betPlan.askSum < 1 &&
    Number.isFinite(row.betPlan.estimatedProfit) &&
    row.betPlan.estimatedProfit > 0 &&
    !isSettledLike(row.polymarket?.displayedChance) &&
    !isSettledLike(row.kalshi?.displayedChance);
}

function isSettledLike(chance) {
  return chance != null && (chance >= 0.97 || chance <= 0.03);
}

function buildStoredCandidateCards(db) {
  if (process.env.AGGREGATOR_FEED_DISABLED === 'true') return [];
  try {
    return latestCandidates(db, { minGrossEdgeCents: -2, limit: 500 })
      .map(row => normalizeOpportunity(row))
      .filter(candidate => !unusableCandidateReason(candidate));
  } catch (err) {
    console.warn('[candidates] stored rows warning:', err.message);
    return [];
  }
}

async function buildDirectCandidates() {
  const [kalshiResult, polyResult] = await Promise.allSettled([
    fetchKalshiMarkets(),
    fetchPolymarketMarkets(),
  ]);
  const kalshi = kalshiResult.status === 'fulfilled' ? kalshiResult.value : [];
  const polymarket = polyResult.status === 'fulfilled' ? polyResult.value : [];

  if (!kalshi.length && !polymarket.length) return [];

  const rows = [];
  for (const k of kalshi) {
    for (const p of polymarket) {
      const match = scoreMarketMatch(k, p);
      if (match.score < 0.35) continue;
      rows.push(makeDirectCandidate(k, p, match));
    }
  }

  return rows
    .filter(row => row.review?.isExecutable && row.betPlan?.canCalculate)
    .sort(sortCandidateCards)
    .slice(0, 100);
}

async function fetchKalshiMarkets() {
  const base = 'https://api.elections.kalshi.com/trade-api/v2/markets';
  const authHdrs = kalshiAuthHeaders('GET', '/trade-api/v2/markets');
  const headers = { ...authHdrs, Accept: 'application/json' };

  // Targeted series that have Polymarket equivalents — avoids drowning in vote-share range markets
  const TARGET_SERIES = [
    'KXFEDDECISION',   // Fed rate hike/cut/hold per meeting
    'KXFED',           // Fed funds rate threshold
    'KXIPODISCORD', 'KXIPOSTARLINK', 'KXIPOOPENAI', 'KXIPORAMP',
    'KXIPOBREX', 'KXIPOFANNIE', 'KXIPODEEL', 'KXIPOANDURIL',
    'KXIPOANTHROPIC', 'KXIPOWHOOP', 'KXIPOOURA', 'KXSTRIPEIPO',
    'KXIPOBEASTINDUSTRIES', 'KXIPOAPPSFLYER', 'KXIPOSPACEX',
    'KXIPORIPPLING', 'KXIPOGLEAN', 'KXIPOCLUELY', 'KXFREDDIE',
    'KXNEWSOMRUN',     // Newsom 2028 presidential run
    'KXRUBIORUN',      // Rubio 2028 presidential run
    'KXFETTERMANSWITCH', // Fetterman party switch
    'KXSENATEORR',     // Oregon Senate winner
    'KXHOUSEWINSTATE', // House races by state
    'KXLEADPOLL',      // Polling leader
    'KXPERUPRES',      // Peru presidential election
    'KXHORMUZNORM',    // Strait of Hormuz traffic
    'KXCOMPANYACTIONMERGER', // Tesla/SpaceX merger
    'KXAGICO',         // AGI milestone
    'KXTESLADELIVERYBY', 'KXTESLAENERGYBY', // Tesla milestones
    'KXSOLAR',         // Solar capacity
    'KXTOPPOD',        // Top podcast
    'KXGASOSD',        // Georgia Secretary of State
    'KXGAPRIMARY',     // Georgia primary
    'KXINSOSNOMR',     // Indiana SoS
    'KXLAKECONF',      // Kari Lake ambassador
    'KXTVSEASONRELEASETHELASTOFUS', // TV release markets
    'KXLAKSENIOM',     // other misc
    'KXMLBGAME', 'KXMLBSPREAD', 'KXMLBTOTAL',
    'KXNBAGAME', 'KXNBASPREAD', 'KXNBATOTAL',
    'KXNHLGAME', 'KXNHLSPREAD', 'KXNHLTOTAL',
    'KXNFLGAME', 'KXNFLSPREAD', 'KXNFLTOTAL',
  ];

  // Fetch all targeted series in parallel
  const urls = [
    ...TARGET_SERIES.map(series => `${base}?status=open&limit=100&series_ticker=${series}`),
    `${base}?status=open&limit=100&category=sports`,
  ];
  const results = await Promise.allSettled(
    urls.map(url =>
      fetch(url, {
        headers,
        signal: AbortSignal.timeout(10_000),
      })
        .then(r => r.ok ? r.json() : { markets: [] })
        .then(d => Array.isArray(d.markets) ? d.markets : [])
        .catch(() => [])
    )
  );

  const allRaw = [];
  for (const r of results) if (r.status === 'fulfilled') allRaw.push(...r.value);

  // Deduplicate by ticker
  const seen = new Set();
  const unique = allRaw.filter(m => {
    const k = m.ticker || m.id;
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  const result = unique.map(normalizeKalshiMarket).filter(Boolean);
  console.log(`[kalshi] fetched ${result.length} markets${hasKalshiAuth() ? ' (authenticated)' : ''}`);
  return result;
}

async function fetchPolymarketMarkets() {
  const base = 'https://gamma-api.polymarket.com/markets?closed=false&active=true&limit=100';
  // Sweep three sort orders × many pages to capture:
  //   offsets 0-200   → top by volume (active sports/politics/Iran)
  //   offsets 900-1500 → mid-range by volume (IPO, Fed, tech company markets)
  const byVolume = [0, 100, 200, 900, 1000, 1100, 1200, 1300, 1400, 1500].map(
    off => `${base}&order=volume24hr&ascending=false&offset=${off}`
  );
  const byLiquidity = [0, 100, 200].map(
    off => `${base}&order=liquidity&ascending=false&offset=${off}`
  );
  const bySoonest = [0, 100, 200].map(
    off => `${base}&order=endDateIso&ascending=true&offset=${off}`
  );
  const allUrls = [...byVolume, ...byLiquidity, ...bySoonest];

  const rawAll = [];
  const pages = await Promise.allSettled(
    allUrls.map(url =>
      fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
        .then(r => r.ok ? r.json() : null)
        .then(d => d ? (Array.isArray(d) ? d : Array.isArray(d.markets) ? d.markets : []) : [])
        .catch(() => [])
    )
  );
  for (const p of pages) if (p.status === 'fulfilled') rawAll.push(...p.value);

  // Deduplicate by market id/slug
  const seen = new Set();
  const unique = rawAll.filter(m => {
    const k = m.id || m.slug || m.question;
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  const result = unique.map(normalizePolymarketMarket).filter(Boolean);
  console.log(`[polymarket] fetched ${result.length} markets`);

  if (hasPolyAuth() && result.length > 0) {
    await enrichPolymarketWithOrderBook(result);
  }

  return result;
}

async function enrichPolymarketWithOrderBook(markets) {
  const clobBase = 'https://clob.polymarket.com';
  // Only enrich the top markets by volume to avoid long fetch times
  const targets = markets
    .filter(m => m._clobTokenIds?.yes || m._clobTokenIds?.no)
    .sort((a, b) => (b.volume || 0) - (a.volume || 0))
    .slice(0, 80);

  let enriched = 0;
  await Promise.allSettled(
    targets.map(async m => {
      try {
        const [yesBook, noBook] = await Promise.all([
          m._clobTokenIds?.yes ? fetchPolymarketBook(clobBase, m._clobTokenIds.yes) : null,
          m._clobTokenIds?.no ? fetchPolymarketBook(clobBase, m._clobTokenIds.no) : null,
        ]);
        if (yesBook?.ask != null) m.yesAsk = yesBook.ask;
        if (yesBook?.bid != null) m.yesBid = yesBook.bid;
        if (noBook?.ask != null) m.noAsk = noBook.ask;
        if (noBook?.bid != null) m.noBid = noBook.bid;
        if (yesBook || noBook) {
          m.displayedChance = (m.yesBid != null && m.yesAsk != null)
            ? (m.yesBid + m.yesAsk) / 2
            : m.yesAsk ?? m.yesBid ?? m.displayedChance;
          enriched++;
        }
      } catch {}
    })
  );
  console.log(`[polymarket] enriched ${enriched}/${targets.length} markets with CLOB order book`);
}

async function fetchPolymarketBook(clobBase, tokenId) {
  const path = '/book';
  const query = `?token_id=${encodeURIComponent(tokenId)}`;
  const authHdrs = polyAuthHeaders('GET', path);
  const res = await fetch(`${clobBase}${path}${query}`, {
    headers: { ...authHdrs, Accept: 'application/json' },
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) return null;
  const book = await res.json();
  const asks = Array.isArray(book.asks) ? book.asks.map(o => Number(o.price)).filter(Number.isFinite) : [];
  const bids = Array.isArray(book.bids) ? book.bids.map(o => Number(o.price)).filter(Number.isFinite) : [];
  return {
    ask: asks.length ? Math.min(...asks) : null,
    bid: bids.length ? Math.max(...bids) : null,
  };
}

async function refreshCandidates() {
  try {
    const rows = await buildAllCandidates(db);
    candidateCache.rows = rows;
    candidateCache.updatedAt = new Date().toISOString();
    candidateCache.error = null;
    console.log(`[cache] refreshed: ${rows.length} candidates`);
    const confirmedArbs = rows.filter(isConfirmedAskArb);
    io.emit('arbs', confirmedArbs);
  } catch (err) {
    candidateCache.error = err.message;
    candidateCache.updatedAt = new Date().toISOString();
    console.error('[cache] refresh failed:', err.message);
    io.emit('arbs', []);
  }
}

// Series that are either sports or range-bracket markets — no useful Polymarket binary match
const KALSHI_SKIP_SERIES = /^KX(MVECROSS|MVESPORTS|VOTEPRIMARY|PRIMARYMOV|PRIMARYTURNOUT|PRIMARYPLACE|MARMAD|WMARMAD|NFLDRAFT|MLBDEBUT|LIVCOMPETE|NCAAM|LARSENMOV|GDPNOM|BRAZILINF|BRAZILINFU|BRAZILU|GOVTCUTS|GOVTSPEND|TWITCHSUBS)/i;

function normalizeKalshiMarket(m) {
  const ticker = m.ticker || m.market_ticker || m.id || '';
  // Multi-leg parlay series and known range/sports series have no Polymarket binary equivalent
  if (/CROSSCATEGORY|MULTIGAME|MULTILEG|MULTI_|PARLAY/i.test(ticker)) return null;
  if (KALSHI_SKIP_SERIES.test(ticker)) return null;
  const title = cleanTitle([m.title, m.subtitle].filter(Boolean).join(' - '));
  const yesAsk = centsToPrice(m.yes_ask_dollars ?? m.yes_ask ?? m.yesAsk);
  const yesBid = centsToPrice(m.yes_bid_dollars ?? m.yes_bid ?? m.yesBid);
  const noAsk = centsToPrice(m.no_ask_dollars ?? m.no_ask ?? m.noAsk);
  const mid = midpoint(yesBid, yesAsk) ?? centsToPrice(m.last_price_dollars ?? m.last_price ?? m.lastPrice);
  if (!title || title === 'Needs manual title review' || (mid == null && yesAsk == null && yesBid == null && noAsk == null)) return null;
  return {
    platform: 'kalshi',
    id: m.ticker || m.market_ticker || m.id,
    title,
    rawTitle: m.title || title,
    subtitle: m.subtitle || '',
    category: normalizeCategory(m.category || m.event_ticker || '', title),
    yesAsk,
    yesBid,
    noAsk,
    displayedChance: mid ?? yesAsk ?? yesBid,
    volume: Number(m.volume_24h_fp || m.volume_fp || m.volume || m.volume_24h || m.open_interest || 0),
    liquidity: Number(m.liquidity_dollars || m.liquidity || m.open_interest || 0),
    endDate: m.close_time || m.expiration_time || m.expected_expiration_time || null,
    url: m.ticker ? `https://kalshi.com/markets/${encodeURIComponent(m.ticker)}` : 'https://kalshi.com/markets',
    tokens: tokenizeTitle(title),
    years: yearsIn(title),
  };
}

function normalizePolymarketMarket(m) {
  const title = cleanTitle(m.question || m.title || m.groupItemTitle || m.slug);
  const prices = parseArrayish(m.outcomePrices);
  const outcomes = parseArrayish(m.outcomes).map(String);
  const yesIndex = Math.max(0, outcomes.findIndex(o => /^yes$/i.test(o)));
  const yesMid = numberPrice(prices[yesIndex >= 0 ? yesIndex : 0]);
  const yesAsk = numberPrice(m.bestAsk ?? m.best_ask ?? m.ask);
  const yesBid = numberPrice(m.bestBid ?? m.best_bid ?? m.bid);
  const noAsk = numberPrice(m.noAsk ?? m.no_ask);
  const noBid = numberPrice(m.noBid ?? m.no_bid);
  if (!title || title === 'Needs manual title review' || (yesMid == null && yesAsk == null && yesBid == null)) return null;
  const clobTokenIds = parseArrayish(m.clobTokenIds);
  const noIndex = outcomes.findIndex(o => /^no$/i.test(o));
  return {
    platform: 'polymarket',
    id: m.conditionId || m.id || m.slug,
    title,
    rawTitle: m.question || m.title || title,
    category: normalizeCategory(m.category || m.tags || '', title),
    yesAsk,
    yesBid,
    noAsk,
    noBid,
    displayedChance: yesMid ?? yesAsk ?? yesBid,
    volume: Number(m.volume24hr || m.volume24h || m.volume || 0),
    liquidity: Number(m.liquidity || 0),
    endDate: m.endDate || m.end_date_iso || m.endDateIso || null,
    url: m.slug ? `https://polymarket.com/market/${encodeURIComponent(m.slug)}` : 'https://polymarket.com/markets',
    tokens: tokenizeTitle(title),
    years: yearsIn(title),
    _clobTokenIds: {
      yes: clobTokenIds[yesIndex >= 0 ? yesIndex : 0] || null,
      no: clobTokenIds[noIndex >= 0 ? noIndex : 1] || null,
    },
  };
}

function makeDirectCandidate(k, p, match) {
  const bankroll = 100;
  const options = [
    {
      yesVenue: 'polymarket',
      noVenue: 'kalshi',
      yesPrice: p.yesAsk,
      noPrice: k.noAsk,
      polyPrice: p.yesAsk,
      kalshiPrice: k.noAsk,
      displayGap: Math.abs((p.displayedChance ?? 0) - (k.displayedChance ?? 0)),
    },
    {
      yesVenue: 'kalshi',
      noVenue: 'polymarket',
      yesPrice: k.yesAsk,
      noPrice: p.noAsk,
      polyPrice: p.noAsk,
      kalshiPrice: k.yesAsk,
      displayGap: Math.abs((k.displayedChance ?? 0) - (p.displayedChance ?? 0)),
    },
  ];
  const executable = options
    .filter(o => Number.isFinite(o.yesPrice) && Number.isFinite(o.noPrice))
    .sort((a, b) => (a.yesPrice + a.noPrice) - (b.yesPrice + b.noPrice))[0];
  const chosen = executable || options.sort((a, b) => b.displayGap - a.displayGap)[0];
  const canCalculate = Boolean(executable);
  const sum = canCalculate ? chosen.yesPrice + chosen.noPrice : null;
  const contracts = canCalculate ? bankroll / sum : null;
  const kalshiFee = canCalculate ? kalshiTakerFee(chosen.kalshiPrice, contracts) : null;
  const polymarketFee = canCalculate ? polymarketTakerFee(chosen.polyPrice, contracts, p.category || match.category) : null;
  const estimatedFees = canCalculate ? kalshiFee + polymarketFee : null;
  const estimatedProfit = canCalculate ? bankroll / sum - bankroll - estimatedFees : null;
  const gap = Math.abs((p.displayedChance ?? 0) - (k.displayedChance ?? 0));
  const status = canCalculate && sum < 1 && estimatedProfit > 0 && match.confidence === 'high'
    ? 'confirmed'
    : !canCalculate && gap >= 0.01
      ? 'price_gap'
      : match.confidence !== 'high'
        ? 'needs_rule_check'
        : 'close_call';
  const eventTitle = cleanTitle(bestSharedTitle(k.title, p.title));

  return {
    id: `direct:${k.id}:${p.id}`,
    status,
    category: match.category || k.category || p.category || 'Other',
    eventTitle,
    sourceType: 'direct-api',
    sourceUrl: p.url,
    updatedAt: new Date().toISOString(),
    polymarket: {
      title: p.title,
      sideToBuy: chosen.yesVenue === 'polymarket' ? 'YES' : chosen.noVenue === 'polymarket' ? 'NO' : 'Review',
      displayedChance: p.displayedChance,
      executablePrice: chosen.yesVenue === 'polymarket' ? chosen.yesPrice : chosen.noVenue === 'polymarket' ? chosen.noPrice : p.yesAsk,
      yesAsk: p.yesAsk,
      yesBid: p.yesBid,
      noAsk: p.noAsk,
      feeRate: polymarketFeeRate(p.category || match.category),
      url: p.url,
    },
    kalshi: {
      title: k.title,
      sideToBuy: chosen.yesVenue === 'kalshi' ? 'YES' : chosen.noVenue === 'kalshi' ? 'NO' : 'Review',
      displayedChance: k.displayedChance,
      executablePrice: chosen.yesVenue === 'kalshi' ? chosen.yesPrice : chosen.noVenue === 'kalshi' ? chosen.noPrice : k.yesAsk,
      yesAsk: k.yesAsk,
      yesBid: k.yesBid,
      noAsk: k.noAsk,
      url: k.url,
    },
    betPlan: canCalculate ? {
      bankroll,
      yesVenue: chosen.yesVenue,
      noVenue: chosen.noVenue,
      yesStake: bankroll * chosen.yesPrice / sum,
      noStake: bankroll * chosen.noPrice / sum,
      worstCasePayout: bankroll / sum,
      estimatedFees,
      kalshiFee,
      polymarketFee,
      estimatedProfit,
      roi: (estimatedProfit / bankroll) * 100,
      askSum: sum,
      canCalculate: true,
    } : {
      bankroll,
      yesVenue: chosen.yesVenue,
      noVenue: chosen.noVenue,
      yesStake: null,
      noStake: null,
      worstCasePayout: null,
      estimatedFees: null,
      kalshiFee: null,
      polymarketFee: null,
      estimatedProfit: null,
      roi: null,
      askSum: null,
      canCalculate: false,
    },
    review: {
      matchConfidence: match.confidence,
      reason: match.reason,
      warnings: [
        match.confidence === 'high' ? null : 'Rules need review',
        canCalculate ? null : 'Executable ask missing',
        'Direct Kalshi and Polymarket market match',
      ].filter(Boolean),
      hasBidAsk: canCalculate,
      isExecutable: canCalculate && sum < 1 && estimatedProfit > 0 && match.confidence === 'high',
      score: match.score,
    },
    sort: {
      executableProfit: estimatedProfit ?? -999,
      gap,
      volume: (k.volume || 0) + (p.volume || 0),
    },
  };
}

function scoreMarketMatch(k, p) {
  const shared = intersection(k.tokens, p.tokens);
  const union = new Set([...k.tokens, ...p.tokens]);
  // Require at least 2 shared tokens — a single shared entity can score too high with boosts
  if (shared.size < 2 || !union.size) return { score: 0, confidence: 'low', reason: 'Not enough shared market words.' };
  // Block matches where years are explicitly stated and differ by more than 1 year
  // (allowing 2026 vs 2027 matches for same-cycle Fed/election markets)
  if (k.years.length && p.years.length) {
    const kYears = k.years.map(Number);
    const pYears = p.years.map(Number);
    const minGap = Math.min(...kYears.flatMap(ky => pYears.map(py => Math.abs(ky - py))));
    if (minGap > 1) return { score: 0, confidence: 'low', reason: 'Years do not match.' };
  }
  const kNums = materialNumbers(k.title);
  const pNums = materialNumbers(p.title);
  if (kNums.length && pNums.length && !kNums.some(n => pNums.includes(n))) {
    return { score: 0, confidence: 'low', reason: `Material numeric thresholds differ (${kNums.join(', ')} vs ${pNums.join(', ')}).` };
  }
  const tokenScore = shared.size / union.size;
  // No entityBoost or yearBoost — years are already tokens, named entities already improve Jaccard
  const categoryMatch = k.category === p.category ? 0.08 : 0;
  const dateBoost = closeDates(k.endDate, p.endDate) ? 0.05 : 0;
  const score = Math.min(1, tokenScore + categoryMatch + dateBoost);
  return {
    score,
    confidence: score >= 0.60 ? 'high' : score >= 0.45 ? 'medium' : 'low',
    category: k.category === p.category ? k.category : k.category || p.category,
    reason: score >= 0.68
      ? 'Titles share the same key event/entity words and appear comparable. Still check rules before trading.'
      : 'The titles overlap enough for review, but wording or rules may differ. Open both markets before betting.',
  };
}

function materialNumbers(title) {
  return [...String(title || '').matchAll(/\b\d+(?:\.\d+)?\b/g)]
    .map(m => m[0])
    .filter(raw => !/^20\d{2}$/.test(raw))
    .map(raw => {
      const n = Number(raw);
      return Number.isFinite(n) ? String(Math.round(n * 10000) / 10000) : null;
    })
    .filter(Boolean);
}

function sortCandidateCards(a, b) {
  const statusRank = { confirmed: 0, close_call: 1, price_gap: 2, needs_rule_check: 3 };
  return (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9)
    || ((b.sort?.gap || 0) - (a.sort?.gap || 0))
    || ((b.sort?.volume || 0) - (a.sort?.volume || 0));
}

function dedupeCandidateCards(rows) {
  // Group by (eventTitle + polymarket URL) — keep the best match per pair
  const best = new Map();
  for (const row of rows) {
    const key = `${row.eventTitle || ''}|${row.polymarket?.url || row.polymarket?.title || ''}`;
    const existing = best.get(key);
    if (!existing) {
      best.set(key, row);
    } else {
      // Prefer the one with executable prices, then lower sum (better arb)
      const currSum = row.betPlan?.canCalculate ? (row.betPlan.yesStake + row.betPlan.noStake) : 999;
      const bestSum = existing.betPlan?.canCalculate ? (existing.betPlan.yesStake + existing.betPlan.noStake) : 999;
      if (currSum < bestSum) best.set(key, row);
    }
  }
  return [...best.values()].sort(sortCandidateCards);
}

// Canonical aliases: tokens from either alias form are unified to the canonical key
const TOKEN_ALIASES = new Map([
  ['federal', 'fed'], ['reserve', 'fed'],
  ['ipo',     'ipo'],  // already canonical, explicit for clarity
  ['bitcoin', 'btc'],
  ['ethereum', 'eth'],
  ['strait',  'hormuz'],
]);

function tokenizeTitle(title) {
  const stop = new Set([
    'will', 'the', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'by', 'a', 'an', 'be', 'at',
    'from', 'that', 'this', 'with', 'its', 'get', 'who', 'which', 'when', 'how',
    'yes', 'no', 'win', 'wins', 'winner', 'market',
    'over', 'under', 'more', 'than', 'least', 'most', 'any',
    'first', 'last', 'next', 'new', 'before', 'after',
    'points', 'scored', 'game', 'games',
  ]);
  const raw = String(title || '');
  // Extract 2-char uppercase state codes (GA, FL, TX, NY) before lowercasing
  const stateCodes = [...raw.matchAll(/\b([A-Z]{2})-?\d+\b/g)].map(m => m[1].toLowerCase());
  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length > 2 && !stop.has(t))
    .map(t => TOKEN_ALIASES.get(t) ?? t);
  return new Set([...tokens, ...stateCodes]);
}

function intersection(a, b) {
  return new Set([...a].filter(v => b.has(v)));
}

function yearsIn(title) {
  return [...String(title || '').matchAll(/\b(20\d{2})\b/g)].map(m => m[1]);
}

function closeDates(a, b) {
  if (!a || !b) return false;
  const da = new Date(a).getTime();
  const db = new Date(b).getTime();
  return Number.isFinite(da) && Number.isFinite(db) && Math.abs(da - db) < 14 * 86_400_000;
}

function bestSharedTitle(k, p) {
  return k.length <= p.length ? k : p;
}

function midpoint(bid, ask) {
  if (Number.isFinite(bid) && Number.isFinite(ask)) return (bid + ask) / 2;
  return null;
}

function centsToPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n > 1 ? n / 100 : n;
}

function numberPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n > 1 ? n / 100 : n;
}

function parseArrayish(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return value.split(',').map(s => s.trim()).filter(Boolean);
  }
}

function statusForCandidate(row) {
  const metadata = {
    match_confidence: row.match_confidence,
    match_verdict: safeJson(row.match_verdict, {}),
  };
  if (isActionableMatch(row, metadata)) return 'confirmed';
  if (row.match_confidence === 'low') return 'low';
  if (row.arb_mode === 'mid-only') return 'gap';
  return 'review';
}

function normalizeOpportunity(row) {
  const status = normalizedStatus(row);
  const bankroll = 100;
  const hasAskPair = row.kalshi_yes_ask != null && row.kalshi_no_ask != null && row.polymarket_yes_ask != null && row.polymarket_no_ask != null;
  const yesVenue = row.buy_yes_venue;
  const noVenue = row.buy_no_venue;
  const yesPrice = hasAskPair && yesVenue ? (yesVenue === 'kalshi' ? row.kalshi_yes_ask : row.polymarket_yes_ask) : null;
  const noPrice = hasAskPair && noVenue ? (noVenue === 'kalshi' ? row.kalshi_no_ask : row.polymarket_no_ask) : null;
  const canCalculate = Number.isFinite(yesPrice) && Number.isFinite(noPrice);
  const sum = canCalculate ? yesPrice + noPrice : null;
  const kalshiSidePrice = yesVenue === 'kalshi' ? yesPrice : noPrice;
  const polymarketSidePrice = yesVenue === 'polymarket' ? yesPrice : noPrice;
  const contracts = canCalculate ? bankroll / sum : null;
  const estimatedFees = canCalculate && Number.isFinite(kalshiSidePrice)
    ? kalshiTakerFee(kalshiSidePrice, contracts) + polymarketTakerFee(polymarketSidePrice, contracts, row.category)
    : null;
  const betPlan = canCalculate ? {
    bankroll,
    yesVenue,
    noVenue,
    yesStake: bankroll * yesPrice / sum,
    noStake: bankroll * noPrice / sum,
    worstCasePayout: bankroll / sum,
    estimatedFees,
    kalshiFee: kalshiTakerFee(kalshiSidePrice, contracts),
    polymarketFee: polymarketTakerFee(polymarketSidePrice, contracts, row.category),
    estimatedProfit: bankroll / sum - bankroll - estimatedFees,
    roi: ((bankroll / sum - bankroll - estimatedFees) / bankroll) * 100,
    askSum: sum,
    canCalculate: true,
  } : {
    bankroll,
    yesVenue,
    noVenue,
    yesStake: null,
    noStake: null,
    worstCasePayout: null,
    estimatedFees: null,
    kalshiFee: null,
    polymarketFee: null,
    estimatedProfit: null,
    roi: null,
    askSum: null,
    canCalculate: false,
  };

  const eventTitle = cleanTitle(row.clean_event_title || row.event_title);
  const sports = extractSports(eventTitle);
  const warnings = [
    ...safeJson(row.warnings, []),
    hasAskPair ? null : 'Executable ask missing',
    row.match_confidence !== 'high' ? 'Rules need review' : null,
    row.arb_mode === 'mid-only' ? 'Midpoint only' : null,
    /llm:|defirate|electionbettingodds|270towin|predictmarketcap|bettorsinsider/i.test(row.source || '') ? 'Aggregator data' : null,
  ].filter(Boolean);

  return {
    id: row.id,
    status,
    category: normalizeCategory(row.category, eventTitle),
    eventTitle,
    matchup: sports.matchup,
    teams: sports.teams,
    marketType: sports.marketType || inferMarketType(eventTitle),
    sourceType: row.source?.startsWith('llm:') ? 'web search' : 'third-party aggregator',
    sourceUrl: row.source_url,
    updatedAt: row.fetched_at,
    polymarket: {
      title: cleanTitle(row.polymarket_market_title || row.event_title),
      sideToBuy: row.polymarket_contract_side || sideForVenue(row, 'polymarket'),
      displayedChance: row.polymarket_mid ?? row.polymarket_yes_ask ?? row.polymarket_yes_bid ?? null,
      executablePrice: executablePrice(row, 'polymarket'),
      yesAsk: row.polymarket_yes_ask,
      yesBid: row.polymarket_yes_bid,
      noAsk: row.polymarket_no_ask,
      feeRate: polymarketFeeRate(row.category),
      url: row.polymarket_market_url,
    },
    kalshi: {
      title: cleanTitle(row.kalshi_market_title || row.event_title),
      sideToBuy: row.kalshi_contract_side || sideForVenue(row, 'kalshi'),
      displayedChance: row.kalshi_mid ?? row.kalshi_yes_ask ?? row.kalshi_yes_bid ?? null,
      executablePrice: executablePrice(row, 'kalshi'),
      yesAsk: row.kalshi_yes_ask,
      yesBid: row.kalshi_yes_bid,
      noAsk: row.kalshi_no_ask,
      url: row.kalshi_market_url,
    },
    betPlan,
    review: {
      matchConfidence: row.match_confidence || 'low',
      reason: safeJson(row.match_reasons, [])[0] || 'Open both markets and verify the live buy prices before betting.',
      warnings,
      needsRuleCheck: row.match_confidence !== 'high',
      hasBidAsk: hasAskPair,
      isExecutable: canCalculate && sum < 1 && row.match_confidence === 'high' && (row.net_edge_cents ?? 0) > 0,
    },
    technical: row,
  };
}

function unusableCandidateReason(row) {
  const title = row.eventTitle || row.event_title || row.title;
  const polyTitle = row.polymarket?.title || row.polymarket_title;
  const kalshiTitle = row.kalshi?.title || row.kalshi_title;
  const sourceUrl = row.sourceUrl || row.source_url;
  const updatedAt = row.updatedAt || row.fetched_at;
  const hasTitle = title && !/unknown|manual title review|unavailable/i.test(title);
  const hasPlatformTitle = Boolean(
    (polyTitle && !/unavailable|manual title review/i.test(polyTitle)) ||
    (kalshiTitle && !/unavailable|manual title review/i.test(kalshiTitle))
  );
  const hasPrice = Boolean(
    row.polymarket?.displayedChance != null ||
    row.kalshi?.displayedChance != null ||
    row.polymarket?.executablePrice != null ||
    row.kalshi?.executablePrice != null ||
    row.polymarket_mid != null ||
    row.kalshi_mid != null ||
    row.polymarket_yes_ask != null ||
    row.kalshi_yes_ask != null
  );
  if (!sourceUrl) return 'missing source URL';
  if (!updatedAt) return 'missing timestamp';
  if (!hasTitle && !hasPlatformTitle) return 'missing title';
  if (!hasPrice) return 'missing prices';
  return null;
}

function normalizedStatus(row) {
  const hasAskPair = row.kalshi_yes_ask != null && row.kalshi_no_ask != null && row.polymarket_yes_ask != null && row.polymarket_no_ask != null;
  const yesVenue = row.buy_yes_venue;
  const noVenue = row.buy_no_venue;
  const yesPrice = hasAskPair && yesVenue ? (yesVenue === 'kalshi' ? row.kalshi_yes_ask : row.polymarket_yes_ask) : null;
  const noPrice = hasAskPair && noVenue ? (noVenue === 'kalshi' ? row.kalshi_no_ask : row.polymarket_no_ask) : null;
  if (!hasAskPair || !Number.isFinite(yesPrice) || !Number.isFinite(noPrice)) return 'price_gap';
  if (row.match_confidence !== 'high') return 'needs_rule_check';
  const sum = yesPrice + noPrice;
  if (sum < 1 && (row.net_edge_cents ?? 0) > 0) return 'confirmed';
  return 'close_call';
}

function cleanTitle(title) {
  let s = String(title || '').replace(/\s+/g, ' ').trim();
  s = s.replace(/\s*-\s*rules need review/ig, '');
  s = s.replace(/\brules need review\b/ig, '');
  s = s.replace(/\b(.{8,80})\s+\1\b/ig, '$1');
  s = s.replace(/\s*[-–—]\s*[-–—]\s*/g, ' - ');
  s = s.replace(/\s+/g, ' ').replace(/\s[-–—]\s$/g, '').trim();
  if (!s || /unknown event|details$/i.test(s)) return 'Needs manual title review';
  if (/fmrfed/i.test(s)) return 'Rate decision market';
  // Reject bare numeric fragments like "000 or above outcome", "5 outcome"
  if (/^\d{1,5}[\s,]/.test(s) || /^\d{4,}/.test(s)) return 'Needs manual title review';
  return s;
}

function executablePrice(row, venue) {
  const side = row[`${venue}_contract_side`];
  if (side === 'YES') return row[`${venue}_yes_ask`] ?? null;
  if (side === 'NO') return row[`${venue}_no_ask`] ?? null;
  return null;
}

function sideForVenue(row, venue) {
  if (row.buy_yes_venue === venue) return 'YES';
  if (row.buy_no_venue === venue) return 'NO';
  return 'Review';
}

function normalizeCategory(category, title) {
  if (/sports|KX(MLB|NBA|NHL|NFL|MVESPORTS|NCAAM)|nba|nfl|mlb|nhl|world cup|super bowl|champions league|march madness|knicks|celtics|chiefs|bills/i.test(`${category || ''} ${title || ''}`)) return 'Sports';
  if (/fed|rate|inflation|fomc/i.test(title)) return 'Economy';
  if (/bitcoin|crypto|ethereum/i.test(title)) return 'Crypto';
  if (/election|senate|house|president|nominee|governor/i.test(title)) return 'Politics';
  return category ? category[0].toUpperCase() + category.slice(1) : 'Other';
}

function inferMarketType(title) {
  if (/champion|winner|to win/i.test(title)) return 'winner';
  if (/moneyline/i.test(title)) return 'moneyline';
  if (/rate|fed/i.test(title)) return 'rate outcome';
  return 'market';
}

function extractSports(title) {
  const teams = title.match(/\b([A-Z][A-Za-z .]+?)\s+(?:vs|v\.|versus)\s+([A-Z][A-Za-z .]+?)(?:\s[-–—]|$)/);
  if (teams) return { teams: [teams[1].trim(), teams[2].trim()], matchup: `${teams[1].trim()} vs ${teams[2].trim()}`, marketType: inferMarketType(title) };
  return { teams: [], matchup: null, marketType: null };
}

function safeJson(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}

app.post('/api/candidates/refresh', async (req, res) => {
  const timeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Refresh timed out after 45s')), 45000)
  );

  try {
    await Promise.race([refreshCandidates(), timeout]);
    res.json({
      ok: true,
      count: candidateCache.rows.length,
      updatedAt: candidateCache.updatedAt,
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err.message,
      count: candidateCache.rows.length,
      updatedAt: candidateCache.updatedAt,
    });
  }
});

app.get('/api/candidates/health', (_req, res) => {
  try { res.json({ sources: getSourceHealth(), coverage: getCoverage() }); } catch { res.json({ sources: [], coverage: [] }); }
});

app.get('/api/candidates/sources', (_req, res) => {
  try { res.json(getSourceHealth()); } catch { res.json([]); }
});

app.get('/api/aggregator/coverage', (_req, res) => {
  try { res.json(getCoverage()); } catch { res.json([]); }
});

app.get('/api/sources', (req, res) => {
  res.json(listSources(db, { status: req.query.status || null }));
});

app.post('/api/sources/:id/confirm', (req, res) => {
  const category = req.body.category || 'other';
  const parser_id = req.body.parser_id || 'llm-generic';
  res.json(confirmSource(db, parseInt(req.params.id), { category, parser_id }));
});

app.post('/api/sources/:id/reject', (req, res) => {
  const source = getSource(db, parseInt(req.params.id));
  if (!source) return res.status(404).json({ error: 'Source not found' });
  addRuntimeBlacklist(source.origin);
  res.json(rejectSource(db, source.id, req.body.notes || 'Rejected from Sources admin'));
});

let lastPreviewAt = 0;
app.post('/api/sources/:id/preview', async (req, res) => {
  if (Date.now() - lastPreviewAt < 60_000) return res.status(429).json({ error: 'Preview is limited to once per minute' });
  const source = getSource(db, parseInt(req.params.id));
  if (!source) return res.status(404).json({ error: 'Source not found' });
  lastPreviewAt = Date.now();
  try {
    const upstream = await fetch(source.url, {
      headers: { 'User-Agent': `arbitrage-scanner-personal-use/1.0 (research; contact:${process.env.EMAIL_FROM_ENV || 'local-user@example.com'})`, Accept: 'text/html' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!upstream.ok) return res.status(upstream.status).json({ error: `HTTP ${upstream.status}` });
    const html = await upstream.text();
    const extracted = await extractWithLLM(db, html, source.url, { dryRun: true });
    res.json({ rows: extracted.rows, rejected: extracted.rejected, raw_text_excerpt: extracted.rawText, estimated_usd: extracted.estimatedUsd });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sources/:id/toggle', (req, res) => {
  const source = toggleSource(db, parseInt(req.params.id));
  if (!source) return res.status(404).json({ error: 'Source not found' });
  res.json(source);
});

app.delete('/api/sources/:id', (req, res) => {
  if (!deleteSource(db, parseInt(req.params.id))) return res.status(404).json({ error: 'Source not found' });
  res.status(204).end();
});

app.get('/api/sources/discovery-status', (_req, res) => {
  res.json({ ...discoveryStatus(db), brave_quota: searchQuota(db), pending: listSources(db, { status: 'pending' }).length });
});

app.post('/api/sources/discovery-now', async (_req, res) => {
  try {
    res.json(await runDiscoveryNow(db));
  } catch (err) {
    res.status(429).json({ error: err.message });
  }
});

// ── Aggregator scheduler (optional — does not block startup) ──────────────
if (process.env.AGGREGATOR_FEED_DISABLED !== 'true') {
  setTimeout(() => runAggregatorPass(db).catch(err => console.warn('[aggregator] pass failed:', err.message)), 5_000);
  setInterval(() => runAggregatorPass(db).catch(err => console.warn('[aggregator] pass failed:', err.message)), 5 * 60 * 1_000);
} else {
  console.log('[aggregator] disabled via AGGREGATOR_FEED_DISABLED');
}

try {
  scheduleDiscovery(db);
} catch (err) {
  console.warn('[discovery] schedule failed:', err.message);
}

// ── Start ─────────────────────────────────────────────────────────────────
if (API_KEY) {
  wsClient.connect();
} else {
  console.warn('[boot] WebSocket disabled because ODDPOOL_API_KEY is missing.');
}

httpServer.listen(PORT, () => {
  console.log(`Arbitrage scanner running at http://localhost:${PORT}`);
  refreshCandidates().catch(err => console.warn('[boot] initial refresh failed:', err.message));
});
