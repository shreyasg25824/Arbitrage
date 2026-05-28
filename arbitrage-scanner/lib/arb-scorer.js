// Pure arbitrage math — no I/O. Two modes: bid-ask (precise) and mid-only (heuristic).

// Kalshi fee approximation per contract. Verify against https://kalshi.com/docs/fees before trading.
export function kalshiFeePerContract(price) {
  return 0.07 * price * (1 - price);
}

// Mode A: bid-ask on both sides → high confidence.
// Tries both directions; picks the one with greater gross edge.
// Direction 1: buy YES Kalshi at K.yes_ask, buy NO Poly at (1 - P.yes_bid)
// Direction 2: buy YES Poly at P.yes_ask, buy NO Kalshi at (1 - K.yes_bid)
export function scoreBidAsk({ K, P }) {
  if (!K || !P) return null;
  if (K.yes_ask == null || K.yes_bid == null || P.yes_ask == null || P.yes_bid == null) return null;

  const d1 = P.yes_bid - K.yes_ask;
  const d2 = K.yes_bid - P.yes_ask;

  let buy_yes_venue, buy_no_venue, kalshiSidePrice, grossEdge;
  if (d1 >= d2) {
    buy_yes_venue   = 'kalshi';
    buy_no_venue    = 'polymarket';
    kalshiSidePrice = K.yes_ask;
    grossEdge       = d1;
  } else {
    buy_yes_venue   = 'polymarket';
    buy_no_venue    = 'kalshi';
    kalshiSidePrice = 1 - K.yes_bid;
    grossEdge       = d2;
  }

  const kalshiFee = kalshiFeePerContract(kalshiSidePrice);
  const netEdge   = grossEdge - kalshiFee;

  return {
    arb_mode:         'bid-ask',
    buy_yes_venue,
    buy_no_venue,
    gross_edge_cents: grossEdge * 100,
    kalshi_fee_cents: kalshiFee * 100,
    net_edge_cents:   netEdge  * 100,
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
