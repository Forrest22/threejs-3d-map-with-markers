import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { IcosphereGlobe } from './globe/IcosphereGlobe';
import { decodeTerrain } from './globe/terrain';
import { latLngToVec3 } from './lib/geo';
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
// near plane. maxDistance keeps the globe from being zoomed out to a speck.
controls.minDistance = 1.55;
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
const FOCUS_DISTANCE = 2.0;
const FLIGHT_MS = 700;

interface Flight {
  fromDir: THREE.Vector3;
  toDir: THREE.Vector3;
  fromDist: number;
  toDist: number;
  start: number;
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

function flyTo(lat: number, lng: number): void {
  flight = {
    fromDir: camera.position.clone().normalize(),
    toDir: latLngToVec3(lat, lng, 1),
    fromDist: camera.position.length(),
    toDist: FOCUS_DISTANCE,
    start: performance.now(),
  };
  controls.enabled = false;
}

function updateFlight(): void {
  if (!flight) return;
  const t = Math.min(1, (performance.now() - flight.start) / FLIGHT_MS);
  const eased = easeInOutCubic(t);
  const dir = slerpDir(flight.fromDir, flight.toDir, eased);
  const dist = flight.fromDist + (flight.toDist - flight.fromDist) * eased;
  camera.position.copy(dir.multiplyScalar(dist));
  if (t >= 1) {
    flight = null;
    controls.enabled = true;
  }
}

// ── Raycasting ───────────────────────────────────────────────────────────────

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const globe = new IcosphereGlobe();
const markers = new HometownMarkers();
let markerMeshes: THREE.Mesh[] = [];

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

  const locationIndex = hits.length > 0 ? markers.getIndexOf(hits[0].object as THREE.Mesh) : null;
  const rosterIndex =
    locationIndex !== null && view
      ? view.roster.findIndex((entry) => entry.locationIndex === locationIndex)
      : -1;

  if (rosterIndex >= 0) {
    selectPlayer(rosterIndex);
  } else {
    clearSelection();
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

/** Rebuild markers for a new (already-filtered) locations set and re-render
 * the panel. The one place HometownMarkers.build() is called — everything
 * else only changes `view.selectedIndex` and re-renders. */
function setView(newView: RosterView): void {
  view = newView;
  lastSelectedIndex = null;
  const markerGroup = markers.build(view.locations, (lat, lng) => globe.terrainRadiusAt(lat, lng));
  scene.add(markerGroup); // idempotent: build() always returns the same Group instance
  markerMeshes = markers.getMeshes();
  renderPanel();
}

function selectPlayer(i: number): void {
  if (!view || view.roster.length === 0) return;
  const n = view.roster.length;
  const wrapped = ((i % n) + n) % n;
  view.selectedIndex = wrapped;
  lastSelectedIndex = wrapped;
  const entry = view.roster[wrapped];
  markers.setSelected(entry.locationIndex);
  flyTo(entry.location.lat, entry.location.lng);
  renderPanel();
}

function clearSelection(): void {
  if (!view || view.selectedIndex === null) return;
  markers.setSelected(null);
  view.selectedIndex = null;
  renderPanel();
}

// ── Keyboard navigation ──────────────────────────────────────────────────────

window.addEventListener('keydown', (e) => {
  // Let the team dropdown handle its own arrow-key behavior when focused.
  if (document.activeElement === teamFilter) return;

  switch (e.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      e.preventDefault();
      selectPlayer(view && view.selectedIndex !== null ? view.selectedIndex + 1 : 0);
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      e.preventDefault();
      selectPlayer(view && view.selectedIndex !== null ? view.selectedIndex - 1 : 0);
      break;
    case 'Escape':
      clearSelection();
      break;
  }
});

// ── Panel ─────────────────────────────────────────────────────────────────────

const panelContent = document.getElementById('panel-content')!;
const panelClose = document.getElementById('panel-close')!;
const teamFilter = document.getElementById('team-filter') as HTMLSelectElement;

panelClose.addEventListener('click', clearSelection);

teamFilter.addEventListener('change', () => {
  currentTeam = teamFilter.value as TeamFilter;
  if (!playersData) return;
  setView(createRosterView(playersData, currentTeam));
});

// Single delegated listener for both list-mode rows and detail-mode nav
// buttons — survives panelContent.innerHTML being replaced on every render,
// so nothing needs re-binding after a re-render.
panelContent.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;

  const navBtn = target.closest<HTMLElement>('[data-nav]');
  if (navBtn && view) {
    const delta = navBtn.dataset.nav === 'next' ? 1 : -1;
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

function renderPanel(): void {
  if (!view) {
    panelContent.innerHTML = `<div class="panel-summary">Loading…</div>`;
    panelClose.classList.add('hidden');
    return;
  }
  if (view.selectedIndex === null) {
    renderList(view);
  } else {
    renderDetail(view, view.selectedIndex);
  }
}

// ── Load data + build scene ───────────────────────────────────────────────────

async function init() {
  const [terrainBuffer, loadedPlayersData] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}globe-terrain.bin`).then((r) => r.arrayBuffer()),
    fetch(`${import.meta.env.BASE_URL}players.json`).then((r) => r.json()) as Promise<PlayersData>,
  ]);
  playersData = loadedPlayersData;

  const terrain = decodeTerrain(terrainBuffer);
  scene.add(globe.build(terrain));

  setView(createRosterView(playersData, currentTeam));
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
