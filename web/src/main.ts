import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ExtrudedPolygonGlobe } from './globe/ExtrudedPolygonGlobe';
import { HometownMarkers } from './markers/HometownMarkers';
import type { GeoFeatureCollection } from './globe/GlobeBuilder';
import type { PlayersData, Location } from './markers/HometownMarkers';
import { OCEAN_RADIUS } from './lib/geo';

// ── Scene setup ──────────────────────────────────────────────────────────────

const canvas = document.getElementById('globe-canvas') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050a14);

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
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

// Detect drag vs click
let mouseDownPos = { x: 0, y: 0 };

canvas.addEventListener('mousedown', (e) => {
  mouseDownPos = { x: e.clientX, y: e.clientY };
});

canvas.addEventListener('mouseup', (e) => {
  const dx = e.clientX - mouseDownPos.x;
  const dy = e.clientY - mouseDownPos.y;
  if (Math.sqrt(dx * dx + dy * dy) > 4) return; // was a drag, ignore

  pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;

  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(markerMeshes);

  if (hits.length > 0) {
    const loc = markers.getLocation(hits[0].object as THREE.Mesh);
    if (loc) showPanel(loc);
  } else {
    hidePanel();
  }
});

// ── Panel ─────────────────────────────────────────────────────────────────────

const panel = document.getElementById('panel')!;
const panelContent = document.getElementById('panel-content')!;
document.getElementById('panel-close')!.addEventListener('click', hidePanel);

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

function showPanel(loc: Location) {
  const count = loc.count;
  panelContent.innerHTML = `
    <div class="panel-location">
      ${escapeHtml(loc.hometown)} &mdash; ${count} player${count !== 1 ? 's' : ''}
    </div>
    ${loc.players.map(playerCard).join('')}
  `;
  panel.classList.remove('hidden');
}

function hidePanel() {
  panel.classList.add('hidden');
}

function playerCard(p: { name: string; number: string; position: string; college: string; photo_url: string | null }) {
  const safeName = escapeHtml(p.name);
  const photo = p.photo_url && isSafePhotoUrl(p.photo_url)
    ? `<img class="player-photo" src="${escapeHtml(p.photo_url)}" alt="${safeName}" />`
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
  const [worldData, playersData] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}world.geojson`).then((r) => r.json()) as Promise<GeoFeatureCollection>,
    fetch(`${import.meta.env.BASE_URL}players.json`).then((r) => r.json()) as Promise<PlayersData>,
  ]);

  const globe = new ExtrudedPolygonGlobe();
  scene.add(globe.build(worldData));

  const markerGroup = markers.build(playersData);
  scene.add(markerGroup);
  markerMeshes = markers.getMeshes();
}

init().catch(console.error);

// ── Resize ────────────────────────────────────────────────────────────────────

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ── Render loop ───────────────────────────────────────────────────────────────

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}

animate();
