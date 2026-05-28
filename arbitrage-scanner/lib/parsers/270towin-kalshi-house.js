import { parseDefiratePage } from './_shared.js';
export const SOURCE = '270towin-kalshi-house';
export const SOURCE_URL = 'https://www.270towin.com/2026-house-election/kalshi-2026-house-prediction-market-prices';
export function parse(html) { return parseDefiratePage(html, { source: SOURCE, sourceUrl: SOURCE_URL, category: 'politics' }); }
