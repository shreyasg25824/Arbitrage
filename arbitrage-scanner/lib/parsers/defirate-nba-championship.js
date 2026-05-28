import { parseDefiratePage } from './_shared.js';
export const SOURCE = 'defirate-nba-championship';
export const SOURCE_URL = 'https://defirate.com/prediction-markets/nba-championship-odds/';
export function parse(html) { return parseDefiratePage(html, { source: SOURCE, sourceUrl: SOURCE_URL, category: 'sports' }); }
