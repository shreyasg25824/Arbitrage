import { parseDefiratePage } from './_shared.js';

export const SOURCE = 'defirate-sports';
export const SOURCE_URL = 'https://defirate.com/prediction-markets/sports/';

export function parse(html) {
  return parseDefirate(html, SOURCE, SOURCE_URL, 'sports');
}

export function parseDefirate(html, source, sourceUrl, category) {
  return parseDefiratePage(html, { source, sourceUrl, category });
}
