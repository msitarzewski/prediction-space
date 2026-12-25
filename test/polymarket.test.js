import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTags, normalizeEvent, headlineOutcome, bookPrice, formatPercent, formatChange, timeUntil, timing, formatVolume, MarketFeed,
} from '../src/data/polymarket.js';

const market = (id, over = {}) => ({
  id,
  outcomes: '["Yes", "No"]',
  outcomePrices: '["0.4", "0.6"]',
  clobTokenIds: `["${id}-yes", "${id}-no"]`,
  active: true,
  closed: false,
  volume: '100',
  volume24hr: 10,
  ...over,
});
const event = (markets, over = {}) => ({ id: 1, title: 'T', slug: 't', tags: [], markets, ...over });
const tags = (...labels) => labels.map((label) => ({ label }));

test('categories come from whole tags, wherever they are in the list', () => {
  assert.equal(classifyTags(tags('Ends Dec 31', 'Politics', 'Trump')), 'politics');
  assert.equal(classifyTags(tags('Ukraine Peace Deal', 'Geopolitics')), 'world');
  assert.equal(classifyTags(tags('Games', 'Boxing', 'Sports')), 'sports');
  assert.equal(classifyTags(tags('Trump', 'Fed')), 'finance');
  assert.equal(classifyTags(tags('John McEntee')), 'other');
  assert.equal(classifyTags(undefined), 'other');
});

test('a single yes/no market is known by its Yes price', () => {
  const e = normalizeEvent(event([market('a', { outcomePrices: '["0.02", "0.98"]', oneDayPriceChange: -0.03 })]));
  assert.equal(e.binary, true);
  assert.deepEqual(headlineOutcome(e), { key: 'a:0', name: 'Yes', price: 0.02, change: -0.03, token: 'a-yes' });
});

test('settled and inactive sub-markets never lead', () => {
  const e = normalizeEvent(event([
    market('hit', { groupItemTitle: '↑ 85,000', outcomePrices: '["1", "0"]', closed: true }),
    market('blank', { groupItemTitle: 'Person AB', outcomePrices: undefined, active: false }),
    market('low', { groupItemTitle: '↓ 40,000', outcomePrices: '["0.1", "0.9"]' }),
    market('high', { groupItemTitle: '↑ 95,000', outcomePrices: '["0.3", "0.7"]' }),
  ]));
  assert.deepEqual(e.outcomes.map((o) => o.name), ['↑ 95,000', '↓ 40,000']);
  assert.equal(e.volume24hr, 40, 'volume still covers the whole event');
});

test('a game shows who is winning, not its prop bets', () => {
  const props = [
    market('ou', { outcomes: '["Over", "Under"]', outcomePrices: '["0.9995", "0.0005"]', sportsMarketType: 'totals' }),
    market('ml', {
      outcomes: '["Texans", "Eagles"]', outcomePrices: '["0.275", "0.725"]', sportsMarketType: 'moneyline', oneDayPriceChange: 0.1,
    }),
  ];
  const e = normalizeEvent(event(props));
  assert.deepEqual(e.outcomes.map((o) => [o.name, o.price, o.change]), [['Eagles', 0.725, -0.1], ['Texans', 0.275, 0.1]]);

  props[1].closed = true;
  assert.equal(normalizeEvent(event(props)), null, 'finished game');
});

test('an event made only of prop bets is dropped', () => {
  assert.equal(normalizeEvent(event([market('p', { sportsMarketType: 'player_points' })])), null);
});

test('the last open option keeps its name', () => {
  const e = normalizeEvent(event([
    market('nov', { groupItemTitle: 'November 30', closed: true }),
    market('dec', { groupItemTitle: 'December 31' }),
  ]));
  assert.equal(e.binary, false);
  assert.equal(headlineOutcome(e).name, 'December 31');
});

test('a ladder is known by the rung in play, and that rung is always listed', () => {
  const rungs = [0.999, 0.998, 0.997, 0.99, 0.98, 0.97, 0.96, 0.95, 0.9, 0.62, 0.31, 0.02];
  const e = normalizeEvent(event(rungs.map((p, i) => market(`r${i}`, {
    groupItemTitle: `${30 + i},000`, outcomePrices: JSON.stringify([p, 1 - p]),
  }))));
  assert.equal(headlineOutcome(e).name, '39,000');
  assert.equal(e.outcomes.length, 8);
  assert.equal(e.moreOutcomes, 4);
});

test('with no favourite, the front-runner leads', () => {
  const e = normalizeEvent(event([0.2, 0.3, 0.1].map((p, i) => market(`c${i}`, {
    groupItemTitle: `Candidate ${i}`, outcomePrices: JSON.stringify([p, 1 - p]),
  }))));
  assert.equal(headlineOutcome(e).name, 'Candidate 1');
});

test('events with nothing open or priced are dropped', () => {
  assert.equal(normalizeEvent(event([])), null);
  assert.equal(normalizeEvent(event([market('a', { closed: true })])), null);
  assert.equal(normalizeEvent(event([market('a', { outcomePrices: 'not json' })])), null);
});

test('order book price is the midpoint unless the spread is wide', () => {
  assert.equal(bookPrice({ bid: 0.4, ask: 0.44, last: 0.9 }), 0.42000000000000004);
  assert.equal(bookPrice({ bid: 0.1, ask: 0.9, last: 0.3 }), 0.3);
  assert.equal(bookPrice({ bid: null, ask: 0.9, last: null }), null);
});

test('numbers never claim more certainty than the price', () => {
  assert.equal(formatPercent(0.004), '<1%');
  assert.equal(formatPercent(0.996), '>99%');
  assert.equal(formatPercent(0.725), '73%');
  assert.equal(formatPercent(null), '–');
  assert.equal(formatChange(0.031), '▲3');
  assert.equal(formatChange(-0.2), '▼20');
  assert.equal(formatChange(0.004), '');
  assert.equal(formatChange(null), '');
});

test('time left reads naturally', () => {
  const now = Date.parse('2027-01-01T00:00:00Z');
  const left = (h) => timeUntil(new Date(now + h * 3_600_000).toISOString(), now);
  assert.deepEqual([left(-1), left(0.5), left(1), left(30), left(72), left(24 * 365)],
    ['', '30 minutes', '1 hour', '30 hours', '3 days', '12 months']);
  assert.equal(timeUntil('nope', now), '');
});

test('games say whether they have started', () => {
  const now = Date.parse('2027-01-01T00:00:00Z');
  const game = (price, startsAt) => ({ headline: 'a', outcomes: [{ key: 'a', price }], startsAt, endDate: startsAt });
  assert.equal(timing(game(0.6, '2027-01-01T02:00:00Z'), now), 'Starts in 2 hours');
  assert.equal(timing(game(0.6, '2026-12-31T23:00:00Z'), now), 'In play');
  assert.equal(timing(game(0.999, '2026-12-31T20:00:00Z'), now), 'Awaiting result');
  assert.equal(timing({ ...game(0.6, null), endDate: '2027-01-03T12:00:00Z' }, now), '3 days left');
  assert.equal(timing({ ...game(0.6, null), endDate: null }, now), 'No end date');
});

test('volume switches unit before it rounds to a thousand', () => {
  assert.deepEqual([12, 999.7, 1_234, 999_960, 2_500_000].map(formatVolume), ['$12', '$1.0K', '$1.2K', '$1.0M', '$2.5M']);
});

test('a malformed date is no date', () => {
  const market = { id: '1', active: true, closed: false, outcomes: '["Yes","No"]', outcomePrices: '["0.4","0.6"]', gameStartTime: 'soon' };
  const event = normalizeEvent({ id: 1, title: 'T', slug: 't', tags: [], endDate: 'later', markets: [market] });
  assert.deepEqual([event.startsAt, event.endDate], [null, null]);
});

// ---- Browser client ---------------------------------------------------------

function client(t, { history }) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2027-01-01') });
  const streams = [];
  t.mock.method(globalThis, 'fetch', async () => { history.asked++; return { ok: true, json: async () => history.reply }; });
  globalThis.EventSource = class extends EventTarget {
    constructor() { super(); streams.push(this); }
    close() { this.closed = true; }
    snapshot(events, stale = false) { this.dispatchEvent(Object.assign(new Event('snapshot'), { data: JSON.stringify({ events, stale }) })); }
  };
  t.after(() => { delete globalThis.EventSource; });
  const feed = new MarketFeed();
  const seen = { status: [], history: 0 };
  feed.addEventListener('status', (e) => seen.status.push(e.detail));
  feed.addEventListener('history', () => { seen.history++; });
  feed.start();
  const settle = () => new Promise((resolve) => { setImmediate(resolve); });
  return { feed, streams, seen, settle };
}
const live = (id) => ({ id, headline: `m${id}:0`, outcomes: [{ key: `m${id}:0`, price: 0.4, change: null }] });

test('a stream that goes silent is replaced, and old data is not called live', (t) => {
  const { feed, streams, seen } = client(t, { history: { asked: 0, reply: { series: {} } } });
  streams[0].snapshot([live(1)]);
  t.mock.timers.tick(4 * 60_000);
  streams[0].snapshot([live(1)]);
  t.mock.timers.tick(4 * 60_000);
  assert.deepEqual(seen.status, ['live', 'live']);
  t.mock.timers.tick(60_000);
  assert.equal(seen.status.at(-1), 'reconnecting');
  assert.equal(streams[0].closed, true);
  t.mock.timers.tick(2_000);
  assert.equal(streams.length, 2);
  streams[1].snapshot([live(1)], true);
  assert.equal(seen.status.at(-1), 'delayed');
  feed.stop();
  t.mock.timers.tick(3_600_000);
  assert.equal(streams.length, 2, 'stopped means stopped');
});

test('history is asked for again when a market is new or the reply was empty', async (t) => {
  const history = { asked: 0, reply: { series: {} } };
  const { feed, streams, seen, settle } = client(t, { history });
  t.mock.method(console, 'warn', () => {});
  streams[0].snapshot([live(1)]);
  await settle();
  assert.deepEqual([history.asked, seen.history], [1, 0], 'an empty reply never reaches the timeline');
  history.reply = { series: { 'm1:0': [0.4] } };
  streams[0].snapshot([live(1)]);
  await settle();
  streams[0].snapshot([live(1)]);
  await settle();
  assert.deepEqual([history.asked, seen.history], [2, 1]);
  streams[0].snapshot([live(1), live(2)]);
  await settle();
  assert.equal(history.asked, 3);
  feed.stop();
});
