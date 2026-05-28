import { kalshiTakerFee, polymarketTakerFee } from './fees.js';

export class ArbEngine {
  constructor() {
    // state[event_key] = {
    //   title, resolution_time,
    //   outcomes: { [outcome]: { kalshi: bookSide, polymarket: bookSide } }
    // }
    this._state = {};
  }

  ingestBook(msg) {
    if (!msg?.event_key || !msg.outcome || !msg.venue || !msg.token) return;

    const { event_key, outcome, venue, token,
            best_ask, best_bid,
            event_title, resolution_time, exchange_ts } = msg;

    // Skip null sides — means no resting orders on this side
    if (best_ask == null || best_bid == null) return;
    const ask = parseFloat(best_ask);
    const bid = parseFloat(best_bid);
    if (isNaN(ask) || isNaN(bid)) return;

    if (!this._state[event_key]) {
      this._state[event_key] = { title: event_title ?? event_key, resolution_time: null, outcomes: {} };
    }
    const ev = this._state[event_key];
    if (event_title)     ev.title           = event_title;
    if (resolution_time) ev.resolution_time = resolution_time;

    if (!ev.outcomes[outcome]) ev.outcomes[outcome] = { kalshi: {}, polymarket: {} };
    const leg = ev.outcomes[outcome][venue];
    leg.ts = exchange_ts ?? Date.now();

    if (token === 'yes') {
      leg.yes_ask = ask;
      leg.yes_bid = bid;
      if (venue === 'kalshi' && leg.no_ask == null) {
        leg.no_ask = parseFloat((1 - bid).toFixed(5));
        leg.no_ask_source = 'derived_from_yes_bid';
      }
    } else if (token === 'no') {
      leg.no_ask = ask;
      leg.no_bid = bid;
      leg.no_ask_source = 'explicit';
      if (venue === 'kalshi' && leg.yes_ask == null) {
        leg.yes_ask = parseFloat((1 - bid).toFixed(5));
        leg.yes_ask_source = 'derived_from_no_bid';
      }
    }
  }

  computeArbForEvent(event_key) {
    const ev = this._state[event_key];
    if (!ev) return [];
    return Object.entries(ev.outcomes)
      .map(([outcome, sides]) =>
        this._detectArb(event_key, ev.title, ev.resolution_time, outcome, sides)
      )
      .filter(Boolean);
  }

  computeArbs() {
    const rows = [];
    for (const [event_key, ev] of Object.entries(this._state)) {
      for (const [outcome, sides] of Object.entries(ev.outcomes)) {
        const row = this._detectArb(event_key, ev.title, ev.resolution_time, outcome, sides);
        if (row) rows.push(row);
      }
    }
    return rows;
  }

  _detectArb(event_key, title, resolution_time, outcome, sides) {
    const k = sides.kalshi ?? {};
    const p = sides.polymarket ?? {};

    const candidates = [];

    // Direction A: buy YES on Kalshi, NO on Polymarket
    if (k.yes_ask != null && p.no_ask != null) {
      const sum = k.yes_ask + p.no_ask;
      const kalshiFee = kalshiTakerFee(k.yes_ask, 1);
      const polyFee = polymarketTakerFee(p.no_ask, 1, 'other');
      const fee = kalshiFee + polyFee;
      const net = (1 - sum - fee) * 100;
      if (sum < 1) candidates.push({ sum, net, fee_cents: fee * 100, kalshi_fee_cents: kalshiFee * 100, polymarket_fee_cents: polyFee * 100, yes_ask: k.yes_ask, no_ask: p.no_ask, buy_yes_market: 'kalshi', buy_no_market: 'polymarket' });
    }

    // Direction B: buy YES on Polymarket, NO on Kalshi
    if (p.yes_ask != null && k.no_ask != null) {
      const sum = p.yes_ask + k.no_ask;
      const kalshiFee = kalshiTakerFee(k.no_ask, 1);
      const polyFee = polymarketTakerFee(p.yes_ask, 1, 'other');
      const fee = kalshiFee + polyFee;
      const net = (1 - sum - fee) * 100;
      if (sum < 1) candidates.push({ sum, net, fee_cents: fee * 100, kalshi_fee_cents: kalshiFee * 100, polymarket_fee_cents: polyFee * 100, yes_ask: p.yes_ask, no_ask: k.no_ask, buy_yes_market: 'polymarket', buy_no_market: 'kalshi' });
    }

    if (!candidates.length) return null;

    const best = candidates.reduce((a, b) => (a.net > b.net ? a : b));
    const last_update_ts = Math.max(k.ts ?? 0, p.ts ?? 0);

    // Build venue sub-objects so the existing frontend computeRow() works unchanged
    const row = {
      event_key,
      event_title: title,
      label: outcome,
      outcome_key: outcome,
      resolution_time,
      buy_yes_market: best.buy_yes_market,
      buy_no_market:  best.buy_no_market,
      net_cents: Math.round(best.net * 100) / 100,
      fee_cents: Math.round(best.fee_cents * 100) / 100,
      kalshi_fee_cents: Math.round(best.kalshi_fee_cents * 100) / 100,
      polymarket_fee_cents: Math.round(best.polymarket_fee_cents * 100) / 100,
      last_update_ts,
    };

    // Inject venue objects that computeRow() expects: item[venue].yes_ask / .no_ask
    row[best.buy_yes_market] = { yes_ask: best.yes_ask, no_ask: null };
    row[best.buy_no_market]  = { no_ask:  best.no_ask,  yes_ask: null };

    return row;
  }

  getSnapshot()         { return this.computeArbs(); }
  getTrackedEventCount(){ return Object.keys(this._state).length; }

  getLastBookTs() {
    let max = 0;
    for (const ev of Object.values(this._state))
      for (const s of Object.values(ev.outcomes))
        max = Math.max(max, s.kalshi?.ts ?? 0, s.polymarket?.ts ?? 0);
    return max;
  }
}
