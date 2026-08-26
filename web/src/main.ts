import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ExtrudedPolygonGlobe } from './globe/ExtrudedPolygonGlobe';
import { HometownMarkers } from './markers/HometownMarkers';
import type { GeoFeatureCollection, ElevationGrid } from './globe/GlobeBuilder';
import {
  filterLocations,
  type PlayersData,
  type Location,
  type Player,
  type TeamFilter,
} from './markers/HometownMarkers';
import { OCEAN_RADIUS } from './lib/geo';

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
controls.minDistance = 1.4;
controls.maxDistance = 6;

// ── Lighting ─────────────────────────────────────────────────────────────────

scene.add(new THREE.AmbientLight(0x8899bb, 0.6));

const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(3, 4, 3);
camera.add(sun);

const fill = new THREE.DirectionalLight(0x3355aa, 0.3);
fill.position.set(-3, -2, -3);
camera.add(fill);

scene.add(camera);

// ── Ocean sphere ─────────────────────────────────────────────────────────────

// Walls (WALL_BOTTOM in ExtrudedPolygonGlobe.ts) tuck below this so no Z-fighting.
const ocean = new THREE.Mesh(
  new THREE.SphereGeometry(OCEAN_RADIUS, 48, 48),
  new THREE.MeshLambertMaterial({ color: 0x0a1a35 }),
);
scene.add(ocean);

// ── Raycasting ───────────────────────────────────────────────────────────────

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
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

  if (hits.length > 0) {
    const loc = markers.getLocation(hits[0].object as THREE.Mesh);
    if (loc) showPanel(loc);
  } else {
    showDefaultSummary();
  }
});

// ── Panel ─────────────────────────────────────────────────────────────────────

const panelContent = document.getElementById('panel-content')!;
const panelClose = document.getElementById('panel-close')!;
const teamFilter = document.getElementById('team-filter') as HTMLSelectElement;

let playersData: PlayersData | null = null;
let currentTeam: TeamFilter = 'all';

panelClose.addEventListener('click', showDefaultSummary);

teamFilter.addEventListener('change', () => {
  currentTeam = teamFilter.value as TeamFilter;
  if (!playersData) return;
  markers.build(playersData, currentTeam);
  markerMeshes = markers.getMeshes();
  showDefaultSummary(); // a selected location's composition may no longer match the filter
});

/** Escape untrusted strings before insertion into innerHTML. */
function escapeHtml(s: unknown): string {
  return String(s ?? '')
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

function showPanel(loc: Location) {
  const count = loc.count;
  panelContent.innerHTML = `
    <div class="panel-location">
      ${escapeHtml(loc.hometown)} &mdash; ${count} player${count !== 1 ? 's' : ''}
    </div>
    ${loc.players.map(playerCard).join('')}
  `;
  panelClose.classList.remove('hidden');
}

/** Default sidebar state: roster overview for the current team filter. */
function showDefaultSummary() {
  panelClose.classList.add('hidden');
  if (!playersData) {
    panelContent.innerHTML = `<div class="panel-summary">Loading…</div>`;
    return;
  }
  const locations = filterLocations(playersData, currentTeam);
  const totalPlayers = locations.reduce((sum, loc) => sum + loc.count, 0);
  panelContent.innerHTML = `
    <div class="panel-summary">
      <strong>${totalPlayers}</strong> player${totalPlayers !== 1 ? 's' : ''} from
      <strong>${locations.length}</strong> hometown${locations.length !== 1 ? 's' : ''}.
      <br /><br />
      Click a marker on the globe to see who's from there.
    </div>
  `;
}

function playerCard(p: Player) {
  const safeName = escapeHtml(p.name);
  const photoSrc = resolvePhotoSrc(p);
  const photo = photoSrc
    ? `<img class="player-photo" src="${escapeHtml(photoSrc)}" alt="${safeName}" />`
    : `<div class="player-photo-placeholder">👤</div>`;

  return `
    <div class="player-card">
      ${photo}
      <div class="player-info">
        <div class="player-name">${safeName}</div>
        <div class="player-meta">#${escapeHtml(p.number)} &middot; ${escapeHtml(p.position)}</div>
        <div class="player-college">${escapeHtml(p.college)}</div>
      </div>
    </div>
  `;
}

// ── Load data + build scene ───────────────────────────────────────────────────

async function init() {
  const [worldData, loadedPlayersData, elevationData] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}world.geojson`).then((r) => r.json()) as Promise<GeoFeatureCollection>,
    fetch(`${import.meta.env.BASE_URL}players.json`).then((r) => r.json()) as Promise<PlayersData>,
    // Optional — the globe still renders (flat, pre-elevation baseline) without it,
    // so a missing/failed fetch shouldn't fail the whole scene.
    fetch(`${import.meta.env.BASE_URL}elevation.json`)
      .then((r) => (r.ok ? (r.json() as Promise<ElevationGrid>) : undefined))
      .catch(() => undefined),
  ]);
  playersData = loadedPlayersData;

  const globe = new ExtrudedPolygonGlobe();
  scene.add(globe.build(worldData, elevationData));

  const markerGroup = markers.build(playersData, currentTeam);
  scene.add(markerGroup);
  markerMeshes = markers.getMeshes();

  showDefaultSummary();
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
  controls.update();
  renderer.render(scene, camera);
}

animate();
