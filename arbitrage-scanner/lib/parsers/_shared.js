import * as cheerio from 'cheerio';

const STOPWORDS = new Set(['the','a','an','will','to','of','vs','at','in','on','for','and','or','by','with','is','2025','2026','2027','2028']);

export function extractTable($, selectorOrIndex = 0) {
  const table = typeof selectorOrIndex === 'number' ? $('table').eq(selectorOrIndex) : $(selectorOrIndex).first();
  const headers = table.find('thead th, tr:first-child th, tr:first-child td').map((_, h) => clean($(h).text())).get();
  const rows = [];
  table.find('tr').slice(headers.length ? 1 : 0).each((_, tr) => {
    const cells = $(tr).find('td, th').map((_, td) => clean($(td).text())).get();
    if (!cells.length) return;
    const row = {};
    cells.forEach((value, i) => row[headers[i] || `col${i}`] = value);
    rows.push(row);
  });
  return rows;
}

export function parsePercentRange(text) {
  const m = clean(text).match(/(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*%/i);
  if (!m) return null;
  return { bid: Number(m[1]) / 100, ask: Number(m[2]) / 100 };
}

export function parseSinglePercent(text) {
  const m = clean(text).match(/(\d+(?:\.\d+)?)\s*%/);
  if (!m) return null;
  return { mid: Number(m[1]) / 100 };
}

export function findVenueColumn(headers) {
  return {
    kalshi: headers.findIndex(h => /kalshi/i.test(h)),
    polymarket: headers.findIndex(h => /polymarket/i.test(h)),
  };
}

export function tokenize(s) {
  return new Set(clean(s).toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w && !STOPWORDS.has(w)));
}

export function jaccardSimilarity(a, b) {
  const aa = a instanceof Set ? a : tokenize(a);
  const bb = b instanceof Set ? b : tokenize(b);
  const union = new Set([...aa, ...bb]);
  if (!union.size) return 0;
  return [...aa].filter(x => bb.has(x)).length / union.size;
}

export function parseEboPage(html, { source, sourceUrl, sectionTitle = null, category = 'politics' }) {
  let $;
  try { $ = cheerio.load(html); } catch { return []; }
  const rows = [];
  $('table').each((_, table) => {
    const eventTitle = sectionTitle ||
      $(table).closest('section, div[id], div[class]').find('h1,h2,h3').first().text().trim() ||
      $('h1,h2').first().text().trim() ||
      'Unknown event';
    $(table).find('tr').each((_, tr) => {
      const trText = $(tr).text();
      if (!/Kalshi/i.test(trText) || !/Polymarket/i.test(trText)) return;
      const candidate = $(tr).find('img[alt]').first().attr('alt') ||
        $(tr).find('td,th').first().text().trim().split(/[\n\r]+/)[0].trim();
      if (!candidate) return;
      const venues = {};
      $(tr).find('tr,td,div,span').each((_, node) => {
        const text = $(node).text();
        const m = text.match(/(Kalshi|Polymarket)[^\d]*(\d+(?:\.\d+)?)\s*(?:-|–|—)\s*(\d+(?:\.\d+)?)\s*%/i);
        if (m) venues[m[1].toLowerCase()] = { bid: Number(m[2]) / 100, ask: Number(m[3]) / 100 };
      });
      if (!venues.kalshi || !venues.polymarket) return;
      rows.push({
        source, source_url: sourceUrl, category,
        event_title: eventTitle,
        outcome_label: candidate,
        kalshi_yes_bid: venues.kalshi.bid,
        kalshi_yes_ask: venues.kalshi.ask,
        polymarket_yes_bid: venues.polymarket.bid,
        polymarket_yes_ask: venues.polymarket.ask,
      });
    });
  });
  return rows;
}

export function parseDefiratePage(html, { source, sourceUrl, category }) {
  let $;
  try { $ = cheerio.load(html); } catch { return []; }
  const rawRows = [];
  $('[data-platform], table tbody tr, table tr').each((_, row) => {
    const text = clean($(row).text());
    let venue = ($(row).attr('data-platform') || '').toLowerCase();
    if (!venue) {
      if (/Kalshi/i.test(text)) venue = 'kalshi';
      else if (/Polymarket/i.test(text) && !/Polymarket\s+US/i.test(text)) venue = 'polymarket';
    }
    if (venue !== 'kalshi' && venue !== 'polymarket') return;
    const pct = parseSinglePercent(text);
    if (!pct) return;
    const cells = $(row).find('td,th').map((_, td) => clean($(td).text())).get();
    const title = cells.find(c => c && !/Kalshi|Polymarket|%|volume|\$|leading/i.test(c)) || clean($(row).find('a').first().text()) || text.slice(0, 90);
    const outcome = (text.match(/([A-Za-z0-9 .'-]+)\s+\d+(?:\.\d+)?\s*%/)?.[1] || title).replace(/Kalshi|Polymarket/ig, '').trim();
    rawRows.push({ venue, title, outcome, mid: pct.mid });
  });
  return pairVenueRows(rawRows, source, sourceUrl, category);
}

export function pairVenueRows(rawRows, source, sourceUrl, category) {
  const kalshi = rawRows.filter(r => r.venue === 'kalshi');
  const poly = rawRows.filter(r => r.venue === 'polymarket');
  const paired = [];
  for (const k of kalshi) {
    let best = null, bestScore = 0;
    for (const p of poly) {
      const score = Math.max(jaccardSimilarity(k.title, p.title), jaccardSimilarity(k.outcome, p.outcome));
      if (score > bestScore) { best = p; bestScore = score; }
    }
    if (best && bestScore >= 0.45) {
      paired.push({
        source, source_url: sourceUrl, category,
        event_title: k.title,
        outcome_label: k.outcome || best.outcome,
        kalshi_mid: k.mid,
        polymarket_mid: best.mid,
      });
    }
  }
  return paired;
}

export function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}
