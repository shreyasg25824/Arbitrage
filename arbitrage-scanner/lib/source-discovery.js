import * as cheerio from 'cheerio';
import { getSearchBackend } from './search/index.js';
import { insertPendingSource, searchQuota, sourceExists } from './db.js';

export const QUERY_TEMPLATES = [
  'Kalshi Polymarket arbitrage sports',
  'Kalshi vs Polymarket odds NBA',
  'Kalshi vs Polymarket odds NFL',
  'Kalshi vs Polymarket odds MLB',
  'Kalshi vs Polymarket odds NHL',
  'Kalshi Polymarket prediction market arbitrage',
  'Kalshi Polymarket price gap',
  'Kalshi Polymarket same market odds',
  'Polymarket Kalshi sports lines',
  'Kalshi Polymarket basketball odds',
  'Kalshi Polymarket football odds',
  'Kalshi Polymarket election odds',
  'Kalshi Polymarket Fed odds',
  'Kalshi Polymarket crypto odds',
  'Kalshi Polymarket NBA odds',
  'Kalshi Polymarket Champions League odds',
  'Kalshi Polymarket World Cup odds',
  'Kalshi Polymarket Super Bowl odds',
  'Kalshi Polymarket March Madness odds',
];

const TOPICS = ['fed rate','NBA finals','world cup','presidential election','bitcoin price','super bowl','inflation report','senate control','house control','crypto','sports'];
const CATEGORIES = ['politics','sports','crypto','other'];
const SPORTS = ['NBA','NFL','world cup','super bowl'];
const DEFAULT_BLACKLIST = new Set(['reddit.com','twitter.com','x.com','youtube.com','facebook.com','linkedin.com','instagram.com','tiktok.com','pinterest.com','wikipedia.org','github.com','medium.com']);
const runtimeBlacklist = new Set();
let lastDiscoveryRun = null;
let nextDiscoveryRun = null;
let discoveryInFlight = false;
let discoveryNowLast = 0;

export function addRuntimeBlacklist(originOrHost) {
  runtimeBlacklist.add(hostOnly(originOrHost));
}

export function discoveryStatus(db) {
  return {
    last_run_at: lastDiscoveryRun,
    next_run_at: nextDiscoveryRun,
    quota: searchQuota(db),
    backend: process.env.SEARCH_BACKEND || 'none',
  };
}

export async function runDiscovery(db) {
  if ((process.env.DISCOVERY_ENABLED || 'false').toLowerCase() !== 'true') {
    console.warn('[discovery] disabled (set DISCOVERY_ENABLED=true and SEARCH_BACKEND/API key to enable)');
    return { newCount: 0, disabled: true };
  }
  const backend = getSearchBackend(db);
  if (!backend.enabled) {
    console.log('[discovery] disabled (set SEARCH_BACKEND env var to enable)');
    return { newCount: 0 };
  }
  if (discoveryInFlight) return { newCount: 0, skipped: 'in-flight' };
  discoveryInFlight = true;
  lastDiscoveryRun = new Date().toISOString();
  console.log('[discovery] starting');
  let newCount = 0;
  try {
    for (const query of discoveryQueries()) {
      const results = await backend.search(query, { count: 20 });
      let queryNew = 0;
      for (const result of dedupeResults(results)) {
        if (await shouldQueue(db, result)) {
          queryNew += insertPendingSource(db, result);
        }
      }
      newCount += queryNew;
      console.log(`[discovery] q="${query}" returned ${results.length} results, ${queryNew} new`);
    }
    console.log(`[discovery] complete: ${newCount} new pending sources`);
    return { newCount };
  } finally {
    discoveryInFlight = false;
  }
}

export async function runDiscoveryNow(db) {
  if (Date.now() - discoveryNowLast < 3600_000) throw new Error('Discovery-now is limited to once per hour');
  discoveryNowLast = Date.now();
  return runDiscovery(db);
}

export function scheduleDiscovery(db) {
  const intervalMs = (parseInt(process.env.DISCOVERY_INTERVAL_HOURS, 10) || 12) * 3600 * 1000;
  if ((process.env.SEARCH_BACKEND || 'none').toLowerCase() === 'none') {
    console.log('[discovery] disabled (set SEARCH_BACKEND env var to enable)');
    return;
  }
  nextDiscoveryRun = new Date(Date.now() + 30_000).toISOString();
  setTimeout(() => {
    runDiscovery(db).catch(console.error);
    nextDiscoveryRun = new Date(Date.now() + intervalMs).toISOString();
  }, 30_000);
  setInterval(() => {
    runDiscovery(db).catch(console.error);
    nextDiscoveryRun = new Date(Date.now() + intervalMs).toISOString();
  }, intervalMs);
}

function discoveryQueries() {
  return QUERY_TEMPLATES.slice(0, 12).map((t, i) => t
    .replace('{topic}', TOPICS[i % TOPICS.length])
    .replace('{category}', CATEGORIES[i % CATEGORIES.length])
    .replace('{sport}', SPORTS[i % SPORTS.length]));
}

function dedupeResults(results) {
  const seen = new Set();
  return results.filter(r => {
    try {
      const u = new URL(r.url);
      const key = `${u.host}${u.pathname}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    } catch { return false; }
  });
}

async function shouldQueue(db, result) {
  let url;
  try { url = new URL(result.url); } catch { return false; }
  if (!/^https?:$/.test(url.protocol)) return false;
  if (sourceExists(db, url.href)) return false;
  if (isBlacklisted(url.host)) return false;
  let res;
  try {
    res = await fetch(url, { method: 'HEAD', headers: userAgentHeaders(), signal: AbortSignal.timeout(8000) });
    const type = res.headers.get('content-type') || '';
    if (type && !/text\/html|application\/xhtml\+xml/i.test(type)) return false;
  } catch {}
  try {
    res = await fetch(url, { headers: userAgentHeaders(), signal: AbortSignal.timeout(12000) });
    if (res.status === 401 || res.status === 403 || res.status === 404) return false;
    const html = await res.text();
    const $ = cheerio.load(html);
    const title = $('title').text();
    if (/sign in|login|subscribe to read/i.test(title)) return false;
    if (/noindex/i.test($('meta[name="robots"]').attr('content') || '')) return false;
    const body = $('body').text();
    if (!/kalshi/i.test(body) || !/polymarket/i.test(body)) return false;
    result.url = url.href;
    result.title = result.title || title;
    return true;
  } catch {
    return false;
  }
}

function isBlacklisted(host) {
  const extra = (process.env.DISCOVERY_BLACKLIST || '').split(',').map(s => s.trim()).filter(Boolean);
  const blacklist = new Set([...DEFAULT_BLACKLIST, ...extra, ...runtimeBlacklist].map(hostOnly));
  const h = hostOnly(host);
  return [...blacklist].some(b => h === b || h.endsWith(`.${b}`));
}

function hostOnly(value) {
  return String(value || '').replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '').toLowerCase();
}

function userAgentHeaders() {
  const email = process.env.EMAIL_FROM_ENV || 'local-user@example.com';
  return { 'User-Agent': `arbitrage-scanner-personal-use/1.0 (research; contact:${email})`, Accept: 'text/html' };
}
