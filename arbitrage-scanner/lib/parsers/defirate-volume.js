import { parseDefiratePage } from './_shared.js';
export const SOURCE = 'defirate-volume';
export const SOURCE_URL = 'https://defirate.com/prediction-markets/volume/';
export function parse(html) { return parseDefiratePage(html, { source: SOURCE, sourceUrl: SOURCE_URL, category: 'other' }); }
