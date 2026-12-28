import test from 'node:test';
import assert from 'node:assert/strict';
import { Comparison, matchEvents, nameKey, quotedChance } from '../compare.js';
import { chanceInUS, formatGap } from '../src/data/polymarket.js';

// ---- Both exchanges, the way they write the same things ----------------------

const ours = (title, names, more = {}) => ({
  id: title, title, slug: 'some-market', endDate: '2028-11-08T04:59:00Z', startsAt: null, binary: false,
  headline: `${title}:0`, outcomes: names.map((name, i) => ({ key: `${title}:${i}`, name, price: 0.5 })), ...more,
});
const ourGame = (slug, startsAt, names) => ours(slug, names, { slug, startsAt });

const OPEN = 'MARKET_STATUS_OPEN';
const theirs = (slug, title, names, more = {}) => ({
  slug, title, endDate: '2028-11-08T04:59:00Z', startTime: '2026-08-13T16:00:00Z',
  markets: names.map((name) => ({
    slug: `${slug}:${name}`, title: name, status: OPEN, sportsMarketTypeV2: 'SPORTS_MARKET_TYPE_FUTURE',
    marketSides: [{ description: 'Yes', long: true }, { description: 'No', long: false }],
  })),
  ...more,
});
const theirGame = (slug, startTime, [first, second]) => theirs(slug, `${first} vs. ${second}`, [], {
  startTime,
  markets: [{
    slug: `aec-${slug}`, title: `${first} vs ${second}`, status: OPEN, sportsMarketTypeV2: 'SPORTS_MARKET_TYPE_MONEYLINE',
    marketSides: [first, second].map((name, i) => ({ description: name.split(' ').at(-1), long: i === 0, team: { name } })),
  }],
});
const paired = (our, their) => matchEvents([our], [their].flat()).get(our.id);

// ---- Matching ---------------------------------------------------------------

test('names are recognized however they are written', () => {
  for (const [a, b] of [
    ['J.D. Vance', 'JD Vance'], ['Jean-Luc Mélenchon', 'Jean-Luc Melenchon'], ['June 30, 2027', 'By June 30, 2027'],
    ['Draw (Aston Villa FC vs. Leeds United FC)', 'Tie (Reg. Time)'], ['Leeds United FC', 'Leeds United FC (Reg. Time)'],
  ]) assert.equal(nameKey(a), nameKey(b));
  assert.notEqual(nameKey('Miami (FL)'), nameKey('Miami (OH)'));
  assert.notEqual(nameKey('$4.50'), nameKey('$450'));
  assert.notEqual(nameKey('↑ 60,000'), nameKey('↓ 60,000'));
});

test('the same question is found under another title', () => {
  const people = ['JD Vance', 'Marco Rubio'];
  const pair = paired(ours('Republican Presidential Nominee 2028', ['J.D. Vance', 'Marco Rubio', 'Josh Hawley']),
    theirs('rep', '2028 Republican Presidential Nominee', people));
  assert.equal(pair.slug, 'rep');
  assert.deepEqual([...pair.outcomes.values()], [{ market: 'rep:JD Vance', long: true }, { market: 'rep:Marco Rubio', long: true }]);

  const ai = ours('Which company has best AI model end of 2026?', ['OpenAI', 'Google'], { endDate: '2027-01-01T04:59:00Z' });
  assert.ok(paired(ai, theirs('ai', 'Which Company Has #1 AI Model end of 2026?', ['OpenAI', 'Google'])));
  const oscars = ours('Oscars 2027: Best Picture Winner', ['The Odyssey', 'Dune'], { endDate: '2027-07-01T03:59:00Z' });
  assert.ok(paired(oscars, theirs('oscar', 'Oscar Winner: Best Picture', ['The Odyssey', 'Dune'], { endDate: '2027-03-15T03:59:00Z' })));
  const aliens = ours('Will the US confirm that aliens exist by...?', ['December 31, 2027', 'June 30, 2027', 'December 31']);
  assert.ok(paired(aliens, theirs('aliens', 'US Confirms That Aliens Exist?', ['December 31, 2027', 'June 30, 2027'], { endDate: '2027-01-01T04:59:00Z' })));
});

test('a question that only looks the same is left alone', () => {
  const names = ['OpenAI', 'Google'];
  const ai = ours('Which company has best AI model end of 2026?', names, { endDate: '2027-01-01T04:59:00Z' });
  const at = { endDate: '2027-01-01T04:59:00Z' };
  assert.equal(paired(ai, theirs('during', 'Which Companies will have #1 AI Model in 2026?', names, at)), undefined);
  assert.equal(paired(ai, theirs('coding', 'Which Company Has #1 AI Coding Model end of 2026?', names, at)), undefined);
  assert.equal(paired(ai, theirs('later', 'Which Company Has #1 AI Model end of 2027?', names, at)), undefined);
  assert.equal(paired(ai, theirs('others', 'Which Company Has #1 AI Model end of 2026?', ['Meta', 'xAI'], at)), undefined);

  const president = ours('Presidential Election Winner 2028', ['Jon Ossoff', 'Marco Rubio']);
  assert.equal(paired(president, theirs('party', '2028 US Presidential Election Winner (Party)', ['Jon Ossoff', 'Marco Rubio'])), undefined);
  assert.equal(paired(president, theirs('fr', '2027 French Presidential Election Winner', ['Jon Ossoff', 'Marco Rubio'])), undefined);

  const fed = ours('Fed Decision in January?', ['No change', '25 bps decrease'], { endDate: '2027-01-28T04:59:00Z' });
  const decision = (endDate) => theirs('fed', 'Fed Decision in January?', ['No change', '25 bps decrease'], { endDate });
  assert.ok(paired(fed, decision('2027-01-28T04:59:00Z')));
  assert.equal(paired(fed, decision('2028-01-27T04:59:00Z')), undefined, 'the same month of another year');
  assert.equal(paired(fed, [decision('2027-01-28T04:59:00Z'), decision('2027-01-27T04:59:00Z')]), undefined, 'one of two');
  assert.equal(paired(ours('Trump out as President before 2027?', ['Yes'], { binary: true }),
    theirs('trump', 'Trump out as President before 2027?', ['Yes'])), undefined);
});

test('games are found by teams, league and start, whatever their address says', () => {
  const names = ['Bengals', 'Colts'];
  const game = ourGame('nfl-cin-ind-2026-12-27', '2026-12-26T21:30:00.000Z', names);
  const teams = ['Cincinnati Bengals', 'Indianapolis Colts'];
  const pair = paired(game, theirGame('nfl-cin-ind-2026-12-26', '2026-12-26T21:30:00Z', teams));
  assert.deepEqual([...pair.outcomes.values()].map((o) => o.long), [true, false]);
  const swapped = paired(game, theirGame('nfl-ind-cin-2026-12-26', '2026-12-26T21:30:00Z', teams.toReversed()));
  assert.deepEqual([...swapped.outcomes.values()].map((o) => o.long), [false, true]);

  assert.equal(paired(game, theirGame('nfl-cin-ind-2027-01-02', '2027-01-02T21:30:00Z', teams)), undefined, 'the return game');
  assert.equal(paired(game, theirGame('nfl-cin-kc-2026-12-26', '2026-12-26T21:30:00Z', [teams[0], 'Kansas City Chiefs'])), undefined);
  const football = ourGame('nfl-car-nyj-2026-12-27', '2026-12-27T18:00:00.000Z', ['Panthers', 'Jets']);
  assert.equal(paired(football, theirGame('nhl-fla-wpg-2026-12-27', '2026-12-27T18:00:00Z', ['Florida Panthers', 'Winnipeg Jets'])), undefined);
});

test('a quote counts only when it is open and its offers are close', () => {
  const quote = (bid, ask, status = OPEN) => quotedChance({ bestBidQuote: bid && { value: bid }, bestAskQuote: ask && { value: ask }, status });
  assert.equal(quote('0.3100', '0.3200'), 0.315);
  assert.equal(quote(null, '0.0100'), 0.005);
  assert.equal(quote('0.9900', null), 0.995);
  assert.equal(quote('0.3000', '0.4000'), null);
  assert.equal(quote(null, null), null);
  assert.equal(quote('0.3100', '0.3200', 'MARKET_STATUS_SUSPENDED'), null);
});

// ---- Keeping up -------------------------------------------------------------

const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });

test('prices land on our outcomes, the second team getting the rest', async (t) => {
  const game = ourGame('nfl-cin-ind-2026-12-27', '2099-12-26T21:30:00.000Z', ['Bengals', 'Colts']);
  const other = theirGame('nfl-cin-ind-2026-12-26', '2099-12-26T21:30:00Z', ['Cincinnati Bengals', 'Indianapolis Colts']);
  let fail = false;
  let pairs = 0;
  const sent = [];
  const errors = [];
  const comparison = new Comparison({
    getJSON: async (url) => {
      if (fail) throw new Error('down');
      if (url.includes('/events')) return { events: [other] };
      return { markets: [{ slug: 'aec-nfl-cin-ind-2026-12-26', bestBidQuote: { value: '0.7900' }, bestAskQuote: { value: '0.8000' }, status: OPEN }] };
    },
    log: { error: (...args) => errors.push(args) },
    onPairs: () => { pairs += 1; },
    onPrices: (prices) => sent.push(prices),
  });
  t.after(() => comparison.stop());

  comparison.start(); // before there is anything to compare with, as when the first visitor arrives
  await settle();
  comparison.follow([game]);
  await settle();
  assert.deepEqual(game.us, { slug: 'nfl-cin-ind-2026-12-26' });
  assert.deepEqual(game.outcomes.map((o) => o.us), [0.795, 0.205]);
  assert.deepEqual(sent, [{ [game.outcomes[0].key]: 0.795, [game.outcomes[1].key]: 0.205 }]);
  assert.equal(pairs, 0, 'our own snapshot already carried the pair');

  // It goes away: what is known stays for a while, then it is dropped rather than shown as current
  fail = true;
  await comparison._run();
  assert.equal(game.outcomes[0].us, 0.795);
  assert.equal(errors.length, 1);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 200_000 });
  await comparison._run();
  assert.deepEqual(sent.at(-1), { [game.outcomes[0].key]: null, [game.outcomes[1].key]: null });
  assert.equal(game.outcomes[0].us, null);
});

test('a game is not compared once it has started', () => {
  const start = Date.parse('2026-12-26T21:30:00Z');
  const game = ourGame('nfl-cin-ind-2026-12-27', new Date(start).toISOString(), ['Bengals', 'Colts']);
  game.outcomes[0].us = 0.6;
  assert.equal(chanceInUS(game, start - 1), 0.6);
  assert.equal(chanceInUS(game, start), null);
  delete game.outcomes[0].us;
  assert.equal(chanceInUS(game, start - 1), null);
});

test('the gap in words', () => {
  assert.equal(formatGap(0.31, 0.314), 'about the same');
  assert.equal(formatGap(0.3, 0.312), '1 point higher');
  assert.equal(formatGap(0.1525, 0.165), '2 points higher', 'as 15% and 17% say');
  assert.equal(formatGap(0.004, 0.006), 'about the same', 'both are shown as <1%');
  assert.equal(formatGap(0.5, 0.45), '5 points lower');
});
