import { makeEboParser } from './ebo-variants.js';
const p = makeEboParser('electionbettingodds-senate', 'https://electionbettingodds.com/Senate-Control-2026.html', 'Senate Control 2026');
export const SOURCE = p.SOURCE; export const SOURCE_URL = p.SOURCE_URL; export const parse = p.parse;
