import { parseDefiratePage } from './_shared.js';
export const SOURCE = 'bettorsinsider-predictions';
export const SOURCE_URL = 'https://bettorsinsider.com/prediction-markets/';
export function parse(html) { return parseDefiratePage(html, { source: SOURCE, sourceUrl: SOURCE_URL, category: 'sports' }); }
