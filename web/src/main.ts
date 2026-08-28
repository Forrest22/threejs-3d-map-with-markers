import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { IcosphereGlobe } from './globe/IcosphereGlobe';
import { decodeTerrain } from './globe/terrain';
import { latLngToVec3 } from './lib/geo';
import { formatRoute, parseRoute } from './lib/router';
import type { Route } from './lib/router';
import { HometownMarkers } from './markers/HometownMarkers';
import { createRosterView } from './roster';
import type { Player, PlayersData, RosterEntry, RosterView, TeamFilter } from './roster';

// ── Scene setup ──────────────────────────────────────────────────────────────

const canvas = document.getElementById('globe-canvas') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050a14); // space — deliberately not brand green, just dark

const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
camera.position.set(0, 0, 2.8);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
// minDistance was 1.4 before the 3x relief exaggeration (IcosphereGlobe.ts);
// with Everest now at +0.127 radius units, 1.4 would leave only ~0.27 above
// the tallest peak — raised so orbiting near a mountain range can't clip the
// near plane. Lowered again to 1.45 to let FOCUS_DISTANCE (below) land
// closer than the old 1.55 floor — still ~0.32 of clearance over the
// tallest peak against a 0.1 near plane. maxDistance keeps the globe from
// being zoomed out to a speck.
controls.minDistance = 1.45;
controls.maxDistance = 3.5;

// ── Lighting ─────────────────────────────────────────────────────────────────

// Ambient is deliberately low: relief on a flat-shaded mesh is read entirely
// from N·L variation across facets, and ambient is the term that erases it.
scene.add(new THREE.AmbientLight(0x5a7090, 0.3));

// The key light lives in world space (not parented to the camera — a
// camera-child light keeps L ≈ V for every visible facet, which is why the
// old globe never showed a terminator). But a *statically* world-fixed light
// is worse here: OrbitControls moves the camera while the globe group never
// rotates, so orbiting 180° would show a fully black globe. SUN_OFFSET keeps
// the sun at a fixed angular offset from the camera instead — re-aimed each
// frame in animate() — giving a permanent raking terminator that sweeps
// across the terrain as you orbit and can never be orbited into darkness.
const sun = new THREE.DirectionalLight(0xfff3e0, 2.2);
scene.add(sun); // DirectionalLight.target defaults to the origin — fine, the globe sits there

const rim = new THREE.DirectionalLight(0x2a4a7a, 0.35);
rim.position.set(-4, -1.5, -3);
scene.add(rim);

const SUN_OFFSET = new THREE.Quaternion().setFromEuler(
  new THREE.Euler(THREE.MathUtils.degToRad(28), THREE.MathUtils.degToRad(-52), 0),
);

// ── Camera fly-to ────────────────────────────────────────────────────────────

// Rotates the camera's direction from the globe's center toward a target
// direction while easing its distance toward FOCUS_DISTANCE, driven from the
// existing render loop (no separate rAF, no animation library). controls.target
// stays at the origin throughout — correct for a globe: you orbit it, you
// don't pan across it.
// The globe surface sits at radius 1.0, so this is altitude 1.0 above ground
// — twice as close as the original 2.0 (altitude 1.0 -> 0.5), per feedback
// that a fly-to landed too far out to read the selected marker's detail.
const FOCUS_DISTANCE = 1.5;
const FLIGHT_MS = 700;

// Where the app opens by default (no deep link) — Vermont Green FC's home
// city, so the globe doesn't just start on an arbitrary default orientation.
const HOME_LAT = 44.4759;
const HOME_LNG = -73.2121;
// The starting view's own distance, not FOCUS_DISTANCE — FOCUS_DISTANCE was
// brought in close specifically for reading a selected marker's detail, and
// reusing it for the very first thing a visitor sees landed too tight; the
// initial view wants room to show more of the map, not a single marker.
const HOME_DISTANCE = 1.75;

interface Flight {
  fromDir: THREE.Vector3;
  toDir: THREE.Vector3;
  fromDist: number;
  toDist: number;
  start: number;
  /** Per-flight duration — flyTo uses FLIGHT_MS, zoomBy uses the shorter
   * ZOOM_FLIGHT_MS, so a zoom click doesn't feel as slow as a player fly-to. */
  durationMs: number;
}

let flight: Flight | null = null;

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
}

/** Rotate `a` toward `b` (both unit vectors) by fraction `t`, via a
 * quaternion slerped from identity — three.js's Vector3 has lerp but no
 * slerp, and lerp-then-normalize would ease unevenly near the poles. */
function slerpDir(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const full = new THREE.Quaternion().setFromUnitVectors(a, b);
  const partial = new THREE.Quaternion().identity().slerp(full, t);
  return a.clone().applyQuaternion(partial);
}

/** `instant` skips the 700ms animation and sets the camera directly — used
 * when opening a deep link, where flying in from the default start position
 * would be a strange way to greet a link someone sent you. `distance`
 * defaults to FOCUS_DISTANCE (every player/cluster selection) but the
 * initial home view passes HOME_DISTANCE instead — the same landing spot,
 * a different zoom. */
function flyTo(lat: number, lng: number, instant = false, distance = FOCUS_DISTANCE): void {
  if (instant) {
    flight = null;
    camera.position.copy(latLngToVec3(lat, lng, 1).multiplyScalar(distance));
    controls.enabled = true;
    return;
  }
  flight = {
    fromDir: camera.position.clone().normalize(),
    toDir: latLngToVec3(lat, lng, 1),
    fromDist: camera.position.length(),
    toDist: distance,
    start: performance.now(),
    durationMs: FLIGHT_MS,
  };
  controls.enabled = false;
}

function updateFlight(): void {
  if (!flight) return;
  const t = Math.min(1, (performance.now() - flight.start) / flight.durationMs);
  const eased = easeInOutCubic(t);
  const dir = slerpDir(flight.fromDir, flight.toDir, eased);
  const dist = flight.fromDist + (flight.toDist - flight.fromDist) * eased;
  camera.position.copy(dir.multiplyScalar(dist));
  if (t >= 1) {
    flight = null;
    controls.enabled = true;
  }
}

// ── Zoom buttons ─────────────────────────────────────────────────────────────

const zoomInBtn = document.getElementById('zoom-in')!;
const zoomOutBtn = document.getElementById('zoom-out')!;

// ~15% closer/farther per click — a discrete, predictable step rather than
// a continuous drag, matching what a +/- button (as opposed to a slider or
// scroll-wheel) implies.
const ZOOM_STEP = 0.85;
// Shorter than FLIGHT_MS's 700ms: a zoom click should feel responsive to
// repeated clicking, but still eased rather than an instant jump.
const ZOOM_FLIGHT_MS = 280;

function zoomBy(factor: number): void {
  // Reuses the same flight/updateFlight machinery as flyTo — direction
  // unchanged (fromDir === toDir), only distance animates — so a zoom click
  // eases the same way a player/cluster selection does, rather than
  // inventing a second animation path. Picks up from wherever the camera
  // currently is (mid-flight or not), so rapid clicking chains smoothly.
  const dir = camera.position.clone().normalize();
  const fromDist = camera.position.length();
  const toDist = THREE.MathUtils.clamp(fromDist * factor, controls.minDistance, controls.maxDistance);
  flight = { fromDir: dir, toDir: dir, fromDist, toDist, start: performance.now(), durationMs: ZOOM_FLIGHT_MS };
  controls.enabled = false;
}

zoomInBtn.addEventListener('click', () => zoomBy(ZOOM_STEP));
zoomOutBtn.addEventListener('click', () => zoomBy(1 / ZOOM_STEP));

// ── Raycasting ───────────────────────────────────────────────────────────────

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const globe = new IcosphereGlobe();
const markers = new HometownMarkers();
let markerMeshes: THREE.Object3D[] = [];

// Detect drag vs tap. Pointer events (not mouse events) so the same code path
// handles touch — important now that OrbitControls also owns touch gestures
// and stray movement during a tap is normal on mobile.
let pointerDownPos = { x: 0, y: 0 };

canvas.addEventListener('pointerdown', (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
});

canvas.addEventListener('pointerup', (e) => {
  const dx = e.clientX - pointerDownPos.x;
  const dy = e.clientY - pointerDownPos.y;
  if (Math.sqrt(dx * dx + dy * dy) > 4) return; // was a drag, ignore

  // NDC coords relative to the canvas's own box, not the window — the canvas
  // is inset in the grid layout now, so window dimensions would misalign hits.
  const rect = canvas.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(markerMeshes);

  const hitIndex = hits.length > 0 ? markers.getIndexOf(hits[0].object) : null;

  if (hitIndex === null || !view) {
    clearSelection(); // clicked empty space — deselect everything, not just one level
    return;
  }
  const clusterIndex = hitIndex;
  const cluster = view.clusters[clusterIndex];

  if (cluster.locations.length === 1 && cluster.count === 1) {
    // A single hometown with a single player — go straight to their card,
    // same as clicking any other marker used to, rather than showing a
    // pointless one-row cluster list.
    const rosterIndex = view.roster.findIndex((entry) => entry.clusterIndex === clusterIndex);
    if (rosterIndex >= 0) {
      view.selectedClusterIndex = null; // a fresh top-level pick, not "opened from a cluster"
      selectPlayer(rosterIndex);
    }
  } else {
    selectCluster(clusterIndex);
  }
});

// ── Roster state ─────────────────────────────────────────────────────────────

// One shared view for both the panel and the marker layer — see roster.ts's
// RosterView doc comment for why this replaced two independently-filtered
// code paths. `view` is null only until the initial fetch in init() resolves.
let playersData: PlayersData | null = null;
let currentTeam: TeamFilter = 'all';
let view: RosterView | null = null;
// Kept separately from view.selectedIndex so a player's list row stays
// highlighted after returning to list mode (Escape / close), even though
// list mode itself doesn't render while a player is selected. Reset whenever
// the roster is rebuilt, since indices from the old filter no longer apply.
let lastSelectedIndex: number | null = null;

/** Rebuild markers for a new (already-filtered) clusters set and re-render
 * the panel. The one place HometownMarkers.build() is called — everything
 * else only changes `view.selectedIndex`/`view.selectedClusterIndex` and
 * re-renders. */
function setView(newView: RosterView): void {
  view = newView;
  lastSelectedIndex = null;
  const markerGroup = markers.build(view.clusters, (lat, lng) => globe.terrainRadiusAt(lat, lng));
  scene.add(markerGroup); // idempotent: build() always returns the same Group instance
  markerMeshes = markers.getMeshes();
  renderPanel();
}

/** Selects a player. Does not touch `view.selectedClusterIndex` — callers
 * decide whether this pick "belongs to" a cluster (leave it set, so goBack
 * returns to that cluster's list) or is a fresh top-level pick (clear it
 * first). See the pointerup handler and the keyboard nav below for the two
 * cases. */
function selectPlayer(i: number, opts: { instant?: boolean } = {}): void {
  if (!view || view.roster.length === 0) return;
  const n = view.roster.length;
  const wrapped = ((i % n) + n) % n;
  view.selectedIndex = wrapped;
  lastSelectedIndex = wrapped;
  const entry = view.roster[wrapped];
  markers.setSelected(entry.clusterIndex);
  flyTo(entry.location.lat, entry.location.lng, opts.instant);
  renderPanel();
  updateRoute();
}

/** Opens the cluster-list panel for a multi-hometown (or multi-player)
 * marker, flying the camera to it the same way selectPlayer does for a
 * single player. Static clustering doesn't split the marker apart on zoom
 * (see lib/cluster.ts) — the flight is just to focus the marker, not to
 * reveal anything new underneath it. */
function selectCluster(clusterIndex: number, opts: { instant?: boolean } = {}): void {
  if (!view || !view.clusters[clusterIndex]) return;
  const cluster = view.clusters[clusterIndex];
  view.selectedClusterIndex = clusterIndex;
  view.selectedIndex = null;
  markers.setSelected(clusterIndex);
  flyTo(cluster.lat, cluster.lng, opts.instant);
  renderPanel();
  updateRoute();
}

/** Deselects everything at once, back to the full roster list — used when
 * the user clicks empty space on the globe. See goBack() for the one-level-
 * at-a-time version used by Escape and the panel's close/back controls. */
function clearSelection(): void {
  if (!view || (view.selectedIndex === null && view.selectedClusterIndex === null)) return;
  view.selectedIndex = null;
  view.selectedClusterIndex = null;
  markers.setSelected(null);
  renderPanel();
  updateRoute();
}

/** Pops one level: a player's detail card returns to the cluster it was
 * opened from (or the full list, if it wasn't opened from a cluster); a
 * cluster list returns to the full list. */
function goBack(): void {
  if (!view) return;
  if (view.selectedIndex !== null) {
    view.selectedIndex = null;
    markers.setSelected(view.selectedClusterIndex);
    renderPanel();
    updateRoute();
    return;
  }
  if (view.selectedClusterIndex !== null) {
    view.selectedClusterIndex = null;
    markers.setSelected(null);
    renderPanel();
    updateRoute();
  }
}

// ── Keyboard navigation ──────────────────────────────────────────────────────

window.addEventListener('keydown', (e) => {
  // Let the team dropdown handle its own arrow-key behavior when focused.
  if (document.activeElement === teamFilter) return;

  switch (e.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      e.preventDefault();
      // Arrow-stepping walks the whole filtered roster, ignoring cluster
      // boundaries — so it also leaves any cluster-list context behind,
      // rather than leaving goBack() pointed at a now-unrelated cluster.
      if (view) view.selectedClusterIndex = null;
      selectPlayer(view && view.selectedIndex !== null ? view.selectedIndex + 1 : 0);
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      e.preventDefault();
      if (view) view.selectedClusterIndex = null;
      selectPlayer(view && view.selectedIndex !== null ? view.selectedIndex - 1 : 0);
      break;
    case 'Escape':
      goBack();
      break;
  }
});

// ── Panel ─────────────────────────────────────────────────────────────────────

const panelContent = document.getElementById('panel-content')!;
const panelClose = document.getElementById('panel-close')!;
const teamFilter = document.getElementById('team-filter') as HTMLSelectElement;

panelClose.addEventListener('click', goBack);

teamFilter.addEventListener('change', () => {
  currentTeam = teamFilter.value as TeamFilter;
  if (!playersData) return;
  setView(createRosterView(playersData, currentTeam));
  updateRoute();
});

// Single delegated listener for both list-mode rows and detail-mode nav
// buttons — survives panelContent.innerHTML being replaced on every render,
// so nothing needs re-binding after a re-render.
panelContent.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;

  if (target.closest('[data-cluster-back]')) {
    goBack();
    return;
  }

  const navBtn = target.closest<HTMLElement>('[data-nav]');
  if (navBtn && view) {
    const delta = navBtn.dataset.nav === 'next' ? 1 : -1;
    // Same "leaves cluster context behind" rule as the arrow keys — see the
    // keydown handler's comment.
    view.selectedClusterIndex = null;
    selectPlayer((view.selectedIndex ?? 0) + delta);
    return;
  }

  const row = target.closest<HTMLElement>('[data-roster-index]');
  if (row) {
    selectPlayer(Number(row.dataset.rosterIndex));
  }
});

/** Escape untrusted strings before insertion into innerHTML. */
function escapeHtml(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Allow only http/https photo URLs; reject javascript:, data:, etc. */
function isSafePhotoUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

const PHOTO_DIR_PREFIX = 'photos/';

/** Prefer a locally-committed photo; fall back to a remote photo_url; else null. */
function resolvePhotoSrc(p: Player): string | null {
  if (p.photo && p.photo.startsWith(PHOTO_DIR_PREFIX) && !p.photo.includes('..')) {
    return `${import.meta.env.BASE_URL}${p.photo}`;
  }
  if (p.photo_url && isSafePhotoUrl(p.photo_url)) {
    return p.photo_url;
  }
  return null;
}

/** Rendered as a CSS background-image div, not an <img> — see .player-photo's
 * comment in style.css for why: an <img> flashes its alt text at full,
 * unstyled size for the instant before each new player's photo loads. */
function photoMarkup(p: Player, safeName: string): string {
  const photoSrc = resolvePhotoSrc(p);
  return photoSrc
    ? `<div class="player-photo" style="background-image: url('${escapeHtml(photoSrc)}')" role="img" aria-label="${safeName}"></div>`
    : `<div class="player-photo-placeholder">👤</div>`;
}

/** List mode: every player in the current filter, as a plain table (no
 * photos — the source data's photos are inconsistent, some real, some the
 * club logo used as a placeholder; a bare table sidesteps that entirely) —
 * the same set of locations the globe is showing (both come from `view`). */
function renderList(current: RosterView): void {
  panelClose.classList.add('hidden');
  const totalPlayers = current.roster.length;
  const hometownCount = current.locations.length;
  const rows = current.roster.map((entry, i) => rosterRow(entry, i)).join('');
  panelContent.innerHTML = `
    <div class="panel-summary">
      <strong>${totalPlayers}</strong> player${totalPlayers !== 1 ? 's' : ''} from
      <strong>${hometownCount}</strong> hometown${hometownCount !== 1 ? 's' : ''}.
      <br /><br />
      Click a marker on the globe, click a row below, or use &larr;/&rarr; to browse.
    </div>
    <table class="player-table">
      <thead>
        <tr><th></th><th>Name</th><th>#</th><th>Pos</th><th>Hometown</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

/** 'M' / 'W' for men's/women's — mainly useful under the 'All teams' filter,
 * where a row's team wouldn't otherwise be visible in the table at all. */
function teamBadge(team: string | null): string {
  if (team === 'men') return 'M';
  if (team === 'women') return 'W';
  return '';
}

function rosterRow(entry: RosterEntry, index: number): string {
  const p = entry.player;
  const selected = index === lastSelectedIndex ? ' is-selected' : '';
  return `
    <tr class="player-row${selected}" data-roster-index="${index}">
      <td class="player-team-badge" aria-label="${p.team ?? ''}">${teamBadge(p.team)}</td>
      <td>${escapeHtml(p.name)}</td>
      <td>${escapeHtml(p.number)}</td>
      <td>${escapeHtml(p.position)}</td>
      <td>${escapeHtml(entry.location.hometown)}</td>
    </tr>
  `;
}

/** Detail mode: exactly one player, every field the data contract has. */
function renderDetail(current: RosterView, index: number): void {
  const entry = current.roster[index];
  const p = entry.player;
  const safeName = escapeHtml(p.name);
  panelClose.classList.remove('hidden');
  panelContent.innerHTML = `
    <div class="player-card">
      ${photoMarkup(p, safeName)}
      <div class="player-info">
        <div class="player-name">${safeName}</div>
        <div class="player-meta">#${escapeHtml(p.number)} &middot; ${escapeHtml(p.position)}</div>
        <div class="player-college">${escapeHtml(p.college)}</div>
        <div class="player-hometown">${escapeHtml(entry.location.hometown)}</div>
        ${p.team ? `<div class="player-team">${escapeHtml(p.team)}</div>` : ''}
      </div>
    </div>
    <nav class="player-nav">
      <button class="player-nav-btn" type="button" data-nav="prev" aria-label="Previous player">&lsaquo;</button>
      <span class="player-counter">${index + 1} / ${current.roster.length}</span>
      <button class="player-nav-btn" type="button" data-nav="next" aria-label="Next player">&rsaquo;</button>
    </nav>
  `;
}

/** Cluster-list mode: every player behind a merged marker, grouped by their
 * real hometown (a marker can hold several — see lib/cluster.ts). Reuses
 * rosterRow() so rows share styling and row-click behavior with the full
 * list; each row's data-roster-index is still its index in the *full*
 * roster, not the cluster's subset, so the existing delegated click handler
 * needs no cluster-specific branch. */
function renderCluster(current: RosterView, clusterIndex: number): void {
  const cluster = current.clusters[clusterIndex];
  panelClose.classList.remove('hidden');

  const indexedEntries = current.roster
    .map((entry, i) => ({ entry, i }))
    .filter(({ entry }) => entry.clusterIndex === clusterIndex);

  const groups = cluster.locations
    .map((loc) => {
      const rows = indexedEntries
        .filter(({ entry }) => entry.location.hometown === loc.hometown)
        .map(({ entry, i }) => rosterRow(entry, i))
        .join('');
      return `<tr class="cluster-group-label"><td colspan="5">${escapeHtml(loc.hometown)}</td></tr>${rows}`;
    })
    .join('');

  panelContent.innerHTML = `
    <button class="panel-back" type="button" data-cluster-back>&lsaquo; Back</button>
    <div class="cluster-header">${escapeHtml(cluster.title)}</div>
    <div class="panel-summary">
      <strong>${cluster.count}</strong> player${cluster.count !== 1 ? 's' : ''} &middot;
      <strong>${cluster.locations.length}</strong> hometown${cluster.locations.length !== 1 ? 's' : ''}
    </div>
    <table class="player-table">
      <thead>
        <tr><th></th><th>Name</th><th>#</th><th>Pos</th><th>Hometown</th></tr>
      </thead>
      <tbody>${groups}</tbody>
    </table>
  `;
}

function renderPanel(): void {
  if (!view) {
    panelContent.innerHTML = `<div class="panel-summary">Loading…</div>`;
    panelClose.classList.add('hidden');
    return;
  }
  if (view.selectedIndex !== null) {
    renderDetail(view, view.selectedIndex);
  } else if (view.selectedClusterIndex !== null) {
    renderCluster(view, view.selectedClusterIndex);
  } else {
    renderList(view);
  }
}

// ── Routing ──────────────────────────────────────────────────────────────────
//
// Hash-based deep links to a player or a cluster — see lib/router.ts for why
// hash (not pushState) and for the parse/format functions themselves. Two
// entry points: applyRoute() turns a parsed Route into view/selection state
// (used on load and on browser back/forward), and updateRoute() is the
// reverse, writing the hash after any selection change made from inside the
// page (marker click, row click, team filter, Escape...).
//
// lastHash guards against the loop a naive version of this would have: the
// hashchange event fires (async) after location.hash is set, so a plain
// "just re-entered" flag would already be false by the time it fires.
// Comparing against the exact hash we last wrote works regardless of timing.
let lastHash = '';

function currentRoute(): Route {
  if (!view) return { mode: 'list', team: currentTeam };
  if (view.selectedIndex !== null) {
    return { mode: 'player', slug: view.roster[view.selectedIndex].slug };
  }
  if (view.selectedClusterIndex !== null) {
    return { mode: 'area', slug: view.clusters[view.selectedClusterIndex].slug };
  }
  return { mode: 'list', team: currentTeam };
}

function updateRoute(): void {
  const hash = formatRoute(currentRoute());
  if (hash === lastHash) return;
  lastHash = hash;
  location.hash = hash;
}

/** Applies a parsed Route to app state. `instant` skips flyTo's animation —
 * used on the very first load, where a deep-linked player should just
 * already be centered, not fly in from HOME_LAT/HOME_LNG. */
function applyRoute(route: Route, opts: { instant?: boolean } = {}): void {
  if (!playersData) return;

  if (route.mode === 'list') {
    currentTeam = route.team;
    teamFilter.value = route.team;
    setView(createRosterView(playersData, currentTeam));
    if (opts.instant) flyTo(HOME_LAT, HOME_LNG, true, HOME_DISTANCE);
    updateRoute();
    return;
  }

  // Area/player routes don't encode a team — always resolve against the
  // unfiltered roster, so a shared link can never open on a filter that
  // hides its own subject.
  currentTeam = 'all';
  teamFilter.value = 'all';
  setView(createRosterView(playersData, 'all'));

  if (route.mode === 'area') {
    const clusterIndex = view!.clusters.findIndex((c) => c.slug === route.slug);
    if (clusterIndex >= 0) {
      selectCluster(clusterIndex, opts);
      return;
    }
  } else {
    const rosterIndex = view!.roster.findIndex((e) => e.slug === route.slug);
    if (rosterIndex >= 0) {
      selectPlayer(rosterIndex, opts);
      return;
    }
  }
  // Unknown slug (stale/mistyped link) — fall back to the home view rather
  // than showing a broken selection.
  if (opts.instant) flyTo(HOME_LAT, HOME_LNG, true, HOME_DISTANCE);
  updateRoute();
}

window.addEventListener('hashchange', () => {
  if (location.hash === lastHash) return; // our own write, already applied
  lastHash = location.hash;
  applyRoute(parseRoute(location.hash));
});

// ── Load data + build scene ───────────────────────────────────────────────────

async function init() {
  const [terrainBuffer, loadedPlayersData] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}globe-terrain.bin`).then((r) => r.arrayBuffer()),
    fetch(`${import.meta.env.BASE_URL}players.json`).then((r) => r.json()) as Promise<PlayersData>,
  ]);
  playersData = loadedPlayersData;

  const terrain = decodeTerrain(terrainBuffer);
  scene.add(globe.build(terrain));

  lastHash = location.hash;
  applyRoute(parseRoute(location.hash), { instant: true });
}

init().catch(console.error);

// ── Resize ────────────────────────────────────────────────────────────────────

// The canvas is a grid column now, not the full viewport — its size can change
// from a layout reflow (e.g. the mobile breakpoint) with no window resize event
// at all, so a ResizeObserver on the canvas itself is required, not optional.
function fitToCanvas() {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (w === 0 || h === 0) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(w, h, false); // false: canvas is CSS-sized by the grid, don't override style
}

fitToCanvas();
new ResizeObserver(fitToCanvas).observe(canvas);

// ── Render loop ───────────────────────────────────────────────────────────────

function animate() {
  requestAnimationFrame(animate);
  updateFlight();
  controls.update();
  // Re-aim the key light each frame — see SUN_OFFSET's comment above.
  sun.position.copy(camera.position).applyQuaternion(SUN_OFFSET).setLength(6);
  renderer.render(scene, camera);
}

animate();
