/**
 * Layout
 *
 * Decides where every market sits. Pure math, no Three.js, so it can be tested.
 *
 * Markets are packed into one cluster per category on a flat "wall", with room
 * under each orb for its title so nothing covers anything else. The wall is
 * then placed in space: seen from the front on a screen, or wrapped around you
 * in a headset. Distance is time — the sooner a market resolves, the closer it is.
 */

const TITLE_WIDTH = 2.9;
const TITLE_HEIGHT = 1.2;       // with the badge that hangs below the ring
const ORB_MARGIN = 1.3;       // the probability ring extends past the orb
const HEADING_HEIGHT = 0.9;
const HEADING_WIDTH = 4.4;
const ORB_GAP = 0.28;         // what the idle camera sway moves the nearest past the farthest
const CLUSTER_GAP = 0.8;
const GOLDEN_ANGLE = 2.399963;

const NEAR_DEPTH = 3.5;
const FAR_DEPTH = -3.5;

/** Space an orb needs, measured from its centre: ring above, title below. */
function footprint(radius) {
  const r = radius * ORB_MARGIN;
  return { halfWidth: Math.max(r, TITLE_WIDTH / 2), up: r, down: r + TITLE_HEIGHT };
}

export function overlaps(a, b, gap = 0) {
  return a.left < b.right + gap && b.left < a.right + gap
    && a.bottom < b.top + gap && b.bottom < a.top + gap;
}

/** The space a market takes up on the wall, when it is shown `size` times as large. */
export function marketBox({ x, y }, radius, size = 1) {
  const { halfWidth, up, down } = footprint(radius);
  return { left: x - halfWidth * size, right: x + halfWidth * size, top: y + up * size, bottom: y - down * size };
}

export function headingBox({ x, y }, size = 1) {
  const [w, h] = [(HEADING_WIDTH / 2) * size, (HEADING_HEIGHT / 2) * size];
  return { left: x - w, right: x + w, top: y + h, bottom: y - h };
}

const shift = (box, x, y) => ({
  left: box.left + x, right: box.right + x, top: box.top + y, bottom: box.bottom + y,
});

/** First free spot on a spiral from the origin, stretched to the given aspect. */
function findSpot(fits, aspect, step) {
  if (fits(0, 0)) return { x: 0, y: 0 };
  const stretch = Math.sqrt(aspect);
  for (let i = 1; i < 20_000; i++) {
    const r = step * Math.sqrt(i);
    const x = Math.cos(i * GOLDEN_ANGLE) * r * stretch;
    const y = (Math.sin(i * GOLDEN_ANGLE) * r) / stretch;
    if (fits(x, y)) return { x, y };
  }
  throw new Error('layout: no free spot');
}

// Different ways to build the wall. Which one leaves the least empty space depends on the day.
const VARIANTS = [0.7, 1, 1.4, 2, 2.8].flatMap((clusterAspect) => (
  ['size', 'width', 'height'].map((order) => ({ clusterAspect, order }))
));

/**
 * Pack markets on the wall, using whichever arrangement shows them largest.
 * @param {{id: string, category: string, radius: number}[]} items  placed in the given
 *        order, so keeping the order stable between updates keeps the wall stable
 * @param {number} aspect  width / height to aim for
 * @param {number} [previous]  the variant in use, kept unless another is clearly better
 */
export function packWall(items, aspect, previous) {
  const walls = VARIANTS.map((variant) => pack(items, aspect, variant));
  const span = (wall) => Math.max(wall.width / aspect, wall.height);
  let best = 0;
  walls.forEach((wall, i) => { if (span(wall) < span(walls[best])) best = i; });
  if (previous !== undefined && span(walls[previous]) < span(walls[best]) * 1.12) best = previous;
  return { ...walls[best], variant: best };
}

/** Staggered rows (3-2-3…), which pack tightly and still look like a cluster. */
function rowsOf(members, columns) {
  const rows = [];
  for (let i = 0; i < members.length;) {
    const count = rows.length % 2 === 1 && columns > 2 ? columns - 1 : columns;
    rows.push(members.slice(i, i + count));
    i += count;
  }
  let y = 0;
  const spots = [];
  const boxes = [];
  for (const row of rows) {
    const prints = row.map((m) => footprint(m.radius));
    const up = Math.max(...prints.map((f) => f.up));
    const down = Math.max(...prints.map((f) => f.down));
    let x = -prints.reduce((sum, f) => sum + f.halfWidth * 2 + ORB_GAP, -ORB_GAP) / 2;
    y -= up;
    row.forEach(({ id, radius }, i) => {
      const f = prints[i];
      x += f.halfWidth;
      spots.push({ id, x, y });
      boxes.push(marketBox({ x, y }, radius));
      x += f.halfWidth + ORB_GAP;
    });
    y -= down + ORB_GAP;
  }
  const width = Math.max(...boxes.map((b) => b.right)) - Math.min(...boxes.map((b) => b.left));
  return { spots, boxes, aspect: width / -y };
}

/** The row length that brings one category closest to the wanted shape. */
function arrange(members, aspect) {
  const off = ({ aspect: actual }) => Math.abs(Math.log(actual / aspect));
  return members
    .map((_, i) => rowsOf(members, i + 1))
    .reduce((best, option) => (off(option) < off(best) ? option : best));
}

function pack(items, aspect, { clusterAspect, order }) {
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.category)) groups.set(item.category, []);
    groups.get(item.category).push(item);
  }

  const clusters = [...groups].map(([category, members]) => {
    const { spots, boxes } = arrange(members, clusterAspect);
    const top = Math.max(...boxes.map((b) => b.top));
    const centre = (Math.min(...boxes.map((b) => b.left)) + Math.max(...boxes.map((b) => b.right))) / 2;
    const heading = { x: centre, y: top + HEADING_HEIGHT / 2 };
    boxes.push(headingBox(heading));
    const extent = (hi, lo) => Math.max(...boxes.map((b) => b[hi])) - Math.min(...boxes.map((b) => b[lo]));
    return {
      category, spots, boxes, heading,
      size: spots.length, width: extent('right', 'left'), height: extent('top', 'bottom'),
    };
  });

  // Then fit the clusters together, biggest in the middle
  clusters.sort((a, b) => b[order] - a[order] || a.category.localeCompare(b.category));
  const placed = [];
  const positions = new Map();
  const headings = [];
  for (const cluster of clusters) {
    const { x, y } = findSpot(
      (dx, dy) => cluster.boxes.every((box) => {
        const moved = shift(box, dx, dy);
        return !placed.some((other) => overlaps(moved, other, CLUSTER_GAP));
      }),
      aspect,
      0.4,
    );
    placed.push(...cluster.boxes.map((box) => shift(box, x, y)));
    for (const spot of cluster.spots) positions.set(spot.id, { x: spot.x + x, y: spot.y + y });
    headings.push({ category: cluster.category, x: cluster.heading.x + x, y: cluster.heading.y + y });
  }

  // Centre the whole wall on the origin
  const edge = (pick, side) => (placed.length ? pick(...placed.map((b) => b[side])) : 0);
  const left = edge(Math.min, 'left');
  const right = edge(Math.max, 'right');
  const bottom = edge(Math.min, 'bottom');
  const top = edge(Math.max, 'top');
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  for (const p of [...positions.values(), ...headings]) {
    p.x -= cx;
    p.y -= cy;
  }
  return { positions, headings, width: right - left, height: top - bottom };
}

/** Depth from time to resolution, on a log scale from one hour to two years. */
export function depthFor(endDate, now = Date.now()) {
  if (!endDate) return FAR_DEPTH;
  const hours = Math.max((new Date(endDate) - now) / 3_600_000, 1);
  const t = Math.min(Math.log(hours) / Math.log(24 * 730), 1);
  return NEAR_DEPTH + (FAR_DEPTH - NEAR_DEPTH) * t;
}

// A section can be brought to the front. The rest steps back to make room, and the
// section is made shallower, so that nothing in the rest can reach into it.
const STEP_BACK = 5;
const FRONT_SPREAD = 0.6;

export const depthInFront = (depth, front) => front + depth * FRONT_SPREAD;
export const depthBehind = (depth) => depth - STEP_BACK;

/**
 * On a screen: slide along the line of sight, so depth changes size and
 * parallax but never pushes one market in front of another.
 */
export function placeFlat({ x, y }, depth, viewDistance) {
  const k = 1 - depth / viewDistance;
  return { x: x * k, y: y * k, z: depth };
}

/** In a headset: the wall becomes an arc centred on the viewer. */
export function placeAround({ x, y }, depth, radius) {
  const angle = x / radius;
  const r = radius - depth;
  return { x: Math.sin(angle) * r, y: (y * r) / radius, z: -Math.cos(angle) * r };
}
