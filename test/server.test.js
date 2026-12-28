import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { Feed, resampleHourly } from '../feed.js';
import { createServer, network, sourceVersion } from '../server.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ---- A stand-in for Polymarket ----------------------------------------------

const rawEvent = (id, price, change = null) => ({
  id, title: `Event ${id}`, slug: `event-${id}`, tags: [{ label: 'Politics' }],
  endDate: '2099-01-01T00:00:00Z',
  markets: [{
    id: `m${id}`, active: true, closed: false, volume: '10', volume24hr: 5, oneDayPriceChange: change,
    outcomes: '["Yes", "No"]', outcomePrices: JSON.stringify([price, 1 - price]), clobTokenIds: `["t${id}", "n${id}"]`,
  }],
});

class FakeSocket {
  static open = [];
  constructor() {
    this.readyState = 0;
    this.sent = [];
    FakeSocket.open.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; FakeSocket.open.splice(FakeSocket.open.indexOf(this), 1); this.onclose?.(); }
  quote(token, bid, ask) {
    this.onmessage({ data: JSON.stringify({ event_type: 'price_change', price_changes: [{ asset_id: token, best_bid: bid, best_ask: ask }] }) });
  }
}

async function setup(t, getJSON, getPicture, options) {
  FakeSocket.open.length = 0;
  const requests = [];
  const feed = new Feed({
    WebSocketClass: FakeSocket,
    log: { error() {} },
    ...options,
    getPicture,
    getJSON: async (url) => {
      requests.push(url);
      if (getJSON) return getJSON(url);
      if (url.includes('as_of')) return { data: url.includes('t1') ? [{ timestamp: 5, price: 0.3 }] : [] };
      if (url.includes('prices-history')) return { data: [{ timestamp: Math.floor(Date.now() / 1000) - 7200, price: 0.35 }] };
      return url.includes('end_date_min') ? [rawEvent(2, 0.6), rawEvent(1, 0.4)] : [rawEvent(1, 0.4)];
    },
  });
  // Only here: on every address, another program can take the same port on 127.0.0.1 and answer instead.
  const server = createServer(feed).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { feed.stop(); server.closeAllConnections(); server.close(); });
  return { feed, requests, base: `http://127.0.0.1:${server.address().port}` };
}

/** Reads server-sent events from a live stream, one at a time. */
async function openStream(base) {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/stream`, { signal: controller.signal });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    res,
    close: () => controller.abort(),
    async next() {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (block.startsWith(':')) continue;
          const [, event, data] = block.match(/^event: (.*)\ndata: (.*)$/);
          return { event, data: JSON.parse(data) };
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('stream ended');
        buffer += value;
      }
    },
  };
}

// ---- API --------------------------------------------------------------------

test('one snapshot serves everyone, without duplicates or internal tokens', async (t) => {
  const { base, requests } = await setup(t);
  const responses = await Promise.all([1, 2, 3].map(() => fetch(`${base}/api/snapshot`).then((r) => r.json())));
  assert.deepEqual(responses[0].events.map((e) => e.id), ['1', '2']);
  assert.equal(responses[0].events[0].outcomes[0].token, undefined);
  assert.equal(requests.length, 2, 'three visitors, one pair of requests upstream');
});

test('history covers every headline outcome', async (t) => {
  const { base } = await setup(t);
  const { series, step } = await (await fetch(`${base}/api/history`)).json();
  assert.equal(step, 3600);
  assert.deepEqual(Object.keys(series), ['m1:0', 'm2:0']);
  assert.equal(series['m1:0'].length, 169);
  assert.equal(series['m1:0'][0], 0.3, 'an old market keeps the price it had before the week began');
  assert.equal(series['m2:0'][0], null, 'a new market starts when it started');
  assert.deepEqual([series['m1:0'].at(-1), series['m2:0'].at(-1)], [0.35, 0.35]);
});

test('upstream failure is a 502 with nothing to show, and old data otherwise', async (t) => {
  let down = true;
  const { base, feed } = await setup(t, async () => {
    if (down) throw new Error('down');
    return [rawEvent(1, 0.4)];
  });
  assert.equal((await fetch(`${base}/api/snapshot`)).status, 502);
  down = false;
  assert.equal((await fetch(`${base}/api/snapshot`)).status, 200);
  down = true;
  feed.updatedAt = 1;
  const stale = await fetch(`${base}/api/snapshot`);
  assert.equal(stale.status, 200);
  assert.equal((await stale.json()).events.length, 1);
});

test('a viewer gets a snapshot, then live prices', async (t) => {
  const { base, feed } = await setup(t);
  const stream = await openStream(base);
  assert.equal(stream.res.headers.get('content-type'), 'text/event-stream');
  const first = await stream.next();
  assert.equal(first.event, 'snapshot');

  const [socket] = FakeSocket.open;
  assert.deepEqual(JSON.parse(socket.sent[0]).assets_ids, ['t1', 't2']);
  socket.quote('t1', '0.50', '0.52');
  assert.deepEqual(await stream.next(), { event: 'prices', data: { 'm1:0': 0.51 } });
  assert.equal(feed.snapshot().events[0].outcomes[0].price, 0.51, 'the next visitor starts from the live price');
  stream.close();
});

test('it reconnects to Polymarket, and lets go when nobody is watching', async (t) => {
  const { base, feed } = await setup(t);
  feed._socketDelay = 5;
  const stream = await openStream(base);
  await stream.next();
  FakeSocket.open[0].close();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(FakeSocket.open.length, 1, 'reconnected once');

  stream.close();
  while (feed.viewers.size > 0) await new Promise((r) => setTimeout(r, 5));
  feed.stop(); // what the linger timer does a minute later
  assert.equal(FakeSocket.open.length, 0);
  assert.equal(feed.running, false);
});

test('old order books do not outlive the connection they came from', async (t) => {
  let price = 0.4;
  const { base, feed } = await setup(t, async () => [rawEvent(1, price)]);
  feed._socketDelay = 5;
  const stream = await openStream(base);
  await stream.next();
  FakeSocket.open[0].quote('t1', '0.40', '0.41');
  await stream.next();
  price = 0.7;
  await feed.refresh();
  assert.equal((await stream.next()).data.events[0].outcomes[0].price, 0.405, 'a live book is ahead of the events API');
  FakeSocket.open[0].close();
  await sleep(30);
  await feed.refresh();
  assert.equal((await stream.next()).data.events[0].outcomes[0].price, 0.7, 'a book from before the drop is not');
  stream.close();
});

test('the change of the day includes the live price', async (t) => {
  const { base, feed } = await setup(t, async () => [rawEvent(1, 0.7, 0.02)]);
  const stream = await openStream(base);
  await stream.next();
  FakeSocket.open[0].quote('t1', '0.79', '0.81');
  await stream.next();
  await feed.refresh();
  const [{ price, change }] = (await stream.next()).data.events[0].outcomes;
  assert.deepEqual([price, Math.round(change * 100)], [0.8, 12]);
  stream.close();
});

test('a failed snapshot is retried soon, not two minutes later', async (t) => {
  let failures = 1;
  const { base, feed } = await setup(t, async () => {
    if (failures-- > 0) throw new Error('down');
    return [rawEvent(1, 0.4)];
  });
  feed._retryMs = 5;
  const stream = await openStream(base);
  assert.equal((await stream.next()).event, 'snapshot');
  stream.close();
});

test('a new viewer gets old data only when there is nothing newer', async (t) => {
  let down = false;
  const { base, feed } = await setup(t, async () => {
    if (down) throw new Error('down');
    return [rawEvent(1, 0.4)];
  });
  await feed.refresh();
  const hoursAgo = Date.now() - 8 * 3_600_000;

  feed.updatedAt = hoursAgo;
  let stream = await openStream(base);
  let { data } = await stream.next();
  assert.ok(Date.parse(data.updatedAt) > hoursAgo && !data.stale, 'waits for the new snapshot');
  stream.close();
  feed.stop();

  down = true;
  feed.updatedAt = hoursAgo;
  stream = await openStream(base);
  ({ data } = await stream.next());
  assert.equal(data.stale, true, 'falls back to the old one, and says so');
  stream.close();
});

test('history that fails to load is an error, is not hammered, and keeps what it had', async (t) => {
  let down = true;
  const { base, feed, requests } = await setup(t, async (url) => {
    if (!url.includes('prices-history')) return [rawEvent(1, 0.4)];
    if (down) throw new Error('down');
    return { data: [{ timestamp: 5, price: 0.3 }] };
  });
  const asked = () => requests.filter((url) => url.includes('prices-history')).length;
  assert.equal((await fetch(`${base}/api/history`)).status, 502);
  assert.equal((await fetch(`${base}/api/history`)).status, 502);
  assert.equal(asked(), 1, 'the second request waits its turn');

  down = false;
  feed._history.clear();
  assert.equal((await fetch(`${base}/api/history`)).status, 200);
  down = true;
  feed._history.get('m1:0').at = 0;
  await (await fetch(`${base}/api/history`)).json();
  const { series } = await (await fetch(`${base}/api/history`)).json();
  assert.equal(series['m1:0'][0], 0.3);
});

test('limits count an IPv6 network as one visitor', () => {
  assert.equal(network('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(network('2001:db8:1:2::1'), '2001:db8:1:2::/64');
  assert.equal(network('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(network('::1'), '0:0:0:0::/64');
  assert.equal(network('::ffff:192.0.2.1'), '::ffff:192.0.2.1');
  assert.equal(network('192.0.2.1'), '192.0.2.1');
});

test('a change over the past day that Polymarket leaves out comes from the history', async (t) => {
  const ago = (hours, price) => ({ timestamp: Math.floor(Date.now() / 1000) - hours * 3600, price });
  const without = (id) => { const raw = rawEvent(id, 0.9); delete raw.markets[0].oneDayPriceChange; return raw; };
  const { base, feed } = await setup(t, async (url) => {
    if (url.includes('as_of')) return { data: [] };
    if (url.includes('prices-history')) return { data: url.includes('t1') ? [ago(200, 0.1), ago(30, 0.6), ago(2, 0.8)] : [ago(5, 0.5)] };
    return [without(1), without(2), { ...rawEvent(3, 0.9), markets: [{ ...rawEvent(3, 0.9).markets[0], oneDayPriceChange: 0.02 }] }];
  });
  const changes = async () => (await (await fetch(`${base}/api/snapshot`)).json()).events.map((e) => e.outcomes[0].change?.toFixed(2));
  assert.deepEqual(await changes(), [undefined, undefined, '0.02']);
  await (await fetch(`${base}/api/history`)).json();
  const expected = ['0.30', undefined, '0.02']; // the second is younger than a day, the third was given
  assert.deepEqual(await changes(), expected);
  await feed.refresh();
  assert.deepEqual(await changes(), expected, 'and it survives the next snapshot');
});

test('hourly history carries the last price forward', () => {
  const points = [{ timestamp: 3600, price: 0.2 }, { timestamp: 9000, price: 0.4567 }];
  assert.deepEqual(resampleHourly(points, 0, 4), [null, 0.2, 0.2, 0.457, 0.457]);
});

// ---- Pictures ---------------------------------------------------------------

const STORAGE = 'https://polymarket-upload.s3.us-east-2.amazonaws.com';
const withPicture = (id, icon) => ({ ...rawEvent(id, 0.4), icon });

test('market pictures are passed on, small ones first, and fetched once', async (t) => {
  const asked = [];
  const { base } = await setup(t, async () => [withPicture(1, `${STORAGE}/a+b.png`), withPicture(2, `${STORAGE}/c.jpg`)], async (url) => {
    asked.push(url);
    if (url.includes('c.jpg') && url.includes('_next')) throw new Error('resizer is gone');
    return { type: 'image/webp', body: Buffer.from(url) };
  });
  const { events } = await (await fetch(`${base}/api/snapshot`)).json();
  assert.match(events[0].picture, /^\/pictures\/[0-9a-f]{16}$/, 'visitors never see the address it comes from');

  const [small, original] = await Promise.all(events.map((e) => fetch(base + e.picture)));
  assert.equal(small.headers.get('content-type'), 'image/webp');
  assert.equal(small.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((await small.text()).endsWith(encodeURIComponent(`${STORAGE}/a+b.png`)));
  assert.equal(await original.text(), `${STORAGE}/c.jpg`, 'falls back to the original');
  await (await fetch(base + events[0].picture)).text();
  assert.equal(asked.length, 3);
});

test('only pictures of the markets on the wall, from their own storage, are passed on', async (t) => {
  const elsewhere = ['http://169.254.169.254/latest', 'https://example.com/x.png', `${STORAGE}.example.com/x.png`,
    STORAGE.replace('https', 'http'), 'file:///etc/passwd', 'not an address', ''];
  const { base } = await setup(t, async () => elsewhere.map((url, i) => withPicture(i + 1, url)), async () => assert.fail('nothing to fetch'));
  const { events } = await (await fetch(`${base}/api/snapshot`)).json();
  assert.deepEqual(events.map((e) => e.picture), elsewhere.map(() => null));
  for (const path of ['/pictures/0123456789abcdef', '/pictures/', '/pictures/../server.js', `/pictures/${encodeURIComponent(STORAGE)}`]) {
    assert.equal(await rawStatus(base, path), 404, path);
  }
});

test('a picture that fails is a 404, and is not hammered', async (t) => {
  let asked = 0;
  const { base, feed } = await setup(t, async () => [withPicture(1, `${STORAGE}/a.png`)], async () => { asked++; throw new Error('down'); });
  const { events: [{ picture }] } = await (await fetch(`${base}/api/snapshot`)).json();
  assert.equal((await fetch(base + picture)).status, 404);
  assert.equal((await fetch(base + picture)).status, 404);
  assert.equal(asked, 2, 'the small one and the original, once each');
  await feed.refresh();
  assert.equal((await fetch(base + picture)).status, 404);
  assert.equal(asked, 2, 'a new snapshot does not start over');
});

test('Polymarket US is only asked when the server is told to compare', async (t) => {
  const { requests, base } = await setup(t);
  const stream = await openStream(base);
  const { data } = await stream.next();
  await sleep(20);
  stream.close();
  assert.ok(requests.length > 0);
  assert.ok(requests.every((url) => !url.includes('polymarket.us')));
  assert.ok(data.events.every((event) => !('us' in event) && event.outcomes.every((o) => !('us' in o))));
});

test('trouble at Polymarket US never reaches the visitors', async (t) => {
  const asked = [];
  const { base } = await setup(t, async (url) => {
    if (url.includes('polymarket.us')) {
      asked.push(url);
      throw new Error('down');
    }
    return url.includes('prices-history') ? { data: [] } : [rawEvent(1, 0.4)];
  }, undefined, { compare: true });
  const stream = await openStream(base);
  const { event, data } = await stream.next();
  stream.close();
  assert.ok(asked.length > 0);
  assert.equal(event, 'snapshot');
  assert.equal(data.stale, false);
  assert.equal(data.events[0].outcomes[0].price, 0.4);
});

// ---- Files ------------------------------------------------------------------

/** fetch() tidies up "..", so send the path exactly as an attacker would. */
function rawStatus(base, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(base);
    http.request({ hostname, port, path, method }, (res) => { res.resume(); resolve(res.statusCode); })
      .on('error', reject).end();
  });
}

test('only the files the page needs are public', async (t) => {
  const { base } = await setup(t);
  const status = (path, method) => rawStatus(base, path, method);
  assert.equal(await status('/'), 200);
  assert.equal(await status('/', 'HEAD'), 200);
  assert.equal(await status('/src/data/polymarket.js'), 200);
  assert.equal(await status('/images/screen.png'), 200);
  assert.equal(await status('/', 'POST'), 405);
  for (const path of ['/server.js', '/feed.js', '/compare.js', '/package.json', '/deploy.sh', '/.git/config', '/.gitignore', '/src/',
    '/src/../server.js', '/src/%2e%2e/server.js', '/v/abc/server.js', '/v/abc/src/../../server.js', '/src/nope.js', '/api/events']) {
    assert.equal(await status(path), 404, path);
  }
  assert.equal(await status('/%'), 400);
});

test('scripts are cached forever only under the current version', async (t) => {
  const { base } = await setup(t);
  const cache = async (path) => (await fetch(base + path)).headers.get('cache-control');
  const page = await (await fetch(base)).text();
  assert.ok(page.includes(`src="/v/${sourceVersion()}/src/main.js"`));
  assert.match(await cache(`/v/${sourceVersion()}/src/main.js`), /immutable/);
  assert.equal(await cache('/v/abc123/src/main.js'), 'no-cache');
  assert.equal(await cache('/src/main.js'), 'no-cache');
  assert.equal(await cache('/'), 'no-cache');
});
