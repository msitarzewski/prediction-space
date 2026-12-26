/**
 * Scene Setup
 *
 * Three.js scene, camera framing, post-processing and WebXR sessions.
 * On a screen the camera looks at the wall of markets from the front;
 * in a headset the scene is entered in VR or placed in the room (AR).
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { TexturePass } from 'three/addons/postprocessing/TexturePass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const BACKGROUND = new THREE.Color(0x060914);

export const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// ---- Renderer ---------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
// Color carries data here, and this curve leaves colors alone below the highlights.
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.xr.enabled = true;
document.getElementById('canvas-container').appendChild(renderer.domElement);

// ---- Scene ------------------------------------------------------------------

const scene = new THREE.Scene();
scene.background = BACKGROUND;
scene.fog = new THREE.FogExp2(BACKGROUND, 0.012);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.3;
pmrem.dispose();

const keyLight = new THREE.DirectionalLight(0xffffff, 0.8);
keyLight.position.set(6, 14, 18);
scene.add(keyLight);

// ---- Backdrop (hidden when you can see your own room) -------------------------

const backdrop = new THREE.Group();
backdrop.renderOrder = -1; // see-through things don't sort by themselves: this goes behind all of them
scene.add(backdrop);

const grid = new THREE.GridHelper(160, 80, 0x2a3a66, 0x1a2444);
grid.material.opacity = 0.35;
grid.material.transparent = true;
grid.material.depthWrite = false;
backdrop.add(grid);

const starCount = 700;
const starPositions = new Float32Array(starCount * 3);
const star = new THREE.Vector3();
for (let i = 0; i < starCount; i++) {
  star.randomDirection().multiplyScalar(70 + Math.random() * 60).toArray(starPositions, i * 3);
}
const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
backdrop.add(new THREE.Points(starGeo, new THREE.PointsMaterial({
  color: 0x8899cc, size: 0.22, transparent: true, opacity: 0.5, fog: false,
})));

// ---- Camera + controls ------------------------------------------------------

const FOV = 50;
const camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / window.innerHeight, 0.05, 300);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.zoomToCursor = true;
// Stay in front of the wall: behind it everything reads mirrored.
controls.minAzimuthAngle = -1.1;
controls.maxAzimuthAngle = 1.1;
controls.minPolarAngle = Math.PI / 2 - 0.9;
controls.maxPolarAngle = Math.PI / 2 + 0.5;
controls.minDistance = 3;

const SWAY = 0.04; // radians. More would push titles into each other: see ORB_GAP in layout.js
const READABLE = 56; // pixels per unit at which titles are comfortable to read
const view = {
  insets: { left: 0, right: 0, top: 0, bottom: 0 }, // pixels covered by panels
  sheet: 0, // more pixels covered at the bottom, by something that comes and goes
  distance: 30,
  closeUp: 2, // zoom on a selected market
  atHome: true,
  focus: null,    // the point being looked at up close
  arriving: true, // still on the way to where the camera was sent
};
const home = new THREE.Vector3();
const origin = new THREE.Vector3();

function usableArea() {
  const { left, right, top, bottom } = view.insets;
  return {
    width: Math.max(window.innerWidth - left - right, 200),
    height: Math.max(window.innerHeight - top - bottom, 200),
  };
}

/**
 * Width / height of the space the wall should be shaped for. Leaves out the
 * details panel: opening it moves the camera back but must not rearrange markets.
 */
export function viewAspect() {
  const { width, height } = usableArea();
  return (width + view.insets.right) / height;
}

/**
 * Fit a wall in the free part of the screen, and in front of it the section that was
 * brought forward, if any. Returns the camera distance and how much larger than the
 * rest that section can be shown.
 */
export function frameWall({ width, height }, section) {
  const area = usableArea();
  const fit = Math.max(width / area.width, height / area.height);
  const unitsPerPixel = fit * 1.04;
  const closeUp = Math.max(READABLE * unitsPerPixel, 2);
  const magnify = section
    ? Math.min((area.width * fit) / section.width, (area.height * fit) / section.height, closeUp)
    : 1;
  view.closeUp = closeUp / magnify;
  view.distance = (unitsPerPixel * window.innerHeight) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  grid.position.y = -height / 2 - 2;

  if (!renderer.xr.isPresenting) {
    const { left, right, top, bottom } = view.insets;
    camera.setViewOffset(
      window.innerWidth, window.innerHeight,
      (right - left) / 2, (bottom + view.sheet - top) / 2,
      window.innerWidth, window.innerHeight,
    );
    view.arriving = true;
  }
  return { distance: view.distance, magnify };
}

/** `sheet` moves the centre of the view without re-fitting the wall. */
export function setInsets({ sheet = 0, ...insets }) {
  Object.assign(view.insets, insets);
  view.sheet = sheet;
}

export function flyHome() {
  view.atHome = true;
  view.focus = null;
  view.arriving = true;
}

/**
 * Look at a point of the wall up close, and keep following it if it moves.
 * This turns and zooms from the home position instead of flying in: markets are
 * arranged so that none covers another from there, and only from there.
 */
export function flyTo(point) {
  view.atHome = false;
  view.focus = point;
}

/** Back to the overview, unless the viewer has since moved the camera themselves. */
export function leaveCloseUp() {
  if (view.focus) flyHome();
}

function takeControl() {
  view.atHome = false;
  view.focus = null;
}
renderer.domElement.addEventListener('wheel', takeControl, { passive: true });

// A press only takes the camera over once it turns into a drag: a click must leave
// it on course, so that the wall still makes room for the panel the click opens.
export const DRAG_PX = 5;
let press = null;
renderer.domElement.addEventListener('pointerdown', (e) => { press = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointermove', (e) => {
  if (press && Math.hypot(e.clientX - press[0], e.clientY - press[1]) > DRAG_PX) takeControl();
});
for (const type of ['pointerup', 'pointercancel']) {
  renderer.domElement.addEventListener(type, () => {
    press = null;
    view.arriving = true; // undo the few pixels a click may have turned it
  });
}

function setZoom(zoom) {
  if (Math.abs(zoom - camera.zoom) < 1e-5) return;
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
}

export function tickCamera(time, dt) {
  if (renderer.xr.isPresenting) return;
  if (view.focus || (view.atHome && view.arriving)) {
    const k = reducedMotion.matches ? 1 : 1 - Math.exp(-dt * 4);
    home.set(0, 0, view.distance);
    camera.position.lerp(home, k);
    controls.target.lerp(view.focus ?? origin, k);
    setZoom(camera.zoom + ((view.focus ? view.closeUp : 1) - camera.zoom) * k);
    if (camera.position.distanceTo(home) < 0.02 && Math.abs(camera.zoom - 1) < 0.001) view.arriving = false;
  } else if (view.atHome && !reducedMotion.matches) {
    // A slow sway, because parallax is what makes depth visible on a flat screen
    const k = 1 - Math.exp(-dt * 0.8);
    const angle = Math.sin(time * 0.00018) * SWAY;
    camera.position.x += (Math.sin(angle) * view.distance - camera.position.x) * k;
    camera.position.z += (Math.cos(angle) * view.distance - camera.position.z) * k;
  }
  controls.maxDistance = view.distance * 1.5 * camera.zoom;
  controls.update();
}

// ---- Post-processing --------------------------------------------------------

// Threshold 1: only what is brighter than white glows, which is a market being traded.
// The scene gets its own antialiased target and the effects run on plain ones. Bloom
// blends onto the buffer it is given, and in the Quest browser Three.js discards an
// antialiased buffer once it is resolved: blending onto one leaves a black page.
const bufferSize = renderer.getDrawingBufferSize(new THREE.Vector2());
const sceneTarget = new THREE.WebGLRenderTarget(bufferSize.x, bufferSize.y, {
  type: THREE.HalfFloatType, samples: 4,
});
const composer = new EffectComposer(renderer);
composer.addPass(new TexturePass(sceneTarget.texture));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.45, 0.6, 1));
composer.addPass(new OutputPass());

export function render() {
  if (renderer.xr.isPresenting) {
    renderer.render(scene, camera);
    return;
  }
  renderer.setRenderTarget(sceneTarget);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  composer.render();
}

window.addEventListener('resize', () => {
  if (renderer.xr.isPresenting) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  renderer.getDrawingBufferSize(bufferSize);
  sceneTarget.setSize(bufferSize.x, bufferSize.y);
});

// ---- WebXR sessions ---------------------------------------------------------

/** Session modes this device supports, room view first. */
export async function supportedXRModes() {
  if (!navigator.xr) return [];
  const modes = ['immersive-ar', 'immersive-vr'];
  const supported = await Promise.all(modes.map((m) => navigator.xr.isSessionSupported(m).catch(() => false)));
  return modes.filter((_, i) => supported[i]);
}

const beforeXR = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), zoom: 1 };

export async function enterXR(mode) {
  const session = await navigator.xr.requestSession(mode, {
    optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'],
  });
  // The headset is about to move this camera; remember where the screen left it.
  beforeXR.position.copy(camera.position);
  beforeXR.quaternion.copy(camera.quaternion);
  beforeXR.zoom = camera.zoom;
  await renderer.xr.setSession(session);
}

/** onStart receives { passthrough }: whether the real room is visible. */
export function onXRSession({ onStart, onEnd }) {
  renderer.xr.addEventListener('sessionstart', () => {
    const passthrough = renderer.xr.getSession().environmentBlendMode !== 'opaque';
    camera.clearViewOffset();
    backdrop.visible = !passthrough;
    scene.background = passthrough ? null : BACKGROUND;
    grid.position.y = 0;
    onStart({ passthrough });
  });
  renderer.xr.addEventListener('sessionend', () => {
    backdrop.visible = true;
    scene.background = BACKGROUND;
    camera.position.copy(beforeXR.position);
    camera.quaternion.copy(beforeXR.quaternion);
    camera.fov = FOV; // Three.js leaves the headset's field of view on it, and resets the zoom
    camera.zoom = beforeXR.zoom;
    window.dispatchEvent(new Event('resize'));
    onEnd();
  });
}

const viewerPosition = new THREE.Vector3();
const viewerDirection = new THREE.Vector3();

/** Where the viewer is and which way they face, on a screen or in a headset. */
export function getViewer() {
  const eye = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  eye.getWorldPosition(viewerPosition);
  eye.getWorldDirection(viewerDirection);
  return { position: viewerPosition, direction: viewerDirection };
}

// ---- XR controllers (indices 0-3) -------------------------------------------
// 0-1: standard controllers / hand sources
// 2-3: Vision Pro transient pointers (gaze + pinch)

const controllerModelFactory = new XRControllerModelFactory();
const controllers = [];
for (let i = 0; i < 4; i++) {
  const controller = renderer.xr.getController(i);
  scene.add(controller);
  controllers.push(controller);
}
for (let i = 0; i < 2; i++) {
  const grip = renderer.xr.getControllerGrip(i);
  grip.add(controllerModelFactory.createControllerModel(grip));
  scene.add(grip);
}

// ---- XR hands ---------------------------------------------------------------

const handModelFactory = new XRHandModelFactory();
const hands = [];
for (let i = 0; i < 2; i++) {
  const hand = renderer.xr.getHand(i);
  hand.add(handModelFactory.createHandModel(hand));
  scene.add(hand);
  hands.push(hand);
}

export { scene, camera, renderer, controllers, hands };
