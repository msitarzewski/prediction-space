/**
 * Interaction
 *
 * Screen: hover and click markets → HTML detail panel.
 * Headset: look at a market and pinch → 3D panel with a close button.
 * Both: pick the title of a section to bring it to the front.
 * Two-hand pinch: move/rotate marketsGroup. Head is fully decoupled.
 */

import * as THREE from 'three';
import { scene, camera, renderer, controllers, hands, getViewer, flyTo, leaveCloseUp, DRAG_PX } from './scene.js';
import {
  getEntry, getTargets, getHeadingTargets, getMarketsGroup, getHistory, getTimeCursor, setHovered, setSelected, chanceColor,
} from './visualization.js';
import {
  headlineOutcome, chanceInUS, inPlay, formatPercent, formatChange, formatGap, formatVolume, timing,
} from './data/polymarket.js';

// ---- DOM refs ---------------------------------------------------------------

const $ = (id) => document.getElementById(id);
const panel = $('detail-panel');

// ---- Selection --------------------------------------------------------------

let selectedId = null;
const listeners = new Set();

/** Called with the selected event, or null, whenever the selection changes. */
export function onSelect(listener) {
  listeners.add(listener);
}

/** Open a market. `fly` brings the camera to it, for selections made outside the 3D view. */
export function selectMarket(id, { fly = false } = {}) {
  const entry = getEntry(id);
  if (!entry) return;
  selectedId = id;
  setSelected(id);
  if (renderer.xr.isPresenting) {
    showXRPanel(entry.event);
  } else {
    renderDetail();
    panel.hidden = false;
  }
  listeners.forEach((listener) => listener(entry.event));
  if (fly && !renderer.xr.isPresenting) flyTo(entry.focus);
}

export function clearSelection() {
  if (selectedId === null) return;
  selectedId = null;
  setSelected(null);
  panel.hidden = true;
  leaveCloseUp();
  xrPanel.visible = false;
  listeners.forEach((listener) => listener(null));
}

let sectionListener;

/** Called with a category when its title is picked, or null when the viewer steps back from one. */
export function onSection(listener) {
  sectionListener = listener;
}

/** Close the open market, or if there is none, put the section in front back in its place. */
export function stepBack() {
  if (selectedId !== null) clearSelection();
  else sectionListener(null);
}

/** Refresh whichever panel is open after prices, history or the time shown changed. */
export function refreshSelection(changed) {
  if (selectedId === null || (changed && !changed.has(selectedId))) return;
  const entry = getEntry(selectedId);
  if (!entry) clearSelection();
  else if (xrPanel.visible) drawXRPanel(entry.event);
  else if (!panel.hidden) renderDetail();
}

// ---- Sparkline (shared by both panels) --------------------------------------

/** The past week plus the live price, scaled into a w × h box. */
function sparkline(event, w, h) {
  const history = getHistory();
  const past = history?.series[event.headline];
  if (!past) return null;
  const values = [...past, headlineOutcome(event).price];
  const known = values.filter((v) => v !== null);
  // At least 10 points tall, so noise on a settled market doesn't look like drama
  const middle = (Math.min(...known) + Math.max(...known)) / 2;
  const span = Math.max(Math.max(...known) - Math.min(...known), 0.1);
  const low = Math.min(Math.max(middle - span / 2, 0), 1 - span);
  const x = (i) => (i / (values.length - 1)) * w;
  const y = (v) => h - ((v - low) / span) * h;
  return {
    values,
    timeAt: (i) => (i >= past.length ? Date.now() : (history.t0 + i * history.step) * 1000),
    low, high: low + span, x, y,
    points: values.map((v, i) => (v === null ? null : [x(i), y(v)])).filter(Boolean),
  };
}

const timeFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric',
});
export const formatTime = (ms) => timeFormat.format(ms);

// ---- Detail panel (screen) --------------------------------------------------

const SPARK_W = 320;
const SPARK_H = 72;
const SVG = 'http://www.w3.org/2000/svg';

function svg(name, attributes) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let spark = null;
let sparkHover = null; // index under the pointer

function renderSpark(event) {
  const chart = $('detail-spark');
  spark = sparkline(event, SPARK_W, SPARK_H);
  $('detail-history').hidden = !spark;
  if (!spark) return;

  const nodes = [
    svg('line', { class: 'spark-base', x1: 0, x2: SPARK_W, y1: SPARK_H, y2: SPARK_H }),
    svg('polyline', { class: 'spark-line', points: spark.points.map((p) => p.join()).join(' ') }),
  ];
  const cursor = getTimeCursor();
  const at = sparkHover ?? (cursor === null ? spark.values.length - 1 : Math.round(cursor));
  const value = spark.values[at];
  if (at < spark.values.length - 1) {
    nodes.push(svg('line', { class: 'spark-cursor', x1: spark.x(at), x2: spark.x(at), y1: 0, y2: SPARK_H }));
  }
  if (value !== null) nodes.push(svg('circle', { class: 'spark-dot', cx: spark.x(at), cy: spark.y(value), r: 4 }));
  chart.replaceChildren(...nodes);
  const known = spark.values.filter((v) => v !== null);
  chart.setAttribute('aria-label',
    `Past 7 days: from ${formatPercent(known[0])} to ${formatPercent(known.at(-1))}, `
    + `low ${formatPercent(Math.min(...known))}, high ${formatPercent(Math.max(...known))}`);
  $('spark-high').textContent = formatPercent(spark.high);
  $('spark-low').textContent = formatPercent(spark.low);
  $('spark-readout').textContent = at === spark.values.length - 1
    ? 'Past 7 days'
    : `${formatTime(spark.timeAt(at))} · ${formatPercent(value)}`;
}

$('detail-spark').addEventListener('pointermove', (e) => {
  const box = e.currentTarget.getBoundingClientRect();
  const t = Math.min(Math.max((e.clientX - box.left) / box.width, 0), 1);
  sparkHover = Math.round(t * (spark.values.length - 1));
  renderSpark(getEntry(selectedId).event);
});
$('detail-spark').addEventListener('pointerleave', () => {
  sparkHover = null;
  if (selectedId !== null) renderSpark(getEntry(selectedId).event);
});

/** What Polymarket US says, for a market that both exchanges have. */
function renderComparison(event, headline) {
  const other = chanceInUS(event);
  const late = event.us && inPlay(event);
  $('detail-us').hidden = other === null && !late;
  if ($('detail-us').hidden) return;
  if (!$('detail-us').firstChild) {
    const link = el('a', '', 'Polymarket US');
    link.target = '_blank';
    link.rel = 'noopener';
    $('detail-us').append(el('b'), ' on ', link, el('span'));
  }
  const [chance, on, link, rest] = $('detail-us').childNodes;
  link.href = `https://polymarket.us/event/${encodeURIComponent(event.us.slug)}`;
  chance.textContent = late ? '' : formatPercent(other);
  on.textContent = late ? '' : ' on ';
  rest.textContent = late
    ? " isn't compared during play: its price arrives too late"
    : `, ${formatGap(headline.price, other)}`;
}

function renderDetail() {
  const { event } = getEntry(selectedId);
  const headline = headlineOutcome(event);

  $('detail-title').textContent = event.title;
  $('detail-chance').textContent = formatPercent(headline.price);
  $('detail-name').textContent = headline.name;
  const change = formatChange(headline.change);
  $('detail-change').textContent = change && `${change} pts today`;
  renderComparison(event, headline);
  renderSpark(event);

  const rows = event.binary ? [] : [...event.outcomes].sort((a, b) => b.price - a.price).map((outcome) => {
    const row = el('div', 'outcome-row');
    if (outcome === headline) row.classList.add('is-headline');
    const bar = el('div', 'outcome-bar');
    const fill = el('div', 'outcome-fill');
    fill.style.width = `${outcome.price * 100}%`;
    bar.append(fill);
    const chance = el('span', 'outcome-pct', formatPercent(outcome.price));
    if (outcome.us != null && !inPlay(event)) chance.prepend(el('span', 'outcome-us', `US ${formatPercent(outcome.us)}`));
    row.append(el('span', 'outcome-name', outcome.name), chance, bar);
    return row;
  });
  if (event.moreOutcomes > 0) rows.push(el('div', 'outcome-more', `+ ${event.moreOutcomes} more on Polymarket`));
  $('detail-outcomes').replaceChildren(...rows);
  $('detail-outcomes').hidden = rows.length === 0;

  $('detail-volume').textContent = formatVolume(event.volume24hr);
  $('detail-total').textContent = formatVolume(event.totalVolume);
  $('detail-ends').textContent = timing(event);
  $('detail-link').href = `https://polymarket.com/event/${encodeURIComponent(event.slug)}`;
}

$('detail-close').addEventListener('click', clearSelection);

// ---- Picking (screen and headset) -------------------------------------------

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let pointerMoved = false;
let pressedAt = null;

/**
 * What the raycaster hits: { type: 'close' | 'panel' | 'market' | 'section' | 'nothing' }.
 * The headset panel is drawn on top of everything, so it also catches rays first.
 */
function pick() {
  if (xrPanel.visible) {
    const [close] = raycaster.intersectObject(closeButton.mesh);
    if (close) return { type: 'close', point: close.point };
    const [surface] = raycaster.intersectObject(board.mesh);
    if (surface) return { type: 'panel', point: surface.point };
  }
  const [market] = raycaster.intersectObjects(getTargets(), false);
  if (market) return { type: 'market', point: market.point, id: market.object.userData.eventId };
  const [heading] = raycaster.intersectObjects(getHeadingTargets(), false);
  if (heading) return { type: 'section', point: heading.point, category: heading.object.userData.category };
  return { type: 'nothing' };
}

function underPointer() {
  raycaster.setFromCamera(pointer, camera);
  return pick();
}

function alongRay(origin, direction) {
  raycaster.set(origin, direction);
  return pick();
}

/** What a click or a pinch does. */
function activate(target) {
  if (target.type === 'market') selectMarket(target.id);
  else if (target.type === 'section') sectionListener(target.category);
  else if (target.type === 'close') clearSelection();
  else if (target.type === 'nothing') stepBack();
}

// ---- Pointer on the 3D view --------------------------------------------------

function trackPointer(e) {
  pointer.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
}

renderer.domElement.addEventListener('pointermove', (e) => {
  trackPointer(e);
  pointerMoved = true;
});
renderer.domElement.addEventListener('pointerleave', () => {
  pointerMoved = false;
  setHovered(null);
});
renderer.domElement.addEventListener('pointerdown', (e) => {
  pressedAt = [e.clientX, e.clientY];
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (renderer.xr.isPresenting || !pressedAt) return;
  // A drag turns the view; only a click selects.
  const dragged = Math.hypot(e.clientX - pressedAt[0], e.clientY - pressedAt[1]) > DRAG_PX;
  pressedAt = null;
  if (dragged) return;
  trackPointer(e);
  activate(underPointer());
});

// ---- 3D panel (headset) -----------------------------------------------------

const PANEL_W = 1.2;
const CANVAS_W = 800;
const CANVAS_H = 620;
const PANEL_H = PANEL_W * (CANVAS_H / CANVAS_W);
const CLOSE_SIZE = 0.13; // over 4 degrees across at arm's length: easy to look at

function canvasPlane(width, height, canvasWidth, canvasHeight) {
  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({
      map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false,
    }),
  );
  return { mesh, texture, ctx: canvas.getContext('2d') };
}

const board = canvasPlane(PANEL_W, PANEL_H, CANVAS_W, CANVAS_H);
board.mesh.renderOrder = 10;
const closeButton = canvasPlane(CLOSE_SIZE, CLOSE_SIZE, 128, 128);
closeButton.mesh.renderOrder = 11;
closeButton.mesh.position.set(PANEL_W / 2 - CLOSE_SIZE / 2 - 0.015, PANEL_H / 2 - CLOSE_SIZE / 2 - 0.015, 0.004);

const xrPanel = new THREE.Group();
xrPanel.add(board.mesh, closeButton.mesh);
xrPanel.visible = false;
scene.add(xrPanel);

function drawCloseButton(highlighted) {
  const { ctx, texture } = closeButton;
  ctx.clearRect(0, 0, 128, 128);
  ctx.fillStyle = highlighted ? '#eef3ff' : 'rgba(140, 160, 210, 0.28)';
  ctx.beginPath();
  ctx.arc(64, 64, 56, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = highlighted ? '#07101f' : '#eef3ff';
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(44, 44);
  ctx.lineTo(84, 84);
  ctx.moveTo(84, 44);
  ctx.lineTo(44, 84);
  ctx.stroke();
  texture.needsUpdate = true;
}
drawCloseButton(false);

function drawXRPanel(event) {
  const { ctx, texture } = board;
  const font = 'system-ui, -apple-system, sans-serif';
  const headline = headlineOutcome(event);
  const fit = (text, width) => {
    let t = text;
    while (t.length > 1 && ctx.measureText(t).width > width) t = `${t.slice(0, -2).trimEnd()}…`;
    return t;
  };
  const text = (value, x, y, style, color, align = 'left', width = CANVAS_W - 72) => {
    ctx.font = `${style} ${font}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(fit(value, width), x, y);
  };

  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgba(12, 18, 36, 0.96)';
  ctx.beginPath();
  ctx.roundRect(0, 0, CANVAS_W, CANVAS_H, 32);
  ctx.fill();

  text(event.title, 36, 62, '600 32px', '#eef3ff', 'left', CANVAS_W - 170);
  text(formatPercent(headline.price), 36, 148, '700 76px', '#eef3ff');
  const nameX = 36 + ctx.measureText(formatPercent(headline.price)).width + 24;
  text(headline.name, nameX, 118, '500 26px', '#a3aec8', 'left', CANVAS_W - nameX - 36);
  const change = formatChange(headline.change);
  if (change) text(`${change} pts today`, nameX, 148, '600 24px', '#ffa04d');
  const other = chanceInUS(event);
  if (other !== null) {
    const x = change ? nameX + ctx.measureText(`${change} pts today`).width + 20 : nameX;
    text(`US ${formatPercent(other)}, ${formatGap(headline.price, other)}`, x, 148, '600 24px', '#eef3ff', 'left', CANVAS_W - x - 36);
  }

  const line = sparkline(event, CANVAS_W - 72, 90);
  if (line) {
    ctx.save();
    ctx.translate(36, 176);
    ctx.strokeStyle = 'rgba(160, 180, 230, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 90);
    ctx.lineTo(CANVAS_W - 72, 90);
    ctx.stroke();
    ctx.strokeStyle = '#6aabf1';
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    line.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    ctx.restore();
    text('Past 7 days', 36, 294, '400 20px', '#a3aec8');
  }

  const rows = event.binary ? [] : [...event.outcomes].sort((a, b) => b.price - a.price).slice(0, 5);
  rows.forEach((outcome, i) => {
    const y = 336 + i * 46;
    text(outcome.name, 36, y, outcome === headline ? '600 24px' : '400 24px', '#eef3ff', 'left', 520);
    text(formatPercent(outcome.price), CANVAS_W - 36, y, '600 24px', '#eef3ff', 'right');
    ctx.fillStyle = 'rgba(160, 180, 230, 0.16)';
    ctx.fillRect(36, y + 9, CANVAS_W - 72, 6);
    ctx.fillStyle = `#${chanceColor(0.55).getHexString()}`;
    ctx.fillRect(36, y + 9, (CANVAS_W - 72) * outcome.price, 6);
  });

  text(`24h ${formatVolume(event.volume24hr)}  ·  Total ${formatVolume(event.totalVolume)}  ·  ${timing(event)}`,
    36, CANVAS_H - 28, '400 22px', '#a3aec8');
  texture.needsUpdate = true;
}

function showXRPanel(event) {
  drawXRPanel(event);
  const { position, direction } = getViewer();
  xrPanel.position.copy(position).addScaledVector(direction, 1.5);
  xrPanel.lookAt(position);
  xrPanel.visible = true;
}

// ---- Gaze (headset) ---------------------------------------------------------

const RETICLE_DISTANCE = 3; // when looking at nothing
const reticle = new THREE.Mesh(
  new THREE.RingGeometry(0.006, 0.011, 32),
  new THREE.MeshBasicMaterial({
    color: 0xeef3ff, transparent: true, opacity: 0.8, depthTest: false, depthWrite: false, toneMapped: false, fog: false,
  }),
);
reticle.renderOrder = 12;
reticle.visible = false;
scene.add(reticle);

let closeHighlighted = false;

function updateGaze() {
  const { position, direction } = getViewer();
  const target = alongRay(position, direction);
  setHovered(target.id ?? null, target.category);
  if (closeHighlighted !== (target.type === 'close')) {
    closeHighlighted = !closeHighlighted;
    drawCloseButton(closeHighlighted);
  }
  if (target.point) reticle.position.copy(target.point).addScaledVector(direction, -0.01);
  else reticle.position.copy(position).addScaledVector(direction, RETICLE_DISTANCE);
  // Constant apparent size, near or far
  reticle.scale.setScalar(Math.max(reticle.position.distanceTo(position), 0.5));
  reticle.lookAt(position);
  reticle.visible = true;
}

// ---- Pinch select -----------------------------------------------------------

const rayOrigin = new THREE.Vector3();
const rayDirection = new THREE.Vector3();

function onPinch(controller, inputSource) {
  // Skip selection when both hands are pinching (move/rotate gesture)
  if (pinchState.hands[0].pinching && pinchState.hands[1].pinching) return;

  const { position, direction } = getViewer();
  let target = alongRay(position, direction);
  if (inputSource?.targetRayMode === 'transient-pointer') {
    // The headset tells us where the eyes were at the pinch: better than where the head points.
    controller.updateMatrixWorld(true);
    rayOrigin.setFromMatrixPosition(controller.matrixWorld);
    rayDirection.set(0, 0, -1).transformDirection(controller.matrixWorld);
    target = alongRay(rayOrigin, rayDirection);
  }

  activate(target);
}

for (const controller of controllers) {
  controller.addEventListener('selectstart', (e) => onPinch(controller, e.data));
}

// ---- Two-Hand Pinch Zoom/Rotate ---------------------------------------------
// Only two-hand pinch manipulates the scene. No single-hand rotation.
// Head movement is fully decoupled from marketsGroup.

const PINCH_THRESHOLD = 0.04;

const pinchState = {
  hands: [
    { pinching: false, pos: new THREE.Vector3() },
    { pinching: false, pos: new THREE.Vector3() },
  ],
  twoHand: { active: false, initDist: 0, initAngle: 0, initRotY: 0, initMid: new THREE.Vector3(), initPos: new THREE.Vector3(), initForward: new THREE.Vector3(), initRight: new THREE.Vector3(), pivotPos: new THREE.Vector3() },
};

const _thumbPos = new THREE.Vector3();
const _indexPos = new THREE.Vector3();

function updatePinchGestures() {
  const marketsGroup = getMarketsGroup();

  for (let i = 0; i < 2; i++) {
    const hand = hands[i];
    const hs = pinchState.hands[i];

    if (!hand.joints) { hs.pinching = false; continue; }

    const thumbJoint = hand.joints['thumb-tip'];
    const indexJoint = hand.joints['index-finger-tip'];

    // A hand that is out of sight keeps its last pose, so check that it is being tracked
    if (hand.visible && thumbJoint?.visible && indexJoint?.visible) {
      _thumbPos.setFromMatrixPosition(thumbJoint.matrixWorld);
      _indexPos.setFromMatrixPosition(indexJoint.matrixWorld);
      const dist = _thumbPos.distanceTo(_indexPos);
      hs.pinching = dist < PINCH_THRESHOLD;
      hs.pos.copy(_indexPos);
    } else {
      hs.pinching = false;
    }
  }

  const bothPinching = pinchState.hands[0].pinching && pinchState.hands[1].pinching;

  if (bothPinching) {
    const p0 = pinchState.hands[0].pos;
    const p1 = pinchState.hands[1].pos;
    const currentDist = p0.distanceTo(p1);
    const currentAngle = Math.atan2(p1.x - p0.x, p1.z - p0.z);
    const currentMid = new THREE.Vector3(
      (p0.x + p1.x) / 2,
      (p0.y + p1.y) / 2,
      (p0.z + p1.z) / 2,
    );

    if (!pinchState.twoHand.active) {
      pinchState.twoHand.active = true;
      pinchState.twoHand.initDist = currentDist;
      pinchState.twoHand.initAngle = currentAngle;
      pinchState.twoHand.initRotY = marketsGroup.rotation.y;
      pinchState.twoHand.initMid.copy(currentMid);
      pinchState.twoHand.initPos.copy(marketsGroup.position);
      // Capture user's position and directions at gesture start
      const xrCam = renderer.xr.getCamera();
      xrCam.getWorldPosition(pinchState.twoHand.pivotPos);
      pinchState.twoHand.pivotPos.y = 0; // pivot around Y axis at floor level
      xrCam.getWorldDirection(pinchState.twoHand.initForward);
      pinchState.twoHand.initForward.y = 0;
      pinchState.twoHand.initForward.normalize();
      pinchState.twoHand.initRight.crossVectors(
        new THREE.Vector3(0, 1, 0),
        pinchState.twoHand.initForward,
      ).normalize();
    } else {
      const fwd = pinchState.twoHand.initForward;
      const right = pinchState.twoHand.initRight;
      const initPos = pinchState.twoHand.initPos;
      const initMid = pinchState.twoHand.initMid;

      // Forward/back — spread moves scene toward user, contract away
      const distDelta = currentDist - pinchState.twoHand.initDist;

      // Left/right — both hands shift laterally
      const midDeltaX = currentMid.x - initMid.x;
      const midDeltaZ = currentMid.z - initMid.z;
      const lateralDelta = midDeltaX * right.x + midDeltaZ * right.z;

      marketsGroup.position.x = initPos.x - fwd.x * distDelta * 8 + right.x * lateralDelta * 5;
      marketsGroup.position.z = initPos.z - fwd.z * distDelta * 8 + right.z * lateralDelta * 5;

      // Rotate around group's own origin
      const angleDelta = currentAngle - pinchState.twoHand.initAngle;
      marketsGroup.rotation.y = pinchState.twoHand.initRotY + angleDelta;

      // Translate Y — both hands moving up/down together
      const deltaY = currentMid.y - initMid.y;
      marketsGroup.position.y = initPos.y + deltaY * 5;
    }
  } else {
    pinchState.twoHand.active = false;
  }
}

// ---- Per-frame tick (called from main.js after tickVisualization) ------------

export function tickInteraction() {
  if (!renderer.xr.isPresenting) {
    reticle.visible = false;
    if (pointerMoved && !pressedAt) {
      pointerMoved = false;
      const target = underPointer();
      setHovered(target.id ?? null, target.category);
      renderer.domElement.style.cursor = target.type === 'nothing' ? '' : 'pointer';
    }
    return;
  }

  updateGaze();
  updatePinchGestures();
  if (xrPanel.visible) xrPanel.lookAt(getViewer().position);
}
