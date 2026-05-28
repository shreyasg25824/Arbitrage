import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';

const VALID_STATUSES = new Set(['pending', 'won', 'lost', 'cancelled']);
const PATCH_ALLOWED  = new Set(['status', 'actual_profit', 'notes', 'resolved_at']);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS aggregator_candidates (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  source             TEXT    NOT NULL,
  source_url         TEXT    NOT NULL,
  category           TEXT    NOT NULL,
  event_title        TEXT    NOT NULL,
  outcome_label      TEXT    NOT NULL,
  kalshi_yes_ask     REAL,
  kalshi_yes_bid     REAL,
  kalshi_no_ask      REAL,
  kalshi_mid         REAL,
  polymarket_yes_ask REAL,
  polymarket_yes_bid REAL,
  polymarket_no_ask  REAL,
  polymarket_mid     REAL,
  arb_mode           TEXT    NOT NULL,
  buy_yes_venue      TEXT,
  buy_no_venue       TEXT,
  gross_edge_cents   REAL,
  kalshi_fee_cents   REAL,
  polymarket_fee_cents REAL,
  fee_cents          REAL,
  net_edge_cents     REAL,
  confidence         TEXT    NOT NULL,
  clean_event_title  TEXT,
  kalshi_market_title TEXT,
  polymarket_market_title TEXT,
  kalshi_contract_side TEXT,
  polymarket_contract_side TEXT,
  kalshi_resolution_summary TEXT,
  polymarket_resolution_summary TEXT,
  kalshi_market_url TEXT,
  polymarket_market_url TEXT,
  match_confidence TEXT,
  match_status TEXT,
  match_reasons TEXT,
  match_verdict TEXT,
  buy_yes_meaning TEXT,
  buy_no_meaning TEXT,
  warnings TEXT,
  fetched_at         TEXT    NOT NULL,
  UNIQUE (source, event_title, outcome_label, fetched_at)
);
CREATE INDEX IF NOT EXISTS idx_cand_net_edge   ON aggregator_candidates(net_edge_cents DESC);
CREATE INDEX IF NOT EXISTS idx_cand_fetched_at ON aggregator_candidates(fetched_at DESC);

CREATE TABLE IF NOT EXISTS orders (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  logged_at           TEXT    NOT NULL,
  event_id            INTEGER,
  event_title         TEXT    NOT NULL,
  outcome_label       TEXT,
  outcome_key         TEXT,
  kalshi_event_ticker    TEXT,
  polymarket_event_slug  TEXT,
  resolution_time     TEXT,
  buy_yes_venue       TEXT    NOT NULL,
  buy_no_venue        TEXT    NOT NULL,
  yes_ask             REAL    NOT NULL,
  no_ask              REAL    NOT NULL,
  sum_asks            REAL    NOT NULL,
  bankroll            REAL    NOT NULL,
  stake_yes           REAL    NOT NULL,
  stake_no            REAL    NOT NULL,
  expected_payout     REAL    NOT NULL,
  expected_profit     REAL    NOT NULL,
  expected_roi_pct    REAL    NOT NULL,
  status              TEXT    NOT NULL DEFAULT 'pending',
  resolved_at         TEXT,
  actual_profit       REAL,
  notes               TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_logged_at ON orders(logged_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status    ON orders(status);

CREATE TABLE IF NOT EXISTS search_quota (
  month TEXT PRIMARY KEY,
  queries INTEGER NOT NULL DEFAULT 0,
  last_query_at TEXT
);

CREATE TABLE IF NOT EXISTS llm_usage (
  day TEXT PRIMARY KEY,
  calls INTEGER NOT NULL DEFAULT 0,
  estimated_usd REAL NOT NULL DEFAULT 0,
  last_call_at TEXT
);

CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL,
  title TEXT,
  snippet TEXT,
  discovered_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_at TEXT,
  parser_id TEXT,
  category TEXT,
  notes TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,
  last_fetched_at TEXT,
  last_row_count INTEGER,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_sources_status ON sources(status);
`;

export function initDb(path = 'data/orders.db') {
  mkdirSync('data', { recursive: true });
  const db = new Database(path);
  db.exec(SCHEMA);
  migrateDb(db);
  return db;
}

function migrateDb(db) {
  const sourceCols = db.prepare("PRAGMA table_info(sources)").all().map(c => c.name);
  if (sourceCols.length && !sourceCols.includes('disabled')) {
    db.exec("ALTER TABLE sources ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0");
  }
  const candCols = db.prepare("PRAGMA table_info(aggregator_candidates)").all().map(c => c.name);
  const additions = [
    ['clean_event_title', 'TEXT'],
    ['kalshi_no_ask', 'REAL'],
    ['polymarket_no_ask', 'REAL'],
    ['polymarket_fee_cents', 'REAL'],
    ['fee_cents', 'REAL'],
    ['kalshi_market_title', 'TEXT'],
    ['polymarket_market_title', 'TEXT'],
    ['kalshi_contract_side', 'TEXT'],
    ['polymarket_contract_side', 'TEXT'],
    ['kalshi_resolution_summary', 'TEXT'],
    ['polymarket_resolution_summary', 'TEXT'],
    ['kalshi_market_url', 'TEXT'],
    ['polymarket_market_url', 'TEXT'],
    ['match_confidence', 'TEXT'],
    ['match_status', 'TEXT'],
    ['match_reasons', 'TEXT'],
    ['match_verdict', 'TEXT'],
    ['buy_yes_meaning', 'TEXT'],
    ['buy_no_meaning', 'TEXT'],
    ['warnings', 'TEXT'],
  ];
  for (const [name, type] of additions) {
    if (!candCols.includes(name)) db.exec(`ALTER TABLE aggregator_candidates ADD COLUMN ${name} ${type}`);
  }
}

export function insertOrder(db, data) {
  const info = db.prepare(`
    INSERT INTO orders (
      logged_at, event_id, event_title, outcome_label, outcome_key,
      kalshi_event_ticker, polymarket_event_slug, resolution_time,
      buy_yes_venue, buy_no_venue, yes_ask, no_ask, sum_asks,
      bankroll, stake_yes, stake_no, expected_payout, expected_profit, expected_roi_pct,
      status, notes
    ) VALUES (
      @logged_at, @event_id, @event_title, @outcome_label, @outcome_key,
      @kalshi_event_ticker, @polymarket_event_slug, @resolution_time,
      @buy_yes_venue, @buy_no_venue, @yes_ask, @no_ask, @sum_asks,
      @bankroll, @stake_yes, @stake_no, @expected_payout, @expected_profit, @expected_roi_pct,
      'pending', @notes
    )
  `).run({
    logged_at:             new Date().toISOString(),
    event_id:              data.event_id              ?? null,
    event_title:           data.event_title,
    outcome_label:         data.outcome_label          ?? null,
    outcome_key:           data.outcome_key            ?? null,
    kalshi_event_ticker:   data.kalshi_event_ticker    ?? null,
    polymarket_event_slug: data.polymarket_event_slug  ?? null,
    resolution_time:       data.resolution_time        ?? null,
    buy_yes_venue:         data.buy_yes_venue,
    buy_no_venue:          data.buy_no_venue,
    yes_ask:               data.yes_ask,
    no_ask:                data.no_ask,
    sum_asks:              data.sum_asks,
    bankroll:              data.bankroll,
    stake_yes:             data.stake_yes,
    stake_no:              data.stake_no,
    expected_payout:       data.expected_payout,
    expected_profit:       data.expected_profit,
    expected_roi_pct:      data.expected_roi_pct,
    notes:                 data.notes                 ?? null,
  });
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(info.lastInsertRowid);
}

export function listOrders(db, { status, limit = 500 } = {}) {
  if (status && VALID_STATUSES.has(status)) {
    return db.prepare(
      'SELECT * FROM orders WHERE status = ? ORDER BY logged_at DESC LIMIT ?'
    ).all(status, limit);
  }
  return db.prepare('SELECT * FROM orders ORDER BY logged_at DESC LIMIT ?').all(limit);
}

export function getOrder(db, id) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id) ?? null;
}

export function updateOrder(db, id, patch) {
  const allowed = Object.fromEntries(
    Object.entries(patch).filter(([k]) => PATCH_ALLOWED.has(k))
  );
  if (!Object.keys(allowed).length) return getOrder(db, id);
  if (allowed.status && !VALID_STATUSES.has(allowed.status)) {
    throw new Error(`Invalid status: ${allowed.status}`);
  }
  const sets = Object.keys(allowed).map(k => `${k} = @${k}`).join(', ');
  db.prepare(`UPDATE orders SET ${sets} WHERE id = @id`).run({ ...allowed, id });
  return getOrder(db, id);
}

export function deleteOrder(db, id) {
  return db.prepare('DELETE FROM orders WHERE id = ?').run(id).changes > 0;
}

// ── Aggregator candidates ────────────────────────────────────────────────────

export function insertCandidates(db, rows) {
  const optional = [
    'kalshi_no_ask', 'polymarket_no_ask', 'polymarket_fee_cents', 'fee_cents',
    'clean_event_title', 'kalshi_market_title', 'polymarket_market_title',
    'kalshi_contract_side', 'polymarket_contract_side',
    'kalshi_resolution_summary', 'polymarket_resolution_summary',
    'kalshi_market_url', 'polymarket_market_url',
    'match_confidence', 'match_status', 'match_reasons', 'match_verdict',
    'buy_yes_meaning', 'buy_no_meaning', 'warnings',
  ];
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO aggregator_candidates (
      source, source_url, category, event_title, outcome_label,
      kalshi_yes_ask, kalshi_yes_bid, kalshi_no_ask, kalshi_mid,
      polymarket_yes_ask, polymarket_yes_bid, polymarket_no_ask, polymarket_mid,
      arb_mode, buy_yes_venue, buy_no_venue,
      gross_edge_cents, kalshi_fee_cents, polymarket_fee_cents, fee_cents, net_edge_cents,
      confidence,
      clean_event_title, kalshi_market_title, polymarket_market_title,
      kalshi_contract_side, polymarket_contract_side,
      kalshi_resolution_summary, polymarket_resolution_summary,
      kalshi_market_url, polymarket_market_url,
      match_confidence, match_status, match_reasons, match_verdict,
      buy_yes_meaning, buy_no_meaning, warnings,
      fetched_at
    ) VALUES (
      @source, @source_url, @category, @event_title, @outcome_label,
      @kalshi_yes_ask, @kalshi_yes_bid, @kalshi_no_ask, @kalshi_mid,
      @polymarket_yes_ask, @polymarket_yes_bid, @polymarket_no_ask, @polymarket_mid,
      @arb_mode, @buy_yes_venue, @buy_no_venue,
      @gross_edge_cents, @kalshi_fee_cents, @polymarket_fee_cents, @fee_cents, @net_edge_cents,
      @confidence,
      @clean_event_title, @kalshi_market_title, @polymarket_market_title,
      @kalshi_contract_side, @polymarket_contract_side,
      @kalshi_resolution_summary, @polymarket_resolution_summary,
      @kalshi_market_url, @polymarket_market_url,
      @match_confidence, @match_status, @match_reasons, @match_verdict,
      @buy_yes_meaning, @buy_no_meaning, @warnings,
      @fetched_at
    )
  `);
  const insertMany = db.transaction(items => {
    for (const item of items) {
      for (const key of optional) if (!(key in item)) item[key] = null;
      stmt.run(item);
    }
  });
  insertMany(rows);
}

export function latestCandidates(db, { minGrossEdgeCents = -2, source = null, limit = 500 } = {}) {
  const conditions = ['clean_event_title IS NOT NULL', "clean_event_title != ''"];
  const params = [];

  if (source) { conditions.push('source = ?'); params.push(source); }
  if (minGrossEdgeCents != null) {
    conditions.push('(gross_edge_cents >= ?)');
    params.push(minGrossEdgeCents);
  }

  const sql = `
    SELECT * FROM aggregator_candidates
    WHERE ${conditions.join(' AND ')}
    ORDER BY gross_edge_cents DESC, fetched_at DESC
    LIMIT ?
  `;
  params.push(limit);
  return db.prepare(sql).all(...params);
}

export function pruneOldCandidates(db, olderThanHours = 24) {
  const cutoff = new Date(Date.now() - olderThanHours * 3_600_000).toISOString();
  db.prepare("DELETE FROM aggregator_candidates WHERE fetched_at < ?").run(cutoff);
}

export function listSources(db, { status = null } = {}) {
  if (status) return db.prepare('SELECT * FROM sources WHERE status = ? ORDER BY discovered_at DESC').all(status);
  return db.prepare('SELECT * FROM sources ORDER BY discovered_at DESC').all();
}

export function getSource(db, id) {
  return db.prepare('SELECT * FROM sources WHERE id = ?').get(id) ?? null;
}

export function sourceExists(db, url) {
  return !!db.prepare('SELECT 1 FROM sources WHERE url = ?').get(url);
}

export function insertPendingSource(db, { url, title = null, snippet = null }) {
  const origin = new URL(url).origin;
  return db.prepare(`
    INSERT OR IGNORE INTO sources (url, origin, title, snippet, discovered_at, status)
    VALUES (?, ?, ?, ?, ?, 'pending')
  `).run(url, origin, title, snippet, new Date().toISOString()).changes;
}

export function confirmSource(db, id, { category, parser_id }) {
  db.prepare(`
    UPDATE sources SET status = 'confirmed', reviewed_at = ?, category = ?, parser_id = ?, disabled = 0, last_error = NULL
    WHERE id = ?
  `).run(new Date().toISOString(), category, parser_id, id);
  return getSource(db, id);
}

export function rejectSource(db, id, notes = null) {
  db.prepare("UPDATE sources SET status = 'rejected', reviewed_at = ?, notes = COALESCE(?, notes) WHERE id = ?")
    .run(new Date().toISOString(), notes, id);
  return getSource(db, id);
}

export function toggleSource(db, id) {
  db.prepare("UPDATE sources SET disabled = CASE WHEN disabled = 1 THEN 0 ELSE 1 END WHERE id = ?").run(id);
  return getSource(db, id);
}

export function deleteSource(db, id) {
  return db.prepare('DELETE FROM sources WHERE id = ?').run(id).changes > 0;
}

export function updateSourceFetch(db, id, { last_row_count = null, last_error = null } = {}) {
  db.prepare('UPDATE sources SET last_fetched_at = ?, last_row_count = ?, last_error = ? WHERE id = ?')
    .run(new Date().toISOString(), last_row_count, last_error, id);
}

export function searchQuota(db, month = new Date().toISOString().slice(0, 7)) {
  return db.prepare('SELECT * FROM search_quota WHERE month = ?').get(month) ?? { month, queries: 0, last_query_at: null };
}

export function incrementSearchQuota(db, month = new Date().toISOString().slice(0, 7)) {
  db.prepare(`
    INSERT INTO search_quota (month, queries, last_query_at)
    VALUES (?, 1, ?)
    ON CONFLICT(month) DO UPDATE SET queries = queries + 1, last_query_at = excluded.last_query_at
  `).run(month, new Date().toISOString());
  return searchQuota(db, month);
}

export function llmUsage(db, day = new Date().toISOString().slice(0, 10)) {
  return db.prepare('SELECT * FROM llm_usage WHERE day = ?').get(day) ?? { day, calls: 0, estimated_usd: 0, last_call_at: null };
}

export function incrementLlmUsage(db, estimatedUsd, day = new Date().toISOString().slice(0, 10)) {
  db.prepare(`
    INSERT INTO llm_usage (day, calls, estimated_usd, last_call_at)
    VALUES (?, 1, ?, ?)
    ON CONFLICT(day) DO UPDATE SET calls = calls + 1, estimated_usd = estimated_usd + excluded.estimated_usd, last_call_at = excluded.last_call_at
  `).run(day, estimatedUsd, new Date().toISOString());
  return llmUsage(db, day);
}

// ── Order summary ────────────────────────────────────────────────────────────

export function summaryStats(db) {
  const row = db.prepare(`
    SELECT
      COUNT(*)                                                                        AS total_orders,
      SUM(CASE WHEN status = 'pending'   THEN 1 ELSE 0 END)                          AS pending,
      SUM(CASE WHEN status = 'won'       THEN 1 ELSE 0 END)                          AS won,
      SUM(CASE WHEN status = 'lost'      THEN 1 ELSE 0 END)                          AS lost,
      SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END)                          AS cancelled,
      SUM(expected_profit)                                                            AS total_expected_profit,
      SUM(CASE WHEN status IN ('won','lost')
          THEN COALESCE(actual_profit, expected_profit) ELSE 0 END)                  AS total_actual_profit,
      SUM(CASE WHEN status != 'cancelled' THEN bankroll ELSE 0 END)                  AS total_bankroll_deployed
    FROM orders
  `).get();

  const wl = (row.won ?? 0) + (row.lost ?? 0);
  return {
    total_orders: row.total_orders ?? 0,
    pending: row.pending ?? 0,
    won: row.won ?? 0,
    lost: row.lost ?? 0,
    cancelled: row.cancelled ?? 0,
    total_expected_profit: row.total_expected_profit ?? 0,
    total_actual_profit: row.total_actual_profit ?? 0,
    total_bankroll_deployed: row.total_bankroll_deployed ?? 0,
    win_rate_pct: wl > 0 ? Math.round((row.won / wl) * 1000) / 10 : 0,
  };
}
