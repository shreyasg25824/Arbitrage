import { parseDefirate } from './defirate-sports.js';

export const SOURCE     = 'defirate-crypto';
export const SOURCE_URL = 'https://defirate.com/prediction-markets/crypto/';

export function parse(html) {
  return parseDefirate(html, SOURCE, SOURCE_URL, 'crypto');
}
