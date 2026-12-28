/**
 * Main entry point
 *
 * Wires together scene, visualization, interaction, UI and the live feed.
 * Runs the animation loop.
 */

import { renderer, render, tickCamera } from './scene.js';
import { updateMarkets, rippleMarkets, setHistory, tickVisualization } from './visualization.js';
import { tickInteraction, refreshSelection } from './interaction.js';
import { showStatus, updateList, updateRows, enableTimeline, tickTimeline } from './ui.js';
import { MarketFeed } from './data/polymarket.js';

// ---- Live feed --------------------------------------------------------------

const feed = new MarketFeed();

feed.addEventListener('status', (e) => showStatus(e.detail));
feed.addEventListener('update', (e) => {
  updateMarkets(e.detail.events);
  updateList(e.detail.events, e.detail.stale);
  refreshSelection();
});
feed.addEventListener('tick', (e) => {
  rippleMarkets(e.detail.changed);
  updateRows(e.detail.changed);
  refreshSelection(e.detail.changed);
});
feed.addEventListener('compared', (e) => {
  updateRows(e.detail.changed);
  refreshSelection(e.detail.changed);
});
feed.addEventListener('history', (e) => {
  setHistory(e.detail);
  enableTimeline();
  refreshSelection();
});

// Nobody is looking at a hidden tab: let go of the stream after a minute.
let hiddenTimer;
function onVisibility() {
  clearTimeout(hiddenTimer);
  if (document.hidden) hiddenTimer = setTimeout(() => feed.stop(), 60_000);
  else feed.start();
}
document.addEventListener('visibilitychange', onVisibility);
onVisibility(); // it may have been opened in the background

// ---- Animation loop ---------------------------------------------------------

let last = performance.now();

renderer.setAnimationLoop((time) => {
  const dt = Math.min((time - last) / 1000, 0.1); // a paused tab must not jump
  last = time;
  tickTimeline(dt);
  tickCamera(time, dt);
  tickVisualization(time, dt);
  tickInteraction();
  render();
});
