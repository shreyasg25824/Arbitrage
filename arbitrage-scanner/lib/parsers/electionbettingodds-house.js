import { makeEboParser } from './ebo-variants.js';
const p = makeEboParser('electionbettingodds-house', 'https://electionbettingodds.com/House-Control-2026.html', 'House Control 2026');
export const SOURCE = p.SOURCE; export const SOURCE_URL = p.SOURCE_URL; export const parse = p.parse;
