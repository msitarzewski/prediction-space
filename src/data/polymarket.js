/**
 * Polymarket data model + live client
 *
 * Shared by both sides, with no dependencies:
 *   - the server (feed.js) uses the pure functions to shape raw Gamma API events
 *   - the browser uses MarketFeed to receive snapshots and live prices
 */

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

// Whole-tag matches only. Substring matching puts "Ukraine" in tech, because of "ai".
// The colors are for titles, always next to the written name: eight can't all be told
// apart with every kind of color vision. They stay clear of the blue of the odds and
// the orange of movement.
export const CATEGORIES = [
  { key: 'politics', label: 'Politics', color: '#ff748b', tags: ['politics', 'elections', 'us election', 'world elections', 'global elections', 'trump', 'trump cabinet', 'congress', 'primaries', 'mentions'] },
  { key: 'world',    label: 'World',    color: '#4cc8bb', tags: ['geopolitics', 'world', 'middle east', 'military strikes', 'iran', 'israel', 'ukraine', 'russia', 'china', 'venezuela', 'cuba', 'nato', 'europe'] },
  { key: 'sports',   label: 'Sports',   color: '#39fd9e', tags: ['sports', 'games', 'nfl', 'nba', 'mlb', 'nhl', 'mls', 'cfb', 'soccer', 'football', 'basketball', 'boxing', 'ufc', 'tennis', 'golf', 'esports', 'cricket', 'formula 1'] },
  { key: 'crypto',   label: 'Crypto',   color: '#e3df41', tags: ['crypto', 'crypto prices', 'bitcoin', 'ethereum', 'solana', 'xrp', 'token launch', 'fdv', 'pre-market'] },
  { key: 'finance',  label: 'Finance',  color: '#b0a11b', tags: ['finance', 'fed', 'fomc', 'fed rates', 'stocks', 'earnings', 'ipos', 'commodities', 'economy', 'business'] },
  { key: 'tech',     label: 'Tech',     color: '#d06fed', tags: ['tech', 'big tech', 'ai', 'openai', 'nvidia'] },
  { key: 'science',  label: 'Science',  color: '#a0f2f4', tags: ['science', 'weather', 'climate', 'climate & weather', 'climate & science', 'space', 'aliens', 'health'] },
  { key: 'culture',  label: 'Culture',  color: '#e8aced', tags: ['culture', 'pop culture', 'movies', 'music', 'awards', 'celebrities', 'gaming', 'tweet markets', 'christmas'] },
  { key: 'other',    label: 'Other',    color: '#a3aec8', tags: [] },
];

// These describe the subject outright, so they win wherever they sit in the tag list.
const DECISIVE_TAGS = new Map([
  ['sports', 'sports'], ['crypto', 'crypto'], ['fed', 'finance'], ['weather', 'science'], ['christmas', 'culture'],
]);
const TAG_TO_CATEGORY = new Map(CATEGORIES.flatMap((c) => c.tags.map((t) => [t, c.key])));

/** Pick a category from Gamma tags (objects with a label, or plain strings). */
export function classifyTags(tags) {
  const labels = (Array.isArray(tags) ? tags : [])
    .map((t) => String(t?.label ?? t?.slug ?? t ?? '').trim().toLowerCase());
  for (const l of labels) if (DECISIVE_TAGS.has(l)) return DECISIVE_TAGS.get(l);
  for (const l of labels) if (TAG_TO_CATEGORY.has(l)) return TAG_TO_CATEGORY.get(l);
  return 'other';
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

export const MAX_OUTCOMES = 8;

function toNumber(value) {
  const n = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

function parseList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isYesNo(names) {
  return names.length === 2
    && String(names[0]).toLowerCase() === 'yes'
    && String(names[1]).toLowerCase() === 'no';
}

const isOpen = (m) => m.active !== false && !m.closed && !m.archived;

/**
 * The markets that answer the event's own question.
 *
 * Settled sub-markets are dropped: a price level Bitcoin hit in March sits at
 * 100% forever and would otherwise look like the leading outcome. A game also
 * carries hundreds of prop bets, so only its moneyline counts, and an event made
 * of nothing but prop bets has no question of its own.
 */
function headlineMarkets(markets) {
  const isGame = markets.some((m) => m.sportsMarketType);
  return markets.filter((m) => isOpen(m) && (!isGame || m.sportsMarketType === 'moneyline'));
}

/**
 * Which outcome (sorted by price, highest first) an event is known by: the least
 * likely one that is still more likely than not, or the front-runner if none is.
 *
 * When only one outcome can win, that is simply the favourite. On a ladder such
 * as "Bitcoin above ___" it is the rung in play, not a trivial one at 100%.
 */
function headlineIndex(outcomes) {
  const likely = outcomes.filter((o) => o.price >= 0.5).length;
  return Math.max(likely - 1, 0);
}

/** ISO date, or null for a missing or malformed one. */
function toDate(value) {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Shape a raw Gamma event into what the app draws, or null when nothing in it
 * is still open. Outcomes are sorted by price; `headline` is the key of the one
 * the event is known by, and it holds until the next snapshot so that labels
 * don't flicker while live prices cross.
 */
export function normalizeEvent(raw) {
  const markets = Array.isArray(raw.markets) ? raw.markets : [];
  const headline = headlineMarkets(markets);

  let binary = false;
  const outcomes = headline.flatMap((m) => {
    const names = parseList(m.outcomes);
    const prices = parseList(m.outcomePrices);
    const tokens = parseList(m.clobTokenIds);
    const change = toNumber(m.oneDayPriceChange);
    const outcome = (name, i) => ({
      key: `${m.id}:${i}`,
      name: String(name),
      price: toNumber(prices[i]),
      change: change === null ? null : (i === 0 ? change : -change),
      token: tokens[i] ?? null,
    });

    if (isYesNo(names)) {
      if (markets.length === 1 || (headline.length === 1 && !m.groupItemTitle)) {
        binary = true;
        return [outcome('Yes', 0)];
      }
      return [outcome(m.groupItemTitle || m.question || 'Yes', 0)];
    }
    return names.map(outcome);
  }).filter((o) => o.price !== null);

  if (outcomes.length === 0) return null;
  outcomes.sort((a, b) => b.price - a.price);
  const index = headlineIndex(outcomes);
  const start = Math.max(Math.min(index - 3, outcomes.length - MAX_OUTCOMES), 0);

  const sum = (field) => markets.reduce((total, m) => total + (toNumber(m[field]) ?? 0), 0);

  return {
    id: String(raw.id),
    title: raw.title || '',
    slug: raw.slug || '',
    category: classifyTags(raw.tags),
    picture: raw.icon || raw.image || null,
    volume24hr: sum('volume24hr'),
    totalVolume: sum('volume'),
    endDate: toDate(raw.endDate),
    startsAt: toDate(headline[0].gameStartTime),
    binary,
    headline: outcomes[index].key,
    outcomes: outcomes.slice(start, start + MAX_OUTCOMES),
    moreOutcomes: Math.max(outcomes.length - MAX_OUTCOMES, 0),
  };
}

/** The outcome an event is known by. See headlineIndex. */
export function headlineOutcome(event) {
  return event.outcomes.find((o) => o.key === event.headline);
}

/**
 * Price from an order book, the way Polymarket shows it: the midpoint, unless
 * the spread is wider than 10 cents, when the last trade is more honest.
 */
export function bookPrice({ bid, ask, last }) {
  if (bid != null && ask != null && ask >= bid && ask - bid <= 0.1) return (bid + ask) / 2;
  return last ?? null;
}

/** Has a game begun? Always false for anything that isn't one. */
export function inPlay(event, now = Date.now()) {
  return Boolean(event.startsAt) && new Date(event.startsAt) <= now;
}

/**
 * The chance of the headline outcome on Polymarket US, or null when there is nothing
 * to compare. Its prices arrive up to a minute and a half late, so during a game they
 * would only show who scored in the meantime.
 */
export function chanceInUS(event, now = Date.now()) {
  return inPlay(event, now) ? null : headlineOutcome(event).us ?? null;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function formatPercent(price) {
  if (price == null) return '–';
  const pct = price * 100;
  if (pct > 0 && pct < 1) return '<1%';
  if (pct > 99 && pct < 100) return '>99%';
  return `${Math.round(pct)}%`;
}

/** Signed change in whole percentage points with an arrow, or '' when it rounds to zero. */
export function formatChange(change) {
  const points = Math.round((change ?? 0) * 100);
  if (points === 0) return '';
  return `${points > 0 ? '▲' : '▼'}${Math.abs(points)}`;
}

/** How far the other exchange is from ours, in words that agree with the two numbers next to them. */
export function formatGap(price, other) {
  if (formatPercent(price) === formatPercent(other)) return 'about the same';
  const points = Math.round(other * 100) - Math.round(price * 100);
  if (points === 0) return 'about the same';
  return `${Math.abs(points)} point${Math.abs(points) === 1 ? '' : 's'} ${points > 0 ? 'higher' : 'lower'}`;
}

export function formatVolume(v) {
  if (v == null) return '–';
  if (v >= 999_950) return `$${(v / 1_000_000).toFixed(1)}M`; // from here on, "$1000.0K"
  if (v >= 999.5) return `$${(v / 1_000).toFixed(1)}K`;
  return `$${Math.round(v)}`;
}

/** Where an event stands: time left, or for a game whether it has started. */
export function timing(event, now = Date.now()) {
  const settled = headlineOutcome(event).price >= 0.99;
  if (event.startsAt) {
    const wait = timeUntil(event.startsAt, now);
    if (wait) return `Starts in ${wait}`;
    return settled ? 'Awaiting result' : 'In play';
  }
  if (!event.endDate) return 'No end date';
  const left = timeUntil(event.endDate, now);
  return left ? `${left} left` : 'Awaiting result';
}

/** Time from now in words, or '' once it has passed. */
export function timeUntil(dateStr, now = Date.now()) {
  const ms = new Date(dateStr) - now;
  if (!(ms > 0)) return '';
  const plural = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  const hours = ms / 3_600_000;
  if (hours < 1) return plural(Math.max(Math.round(hours * 60), 1), 'minute');
  if (hours < 48) return plural(Math.round(hours), 'hour');
  const days = hours / 24;
  if (days < 60) return plural(Math.round(days), 'day');
  return plural(Math.round(days / 30.4), 'month');
}

// ---------------------------------------------------------------------------
// Browser client
// ---------------------------------------------------------------------------

const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const HISTORY_REFRESH_MS = 15 * 60_000;
const SILENCE_MS = 5 * 60_000; // snapshots come every two minutes

/**
 * MarketFeed
 *
 * One server-sent-events stream carrying full snapshots and live price changes.
 *   "update"   — a new set of events             { events, stale }
 *   "tick"     — prices moved                    { changed: Map<eventId, delta> }
 *   "compared" — Polymarket US prices moved      { changed: Set<eventId> }
 *   "history"  — hourly prices for the past week { t0, step, series }
 *   "status"   — 'live' | 'delayed' (the server can't reach Polymarket) | 'reconnecting'
 */
export class MarketFeed extends EventTarget {
  constructor(baseUrl = '/api') {
    super();
    this.baseUrl = baseUrl;
    this.events = [];
    this._source = null;
    this._retryTimer = null;
    this._retryMs = RETRY_MIN_MS;
    this._byKey = new Map(); // outcome key -> { event, outcome }
    this._historyAt = 0;
    this._historyKeys = new Set(); // headline outcomes the history was asked for
    this._silenceTimer = null;
  }

  start() {
    if (this._source || this._retryTimer) return;
    this._connect();
  }

  stop() {
    clearTimeout(this._retryTimer);
    clearTimeout(this._silenceTimer);
    this._retryTimer = null;
    this._source?.close();
    this._source = null;
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  _connect() {
    const source = new EventSource(`${this.baseUrl}/stream`);
    this._source = source;

    const reconnect = () => {
      this._emit('status', 'reconnecting');
      this.stop();
      this._retryTimer = setTimeout(() => {
        this._retryTimer = null;
        this._connect();
      }, this._retryMs);
      this._retryMs = Math.min(this._retryMs * 2, RETRY_MAX_MS);
    };
    // A connection can die without an error, and then nothing would ever arrive again.
    const heard = () => {
      clearTimeout(this._silenceTimer);
      this._silenceTimer = setTimeout(reconnect, SILENCE_MS);
    };
    heard();

    source.addEventListener('snapshot', (e) => {
      heard();
      this._retryMs = RETRY_MIN_MS;
      const { events, stale } = JSON.parse(e.data);
      this._emit('status', stale ? 'delayed' : 'live');
      this._setEvents(events, stale);
    });
    source.addEventListener('prices', (e) => this._applyPrices(JSON.parse(e.data)));
    source.addEventListener('us', (e) => this._applyUS(JSON.parse(e.data)));

    // The browser retries dropped streams by itself but gives up for good on an
    // HTTP error (a 502 during a deploy, say), so always reconnect on our terms.
    source.onerror = reconnect;
  }

  _setEvents(events, stale) {
    this.events = events;
    this._byKey.clear();
    for (const event of events) {
      for (const outcome of event.outcomes) this._byKey.set(outcome.key, { event, outcome });
    }
    this._emit('update', { events, stale });
    const isNew = events.some((e) => !this._historyKeys.has(e.headline));
    if (isNew || Date.now() - this._historyAt > HISTORY_REFRESH_MS) this._loadHistory();
  }

  _applyPrices(prices) {
    const changed = new Map();
    for (const [key, price] of Object.entries(prices)) {
      const hit = this._byKey.get(key);
      if (!hit) continue;
      const delta = price - hit.outcome.price;
      hit.outcome.price = price;
      if (hit.outcome.change != null) hit.outcome.change += delta;
      const previous = changed.get(hit.event.id) ?? 0;
      changed.set(hit.event.id, Math.max(previous, Math.abs(delta)));
    }
    if (changed.size > 0) this._emit('tick', { changed });
  }

  _applyUS(prices) {
    const changed = new Set();
    for (const [key, price] of Object.entries(prices)) {
      const hit = this._byKey.get(key);
      if (!hit) continue;
      hit.outcome.us = price;
      changed.add(hit.event.id);
    }
    if (changed.size > 0) this._emit('compared', { changed });
  }

  async _loadHistory() {
    this._historyAt = Date.now();
    this._historyKeys = new Set(this.events.map((e) => e.headline));
    try {
      const res = await fetch(`${this.baseUrl}/history`);
      if (!res.ok) throw new Error(`History ${res.status}`);
      const history = await res.json();
      if (Object.keys(history.series).length === 0) throw new Error('nothing in it');
      this._emit('history', history);
    } catch (err) {
      this._historyAt = 0; // try again with the next snapshot
      console.warn('Price history unavailable:', err.message);
    }
  }
}
