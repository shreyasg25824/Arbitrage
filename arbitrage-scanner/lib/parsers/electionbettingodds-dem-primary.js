import { makeEboParser } from './ebo-variants.js';
const p = makeEboParser('electionbettingodds-dem-primary', 'https://electionbettingodds.com/DEMPrimary2028.html', 'Democratic Primary 2028');
export const SOURCE = p.SOURCE; export const SOURCE_URL = p.SOURCE_URL; export const parse = p.parse;
