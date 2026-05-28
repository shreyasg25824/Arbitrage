import { parseDefiratePage } from './_shared.js';
export const SOURCE = 'defirate-world-cup';
export const SOURCE_URL = 'https://defirate.com/prediction-markets/world-cup-odds/';
export function parse(html) { return parseDefiratePage(html, { source: SOURCE, sourceUrl: SOURCE_URL, category: 'sports' }); }
