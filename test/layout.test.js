import test from 'node:test';
import assert from 'node:assert/strict';
import {
  packWall, depthFor, depthInFront, depthBehind, placeFlat, placeAround,
} from '../src/layout.js';

const CATEGORIES = ['politics', 'world', 'sports', 'crypto', 'finance', 'tech', 'science', 'culture', 'other'];
const items = Array.from({ length: 64 }, (_, i) => ({
  id: String(i),
  category: CATEGORIES[(i * i) % CATEGORIES.length],
  radius: 0.5 + ((i * 7) % 10) * 0.07,
}));

test('no orb or title overlaps another', () => {
  for (const aspect of [0.5, 1.4, 4.5]) {
    const { positions } = packWall(items, aspect);
    assert.equal(positions.size, items.length);
    for (let a = 0; a < items.length; a++) {
      for (let b = a + 1; b < items.length; b++) {
        const [p, q] = [positions.get(items[a].id), positions.get(items[b].id)];
        const [upper, lower] = p.y >= q.y ? [items[a], items[b]] : [items[b], items[a]];
        const apartX = Math.abs(p.x - q.x) >= 2.9;
        const apartY = Math.abs(p.y - q.y) >= (upper.radius + lower.radius) * 1.3 + 1;
        assert.ok(apartX || apartY, `${items[a].id} and ${items[b].id} overlap at aspect ${aspect}`);
      }
    }
  }
});

test('the wall follows the aspect it is given', () => {
  const wide = packWall(items, 4.5);
  const tall = packWall(items, 0.5);
  assert.ok(wide.width / wide.height > 2);
  assert.ok(tall.width / tall.height < 1);
});

test('the same input gives the same wall, and an empty one is fine', () => {
  assert.deepEqual(packWall(items, 1.4), packWall(items, 1.4));
  assert.equal(packWall([], 1.4).positions.size, 0);
});

test('markets that resolve sooner are closer', () => {
  const now = Date.parse('2027-01-01T00:00:00Z');
  const at = (hours) => depthFor(new Date(now + hours * 3_600_000).toISOString(), now);
  assert.ok(at(1) > at(48) && at(48) > at(24 * 90) && at(24 * 90) > at(24 * 700));
  assert.equal(at(-5), at(1), 'past the end date is as close as it gets');
  assert.equal(depthFor(null, now), at(24 * 5000));
});

test('depth keeps a market on the same line of sight', () => {
  const near = placeFlat({ x: 6, y: 3 }, 3, 26);
  assert.ok(Math.abs(near.x / (26 - near.z) - 6 / 26) < 1e-9);
  assert.ok(Math.abs(near.y / (26 - near.z) - 3 / 26) < 1e-9);
  const around = placeAround({ x: 8, y: 0 }, 2, 16);
  assert.ok(Math.abs(Math.hypot(around.x, around.z) - 14) < 1e-9);
});

test('small changes keep the arrangement instead of reshuffling the wall', () => {
  const before = packWall(items, 1.4);
  const nudged = items.map((item, i) => (i === 5 ? { ...item, radius: item.radius + 0.12 } : item));
  const after = packWall(nudged, 1.4, before.variant);
  assert.equal(after.variant, before.variant);
  const moved = items.filter(({ id }) => {
    const [a, b] = [before.positions.get(id), after.positions.get(id)];
    return Math.hypot(a.x - b.x, a.y - b.y) > 2;
  });
  assert.ok(moved.length < items.length / 3, `${moved.length} of ${items.length} jumped`);
});

test('a section in front clears everything behind it, and still puts sooner closer', () => {
  const soonest = depthFor('2020-01-01T00:00:00Z');
  const latest = depthFor(null);
  for (const front of [3, 7]) {
    const orb = 1.4; // the largest one, a little enlarged by stepping back
    assert.ok(depthInFront(latest, front) > depthBehind(soonest) + orb);
    assert.ok(depthInFront(soonest, front) > depthInFront(latest, front));
  }
});

test('a section on its own is arranged for the shape of the view', () => {
  const section = items.map((item) => ({ ...item, category: 'sports' })).slice(0, 12);
  const wide = packWall(section, 2);
  const tall = packWall(section, 0.6);
  assert.equal(wide.headings.length, 1);
  assert.ok(wide.width > wide.height && tall.width < tall.height);
  for (const { headings, positions } of [wide, tall]) {
    for (const spot of positions.values()) assert.ok(headings[0].y > spot.y, 'the title is on top');
  }
});
