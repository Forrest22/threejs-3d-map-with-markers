import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ExtrudedPolygonGlobe } from './globe/ExtrudedPolygonGlobe';
import { HometownMarkers } from './markers/HometownMarkers';
import type { GeoFeatureCollection } from './globe/GlobeBuilder';
import type { PlayersData, Location } from './markers/HometownMarkers';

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
scene.add(sun);

const fill = new THREE.DirectionalLight(0x3355aa, 0.3);
fill.position.set(-3, -2, -3);
scene.add(fill);

// ── Ocean sphere ─────────────────────────────────────────────────────────────

// Radius 0.95 — sits below the land base (0.96) so no Z-fighting,
// and well below the land top (1.12) so large triangles can't clip through.
const ocean = new THREE.Mesh(
  new THREE.SphereGeometry(0.95, 48, 48),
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

function showPanel(loc: Location) {
  const count = loc.count;
  panelContent.innerHTML = `
    <div class="panel-location">
      ${loc.hometown} &mdash; ${count} player${count !== 1 ? 's' : ''}
    </div>
    ${loc.players.map(playerCard).join('')}
  `;
  panel.classList.remove('hidden');
}

function hidePanel() {
  panel.classList.add('hidden');
}

function playerCard(p: { name: string; number: string; position: string; college: string; photo_url: string | null }) {
  const photo = p.photo_url
    ? `<img class="player-photo" src="${p.photo_url}" alt="${p.name}" />`
    : `<div class="player-photo-placeholder">👤</div>`;

  return `
    <div class="player-card">
      ${photo}
      <div class="player-info">
        <div class="player-name">${p.name}</div>
        <div class="player-meta">#${p.number} &middot; ${p.position}</div>
        <div class="player-college">${p.college}</div>
      </div>
    </div>
  `;
}

// ── Load data + build scene ───────────────────────────────────────────────────

async function init() {
  const [worldData, playersData] = await Promise.all([
    fetch('/world.geojson').then((r) => r.json()) as Promise<GeoFeatureCollection>,
    fetch('/players.json').then((r) => r.json()) as Promise<PlayersData>,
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
