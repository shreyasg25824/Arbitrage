import { parseDefiratePage } from './_shared.js';
export const SOURCE = 'defirate-fed-rate-decisions';
export const SOURCE_URL = 'https://defirate.com/prediction-markets/fed-decision-odds/';
export function parse(html) { return parseDefiratePage(html, { source: SOURCE, sourceUrl: SOURCE_URL, category: 'other' }); }
