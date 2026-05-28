const CATALOG_URL  = 'https://api.oddpool.com/feeds/catalog';
const REFRESH_MS   = 5 * 60 * 1000; // re-fetch catalog every 5 minutes

export class EventDiscovery {
  constructor({ apiKey, wsClient }) {
    this._apiKey   = apiKey;
    this._wsClient = wsClient;
    this._timer    = null;
  }

  async start() {
    await this._fetchAndDiff();
    this._timer = setInterval(() => this._fetchAndDiff(), REFRESH_MS);
  }

  stop() {
    clearInterval(this._timer);
  }

  async _fetchAndDiff() {
    let channels = await this._fromCatalog();
    if (!channels.length) channels = await this._fromRest();
    if (!channels.length) {
      console.log('[discovery] no streamable channels found');
      return;
    }

    const wanted = new Set(channels);
    const active = this._wsClient.activeChannels;

    const toAdd = channels.filter(c => !active.has(c));
    const toDrop = [...active].filter(c => c.startsWith('book:') && !wanted.has(c));

    if (toDrop.length) this._wsClient.unsubscribe(toDrop);
    if (toAdd.length)  this._wsClient.subscribe(toAdd);
  }

  async _fromCatalog() {
    try {
      const res = await fetch(`${CATALOG_URL}?expand=channels`, {
        headers: { 'X-API-Key': this._apiKey },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const data = await res.json();
      const events = Array.isArray(data) ? data : (data.events ?? data.items ?? []);
      const channels = [];
      for (const ev of events) {
        (ev.channels ?? [])
          .filter(c => c.startsWith('book:'))
          .forEach(c => channels.push(c));
      }
      console.log(`[discovery] catalog: ${channels.length} book channels from ${events.length} events`);
      return channels;
    } catch (err) {
      console.error(`[discovery] catalog failed: ${err.message} — trying REST fallback`);
      return [];
    }
  }

  async _fromRest() {
    try {
      const res = await fetch(
        'https://api.oddpool.com/arbitrage/current?min_net_cents=-100&minutes=10000',
        { headers: { 'X-API-Key': this._apiKey } }
      );
      if (!res.ok) return [];
      const data = await res.json();
      if (!Array.isArray(data)) return [];

      const channels = new Set();
      for (const item of data) {
        const key     = item.event_key ?? item.kalshi_event_ticker;
        const outcome = item.outcome_key ?? 'yes';
        if (key) channels.add(`book:${key}:${outcome}`);
      }
      const arr = [...channels];
      console.log(`[discovery] REST fallback: ${arr.length} book channels`);
      return arr;
    } catch (err) {
      console.error(`[discovery] REST fallback failed: ${err.message}`);
      return [];
    }
  }
}
