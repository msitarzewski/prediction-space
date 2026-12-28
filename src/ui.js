/**
 * UI
 *
 * Everything around the 3D view: the market list (search, sort, categories),
 * the week timeline, headset buttons, deep links and keyboard shortcuts.
 * The list holds the same information as the scene, so nothing needs 3D to be read.
 */

import {
  renderer, setInsets, flyHome, flyTo, reducedMotion, supportedXRModes, enterXR, onXRSession,
} from './scene.js';
import {
  relayout, setFilter, setTimeCursor, getTimeCursor, getHistory, setAround, setHovered, getEntry, bringForward,
} from './visualization.js';
import {
  selectMarket, clearSelection, stepBack, onSelect, onSection, refreshSelection, formatTime,
} from './interaction.js';
import {
  CATEGORIES, headlineOutcome, chanceInUS, formatPercent, formatChange, formatGap, formatVolume, timing,
} from './data/polymarket.js';

const $ = (id) => document.getElementById(id);
const compact = window.matchMedia('(max-width: 860px)');

// ---- Status -----------------------------------------------------------------

const STATUS_LABELS = { live: 'Live', delayed: 'Delayed', reconnecting: 'Reconnecting…' };

export function showStatus(status) {
  $('status').dataset.state = status;
  $('status-text').textContent = STATUS_LABELS[status];
}

// ---- Market list ------------------------------------------------------------

let events = [];
let query = '';
let category = null;
let sort = 'moving';
let selectedId = null;
const rows = new Map(); // event id -> { button, parts }

const endsAt = (e) => {
  const ms = e.endDate ? new Date(e.endDate) - Date.now() : Infinity;
  return ms > 0 ? ms : Infinity; // already past: waiting for a result, not ending soon
};
const gap = (e) => {
  const other = chanceInUS(e);
  return other === null ? -1 : Math.abs(other - headlineOutcome(e).price);
};
const SORTS = {
  moving: (a, b) => Math.abs(headlineOutcome(b).change ?? 0) - Math.abs(headlineOutcome(a).change ?? 0),
  volume: (a, b) => b.volume24hr - a.volume24hr,
  ending: (a, b) => endsAt(a) - endsAt(b),
  gap: (a, b) => gap(b) - gap(a) || b.volume24hr - a.volume24hr,
};

function matches(event) {
  if (category && event.category !== category) return false;
  if (!query) return true;
  const text = `${event.title} ${event.outcomes.map((o) => o.name).join(' ')}`.toLowerCase();
  return query.split(/\s+/).every((word) => text.includes(word));
}

function createRow(id) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'row';
  const parts = {};
  for (const name of ['title', 'chance', 'sub', 'change']) {
    parts[name] = document.createElement('span');
    parts[name].className = `row-${name}`;
    button.append(parts[name]);
  }
  button.addEventListener('click', () => {
    selectMarket(id, { fly: true });
    if (compact.matches) toggleList(false);
  });
  button.addEventListener('pointerenter', () => setHovered(id));
  button.addEventListener('pointerleave', () => setHovered(null));
  const item = document.createElement('li');
  item.append(button);
  return { item, button, parts };
}

function fillRow(row, event) {
  const headline = headlineOutcome(event);
  const set = (part, text) => { if (part.textContent !== text) part.textContent = text; };
  set(row.parts.title, event.title);
  set(row.parts.chance, formatPercent(headline.price));
  set(row.parts.change, formatChange(headline.change));
  const other = chanceInUS(event);
  let detail = timing(event);
  if (sort === 'volume') detail = `${formatVolume(event.volume24hr)} today`;
  if (sort === 'gap') detail = other === null ? 'Not compared' : `US ${formatPercent(other)}, ${formatGap(headline.price, other)}`;
  const parts = event.binary ? [detail] : [headline.name, detail];
  if (sort === 'gap') parts.reverse(); // the end is what gets cut off
  set(row.parts.sub, parts.join(' · '));
  row.button.setAttribute('aria-current', String(event.id === selectedId));
}

function renderList() {
  const visible = events.filter(matches).sort(SORTS[sort]);
  for (const id of rows.keys()) if (!events.some((e) => e.id === id)) rows.delete(id);

  // Moving a focused row would drop the focus, so put it back
  const focused = document.activeElement;
  $('list').replaceChildren(...visible.map((event) => {
    if (!rows.has(event.id)) rows.set(event.id, createRow(event.id));
    const row = rows.get(event.id);
    fillRow(row, event);
    return row.item;
  }));
  if (focused?.classList.contains('row') && focused.isConnected) focused.focus({ preventScroll: true });

  $('count').textContent = visible.length === events.length
    ? `${events.length} markets` : `${visible.length} of ${events.length}`;
  $('empty').hidden = visible.length > 0 || events.length === 0;
}

function renderCategories() {
  const present = new Set(events.map((e) => e.category));
  if (category && !present.has(category)) {
    category = null;
    bringForward(null);
  }
  const options = [{ key: null, label: 'All' }, ...CATEGORIES.filter((c) => present.has(c.key))];
  // Rebuilding would take the keyboard focus away, so only do it when they differ
  const shown = [...$('categories').children].map((chip) => chip.dataset.category).join();
  if (shown === options.map(({ key }) => key ?? '').join()) return;
  $('categories').replaceChildren(...options.map(({ key, label, color }) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = label;
    chip.dataset.category = key ?? '';
    if (color) chip.style.setProperty('--section', color);
    chip.setAttribute('aria-pressed', String(category === key));
    return chip;
  }));
}

/** Bring one category to the front and list only that one. Null shows everything again. */
function showCategory(key) {
  category = key;
  for (const chip of $('categories').children) {
    chip.setAttribute('aria-pressed', String(chip.dataset.category === (key ?? '')));
  }
  clearSelection();
  bringForward(key);
  flyHome(); // that is where it can be seen from
  renderList();
}

$('categories').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (chip) showCategory(chip.dataset.category || null);
});

onSection((picked) => {
  if (picked === null && category === null) return;
  showCategory(picked === category ? null : picked);
  if (picked && !events.some(matches)) { // a search was hiding all of it
    $('search').value = query = '';
    renderList();
  }
});

$('search').addEventListener('input', (e) => {
  query = e.target.value.trim().toLowerCase();
  renderList();
});

$('sort').addEventListener('change', (e) => {
  sort = e.target.value;
  renderList();
  $('list').scrollTop = 0;
});

setFilter(matches);

/** Everything about Polymarket US stays away unless the server compares with it. */
function offerComparison(available) {
  for (const part of document.querySelectorAll('.comparison')) part.hidden = !available;
  if (available || sort !== 'gap') return;
  sort = 'moving';
  $('sort').querySelector('[value="moving"]').checked = true;
}

/** New snapshot: rebuild everything that depends on which events exist. */
export function updateList(next, stale) {
  events = next;
  offerComparison(events.some((e) => e.us));
  renderCategories();
  renderList();
  openFromHash(stale);
}

/** Live prices: touch only the rows that changed, without re-sorting under the pointer. */
export function updateRows(changed) {
  for (const event of events) {
    if (changed.has(event.id) && rows.has(event.id)) fillRow(rows.get(event.id), event);
  }
}

// ---- Panels around the view -------------------------------------------------

function updateInsets() {
  const listOpen = !$('list-panel').hidden;
  const detailOpen = !$('detail-panel').hidden;
  // On a phone the panels are sheets: the wall keeps its size and what's selected moves clear
  const bottom = 84;
  setInsets(compact.matches
    ? { left: 0, right: 0, top: 56, bottom, sheet: detailOpen ? $('detail-panel').offsetHeight + 8 - bottom : 0 }
    : { left: listOpen ? 344 : 0, right: detailOpen ? 392 : 0, top: 12, bottom });
  relayout();
}

function toggleList(open) {
  $('list-panel').hidden = !open;
  $('list-toggle').setAttribute('aria-expanded', String(open));
  $('list-toggle').textContent = open ? 'Hide' : 'Markets';
  updateInsets();
}

$('list-toggle').addEventListener('click', () => toggleList($('list-panel').hidden));
compact.addEventListener('change', () => toggleList(!compact.matches));

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (!renderer.xr.isPresenting) updateInsets(); }, 120);
});

// ---- Selection + deep links -------------------------------------------------

function slugFromHash() {
  try {
    return decodeURIComponent(location.hash.slice(1));
  } catch {
    return ''; // not one of ours
  }
}

let pendingSlug = slugFromHash();

function openFromHash(stale = false) {
  if (!pendingSlug || events.length === 0) return;
  const event = events.find((e) => e.slug === pendingSlug);
  if (event || !stale) pendingSlug = ''; // an old list may not have it yet
  if (!event) return;
  if (category && event.category !== category) showCategory(null);
  selectMarket(event.id, { fly: true });
}

window.addEventListener('hashchange', () => {
  pendingSlug = slugFromHash();
  openFromHash();
});

onSelect((event) => {
  selectedId = event?.id ?? null;
  if (event) pendingSlug = '';
  for (const [id, row] of rows) row.button.setAttribute('aria-current', String(id === selectedId));
  // replaceState: browsing markets shouldn't bury the page the visitor came from
  window.history.replaceState(null, '', event ? `#${encodeURIComponent(event.slug)}` : location.pathname + location.search);
  if (renderer.xr.isPresenting) return;
  updateInsets();
  if (event && compact.matches) flyTo(getEntry(event.id).focus); // too small to read from afar
});

$('home').addEventListener('click', () => showCategory(null));

$('share').addEventListener('click', async () => {
  const url = location.href;
  try {
    if (compact.matches && navigator.share) await navigator.share({ title: document.title, url });
    else {
      await navigator.clipboard.writeText(url);
      $('share').textContent = 'Link copied';
      setTimeout(() => { $('share').textContent = 'Copy link'; }, 1_800);
    }
  } catch (err) {
    if (err.name !== 'AbortError') $('share').textContent = 'Copy failed';
  }
});

// ---- Timeline ---------------------------------------------------------------

const PLAY_SECONDS = 16;
const slider = $('timeline');
let playing = false;

function showTime(index) {
  const { t0, step, series } = getHistory();
  const last = Object.values(series)[0].length - 1;
  const live = index >= last;
  setTimeCursor(live ? null : index);
  slider.max = last;
  slider.value = Math.min(index, last);
  const label = live ? 'Now' : formatTime((t0 + index * step) * 1000);
  $('timeline-label').textContent = label;
  slider.setAttribute('aria-valuetext', label);
  slider.style.setProperty('--progress', `${(Math.min(index, last) / last) * 100}%`);
  document.body.classList.toggle('is-rewound', !live);
  refreshSelection();
}

function setPlaying(next) {
  playing = next;
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play the past week');
  $('play').dataset.playing = String(playing);
}

export function enableTimeline() {
  $('timeline-bar').hidden = false;
  showTime(getTimeCursor() ?? Infinity);
}

function backToLive() {
  setPlaying(false);
  if (getTimeCursor() !== null) showTime(Infinity);
}

slider.addEventListener('input', () => {
  setPlaying(false);
  showTime(Number(slider.value));
});
$('play').addEventListener('click', () => {
  if (!playing && getTimeCursor() === null) showTime(0);
  setPlaying(!playing);
});
$('live').addEventListener('click', backToLive);

export function tickTimeline(dt) {
  if (!playing) return;
  const next = getTimeCursor() + (Number(slider.max) / PLAY_SECONDS) * dt;
  showTime(next);
  if (getTimeCursor() === null) setPlaying(false);
}

// ---- Headset ----------------------------------------------------------------

const XR_LABELS = { 'immersive-ar': 'Place in my room', 'immersive-vr': 'Enter VR' };

supportedXRModes().then((modes) => {
  $('xr-buttons').replaceChildren(...modes.map((mode) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-primary';
    button.textContent = XR_LABELS[mode];
    button.addEventListener('click', () => {
      enterXR(mode).catch((err) => {
        console.error('Could not start the headset session:', err);
        button.textContent = 'Could not start';
      });
    });
    return button;
  }));
});

onXRSession({
  onStart: (options) => {
    clearSelection();
    backToLive(); // there is no timeline in there to do it with
    setAround(options);
  },
  onEnd: () => {
    clearSelection();
    setHovered(null);
    setAround(null);
    updateInsets();
  },
});

// ---- Keyboard ---------------------------------------------------------------

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (document.activeElement === $('search') && $('search').value) return; // clears the search first
    stepBack();
    flyHome();
  } else if (e.key === '/' && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) {
    e.preventDefault();
    toggleList(true);
    $('search').focus();
  }
});

toggleList(!compact.matches);
document.body.classList.toggle('reduced-motion', reducedMotion.matches);
