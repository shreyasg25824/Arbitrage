import { parseDefiratePage } from './_shared.js';
export const SOURCE = 'predictmarketcap-home';
export const SOURCE_URL = 'https://predictmarketcap.com/';
export function parse(html) { return parseDefiratePage(html, { source: SOURCE, sourceUrl: SOURCE_URL, category: 'other' }); }
