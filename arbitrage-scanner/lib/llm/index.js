import * as cheerio from 'cheerio';
import { callOpenAI } from './openai.js';
import { callAnthropic } from './anthropic.js';
import { incrementLlmUsage, llmUsage } from '../db.js';

export const EXTRACTION_SYSTEM = `You extract prediction market prices from a web page.

Given the text content of a page, return a JSON array of items in this exact shape:

[
  {
    "event_title": "Short, specific name of the underlying real-world event",
    "outcome_label": "The specific outcome or candidate this row is about",
    "kalshi_percent": <number 0-100 or null>,
    "kalshi_bid_percent": <number 0-100 or null>,
    "kalshi_ask_percent": <number 0-100 or null>,
    "polymarket_percent": <number 0-100 or null>,
    "polymarket_bid_percent": <number 0-100 or null>,
    "polymarket_ask_percent": <number 0-100 or null>,
    "category": "politics" | "sports" | "crypto" | "other"
  }
]

Rules:
- Only include items where BOTH Kalshi AND Polymarket prices appear on the same event.
- If only a mid/single price is shown for a venue, use the *_percent field and leave bid/ask null.
- If a bid-ask range is shown, populate bid and ask fields and leave the mid field null.
- Do NOT include items where you are unsure both numbers refer to the same underlying contract.
- Skip rows for PredictIt, Betfair, Smarkets, or other venues. Kalshi + Polymarket only.
- If no matching rows are found, return [].
- Output ONLY the JSON array. No markdown, no commentary.`;

export function llmStatus() {
  const backend = (process.env.LLM_BACKEND || 'none').toLowerCase();
  if (backend === 'none') return { backend, enabled: false, missing: [] };
  const missing = backend === 'openai' && !process.env.OPENAI_API_KEY ? ['OPENAI_API_KEY'] :
    backend === 'anthropic' && !process.env.ANTHROPIC_API_KEY ? ['ANTHROPIC_API_KEY'] : [];
  return { backend, enabled: missing.length === 0, missing };
}

export async function extractWithLLM(db, htmlOrText, sourceUrl, { dryRun = false } = {}) {
  const status = llmStatus();
  if (!status.enabled) throw new Error(`LLM extraction disabled${status.missing.length ? `; missing ${status.missing.join(', ')}` : ''}`);
  const usage = llmUsage(db);
  const budget = Number(process.env.LLM_DAILY_BUDGET_USD || 5);
  if (usage.estimated_usd >= budget) throw new Error(`LLM_DAILY_BUDGET_USD reached (${budget})`);

  const pageText = cleanPageText(htmlOrText).slice(0, Number(process.env.LLM_MAX_PAGE_CHARS || 12000));
  const userPrompt = `Source URL: ${sourceUrl}\n\nPage text:\n\n${pageText}`;
  const raw = status.backend === 'anthropic'
    ? await callAnthropic(EXTRACTION_SYSTEM, userPrompt)
    : await callOpenAI(EXTRACTION_SYSTEM, userPrompt);
  const json = JSON.parse(raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim());
  const rows = Array.isArray(json) ? json : [];
  const estimatedUsd = Math.max(0.001, (pageText.length / 4000) * 0.0003);
  incrementLlmUsage(db, estimatedUsd);
  const validated = validateExtractedRows(rows, sourceUrl);
  return { rows: validated.accepted, rejected: validated.rejected, rawText: pageText.slice(0, 4000), estimatedUsd };
}

export function cleanPageText(html) {
  const $ = cheerio.load(html || '');
  $('script,style,noscript,svg,img,iframe').remove();
  return ($('body').text() || $.text() || '').replace(/\s+/g, ' ').trim();
}

export function validateExtractedRows(rows, sourceUrl) {
  const accepted = [];
  const rejected = [];
  for (const row of rows) {
    const reason = validateRow(row);
    if (reason) { rejected.push({ row, reason }); continue; }
    accepted.push(normalizeRow(row, sourceUrl));
  }
  return { accepted, rejected };
}

function validateRow(row) {
  if (!row?.event_title || row.event_title.trim().length < 4) return 'event_title too short';
  if (/^(market|event|outcome)$/i.test(row.event_title.trim())) return 'generic event_title';
  const k = firstPrice(row.kalshi_percent, row.kalshi_bid_percent, row.kalshi_ask_percent);
  const p = firstPrice(row.polymarket_percent, row.polymarket_bid_percent, row.polymarket_ask_percent);
  if (!validPct(k) || !validPct(p)) return 'missing Kalshi or Polymarket price';
  const sum = k + (100 - p);
  if (sum < 80 || sum > 120) return 'sum sanity check failed';
  return null;
}

function normalizeRow(row, sourceUrl) {
  const host = new URL(sourceUrl).host;
  return {
    source: `llm:${host}`,
    source_url: sourceUrl,
    category: ['politics','sports','crypto','other'].includes(row.category) ? row.category : 'other',
    event_title: row.event_title.trim(),
    outcome_label: (row.outcome_label || 'YES').trim(),
    kalshi_yes_bid: pctToUnit(row.kalshi_bid_percent),
    kalshi_yes_ask: pctToUnit(row.kalshi_ask_percent),
    kalshi_mid: pctToUnit(row.kalshi_percent),
    polymarket_yes_bid: pctToUnit(row.polymarket_bid_percent),
    polymarket_yes_ask: pctToUnit(row.polymarket_ask_percent),
    polymarket_mid: pctToUnit(row.polymarket_percent),
  };
}

function firstPrice(...values) {
  return values.find(v => Number.isFinite(Number(v)));
}

function validPct(v) {
  return Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 100;
}

function pctToUnit(v) {
  return validPct(v) ? Number(v) / 100 : null;
}
