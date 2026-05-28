import { parseDefirate } from './defirate-sports.js';

export const SOURCE     = 'defirate-politics';
export const SOURCE_URL = 'https://defirate.com/prediction-markets/politics/';

export function parse(html) {
  return parseDefirate(html, SOURCE, SOURCE_URL, 'politics');
}
