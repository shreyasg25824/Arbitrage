import { makeEboParser } from './ebo-variants.js';
const p = makeEboParser('electionbettingodds-gop-primary', 'https://electionbettingodds.com/GOPPrimary2028.html', 'Republican Primary 2028');
export const SOURCE = p.SOURCE; export const SOURCE_URL = p.SOURCE_URL; export const parse = p.parse;
