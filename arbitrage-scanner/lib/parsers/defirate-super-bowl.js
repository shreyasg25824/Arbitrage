import { parseDefiratePage } from './_shared.js';
export const SOURCE = 'defirate-super-bowl';
export const SOURCE_URL = 'https://defirate.com/prediction-markets/super-bowl-odds/';
export function parse(html) { return parseDefiratePage(html, { source: SOURCE, sourceUrl: SOURCE_URL, category: 'sports' }); }
