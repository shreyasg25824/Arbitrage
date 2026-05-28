import { makeEboParser } from './ebo-variants.js';
const p = makeEboParser('electionbettingodds-governors', 'https://electionbettingodds.com/GovernorMap2026.html', 'Governor Races 2026');
export const SOURCE = p.SOURCE; export const SOURCE_URL = p.SOURCE_URL; export const parse = p.parse;
