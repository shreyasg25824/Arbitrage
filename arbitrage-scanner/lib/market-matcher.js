const GENERIC_TITLES = new Set(['unknown event', 'market', 'event', 'outcome']);
const PARTY_WORDS = new Map([
  ['gop', 'Republican'],
  ['republican', 'Republican'],
  ['dem', 'Democratic'],
  ['democratic', 'Democratic'],
]);

const SURNAME_NAMES = new Map([
  ['rubio', 'Marco Rubio'],
  ['desantis', 'Ron DeSantis'],
  ['trump', 'Donald Trump'],
  ['biden', 'Joe Biden'],
  ['harris', 'Kamala Harris'],
  ['newsom', 'Gavin Newsom'],
  ['haley', 'Nikki Haley'],
  ['vance', 'JD Vance'],
]);

export function buildContractMetadata(row) {
  const kalshiTitle = row.kalshi_market_title || synthesizePlatformTitle(row, 'kalshi');
  const polymarketTitle = row.polymarket_market_title || synthesizePlatformTitle(row, 'polymarket');
  const kalshi = normalizeMarket({
    platform: 'kalshi',
    title: kalshiTitle,
    outcome: row.outcome_label,
    sourceUrl: row.source_url,
    yesAsk: row.kalshi_yes_ask,
    yesBid: row.kalshi_yes_bid,
    mid: row.kalshi_mid,
  });
  const polymarket = normalizeMarket({
    platform: 'polymarket',
    title: polymarketTitle,
    outcome: row.outcome_label,
    sourceUrl: row.source_url,
    yesAsk: row.polymarket_yes_ask,
    yesBid: row.polymarket_yes_bid,
    mid: row.polymarket_mid,
  });
  const verdict = matchMarkets(kalshi, polymarket);
  const cleanEventTitle = verdict.cleanEventTitle || cleanRealWorldEvent(row, kalshi, polymarket);
  const buyYesMeaning = `${cleanEventTitle}`;
  const buyNoMeaning = negateEvent(cleanEventTitle);
  const warnings = [
    'Resolution rules must be checked on both platforms before trading.',
    'Order book depth is not verified from the aggregator feed.',
    row.arb_mode === 'mid-only' ? 'Midpoint prices are not executable asks.' : null,
    row.confidence !== 'high' ? 'Parser confidence is not high.' : null,
  ].filter(Boolean);

  return {
    clean_event_title: cleanEventTitle,
    kalshi_market_title: kalshi.title,
    polymarket_market_title: polymarket.title,
    kalshi_contract_side: sideForVenue(row, 'kalshi'),
    polymarket_contract_side: sideForVenue(row, 'polymarket'),
    kalshi_resolution_summary: kalshi.resolutionSummary,
    polymarket_resolution_summary: polymarket.resolutionSummary,
    kalshi_market_url: marketUrl('kalshi', kalshi.title),
    polymarket_market_url: marketUrl('polymarket', polymarket.title),
    match_confidence: verdict.confidence,
    match_status: verdict.status,
    match_reasons: verdict.reasons,
    match_verdict: verdict.checks,
    buy_yes_meaning: buyYesMeaning,
    buy_no_meaning: buyNoMeaning,
    warnings,
    normalized: { kalshi, polymarket },
  };
}

export function normalizeMarket({ platform, title, outcome, sourceUrl, yesAsk, yesBid, mid }) {
  const text = `${title || ''} ${outcome || ''}`;
  const year = Number(text.match(/\b(20\d{2})\b/)?.[1]) || null;
  const entity = extractEntity(text, outcome);
  const eventType = extractEventType(text);
  const party = extractParty(text);
  const specialConditions = extractSpecialConditions(text);
  return {
    platform,
    title: safeTitle(title),
    outcome_label: cleanOutcome(outcome),
    entity,
    year,
    eventType,
    party,
    sideMeaning: entity && eventType ? `${entity} wins ${describeEventType(eventType, party, year)}` : null,
    resolutionSource: sourceUrl || null,
    expirationDate: null,
    marketId: null,
    yesAsk,
    yesBid,
    mid,
    specialConditions,
    resolutionSummary: entity && eventType
      ? `Resolves YES if ${entity} wins ${describeEventType(eventType, party, year)}. Verify final platform rules.`
      : 'Resolution rule unavailable from this aggregator source. Verify on the platform before trading.',
  };
}

export function matchMarkets(a, b) {
  const reasons = [];
  const checks = {
    same_event: false,
    same_outcome: false,
    same_resolution_date: false,
    same_source: false,
    safe_to_compare: false,
  };
  const hardReject = reason => ({
    confidence: 'low',
    status: 'Low confidence match',
    reasons: [reason],
    checks,
    cleanEventTitle: null,
  });

  if (!a.entity || !b.entity) return hardReject('Missing candidate/entity name.');
  if (a.entity !== b.entity) return hardReject(`Different entities: ${a.entity} vs ${b.entity}.`);
  checks.same_outcome = true;
  if (!a.year || !b.year) reasons.push('Missing year on at least one platform; rules need review.');
  else if (a.year !== b.year) return hardReject(`Different years: ${a.year} vs ${b.year}.`);
  if (!a.eventType || !b.eventType) reasons.push('Missing event type on at least one platform; rules need review.');
  else if (a.eventType !== b.eventType) return hardReject(`Different event types: ${a.eventType} vs ${b.eventType}.`);
  if (a.party && b.party && a.party !== b.party) return hardReject(`Different parties: ${a.party} vs ${b.party}.`);
  if (a.specialConditions.length || b.specialConditions.length) {
    const same = a.specialConditions.join('|') === b.specialConditions.join('|');
    if (!same) return hardReject('Special contract conditions differ.');
  }

  checks.same_event = !!(a.entity && b.entity && a.entity === b.entity && a.eventType && b.eventType && a.eventType === b.eventType && (!a.year || !b.year || a.year === b.year));
  checks.same_resolution_date = !!(a.year && b.year && a.year === b.year);
  checks.same_source = false;

  if (checks.same_event && checks.same_outcome && checks.same_resolution_date && reasons.length === 0) {
    checks.safe_to_compare = true;
    reasons.push(`Both contracts appear to resolve YES if ${a.entity} wins ${describeEventType(a.eventType, a.party || b.party, a.year || b.year)}.`);
    return {
      confidence: 'high',
      status: 'Confirmed match',
      reasons,
      checks,
      cleanEventTitle: `${a.entity} wins ${describeEventType(a.eventType, a.party || b.party, a.year || b.year)}`,
    };
  }

  reasons.push('Same topic, but platform resolution wording/date/source still needs manual review.');
  return {
    confidence: 'medium',
    status: 'Needs review',
    reasons,
    checks,
    cleanEventTitle: a.entity && (a.eventType || b.eventType)
      ? `${a.entity} wins ${describeEventType(a.eventType || b.eventType, a.party || b.party, a.year || b.year)}`
      : null,
  };
}

export function isActionableMatch(row, metadata) {
  return metadata.match_confidence === 'high' &&
    row.confidence === 'high' &&
    (row.arb_mode === 'ask-ask' || row.arb_mode === 'bid-ask') &&
    row.net_edge_cents != null &&
    row.net_edge_cents > 0 &&
    row.kalshi_yes_ask != null &&
    row.kalshi_no_ask != null &&
    row.polymarket_yes_ask != null &&
    row.polymarket_no_ask != null &&
    row.liquidity_ok !== false &&
    metadata.match_verdict.safe_to_compare === true;
}

function synthesizePlatformTitle(row, platform) {
  const event = safeTitle(row.event_title);
  const outcome = cleanOutcome(row.outcome_label);
  const clean = cleanRealWorldEvent(row);
  if (event && !isGeneric(event) && outcome && !/details/i.test(outcome)) return `${clean}?`;
  if (clean) return `${clean}?`;
  return `${platform === 'kalshi' ? 'Kalshi' : 'Polymarket'} market title unavailable`;
}

function cleanRealWorldEvent(row, a = null, b = null) {
  const text = `${row.event_title || ''} ${row.outcome_label || ''}`;
  const entity = a?.entity || b?.entity || extractEntity(text, row.outcome_label);
  const year = a?.year || b?.year || Number(text.match(/\b(20\d{2})\b/)?.[1]) || null;
  const eventType = a?.eventType || b?.eventType || extractEventType(text);
  const party = a?.party || b?.party || extractParty(text);
  if (entity && eventType) return `${entity} wins ${describeEventType(eventType, party, year)}`;
  if (entity) return `${entity} outcome - rules need review`;
  return null;
}

function safeTitle(title) {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  return isGeneric(clean) ? 'Platform market title unavailable' : clean;
}

function cleanOutcome(outcome) {
  const cleaned = String(outcome || '').replace(/\bdetails\b/ig, '').replace(/\s+/g, ' ').trim();
  const lower = cleaned.toLowerCase();
  return SURNAME_NAMES.get(lower) || cleaned;
}

function extractEntity(text, outcome) {
  const cleanedOutcome = cleanOutcome(outcome);
  if (cleanedOutcome && !isGeneric(cleanedOutcome)) return cleanedOutcome;
  const lower = String(text || '').toLowerCase();
  for (const [surname, full] of SURNAME_NAMES) {
    if (new RegExp(`\\b${surname}\\b`, 'i').test(lower)) return full;
  }
  const m = String(text || '').match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\b/);
  return m ? m[1] : null;
}

function extractEventType(text) {
  const s = String(text || '').toLowerCase();
  if (/nominee|nomination|primary/.test(s)) return 'party_nomination';
  if (/president|presidential election|general election/.test(s)) return 'president';
  if (/senate/.test(s)) return 'senate';
  if (/\bhouse\b/.test(s)) return 'house';
  if (/governor/.test(s)) return 'governor';
  if (/championship|super bowl|world cup|finals/.test(s)) return 'sports_winner';
  return null;
}

function extractParty(text) {
  const s = String(text || '').toLowerCase();
  for (const [key, value] of PARTY_WORDS) {
    if (s.includes(key)) return value;
  }
  return null;
}

function extractSpecialConditions(text) {
  const s = String(text || '').toLowerCase();
  return ['popular vote', 'electoral college', 'acting', 'interim', 'by deadline', 'before '].filter(x => s.includes(x));
}

function describeEventType(type, party, year) {
  const y = year ? `${year} ` : '';
  if (type === 'party_nomination') return `${y}${party ? `${party} presidential ` : ''}nomination`;
  if (type === 'president') return `${y}presidential election`;
  if (type === 'senate') return `${y}Senate race`;
  if (type === 'house') return `${y}House race`;
  if (type === 'governor') return `${y}governor race`;
  if (type === 'sports_winner') return `${y}event`;
  return `${y}event`;
}

function negateEvent(cleanEventTitle) {
  if (!cleanEventTitle) return 'The outcome does not happen';
  return cleanEventTitle.replace(/\bwins\b/i, 'does NOT win');
}

function sideForVenue(row, venue) {
  if (row.buy_yes_venue === venue) return 'YES';
  if (row.buy_no_venue === venue) return 'NO';
  return 'Review';
}

function marketUrl(platform, title) {
  const q = encodeURIComponent(title || '');
  return platform === 'kalshi'
    ? `https://kalshi.com/markets/search?query=${q}`
    : `https://polymarket.com/markets?search=${q}`;
}

function isGeneric(value) {
  const s = String(value || '').trim().toLowerCase();
  return !s || GENERIC_TITLES.has(s);
}
