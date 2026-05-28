import test from 'node:test';
import assert from 'node:assert/strict';
import { matchMarkets, normalizeMarket, isActionableMatch } from '../lib/market-matcher.js';

function market(title, outcome = 'Marco Rubio') {
  return normalizeMarket({ platform: 'kalshi', title, outcome, sourceUrl: 'https://example.com' });
}

test('same event same outcome is a high-confidence valid match', () => {
  const verdict = matchMarkets(
    market('Will Marco Rubio win the 2028 Republican presidential nomination?'),
    market('Marco Rubio to win Republican nomination 2028?')
  );
  assert.equal(verdict.confidence, 'high');
  assert.equal(verdict.checks.safe_to_compare, true);
});

test('Rubio nominee vs Rubio president is invalid', () => {
  const verdict = matchMarkets(
    market('Will Marco Rubio win the 2028 Republican presidential nomination?'),
    market('Will Marco Rubio win the 2028 presidential election?')
  );
  assert.equal(verdict.confidence, 'low');
});

test('Republican nominee vs general election winner is invalid', () => {
  const verdict = matchMarkets(
    market('Will Marco Rubio be the 2028 Republican nominee?'),
    market('Will Marco Rubio win the 2028 general election?')
  );
  assert.equal(verdict.confidence, 'low');
});

test('different years are invalid', () => {
  const verdict = matchMarkets(
    market('Will Marco Rubio win the 2028 Republican presidential nomination?'),
    market('Will Marco Rubio win the 2032 Republican presidential nomination?')
  );
  assert.equal(verdict.confidence, 'low');
});

test('missing resolution details needs review', () => {
  const verdict = matchMarkets(
    market('Marco Rubio market'),
    market('Marco Rubio market')
  );
  assert.equal(verdict.confidence, 'medium');
});

test('missing executable asks are invalid at UI/action layer', () => {
  const row = { confidence: 'high', arb_mode: 'ask-ask', net_edge_cents: 1, kalshi_yes_ask: 0.2 };
  assert.equal(isActionableMatch(row, { match_confidence: 'high', match_verdict: { safe_to_compare: true } }), false);
});

test('low liquidity remains a warning rather than guaranteed status', () => {
  const row = {
    confidence: 'high',
    arb_mode: 'ask-ask',
    net_edge_cents: 1,
    kalshi_yes_ask: 0.2,
    kalshi_no_ask: 0.81,
    polymarket_yes_ask: 0.25,
    polymarket_no_ask: 0.76,
    liquidity_ok: false,
  };
  assert.equal(isActionableMatch(row, { match_confidence: 'high', match_verdict: { safe_to_compare: true } }), false);
});

test('fees turning profit negative are invalid', () => {
  const row = {
    confidence: 'high',
    arb_mode: 'ask-ask',
    net_edge_cents: -0.2,
    kalshi_yes_ask: 0.2,
    kalshi_no_ask: 0.81,
    polymarket_yes_ask: 0.25,
    polymarket_no_ask: 0.76,
  };
  assert.equal(isActionableMatch(row, { match_confidence: 'high', match_verdict: { safe_to_compare: true } }), false);
});
