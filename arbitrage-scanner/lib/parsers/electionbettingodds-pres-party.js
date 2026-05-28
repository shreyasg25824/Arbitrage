import { makeEboParser } from './ebo-variants.js';
const p = makeEboParser('electionbettingodds-pres-party', 'https://electionbettingodds.com/PresidentialParty2028.html', 'Presidential Party 2028');
export const SOURCE = p.SOURCE; export const SOURCE_URL = p.SOURCE_URL; export const parse = p.parse;
