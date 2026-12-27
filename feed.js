/**
 * Live market feed (server side)
 *
 * Keeps one shared copy of the market data and fans it out to every visitor:
 *   - Gamma API         → which events exist, volumes, outcomes (every 2 minutes)
 *   - Market WebSocket  → live order book prices (batched to one message a second)
 *   - Data API          → hourly price history for the past week
 *   - Picture storage   → the picture of each market
 *   - Polymarket US     → its prices for the same questions, only when asked to compare
 *
 * It only talks to Polymarket while somebody is watching.
 */

import { createHash } from 'node:crypto';
import { setTimeout as setTimeoutAsync } from 'node:timers/promises';
import { Comparison } from './compare.js';
import { normalizeEvent, headlineOutcome, bookPrice } from './src/data/polymarket.js';

const GAMMA = 'https://gamma-api.polymarket.com/events';
const HISTORY = 'https://data-api.polymarket.com/v2/prices-history';
const MARKET_WS = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
const PICTURE_HOST = 'polymarket-upload.s3.us-east-2.amazonaws.com';
const PICTURE_RESIZER = 'https://polymarket.com/_next/image?w=256&q=75&url=';

const SNAPSHOT_MS = 120_000;
const RETRY_MS = 5_000;       // after a failed snapshot, doubling up to SNAPSHOT_MS
const STALE_MS = 300_000;     // older than this and it no longer counts as live
const FLUSH_MS = 1_000;
const PING_MS = 10_000;       // Polymarket asks for a PING every 10 seconds
const SILENCE_MS = 35_000;    // no message, not even a PONG: the socket is dead
const LINGER_MS = 60_000;     // keep running this long after the last viewer leaves
const HISTORY_MS = 15 * 60_000;
const HISTORY_RETRY_MS = 60_000;
const HISTORY_WAIT_MS = 15_000; // answer with what there is by then
const HISTORY_PARALLEL = 8;
const HOUR = 3_600;
const HISTORY_HOURS = 168;

const TOP_LIMIT = 45;
const ENDING_LIMIT = 18;
const LIVE_OUTCOMES = 4;      // outcomes per event followed live, besides the headline
const MIN_MOVE = 0.0005;
const MAX_BUFFERED = 1_000_000;
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const PICTURE_MAX_BYTES = 4_000_000;
const PICTURE_RETRY_MS = 60_000;

async function fetchJSON(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

async function fetchPicture(url) {
  const res = await fetch(url, {
    headers: { Accept: 'image/webp,image/png,image/jpeg' }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  const type = res.headers.get('content-type')?.split(';')[0];
  if (!res.ok || !PICTURE_TYPES.has(type)) throw new Error(`${new URL(url).host} answered ${res.status} ${type}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > PICTURE_MAX_BYTES) throw new Error('picture too large');
    chunks.push(chunk);
  }
  return { type, body: Buffer.concat(chunks) };
}

/** What visitors know a picture by. Only a picture from Polymarket's own storage gets one. */
function pictureKey(source) {
  if (!source || !URL.canParse(source)) return null;
  const { protocol, host } = new URL(source);
  if (protocol !== 'https:' || host !== PICTURE_HOST) return null;
  return createHash('sha256').update(source).digest('hex').slice(0, 16);
}

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

/** Set a live price, and count the step in the change over the past day. */
function movePrice(outcome, price) {
  if (outcome.change !== null) outcome.change += price - outcome.price;
  outcome.price = price;
}

/** The full hour one week ago, in epoch seconds. */
const weekStart = () => (Math.floor(Date.now() / 1000 / HOUR) - HISTORY_HOURS) * HOUR;

/** Hourly grid ending now; each slot holds the last price known at that time. */
export function resampleHourly(points, t0, hours = HISTORY_HOURS) {
  const out = new Array(hours + 1).fill(null);
  let i = 0;
  let last = null;
  for (let h = 0; h <= hours; h++) {
    const t = t0 + h * HOUR;
    while (i < points.length && points[i].timestamp <= t) last = points[i++].price;
    out[h] = last === null ? null : Math.round(last * 1000) / 1000;
  }
  return out;
}

export class Feed {
  constructor({
    getJSON = fetchJSON, getPicture = fetchPicture, WebSocketClass = globalThis.WebSocket, log = console, compare = false,
  } = {}) {
    this.getJSON = getJSON;
    this.getPicture = getPicture;
    this.WebSocketClass = WebSocketClass;
    this.log = log;

    this.events = [];
    this.updatedAt = 0;
    this.viewers = new Set();
    this.running = false;

    this._waiting = new Set();   // viewers who haven't been sent a snapshot yet
    this._timers = [];
    this._pollTimer = null;
    this._retryMs = RETRY_MS;
    this._failing = false;       // the last snapshot request failed
    this._refreshing = null;
    this._lingerTimer = null;

    this._socket = null;
    this._socketRetry = null;
    this._socketDelay = 1_000;
    this._heardAt = 0;
    this._books = new Map();      // token -> { key, bid, ask, last }
    this._outcomes = new Map();   // outcome key -> outcome object in this.events
    this._pending = new Map();    // outcome key -> price waiting to be sent

    this._history = new Map();    // outcome key -> { at, points }
    this._historyLoad = null;

    this._pictures = new Map();   // key -> { source, load, failedAt }

    this._comparison = compare ? new Comparison({
      getJSON,
      log,
      onPairs: () => this._broadcast('snapshot', this.snapshot()),
      onPrices: (prices) => this._broadcast('us', prices),
    }) : null;
  }

  // ---- Snapshot -------------------------------------------------------------

  get fresh() {
    return Date.now() - this.updatedAt < SNAPSHOT_MS;
  }

  snapshot() {
    return {
      updatedAt: new Date(this.updatedAt).toISOString(),
      stale: Date.now() - this.updatedAt > STALE_MS,
      events: this.events.map((event) => ({
        ...event,
        picture: pictureKey(event.picture) && `/pictures/${pictureKey(event.picture)}`,
        outcomes: event.outcomes.map(({ token, ...outcome }) => outcome),
      })),
    };
  }

  /** Fetch events from Polymarket. Concurrent callers share one request. */
  refresh() {
    this._refreshing ??= this._refresh().then(
      () => { this._failing = false; },
      (err) => { this._failing = true; throw err; },
    ).finally(() => { this._refreshing = null; });
    return this._refreshing;
  }

  async _refresh() {
    const now = Date.now();
    const iso = (ms) => encodeURIComponent(new Date(ms).toISOString());
    const byVolume = `${GAMMA}?active=true&closed=false&order=volume24hr&ascending=false`;
    const [top, ending] = await Promise.all([
      this.getJSON(`${byVolume}&limit=${TOP_LIMIT}`),
      // Without the lower bound this returns year-old markets that never closed.
      this.getJSON(`${byVolume}&limit=${ENDING_LIMIT}&end_date_min=${iso(now)}&end_date_max=${iso(now + 48 * 3_600_000)}`),
    ]);

    const events = new Map();
    for (const raw of [...top, ...ending]) {
      const event = events.has(String(raw.id)) ? null : normalizeEvent(raw);
      if (event) events.set(event.id, event);
    }
    if (events.size === 0) throw new Error('no open events in the response');

    this.events = [...events.values()];
    this.updatedAt = now;
    this._outcomes = new Map(this.events.flatMap((e) => e.outcomes.map((o) => [o.key, o])));
    this._pending.clear();
    this._fillChanges();
    this._pictures = new Map(this.events.map((e) => [pictureKey(e.picture), e.picture]).filter(([key]) => key)
      .map(([key, source]) => [key, this._pictures.get(key) ?? { source, load: null, failedAt: 0 }]));
    this._follow();
    // The order book is ahead of the events API, so don't step back to its price.
    for (const book of this._books.values()) {
      const live = bookPrice(book);
      if (live !== null) movePrice(this._outcomes.get(book.key), live);
    }
    this._comparison?.follow(this.events);
    this._waiting.clear();
    this._broadcast('snapshot', this.snapshot());
  }

  // ---- Viewers (server-sent events) -----------------------------------------

  addViewer(res) {
    this.viewers.add(res);
    res.on('close', () => this._removeViewer(res));
    clearTimeout(this._lingerTimer);
    // What we have may be hours old, from before the last viewer left. New data is
    // a moment away, so only fall back to the old when Polymarket isn't answering.
    this._waiting.add(res);
    if (this.fresh || this._failing) this._serveWaiting();
    this._start();
  }

  _serveWaiting() {
    if (this.updatedAt === 0) return;
    for (const res of this._waiting) this._send(res, 'snapshot', this.snapshot());
    this._waiting.clear();
  }

  _removeViewer(res) {
    this.viewers.delete(res);
    this._waiting.delete(res);
    if (this.viewers.size > 0) return;
    clearTimeout(this._lingerTimer);
    this._lingerTimer = setTimeout(() => this.stop(), LINGER_MS);
    this._lingerTimer.unref?.();
  }

  _send(res, event, data) {
    // A viewer that stopped reading must not pile up memory here.
    if (res.writableLength > MAX_BUFFERED) {
      res.destroy();
      return;
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  _broadcast(event, data) {
    for (const res of this.viewers) this._send(res, event, data);
  }

  // ---- Lifecycle ------------------------------------------------------------

  _start() {
    if (this.running) return;
    this.running = true;
    this._timers = [
      setInterval(() => this._flush(), FLUSH_MS),
      setInterval(() => this._keepAlive(), PING_MS),
    ];
    if (this.fresh) {
      this._follow();
      this._pollIn(SNAPSHOT_MS - (Date.now() - this.updatedAt));
    } else {
      this._pollIn(0);
    }
    this._comparison?.start();
  }

  _pollIn(ms) {
    clearTimeout(this._pollTimer);
    this._pollTimer = setTimeout(async () => {
      let next = SNAPSHOT_MS;
      try {
        await this.refresh();
        this._retryMs = RETRY_MS;
      } catch (err) {
        this.log.error('Snapshot failed:', err.message);
        this._serveWaiting();
        next = this._retryMs;
        this._retryMs = Math.min(this._retryMs * 2, SNAPSHOT_MS);
      }
      if (this.running) this._pollIn(next);
    }, ms);
  }

  stop() {
    this.running = false;
    this._failing = false;
    clearTimeout(this._lingerTimer);
    this._timers.forEach(clearInterval);
    this._timers = [];
    this._comparison?.stop();
    clearTimeout(this._pollTimer);
    clearTimeout(this._socketRetry);
    this._socketRetry = null;
    const socket = this._socket;
    this._socket = null;
    socket?.close();
    this._books.clear();
    this._pending.clear();
  }

  // ---- Live prices (WebSocket) ----------------------------------------------

  /** Follow exactly the tokens on screen, changing the subscription in place. */
  _follow() {
    if (!this.running) return;
    const wanted = new Map();
    for (const event of this.events) {
      const followed = new Set([headlineOutcome(event), ...event.outcomes].slice(0, LIVE_OUTCOMES + 1));
      for (const o of followed) if (o.token) wanted.set(o.token, o.key);
    }
    const added = [...wanted.keys()].filter((t) => !this._books.has(t));
    const removed = [...this._books.keys()].filter((t) => !wanted.has(t));
    for (const t of removed) this._books.delete(t);
    for (const t of added) this._books.set(t, { key: wanted.get(t), bid: null, ask: null, last: null });

    if (!this._socket) {
      this._openSocket();
    } else if (this._socket.readyState === 1) {
      if (added.length) this._socket.send(JSON.stringify({ operation: 'subscribe', assets_ids: added }));
      if (removed.length) this._socket.send(JSON.stringify({ operation: 'unsubscribe', assets_ids: removed }));
    }
  }

  _openSocket() {
    if (!this.running || this._socket || this._books.size === 0) return;
    clearTimeout(this._socketRetry); // a new snapshot can get here before the retry does
    // Whatever the books said before the connection dropped may no longer hold.
    for (const book of this._books.values()) Object.assign(book, { bid: null, ask: null, last: null });
    const socket = new this.WebSocketClass(MARKET_WS);
    this._socket = socket;
    this._heardAt = Date.now();

    socket.onopen = () => {
      socket.send(JSON.stringify({ type: 'market', assets_ids: [...this._books.keys()], initial_dump: false }));
    };
    socket.onmessage = ({ data }) => {
      this._heardAt = Date.now();
      this._socketDelay = 1_000;
      this._onMarketMessage(data);
    };
    socket.onerror = () => {}; // always followed by onclose
    socket.onclose = () => {
      if (this._socket !== socket) return; // replaced or stopped on purpose
      this._socket = null;
      if (!this.running) return;
      this._socketRetry = setTimeout(() => this._openSocket(), this._socketDelay);
      this._socketDelay = Math.min(this._socketDelay * 2, 60_000);
    };
  }

  _onMarketMessage(data) {
    if (typeof data !== 'string' || data === 'PONG') return;
    let messages;
    try {
      messages = [JSON.parse(data)].flat();
    } catch {
      return;
    }
    for (const m of messages) {
      if (m.event_type === 'price_change') {
        for (const c of m.price_changes ?? []) {
          this._quote(c.asset_id, { bid: num(c.best_bid), ask: num(c.best_ask) });
        }
      } else if (m.event_type === 'last_trade_price') {
        this._quote(m.asset_id, { last: num(m.price) });
      }
    }
  }

  _quote(token, quote) {
    const book = this._books.get(token);
    if (!book) return;
    for (const [side, value] of Object.entries(quote)) if (value !== null) book[side] = value;
    const price = bookPrice(book);
    if (price !== null) this._pending.set(book.key, price);
  }

  _flush() {
    const moved = {};
    for (const [key, price] of this._pending) {
      const outcome = this._outcomes.get(key);
      if (!outcome || Math.abs(outcome.price - price) < MIN_MOVE) continue;
      const rounded = Math.round(price * 10_000) / 10_000;
      movePrice(outcome, rounded);
      moved[key] = rounded;
    }
    this._pending.clear();
    if (Object.keys(moved).length > 0) this._broadcast('prices', moved);
  }

  _keepAlive() {
    // Comment lines keep idle streams open through the proxies in front of us.
    for (const res of this.viewers) res.write(': keep-alive\n\n');
    if (this._socket?.readyState !== 1) return;
    if (Date.now() - this._heardAt > SILENCE_MS) {
      const socket = this._socket;
      this._socket = null;
      socket.close();
      this._openSocket();
    } else {
      this._socket.send('PING');
    }
  }

  // ---- History --------------------------------------------------------------

  /** One week of hourly prices for the headline outcome of every event. */
  async history() {
    this._historyLoad ??= this._loadHistory().finally(() => { this._historyLoad = null; });
    // Known markets are refreshed in the background; only a new one is worth waiting for.
    const complete = this.events.every((e) => !headlineOutcome(e).token || this._history.has(headlineOutcome(e).key));
    if (!complete) await Promise.race([this._historyLoad, setTimeoutAsync(HISTORY_WAIT_MS, null, { ref: false })]);

    const t0 = weekStart();
    const series = {};
    for (const event of this.events) {
      const { key } = headlineOutcome(event);
      const entry = this._history.get(key);
      if (entry?.points.length) series[key] = resampleHourly(entry.points, t0);
    }
    return { t0, step: HOUR, series };
  }

  /**
   * The API leaves out stretches where the price didn't move, so a week can start
   * with a gap (or be all gap). Ask what the price was back then; a market that
   * didn't exist yet has no answer, and its history really does start later.
   */
  async _loadPoints(token) {
    const { data: points } = await this.getJSON(`${HISTORY}?token_id=${token}&interval=1w&bucket_seconds=${HOUR}`);
    const start = weekStart();
    if (points[0]?.timestamp <= start) return points;
    const { data: before } = await this.getJSON(`${HISTORY}?token_id=${token}&as_of=${start}`);
    return [...before, ...points];
  }

  async _loadHistory() {
    const current = new Map();
    for (const event of this.events) {
      const { key, token } = headlineOutcome(event);
      if (token) current.set(key, token);
    }
    for (const key of this._history.keys()) if (!current.has(key)) this._history.delete(key);

    const queue = [...current].filter(([key]) => Date.now() - (this._history.get(key)?.at ?? 0) > HISTORY_MS);
    let failed = 0;
    const worker = async () => {
      while (queue.length > 0) {
        const [key, token] = queue.shift();
        try {
          this._history.set(key, { at: Date.now(), points: await this._loadPoints(token) });
        } catch {
          failed++;
          const { points = [] } = this._history.get(key) ?? {};
          this._history.set(key, { at: Date.now() - HISTORY_MS + HISTORY_RETRY_MS, points });
        }
      }
    };
    await Promise.all(Array.from({ length: HISTORY_PARALLEL }, worker));
    this._fillChanges();
    if (failed > 0) this.log.error(`Price history: ${failed} of ${current.size} requests failed`);
  }

  /** Polymarket leaves the change over the past day out for some markets; the history has it. */
  _fillChanges() {
    const dayAgo = Date.now() / 1000 - 24 * HOUR;
    for (const event of this.events) {
      const outcome = headlineOutcome(event);
      if (outcome.change !== null || outcome.price === null) continue;
      const then = this._history.get(outcome.key)?.points.findLast((p) => p.timestamp <= dayAgo);
      if (then) outcome.change = outcome.price - then.price;
    }
  }

  // ---- Pictures -------------------------------------------------------------

  /**
   * The picture of a market on the wall as { type, body }, or null. They are passed on
   * from here because Polymarket's storage doesn't let other sites use them in 3D.
   */
  async picture(key) {
    const entry = this._pictures.get(key);
    if (!entry || Date.now() - entry.failedAt < PICTURE_RETRY_MS) return null;
    entry.load ??= this._loadPicture(entry.source);
    try {
      return await entry.load;
    } catch (err) {
      if (entry.load) this.log.error('Picture failed:', err.message);
      entry.load = null;
      entry.failedAt = Date.now();
      return null;
    }
  }

  /** Originals can be over a megabyte, so ask for Polymarket's own small version first. */
  async _loadPicture(source) {
    try {
      return await this.getPicture(PICTURE_RESIZER + encodeURIComponent(source));
    } catch {
      return this.getPicture(source);
    }
  }
}
