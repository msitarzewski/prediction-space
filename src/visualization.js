/**
 * Visualization
 *
 * Draws every market as an orb you can read without a legend:
 *   number + ring   chance of the headline outcome
 *   blue            the same chance, dark (unlikely) to pale (near certain)
 *   size            24-hour volume
 *   distance        time to resolution, sooner is closer
 *   orange          movement: a ripple when it trades, an arrow for the day's change
 *
 * One category at a time can be brought to the front, with the rest dimmed behind it.
 */

import * as THREE from 'three';
import { scene, camera, getViewer, viewAspect, frameWall, reducedMotion } from './scene.js';
import {
  packWall, depthFor, depthInFront, depthBehind, placeFlat, placeAround, marketBox, headingBox, overlaps,
} from './layout.js';
import { CATEGORIES, headlineOutcome, formatPercent, formatChange } from './data/polymarket.js';

// ---- Constants --------------------------------------------------------------

const MIN_RADIUS = 0.55;
const MAX_RADIUS = 1.3;
const FACE_SCALE = 1.3;       // the probability ring sits just outside the orb
const LABEL_WIDTH = 2.9;
const HEADING_WIDTH = 4.4;
const FRONT_DEPTH = 3;        // where a section brought to the front stands on a screen
const RIPPLE_MS = 1_100;
const REDRAWS_PER_FRAME = 10; // canvas uploads are the expensive part of a rewind

// One hue, dark to light: reads the same with any kind of color vision.
const RAMP = ['#0e3d7e', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd']
  .map((hex) => new THREE.Color(hex));
const UNKNOWN = new THREE.Color('#2a3042');
const INK = '#eef3ff';
const INK_DARK = '#07101f';
const INK_MUTED = '#a3aec8';
const MOVEMENT = '#ffa04d';
const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

// In a headset the wall wraps part of the way around you: about 150 degrees, so
// nothing is behind you, and close enough that the bottom row clears the floor.
const AROUND = { radius: 20, aspect: 2.6, centreHeight: 1.7, vrScale: 0.15, roomScale: 0.11 };
// There, a section comes nearer in the direction it already is, at eye height, without
// filling more than about 70 by 45 degrees of the view.
const AROUND_FRONT = { depth: 7, magnify: 1.5, width: 24, height: 16, aspect: 1.6 };

// ---- State ------------------------------------------------------------------

const entries = new Map(); // event id -> entry
const headings = new Map(); // category -> { mesh, target, targetScale, covered, placed }
const marketsGroup = new THREE.Group();
scene.add(marketsGroup);

const orbGeometry = new THREE.SphereGeometry(1, 48, 32);
let around = null;        // null on a screen, { scale } in a headset
let layoutKey = '';
let wallVariant;          // which arrangement packWall settled on last time
let history = null;       // { t0, step, series }
let cursor = null;        // null = live, otherwise a (fractional) index into the history
let isVisible = () => true;
let front = null;         // the category brought to the front
let frontVariant;
let hoveredId = null;
let hoveredCategory = null;
let selectedId = null;

// ---- Encodings --------------------------------------------------------------

export function chanceColor(price, target = new THREE.Color()) {
  if (price == null) return target.copy(UNKNOWN);
  const at = Math.min(Math.max(price, 0), 1) * (RAMP.length - 1);
  const i = Math.min(Math.floor(at), RAMP.length - 2);
  return target.lerpColors(RAMP[i], RAMP[i + 1], at - i);
}

function volumeToRadius(volume, minVol, maxVol) {
  if (maxVol <= minVol) return (MIN_RADIUS + MAX_RADIUS) / 2;
  const t = (Math.log1p(volume) - Math.log1p(minVol)) / (Math.log1p(maxVol) - Math.log1p(minVol));
  return MIN_RADIUS + t * (MAX_RADIUS - MIN_RADIUS);
}

/** Chance at the time being shown: live, or somewhere in the past week. */
function shownPrice(event) {
  if (cursor === null) return headlineOutcome(event).price;
  const series = history?.series[event.headline];
  if (!series) return null;
  const i = Math.min(Math.floor(cursor), series.length - 1);
  const from = series[i];
  const to = series[Math.min(i + 1, series.length - 1)];
  if (from == null) return null;
  return to == null ? from : from + (to - from) * (cursor - i);
}

// ---- Labels -----------------------------------------------------------------

// Planes rather than THREE.Sprite: sprites stay parallel to the screen, so in a
// headset they would twist against the orbs with every head turn.
const planeGeometry = new THREE.PlaneGeometry(1, 1);

function plane(map, opacity = 1) {
  return new THREE.Mesh(planeGeometry, new THREE.MeshBasicMaterial({
    map, opacity, transparent: true, depthWrite: false, toneMapped: false, fog: false,
  }));
}

function canvasPlane(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { mesh: plane(texture), ctx: canvas.getContext('2d') };
}

function disposePlane({ mesh }) {
  mesh.material.map.dispose();
  mesh.material.dispose();
}

function wrap(ctx, text, maxWidth, maxLines) {
  const lines = [];
  let line = '';
  const words = text.split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (!line || ctx.measureText(next).width <= maxWidth) {
      line = next;
    } else if (lines.length === maxLines - 1) {
      line = `${line} ${words.slice(i).join(' ')}`;
      break;
    } else {
      lines.push(line);
      line = words[i];
    }
  }
  lines.push(line);
  return lines.map((l) => ellipsize(ctx, l, maxWidth));
}

function ellipsize(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 1 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

/** Ring gauge around the orb, with the number in the middle. */
function drawFace(entry, price) {
  const { ctx } = entry.face;
  const selected = entry.event.id === selectedId;
  const s = ctx.canvas.width;
  const c = s / 2;
  const r = c - 9;
  ctx.clearRect(0, 0, s, s);
  ctx.lineCap = 'round';
  ctx.lineWidth = selected ? 16 : 9;
  ctx.strokeStyle = selected ? 'rgba(106, 171, 241, 0.6)' : 'rgba(160, 180, 230, 0.2)';
  ctx.beginPath();
  ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.stroke();
  if (price > 0) {
    ctx.strokeStyle = INK;
    ctx.beginPath();
    ctx.arc(c, c, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(price, 1));
    ctx.stroke();
  }
  ctx.fillStyle = price >= 0.42 ? INK_DARK : INK;
  const text = formatPercent(price);
  ctx.font = `700 70px ${FONT}`;
  const fit = Math.min((s / FACE_SCALE) * 0.78 / ctx.measureText(text).width, 1); // ">99%" is a tight fit
  ctx.font = `700 ${Math.floor(70 * fit)}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c, c + 4);
  entry.face.mesh.material.map.needsUpdate = true;
}

/** Title, then what the number refers to and how far it moved today. */
function drawLabel(entry) {
  const { ctx } = entry.label;
  const { width, height } = ctx.canvas;
  const { event } = entry;
  const headline = headlineOutcome(event);
  ctx.clearRect(0, 0, width, height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  ctx.font = `600 47px ${FONT}`;
  ctx.fillStyle = INK;
  const lines = wrap(ctx, event.title, width - 8, 2);
  lines.forEach((line, i) => ctx.fillText(line, width / 2, i * 56));

  ctx.font = `500 43px ${FONT}`;
  const change = entry.shownChange ? ` ${entry.shownChange}` : '';
  const changeWidth = ctx.measureText(change).width;
  const name = event.binary ? '' : ellipsize(ctx, headline.name, width - 8 - changeWidth);
  const nameWidth = ctx.measureText(name).width;
  const y = lines.length * 56 + 2;
  ctx.textAlign = 'left';
  const x = (width - nameWidth - changeWidth) / 2;
  ctx.fillStyle = INK_MUTED;
  ctx.fillText(name, x, y);
  ctx.fillStyle = MOVEMENT;
  ctx.fillText(change, x + nameWidth, y);
  entry.label.mesh.material.map.needsUpdate = true;
}

const rippleTexture = (() => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.strokeStyle = MOVEMENT;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(128, 128, 120, 0, Math.PI * 2);
  ctx.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
})();

function getHeading(category) {
  if (!headings.has(category)) {
    const { mesh, ctx } = canvasPlane(512, 256); // taller than the text: easier to hit with a finger
    ctx.font = `600 50px ${FONT}`;
    ctx.letterSpacing = '9px';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff'; // the material gives it its color
    ctx.fillText(CATEGORIES.find((c) => c.key === category).label.toUpperCase(), 256, 128);
    mesh.userData.category = category;
    mesh.material.opacity = 0;
    marketsGroup.add(mesh);
    headings.set(category, { mesh, target: new THREE.Vector3(), targetScale: 1, scale: 1, covered: false, placed: false });
  }
  return headings.get(category);
}

// ---- Entries ----------------------------------------------------------------

function createEntry(event) {
  const material = new THREE.MeshStandardMaterial({ metalness: 0, fog: false });
  const sphere = new THREE.Mesh(orbGeometry, material);
  sphere.scale.setScalar(0.001);

  const face = canvasPlane(256, 256);
  const label = canvasPlane(512, 174);
  face.mesh.userData.eventId = event.id;
  label.mesh.userData.eventId = event.id;
  const ripple = plane(rippleTexture, 0);
  ripple.visible = false;

  const billboard = new THREE.Group(); // turns to face the viewer
  billboard.add(face.mesh, label.mesh, ripple);
  const group = new THREE.Group();
  group.add(sphere, billboard);
  marketsGroup.add(group);

  return {
    event, group, sphere, billboard, face, label, ripple,
    radius: 0,
    grown: 0,                       // current radius, animated
    target: new THREE.Vector3(),
    targetScale: 1,
    focus: new THREE.Vector3(),     // what a close-up looks at: the middle of the orb and its title
    covered: false,                 // behind the section in front: its text would show through
    legible: 1,
    placed: false,
    rippleAt: -Infinity,
    rippleStrength: 0,
    shown: 1,                       // 1 = in the current filter, 0 = faded back
    shownPercent: null,
    shownChange: null,
    phase: (Number(event.id) % 628) / 100,
  };
}

function removeEntry(id, entry) {
  marketsGroup.remove(entry.group);
  entry.sphere.material.dispose();
  entry.ripple.material.dispose();
  disposePlane(entry.face);
  disposePlane(entry.label);
  entries.delete(id);
}

function applyLayout() {
  const items = [...entries.values()].map((e) => ({ id: e.event.id, category: e.event.category, radius: e.radius }));
  const aspect = around ? AROUND.aspect : viewAspect();
  const key = JSON.stringify([items, aspect.toFixed(2), !!around, front]);
  if (key === layoutKey) return;
  layoutKey = key;

  const wall = packWall(items, aspect, wallVariant);
  wallVariant = wall.variant;
  const members = items.filter((item) => item.category === front);
  let section = null;
  if (members.length > 0) {
    section = packWall(members, around ? AROUND_FRONT.aspect : aspect, frontVariant);
    frontVariant = section.variant;
  }
  const { distance, magnify } = around ? frameAround(section) : frameWall(wall, section);
  const place = around ? placeAround : placeFlat;

  const put = (item, spot, depth, size = 1) => {
    const { x, y, z } = place(spot, depth, distance);
    item.target.set(x, y, z);
    // Cancel the size change that comes with distance: size already means volume.
    item.targetScale = size * (1 - depth / distance);
  };

  for (const [id, spot] of wall.positions) {
    const depth = depthFor(entries.get(id).event.endDate);
    put(entries.get(id), spot, section ? depthBehind(depth) : depth);
  }
  const shownHeadings = new Set(wall.headings.map((heading) => heading.category));
  for (const [category, heading] of headings) {
    heading.mesh.visible = shownHeadings.has(category);
    if (!heading.mesh.visible) heading.placed = false;
  }
  for (const heading of wall.headings) {
    put(getHeading(heading.category), heading, section ? depthBehind(0) : 0);
  }

  const boxes = [];
  if (section) {
    const frontDepth = around ? AROUND_FRONT.depth : FRONT_DEPTH;
    const centre = around ? wall.headings.find((heading) => heading.category === front).x : 0;
    const enlarge = ({ x, y }) => ({ x: centre + x * magnify, y: y * magnify });
    for (const [id, spot] of section.positions) {
      const entry = entries.get(id);
      put(entry, enlarge(spot), depthInFront(depthFor(entry.event.endDate), frontDepth), magnify);
      boxes.push(marketBox(enlarge(spot), entry.radius, magnify));
    }
    put(getHeading(front), enlarge(section.headings[0]), frontDepth, magnify);
    boxes.push(headingBox(enlarge(section.headings[0]), magnify));
  }
  const isCovered = (category, box) => category !== front && boxes.some((other) => overlaps(box, other));
  for (const [id, spot] of wall.positions) {
    const entry = entries.get(id);
    entry.focus.copy(entry.target).y -= entry.targetScale * 0.53;
    entry.covered = isCovered(entry.event.category, marketBox(spot, entry.radius));
  }
  for (const heading of wall.headings) {
    getHeading(heading.category).covered = isCovered(heading.category, headingBox(heading));
  }

  for (const entry of entries.values()) {
    if (entry.placed) continue;
    entry.group.position.copy(entry.target);
    entry.group.scale.setScalar(entry.targetScale);
    entry.placed = true;
  }
  for (const heading of headings.values()) {
    if (heading.placed || !heading.mesh.visible) continue;
    heading.mesh.position.copy(heading.target);
    heading.scale = heading.targetScale;
    heading.placed = true;
  }
}

/** The headset's counterpart of frameWall: the wall has a fixed size there. */
function frameAround(section) {
  const { magnify, width, height } = AROUND_FRONT;
  return {
    distance: AROUND.radius,
    magnify: section ? Math.min(magnify, width / section.width, height / section.height) : 1,
  };
}

// ---- Public API -------------------------------------------------------------

/** Show this set of events: adds new ones, updates existing ones, removes the rest. */
export function updateMarkets(events) {
  const volumes = events.map((e) => e.volume24hr);
  const minVol = Math.min(...volumes);
  const maxVol = Math.max(...volumes);
  const ids = new Set(events.map((e) => e.id));

  for (const [id, entry] of entries) if (!ids.has(id)) removeEntry(id, entry);
  for (const event of events) {
    let entry = entries.get(event.id);
    if (!entry) {
      entry = createEntry(event);
      entries.set(event.id, entry);
    }
    entry.event = event;
    const radius = volumeToRadius(event.volume24hr, minVol, maxVol);
    // Ignore small changes in volume: resizing one orb rearranges its neighbours
    if (!entry.radius || Math.abs(radius - entry.radius) > 0.1) entry.radius = radius;
    entry.shownChange = null; // the title or headline may have changed: redraw
  }
  applyLayout();
}

/** Re-fit after the window or the panels around the view changed. */
export function relayout() {
  layoutKey = '';
  applyLayout();
}

/** Send a ripple out from markets that just moved. */
export function rippleMarkets(changed) {
  if (cursor !== null || reducedMotion.matches) return;
  for (const [id, delta] of changed) {
    const entry = entries.get(id);
    if (!entry) continue;
    entry.rippleAt = performance.now();
    entry.rippleStrength = Math.min(0.35 + delta * 20, 1);
  }
}

export function setHistory(data) { history = data; }
export function getHistory() { return history; }
export function setTimeCursor(index) { cursor = index; }
export function getTimeCursor() { return cursor; }
export function setFilter(predicate) { isVisible = predicate; }
/** Highlight a market, or the title of a category. */
export function setHovered(id, category = null) {
  hoveredId = id;
  hoveredCategory = category;
}
export function getEntry(id) { return entries.get(id); }
export function getMarketsGroup() { return marketsGroup; }

export function setSelected(id) {
  for (const changed of [selectedId, id]) {
    const entry = entries.get(changed);
    if (entry) entry.shownPercent = null; // redraw the ring
  }
  selectedId = id;
}

/** Bring one category to the front, or with null put everything back in its place. */
export function bringForward(category) {
  if (category === front) return;
  front = category;
  frontVariant = undefined;
  applyLayout();
}

/** What a pointer can hit: the ring and title of every market in the current filter. */
export function getTargets() {
  return [...entries.values()].filter((e) => isVisible(e.event)).flatMap((e) => [e.face.mesh, e.label.mesh]);
}

export function getHeadingTargets() {
  return [...headings.values()].filter((h) => h.mesh.visible && !h.covered).map((h) => h.mesh);
}

/** Wrap the wall around the viewer for a headset, or flatten it again for a screen. */
export function setAround(options) {
  around = options && { scale: options.passthrough ? AROUND.roomScale : AROUND.vrScale };
  marketsGroup.rotation.set(0, 0, 0);
  marketsGroup.position.set(0, around ? AROUND.centreHeight : 0, 0);
  marketsGroup.scale.setScalar(around ? around.scale : 1);
  for (const item of [...entries.values(), ...headings.values()]) item.placed = false; // jump, don't fly past the viewer
  relayout();
}

// ---- Animation --------------------------------------------------------------

const viewer = new THREE.Vector3();
const targetScale = new THREE.Vector3();
const turn = new THREE.Matrix4();
const unturn = new THREE.Quaternion();
const toViewer = new THREE.Vector3();
const color = new THREE.Color();

/** Turn a label to be read: square to the screen, or towards the eyes in a headset. */
function faceViewer(object, position) {
  if (around) object.quaternion.setFromRotationMatrix(turn.lookAt(viewer, position, THREE.Object3D.DEFAULT_UP));
  else object.quaternion.copy(camera.quaternion);
}

/** Per-frame animation tick. Call from the main loop with the frame time in seconds. */
export function tickVisualization(time, dt) {
  const ease = 1 - Math.exp(-dt * 5);
  const still = reducedMotion.matches;
  const move = still ? 1 : ease;
  let redraws = REDRAWS_PER_FRAME;
  marketsGroup.updateWorldMatrix(true, false);
  marketsGroup.worldToLocal(viewer.copy(getViewer().position));

  for (const [id, entry] of entries) {
    const { event, group, sphere, billboard, face, label, ripple } = entry;

    // Position, with a gentle float
    group.position.lerp(entry.target, move);
    group.scale.lerp(targetScale.setScalar(entry.targetScale), move);
    if (!still) group.position.y += Math.sin(time * 0.0009 + entry.phase) * 0.0025;

    // Size
    const lift = id === hoveredId || id === selectedId ? 1.08 : 1;
    entry.grown += (entry.radius * lift - entry.grown) * move;
    const r = entry.grown;
    sphere.scale.setScalar(r);

    // Ring, number and ripple float just in front of the orb
    faceViewer(billboard, group.position);
    const distance = toViewer.copy(viewer).sub(group.position).length() / group.scale.x;
    toViewer.normalize().applyQuaternion(unturn.copy(billboard.quaternion).invert());
    const clearance = (r * 1.03) / toViewer.z; // the further off-centre, the more the orb bulges past
    face.mesh.position.copy(toViewer).multiplyScalar(clearance);
    // Being nearer must not make the ring look bigger than the space it was given
    const faceSize = r * FACE_SCALE * 2 * (1 - clearance / distance);
    face.mesh.scale.setScalar(faceSize);
    label.mesh.position.y = -r * FACE_SCALE - 0.58;
    label.mesh.scale.set(LABEL_WIDTH, LABEL_WIDTH * (174 / 512), 1);

    // Fade back whatever the filter leaves out
    entry.shown += ((isVisible(event) ? 1 : 0) - entry.shown) * move;
    entry.legible += ((entry.covered ? 0 : 1) - entry.legible) * move;
    const opacity = (0.07 + entry.shown * 0.93) * entry.legible;
    face.mesh.material.opacity = opacity;
    label.mesh.material.opacity = opacity;

    // Trading ripple + glow
    const age = (performance.now() - entry.rippleAt) / RIPPLE_MS;
    const pulse = age < 1 ? (1 - age) * entry.rippleStrength : 0;
    ripple.visible = pulse > 0 && entry.shown > 0.5;
    if (ripple.visible) {
      ripple.position.copy(face.mesh.position);
      ripple.scale.setScalar(faceSize * (1 + age * 0.45));
      ripple.material.opacity = pulse;
    }

    // Color
    const price = shownPrice(event);
    chanceColor(price, color).multiplyScalar((0.07 + entry.shown * 0.93) * (0.3 + entry.legible * 0.7));
    sphere.material.color.copy(color);
    sphere.material.emissive.copy(color);
    sphere.material.roughness = 1 - entry.shown * 0.68; // no highlights on what is faded back
    sphere.material.emissiveIntensity = 0.4 + pulse * 0.9;

    // Text, only when what it says has changed
    const percent = formatPercent(price);
    const change = cursor === null ? formatChange(headlineOutcome(event).change) : '';
    if (redraws > 0 && percent !== entry.shownPercent) {
      entry.shownPercent = percent;
      drawFace(entry, price);
      redraws--;
    }
    if (redraws > 0 && change !== entry.shownChange) {
      entry.shownChange = change;
      drawLabel(entry);
      redraws--;
    }
  }

  const visibleCategories = new Set([...entries.values()].filter((e) => isVisible(e.event)).map((e) => e.event.category));
  for (const [category, heading] of headings) {
    const { mesh } = heading;
    mesh.position.lerp(heading.target, move);
    heading.scale += (heading.targetScale - heading.scale) * move;
    mesh.scale.set(HEADING_WIDTH, HEADING_WIDTH / 2, 1).multiplyScalar(heading.scale);
    faceViewer(mesh, mesh.position);
    const hovered = category === hoveredCategory;
    mesh.material.color.set(hovered ? INK : INK_MUTED);
    // A dimmed title stays legible enough to pick: it is how you get to its section
    const lit = hovered || visibleCategories.has(category);
    const opacity = heading.covered ? 0 : lit ? 0.95 : 0.35;
    mesh.material.opacity += (opacity - mesh.material.opacity) * move;
  }
}
