// Pure arbitrage math — no I/O. Two modes: ask-ask (executable) and mid-only (heuristic).

import { kalshiTakerFee, polymarketTakerFee } from './fees.js';

// Mode A: executable asks on both sides → high confidence.
// Tries both directions; picks the lower YES ask + NO ask pair after fees.
// Direction 1: buy YES Kalshi at K.yes_ask, buy NO Poly at P.no_ask
// Direction 2: buy YES Poly at P.yes_ask, buy NO Kalshi at K.no_ask
export function scoreBidAsk({ K, P, category = 'other' }) {
  if (!K || !P) return null;
  if (K.yes_ask == null || K.no_ask == null || P.yes_ask == null || P.no_ask == null) return null;

  const candidates = [
    { buy_yes_venue: 'kalshi', buy_no_venue: 'polymarket', yes_price: K.yes_ask, no_price: P.no_ask, kalshi_price: K.yes_ask, polymarket_price: P.no_ask },
    { buy_yes_venue: 'polymarket', buy_no_venue: 'kalshi', yes_price: P.yes_ask, no_price: K.no_ask, kalshi_price: K.no_ask, polymarket_price: P.yes_ask },
  ].map(c => {
    const sum = c.yes_price + c.no_price;
    const kalshiFee = kalshiTakerFee(c.kalshi_price, 1);
    const polymarketFee = polymarketTakerFee(c.polymarket_price, 1, category);
    const fee = kalshiFee + polymarketFee;
    return {
      ...c,
      sum,
      grossEdge: 1 - sum,
      kalshiFee,
      polymarketFee,
      fee,
      netEdge: 1 - sum - fee,
    };
  });

  const best = candidates.sort((a, b) => b.netEdge - a.netEdge)[0];

  return {
    arb_mode:         'ask-ask',
    buy_yes_venue:    best.buy_yes_venue,
    buy_no_venue:     best.buy_no_venue,
    yes_price:        best.yes_price,
    no_price:         best.no_price,
    sum_asks:         best.sum,
    gross_edge_cents: best.grossEdge * 100,
    kalshi_fee_cents: best.kalshiFee * 100,
    polymarket_fee_cents: best.polymarketFee * 100,
    fee_cents:        best.fee * 100,
    net_edge_cents:   best.netEdge * 100,
    confidence:       'high',
  };
}

// Mode B: mid prices only → low confidence / heuristic.
// Flags any cross-venue gap > threshold as a candidate worth investigating.
export function scoreMidOnly({ K, P, threshold = 0.01 }) {
  if (!K || !P || K.mid == null || P.mid == null) return null;
  const diff = Math.abs(K.mid - P.mid);
  if (diff < threshold) return null;

  const lower  = K.mid < P.mid ? 'kalshi' : 'polymarket';
  const higher = lower === 'kalshi' ? 'polymarket' : 'kalshi';

  return {
    arb_mode:         'mid-only',
    buy_yes_venue:    lower,
    buy_no_venue:     higher,
    gross_edge_cents: diff * 100,
    kalshi_fee_cents: null,
    net_edge_cents:   null,
    confidence:       'low',
  };
}
