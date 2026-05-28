import { WebSocket } from 'ws';

const WS_URL = 'wss://feeds.oddpool.com/ws';

export class OddpoolWsClient {
  constructor({ apiKey, onBook = () => {}, onError = () => {}, onAuth = () => {} }) {
    this._apiKey   = apiKey;
    this._onBook   = onBook;
    this._onError  = onError;
    this._onAuth   = onAuth;

    this._ws             = null;
    this._authenticated  = false;
    this._closed         = false;
    this._reconnectTries = 0;
    this._reconnectTimer = null;
    this._pingTimer      = null;
    this._pongTimer      = null;
    this._rateTimer      = null;
    this._msgCount       = 0;

    // Channels that should always be active (re-subbed on reconnect)
    this.activeChannels = new Set();
  }

  connect() {
    this._closed = false;
    this._doConnect();
  }

  _doConnect() {
    if (this._closed) return;

    const ws = new WebSocket(WS_URL);
    this._ws            = ws;
    this._authenticated = false;

    ws.on('open', () => {
      console.log(`[ws] connected to ${WS_URL}`);
      this._reconnectTries = 0;
      this._startHeartbeat();
      this._startRateLog();
      ws.send(JSON.stringify({ action: 'auth', api_key: this._apiKey }));
    });

    ws.on('message', (raw) => {
      this._msgCount++;
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }

      // Auth/subscribe replies use top-level `type`; book messages do not
      if (msg.type === 'auth') {
        if (msg.status === 'ok') {
          const tier       = msg.tier ?? '?';
          const maxEvents  = msg.limits?.max_events ?? '?';
          console.log(`[ws] auth ok tier=${tier} max_events=${maxEvents}`);
          this._authenticated = true;
          this._onAuth(msg);
          if (this.activeChannels.size > 0) {
            this._doSubscribe([...this.activeChannels]);
          }
        } else {
          console.error('[ws] auth rejected:', JSON.stringify(msg));
          this._onError(new Error('ws auth rejected'));
        }
        return;
      }

      // Book update — channel = "book:<event_key>:<outcome>"
      if (msg.channel?.startsWith('book:') && msg.data) {
        this._onBook(msg.data);
      }
    });

    ws.on('pong', () => {
      clearTimeout(this._pongTimer);
      this._pongTimer = null;
    });

    ws.on('close', (code, reason) => {
      console.log(`[ws] disconnected code=${code} reason=${reason || 'none'}`);
      this._teardown();
      if (!this._closed) this._scheduleReconnect();
    });

    ws.on('error', (err) => {
      console.error(`[ws] error: ${err.message}`);
      this._onError(err);
      // 'close' fires right after 'error' for ws, so reconnect is handled there
    });
  }

  _scheduleReconnect() {
    const delay = Math.min(1000 * (2 ** this._reconnectTries), 30000);
    this._reconnectTries++;
    console.log(`[ws] reconnecting in ${delay}ms (attempt ${this._reconnectTries})`);
    this._reconnectTimer = setTimeout(() => this._doConnect(), delay);
  }

  _startHeartbeat() {
    this._pingTimer = setInterval(() => {
      if (this._ws?.readyState === WebSocket.OPEN) {
        this._ws.ping();
        this._pongTimer = setTimeout(() => {
          console.log('[ws] pong timeout — force closing');
          this._ws.terminate();
        }, 10_000);
      }
    }, 30_000);
  }

  _startRateLog() {
    this._rateTimer = setInterval(() => {
      console.log(`[ws] rate=${Math.round(this._msgCount / 10)} msg/s`);
      this._msgCount = 0;
    }, 10_000);
  }

  _teardown() {
    clearInterval(this._pingTimer);
    clearTimeout(this._pongTimer);
    clearInterval(this._rateTimer);
    this._pingTimer = this._pongTimer = this._rateTimer = null;
    this._authenticated = false;
  }

  _doSubscribe(channels) {
    if (this._ws?.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify({ action: 'subscribe', channels }));
      console.log(`[ws] subscribed channels=${channels.length}`);
    }
  }

  subscribe(channels) {
    const fresh = channels.filter(c => !this.activeChannels.has(c));
    fresh.forEach(c => this.activeChannels.add(c));
    if (this._authenticated && fresh.length > 0) this._doSubscribe(fresh);
  }

  unsubscribe(channels) {
    channels.forEach(c => this.activeChannels.delete(c));
    if (this._authenticated && channels.length > 0 && this._ws?.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify({ action: 'unsubscribe', channels }));
    }
  }

  close() {
    this._closed = true;
    clearTimeout(this._reconnectTimer);
    this._teardown();
    this._ws?.close();
  }

  get isConnected() { return this._authenticated; }
}
