/**
 * Comparison with Polymarket US (server side, off unless asked for)
 *
 * Polymarket runs a second exchange for the US, with its own traders and so its own
 * prices. Where it asks the same question as a market we show, this finds its answer.
 *
 * Its rulebook doesn't allow passing its data on without written permission, so this
 * is for looking at on your own machine until there is one.
 */

const US = 'https://gateway.polymarket.us/v1';

const LIST_MS = 10 * 60_000;    // which events exist changes slowly
const QUOTES_MS = 60_000;
const QUOTE_MAX_AGE_MS = 180_000;
const PAGE = 50;
const MAX_SPREAD = 0.03;        // any wider and the middle isn't much of a price
const HOUR_MS = 3_600_000;

// ---- Matching ---------------------------------------------------------------
//
// A wrong pair would show a disagreement that isn't there, so when in doubt there is none.

const OPEN = 'MARKET_STATUS_OPEN';
const GAME_TYPES = new Set(['SPORTS_MARKET_TYPE_MONEYLINE', 'SPORTS_MARKET_TYPE_DRAWABLE_OUTCOME']);
const isGame = (event) => event.markets.some((m) => GAME_TYPES.has(m.sportsMarketTypeV2));

const plain = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** An outcome's name without the ways the two exchanges write it differently. */
export function nameKey(name) {
  const key = plain(name)
    .replace('(reg. time)', '')
    .replace(/(?<=[a-z])\./g, '')       // J.D. Vance, JD Vance
    .replace(/[^a-z0-9.$%+<>↑↓-]+/g, ' ')
    .replace(/^ ?by /, '')              // By June 30, 2027
    .trim();
  return /^(draw|tie)\b/.test(key) ? 'draw' : key;
}

const SMALL_WORDS = new Set([
  'a', 'an', 'the', 'of', 'in', 'on', 'by', 'as', 'that', 'to', 'is', 'has', 'have', 'will', 'which', 'who', 'us', 'announced',
]);

/** What a title asks: its words in any order, with the years apart. */
function question(title) {
  const words = plain(title).replace(/(?<=[a-z])\./g, '').match(/[a-z0-9]+/g) ?? [];
  const years = words.filter((w) => /^20\d\d$/.test(w));
  const rest = words.filter((w) => !years.includes(w) && !SMALL_WORDS.has(w))
    .map((w) => (w === 'best' ? '1' : w.length > 3 ? w.replace(/s$/, '') : w));
  return { words: [...new Set(rest)].sort().join(' '), years: years.sort().join(' ') };
}

// The end of a year in New York is already the next one in UTC
const lastYear = (event) => String(new Date(new Date(event.endDate) - 12 * HOUR_MS).getUTCFullYear());

function sameQuestion(ours, theirs) {
  const a = question(ours.title);
  const b = question(theirs.title);
  if (!a.words || a.words !== b.words) return false;
  if (a.years && b.years) return a.years === b.years;
  // One leaves the year out: then it has to be the year that market ends
  if (a.years || b.years) return (a.years || lastYear(ours)) === (b.years || lastYear(theirs));
  // Both do: the outcomes are dates themselves, or the two have to end together
  return ours.outcomes.some((o) => /\b20\d\d$/.test(o.name))
    || Math.abs(new Date(ours.endDate) - new Date(theirs.endDate)) < 7 * 24 * HOUR_MS;
}

const league = (slug) => slug.split('-')[0];

function sameGame(ours, theirs) {
  const apart = Math.abs(new Date(ours.startsAt) - new Date(theirs.startTime));
  if (!(apart <= 3 * HOUR_MS)) return false;
  // The Panthers and the Jets play each other in football and in hockey
  const [a, b] = [league(ours.slug), league(theirs.slug)];
  return a.startsWith(b) || b.startsWith(a);
}

/** Name -> { market, long }: where to find each outcome, and on which side of the market. */
function outcomesOf(event) {
  const found = new Map();
  const game = isGame(event);
  for (const market of event.markets) {
    if (market.status !== OPEN || (game && !GAME_TYPES.has(market.sportsMarketTypeV2))) continue;
    const sides = market.marketSides ?? [];
    const yesNo = sides.some((s) => s.description === 'Yes');
    for (const side of yesNo ? sides.filter((s) => s.long) : sides) {
      const names = [yesNo ? market.title : side.description, side.team?.name, side.team?.alias];
      for (const key of new Set(names.filter(Boolean).map(nameKey))) {
        // Two outcomes that go by one name can't be told apart
        found.set(key, found.has(key) ? null : { market: market.slug, long: Boolean(side.long) });
      }
    }
  }
  return found;
}

/**
 * Pair our events with the ones on Polymarket US that ask the same question:
 * event id -> { slug, outcomes: our outcome key -> { market, long } }.
 */
export function matchEvents(ours, theirs) {
  const candidates = theirs.map((event) => ({ event, game: isGame(event), outcomes: outcomesOf(event) }));
  const pairs = new Map();
  for (const event of ours) {
    if (event.binary) continue; // its deadline is only in the wording, which can't be checked
    const matches = [];
    for (const other of candidates) {
      if (Boolean(event.startsAt) !== other.game) continue;
      if (!(other.game ? sameGame(event, other.event) : sameQuestion(event, other.event))) continue;
      const outcomes = new Map(event.outcomes.map((o) => [o.key, other.outcomes.get(nameKey(o.name))]).filter(([, o]) => o));
      const enough = other.game ? event.outcomes.length : Math.max(Math.floor(event.outcomes.length / 2), 2);
      if (outcomes.size >= enough) matches.push({ slug: other.event.slug, outcomes });
    }
    if (matches.length === 1) pairs.set(event.id, matches[0]);
  }
  return pairs;
}

/** The chance a quote stands for: the middle between the best offers, if they are close. */
export function quotedChance({ bestBidQuote, bestAskQuote, status }) {
  if (status !== OPEN || (!bestBidQuote && !bestAskQuote)) return null;
  const bid = Number(bestBidQuote?.value ?? 0);
  const ask = Number(bestAskQuote?.value ?? 1);
  return ask >= bid && ask - bid <= MAX_SPREAD + 1e-9 ? (bid + ask) / 2 : null;
}

// ---- Keeping up -------------------------------------------------------------

/**
 * Adds to our events what Polymarket US says: `us: { slug }` on the event and
 * `us: chance | null` on each outcome it has. Trouble there never touches the rest.
 */
export class Comparison {
  /** onPairs: other events are compared than before. onPrices: { outcome key: chance | null }. */
  constructor({ getJSON, log, onPairs, onPrices }) {
    this.getJSON = getJSON;
    this.log = log;
    this.onPairs = onPairs;
    this.onPrices = onPrices;
    this._events = [];
    this._theirs = [];
    this._listedAt = 0;
    this._pairs = new Map();
    this._quotes = new Map(); // market slug -> { chance, at }
    this._running = false;
    this._busy = false;
    this._again = false;      // something new to price turned up while busy
    this._timer = null;
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._run();
  }

  stop() {
    this._running = false;
    clearTimeout(this._timer);
  }

  /** Our events were replaced. */
  follow(events) {
    this._events = events;
    this._match();
    this._fill();
    if (this._running && this._markets().some((slug) => !this._quotes.has(slug))) this._run();
  }

  async _run() {
    this._again = this._busy;
    if (this._busy) return;
    this._busy = true;
    clearTimeout(this._timer);
    const steps = [() => this._loadQuotes()];
    if (Date.now() - this._listedAt > LIST_MS) steps.unshift(() => this._list());
    for (const step of steps) {
      try {
        await step();
      } catch (err) {
        this.log.error('Polymarket US failed:', err.message);
      }
    }
    this._publish(); // lets go of quotes that have become too old
    this._busy = false;
    if (this._running) this._timer = setTimeout(() => this._run(), this._again ? 0 : QUOTES_MS);
  }

  async _list() {
    const now = Date.now();
    const iso = (ms) => encodeURIComponent(new Date(ms).toISOString());
    const byVolume = `${US}/events?active=true&closed=false&orderBy=volume&orderDirection=desc&limit=${PAGE}`;
    const pages = await Promise.all([
      this.getJSON(byVolume),
      this.getJSON(`${byVolume}&offset=${PAGE}`),
      this.getJSON(`${byVolume}&startTimeMin=${iso(now - 3 * HOUR_MS)}&startTimeMax=${iso(now + 48 * HOUR_MS)}`),
    ]);
    this._theirs = [...new Map(pages.flatMap((page) => page.events).map((e) => [e.slug, e])).values()];
    this._listedAt = now;
    if (this._match()) {
      this._fill();
      this.onPairs();
    }
  }

  /** Returns whether that changed what is compared with what. */
  _match() {
    const slugs = (pairs) => [...pairs].map(([id, { slug }]) => `${id} ${slug}`).sort().join();
    const before = slugs(this._pairs);
    this._pairs = matchEvents(this._events, this._theirs);
    return slugs(this._pairs) !== before;
  }

  /** The markets over there that have a price we want. */
  _markets() {
    return [...new Set([...this._pairs.values()].flatMap((p) => [...p.outcomes.values()].map((o) => o.market)))];
  }

  async _loadQuotes() {
    const wanted = this._markets();
    for (const slug of this._quotes.keys()) if (!wanted.includes(slug)) this._quotes.delete(slug);
    const pages = [];
    for (let i = 0; i < wanted.length; i += PAGE) pages.push(wanted.slice(i, i + PAGE));
    // Many markets in one request: asking for them one by one is more than it allows
    await Promise.all(pages.map(async (slugs) => {
      const query = slugs.map((slug) => `slug=${encodeURIComponent(slug)}`).join('&');
      const { markets } = await this.getJSON(`${US}/markets?limit=${PAGE}&${query}`);
      for (const market of markets) this._quotes.set(market.slug, { chance: quotedChance(market), at: Date.now() });
    }));
  }

  _publish() {
    const changed = this._fill();
    if (Object.keys(changed).length > 0) this.onPrices(changed);
  }

  /** Write what is known onto our events. Returns the outcomes for which that is new. */
  _fill() {
    const changed = {};
    for (const event of this._events) {
      const pair = this._pairs.get(event.id);
      if (pair) event.us = { slug: pair.slug };
      else delete event.us;
      for (const outcome of event.outcomes) {
        const other = pair?.outcomes.get(outcome.key);
        const quote = other && this._quotes.get(other.market);
        const known = quote && quote.chance !== null && Date.now() - quote.at < QUOTE_MAX_AGE_MS;
        const chance = known ? Math.round((other.long ? quote.chance : 1 - quote.chance) * 10_000) / 10_000 : null;
        if ((outcome.us ?? null) !== chance) changed[outcome.key] = chance;
        if (other) outcome.us = chance;
        else delete outcome.us;
      }
    }
    return changed;
  }
}
