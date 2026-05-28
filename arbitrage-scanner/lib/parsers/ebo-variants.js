import { parseEboPage } from './_shared.js';
export function makeEboParser(source, sourceUrl, sectionTitle) {
  return {
    SOURCE: source,
    SOURCE_URL: sourceUrl,
    parse(html) { return parseEboPage(html, { source, sourceUrl, sectionTitle, category: 'politics' }); },
  };
}
