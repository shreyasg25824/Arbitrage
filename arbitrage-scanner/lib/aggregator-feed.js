import { createHash } from 'crypto';
import pLimit from 'p-limit';
import * as ebo from './parsers/electionbettingodds.js';
import * as defirateSports from './parsers/defirate-sports.js';
import * as defiratePolitics from './parsers/defirate-politics.js';
import * as defirateCrypto from './parsers/defirate-crypto.js';
import * as defirateVolume from './parsers/defirate-volume.js';
import * as twSenate from './parsers/270towin-kalshi-senate.js';
import * as twHouse from './parsers/270towin-kalshi-house.js';
import * as predictMarketCap from './parsers/predictmarketcap-home.js';
import * as bettorsInsider from './parsers/bettorsinsider-predictions.js';
import * as eboSenate from './parsers/electionbettingodds-senate.js';
import * as eboHouse from './parsers/electionbettingodds-house.js';
import * as eboGov from './parsers/electionbettingodds-governors.js';
import * as eboDem from './parsers/electionbettingodds-dem-primary.js';
import * as eboGop from './parsers/electionbettingodds-gop-primary.js';
import * as eboPresParty from './parsers/electionbettingodds-pres-party.js';
import * as dfrNba from './parsers/defirate-nba-championship.js';
import * as dfrSuperBowl from './parsers/defirate-super-bowl.js';
import * as dfrWorldCup from './parsers/defirate-world-cup.js';
import * as dfrFed from './parsers/defirate-fed-rate-decisions.js';
import { scoreBidAsk, scoreMidOnly } from './arb-scorer.js';
import { insertCandidates, listSources, pruneOldCandidates, updateSourceFetch } from './db.js';
import { cleanPageText, extractWithLLM } from './llm/index.js';
import { buildContractMetadata } from './market-matcher.js';

const ORIGINAL_SOURCES = [ebo, defirateSports, defiratePolitics, defirateCrypto];
const EXPANDED_SOURCES = [
  defirateVolume, twSenate, twHouse, predictMarketCap, bettorsInsider,
  eboSenate, eboHouse, eboGov, eboDem, eboGop, eboPresParty,
  dfrNba, dfrSuperBowl, dfrWorldCup, dfrFed,
];

const HARDCODED_MODULES = [
  ...ORIGINAL_SOURCES,
  ...(process.env.AGGREGATOR_EXPANDED_SEEDS === 'false' ? [] : EXPANDED_SOURCES),
];

export const HARDCODED_SOURCES = HARDCODED_MODULES.map(mod => ({
  name: mod.SOURCE,
  url: mod.SOURCE_URL,
  parse: mod.parse,
  kind: 'hardcoded',
}));

const HARDCODED_PARSERS = Object.fromEntries(HARDCODED_SOURCES.map(s => [s.name, s.parse]));
const USER_AGENT = `arbitrage-scanner-personal-use/1.0 (research; contact:${process.env.EMAIL_FROM_ENV || 'local-user@example.com'})`;
const globalLimit = pLimit(4);
const originChains = new Map();
const lastOriginFetch = new Map();
const robotsCache = new Map();
const htmlHashCache = new Map();
const sourceHealth = {};
const coverage = new Map();

for (const s of HARDCODED_SOURCES) initSourceState(s.name, s.url);

export function getSourceHealth() {
  return [...coverage.values()].map(row => ({
    name: row.source,
    url: row.url,
    lastSuccessAt: row.last_status === 'ok' || row.last_status === 'unchanged' ? row.last_fetched : null,
    lastError: row.last_error,
    zeroRowCount: row.zeroRowCount || 0,
  }));
}

export function getCoverage() {
  return [...coverage.values()].map(row => ({
    source: row.source,
    last_fetched: row.last_fetched,
    last_status: row.last_status,
    row_count: row.row_count || 0,
    candidate_count: row.candidate_count || 0,
    parse_errors_24h: row.parse_errors_24h || 0,
    disabled: !!row.disabled,
    last_error: row.last_error || null,
  }));
}

export function buildActiveSources(db) {
  const hardcoded = HARDCODED_SOURCES;
  const confirmed = listSources(db, { status: 'confirmed' })
    .filter(row => !row.disabled)
    .map(toSourceEntry)
    .filter(Boolean);
  console.log(`[aggregator] pass: ${hardcoded.length} hardcoded + ${confirmed.length} confirmed discovered = ${hardcoded.length + confirmed.length} active sources`);
  return [...hardcoded, ...confirmed];
}

function toSourceEntry(row) {
  if (row.parser_id?.startsWith('manual:')) {
    const name = row.parser_id.slice('manual:'.length);
    const parse = HARDCODED_PARSERS[name];
    if (!parse) return null;
    return { name, url: row.url, parse, kind: 'manual-confirmed', dbId: row.id };
  }
  return { name: `llm:${new URL(row.url).host}`, url: row.url, parse: makeLlmParser(row.url), kind: 'llm', dbId: row.id };
}

export function makeLlmParser(sourceUrl) {
  return async function parseWithLlm(html, db) {
    const result = await extractWithLLM(db, html, sourceUrl);
    console.log(`[llm:${new URL(sourceUrl).host}] extracted ${result.rows.length + result.rejected.length} rows, accepted ${result.rows.length}, rejected ${result.rejected.length} (validation)`);
    return result.rows;
  };
}

export async function runAggregatorPass(db) {
  if (process.env.AGGREGATOR_FEED_DISABLED === 'true') return [];

  const startedAt = Date.now();
  const sources = buildActiveSources(db);
  console.log(`[aggregator] pass starting at ${new Date(startedAt).toISOString()}`);
  const allCandidates = [];

  await Promise.all(sources.map(src => globalLimit(() => fetchAndParseSource(db, src, allCandidates))));

  if (allCandidates.length > 0) insertCandidates(db, allCandidates);
  pruneOldCandidates(db, 24);
  console.log(`[aggregator] pass complete in ${Date.now() - startedAt}ms; ${allCandidates.length} candidates`);
  return allCandidates;
}

async function fetchAndParseSource(db, src, allCandidates) {
  initSourceState(src.name, src.url);
  const origin = new URL(src.url).origin;
  return withOriginLock(origin, async () => {
    const state = coverage.get(src.name);
    try {
      if (!(await robotsAllows(src))) {
        state.disabled = true;
        state.last_status = 'disabled';
        state.last_error = 'Disallowed by robots.txt';
        console.warn(`[aggregator:${src.name}] disabled by robots.txt`);
        return;
      }
      await enforceOriginDelay(origin);
      const res = await fetch(src.url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' }, signal: AbortSignal.timeout(20_000) });
      state.last_fetched = new Date().toISOString();
      if (res.status === 403 || res.status === 404) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      const hash = createHash('sha256').update(html).digest('hex');
      if (htmlHashCache.get(src.url) === hash) {
        state.last_status = 'unchanged';
        console.log(`[aggregator:${src.name}] cache hit; HTML unchanged`);
        return;
      }
      htmlHashCache.set(src.url, hash);
      if (src.kind === 'llm' && recentlyFetchedDiscovered(db, src.dbId)) {
        state.last_status = 'skipped';
        return;
      }
      const rawRows = await src.parse(html, db);
      const candidates = normalizeAndScoreRows(rawRows, src);
      state.last_status = 'ok';
      state.last_error = null;
      state.row_count = rawRows.length;
      state.candidate_count = candidates.length;
      state.zeroRowCount = rawRows.length === 0 ? (state.zeroRowCount || 0) + 1 : 0;
      sourceHealth[src.name] = state;
      if (src.dbId) updateSourceFetch(db, src.dbId, { last_row_count: rawRows.length, last_error: null });
      allCandidates.push(...candidates);
    } catch (err) {
      state.last_status = 'error';
      state.last_error = err.message;
      state.parse_errors_24h = (state.parse_errors_24h || 0) + 1;
      if (src.dbId) updateSourceFetch(db, src.dbId, { last_row_count: 0, last_error: err.message });
      console.error(`[aggregator:${src.name}] error: ${err.message}`);
    }
  });
}

function normalizeAndScoreRows(rawRows, src) {
  const fetched_at = new Date().toISOString();
  const rows = [];
  for (const row of rawRows) {
    const K = {
      yes_bid: row.kalshi_yes_bid ?? null,
      yes_ask: row.kalshi_yes_ask ?? null,
      no_ask: row.kalshi_no_ask ?? (row.kalshi_yes_bid == null ? null : 1 - row.kalshi_yes_bid),
      mid: row.kalshi_mid ?? null,
    };
    const P = {
      yes_bid: row.polymarket_yes_bid ?? null,
      yes_ask: row.polymarket_yes_ask ?? null,
      no_ask: row.polymarket_no_ask ?? (row.polymarket_yes_bid == null ? null : 1 - row.polymarket_yes_bid),
      mid: row.polymarket_mid ?? null,
    };
    let score = null;
    if (K.yes_ask != null && K.no_ask != null && P.yes_ask != null && P.no_ask != null) {
      score = scoreBidAsk({ K, P, category: row.category || 'other' });
    } else if (K.mid != null && P.mid != null) {
      score = scoreMidOnly({ K, P, threshold: 0.01 });
    }
    if (!score) continue;
    if (src.kind === 'llm') score.confidence = 'low';
    const base = {
      source: row.source || src.name,
      source_url: row.source_url || src.url,
      category: row.category || 'other',
      event_title: row.event_title,
      outcome_label: row.outcome_label || 'YES',
      kalshi_yes_ask: K.yes_ask,
      kalshi_yes_bid: K.yes_bid,
      kalshi_no_ask: K.no_ask,
      kalshi_mid: K.mid,
      polymarket_yes_ask: P.yes_ask,
      polymarket_yes_bid: P.yes_bid,
      polymarket_no_ask: P.no_ask,
      polymarket_mid: P.mid,
      arb_mode: score.arb_mode,
      buy_yes_venue: score.buy_yes_venue,
      buy_no_venue: score.buy_no_venue,
      gross_edge_cents: score.gross_edge_cents,
      kalshi_fee_cents: score.kalshi_fee_cents,
      polymarket_fee_cents: score.polymarket_fee_cents ?? null,
      fee_cents: score.fee_cents ?? score.kalshi_fee_cents ?? null,
      net_edge_cents: score.net_edge_cents,
      confidence: score.confidence,
      fetched_at,
    };
    const metadata = buildContractMetadata(base);
    if (!metadata.clean_event_title) continue;
    rows.push({
      ...base,
      event_title: metadata.clean_event_title,
      clean_event_title: metadata.clean_event_title,
      kalshi_market_title: metadata.kalshi_market_title,
      polymarket_market_title: metadata.polymarket_market_title,
      kalshi_contract_side: metadata.kalshi_contract_side,
      polymarket_contract_side: metadata.polymarket_contract_side,
      kalshi_resolution_summary: metadata.kalshi_resolution_summary,
      polymarket_resolution_summary: metadata.polymarket_resolution_summary,
      kalshi_market_url: metadata.kalshi_market_url,
      polymarket_market_url: metadata.polymarket_market_url,
      match_confidence: metadata.match_confidence,
      match_status: metadata.match_status,
      match_reasons: JSON.stringify(metadata.match_reasons),
      match_verdict: JSON.stringify(metadata.match_verdict),
      buy_yes_meaning: metadata.buy_yes_meaning,
      buy_no_meaning: metadata.buy_no_meaning,
      warnings: JSON.stringify(metadata.warnings),
    });
  }
  return rows;
}

function initSourceState(name, url) {
  if (!coverage.has(name)) {
    coverage.set(name, { source: name, url, last_fetched: null, last_status: 'idle', row_count: 0, candidate_count: 0, parse_errors_24h: 0, disabled: false, last_error: null });
  }
}

async function robotsAllows(src) {
  const u = new URL(src.url);
  if (!robotsCache.has(u.origin)) {
    try {
      const res = await fetch(`${u.origin}/robots.txt`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) });
      robotsCache.set(u.origin, res.ok ? await res.text() : '');
    } catch {
      robotsCache.set(u.origin, '');
    }
  }
  const robots = robotsCache.get(u.origin);
  return !isPathDisallowed(robots, u.pathname);
}

function isPathDisallowed(robots, path) {
  let applies = false;
  for (const rawLine of String(robots || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, '').trim();
    if (!line) continue;
    const ua = line.match(/^user-agent:\s*(.+)$/i);
    if (ua) { applies = ua[1].trim() === '*'; continue; }
    const disallow = line.match(/^disallow:\s*(.*)$/i);
    if (applies && disallow) {
      const rule = disallow[1].trim();
      if (rule && path.startsWith(rule)) return true;
    }
  }
  return false;
}

async function withOriginLock(origin, fn) {
  const previous = originChains.get(origin) || Promise.resolve();
  const next = previous.catch(() => {}).then(fn);
  originChains.set(origin, next.finally(() => {
    if (originChains.get(origin) === next) originChains.delete(origin);
  }));
  return next;
}

async function enforceOriginDelay(origin) {
  const last = lastOriginFetch.get(origin) || 0;
  const wait = Math.max(0, 30_000 - (Date.now() - last));
  if (wait) await new Promise(resolve => setTimeout(resolve, wait));
  lastOriginFetch.set(origin, Date.now());
}

function recentlyFetchedDiscovered(db, id) {
  if (!id) return false;
  const row = listSources(db).find(s => s.id === id);
  if (!row?.last_fetched_at) return false;
  return Date.now() - new Date(row.last_fetched_at).getTime() < 12 * 3600_000;
}

export function bootPhaseStatus() {
  return {
    phase1Sources: HARDCODED_SOURCES.length,
    searchBackend: process.env.SEARCH_BACKEND || 'none',
    llmBackend: process.env.LLM_BACKEND || 'none',
  };
}
