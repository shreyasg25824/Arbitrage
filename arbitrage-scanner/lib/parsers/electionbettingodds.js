import { parseEboPage } from './_shared.js';

export const SOURCE = 'electionbettingodds';
export const SOURCE_URL = 'https://electionbettingodds.com/';

export function parse(html) {
  return parseEboPage(html, { source: SOURCE, sourceUrl: SOURCE_URL, category: 'politics' });
}
