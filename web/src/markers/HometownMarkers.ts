import * as THREE from 'three';
import { latLngToVec3, GLOBE_RADIUS } from '../lib/geo';
import type { Cluster } from '../lib/cluster';

// A corner flag, not a spike or pin: a white pole with a small rectangular
// flag bearing the club crest, mounted near the top. Sized against the
// terrain itself — the icosphere terrain (web/src/globe/IcosphereGlobe.ts,
// level 6) has a measured mean facet edge of 0.0188 in unit-sphere chord
// units (119.8km / Earth's 6371km radius — see worldgen/build_terrain.py's
// FACET_EDGE_KM) — so a marker reads as "sized to a polygon on the map"
// rather than dominating several of them. Halved from this shape's
// original dimensions (kept from the flat-icon experiment that briefly
// replaced it — see git history) since the smaller footprint read better.
const POLE_RADIUS = 0.00125;
const POLE_HEIGHT = 0.016;
const POLE_SIDES = 6;
// Every pole leans by this much off pure-radial (see its use in build()) —
// a fixed lean rather than 0° specifically so a freshly-selected marker,
// which flyTo centers dead-on along its own radial line, never presents
// its flag exactly edge-on. Modest: enough to break that one degenerate
// viewing angle without the pole reading as toppled.
const POLE_TILT_RAD = THREE.MathUtils.degToRad(22);

// The flag is real geometry rigidly parented to its pole (pole.add(flag)),
// not a camera-facing sprite — a sprite was tried first for guaranteed
// legibility, but it reads as a flat sticker that doesn't turn with the
// globe and always hangs to the same screen-side regardless of camera
// angle. Physical attachment wins: the flag now rotates and scales with its
// pole as one object. (A perfectly radial pole would go edge-on when viewed
// straight down its own axis — exactly what flyTo does when centering a
// selection — but POLE_TILT_RAD above rules that specific angle out.)
const FLAG_WIDTH = 0.015;
const FLAG_HEIGHT = 0.01;
// Fraction of the way up the pole the flag's hoist (pole-side) edge sits —
// near the top (not exactly at the tip), hanging down-and-east from there
// (see buildFlagGeometry's translate), like fabric mounted just under a
// pole's cap.
const FLAG_ATTACH_FRACTION = 0.92;
// The flag's actual thickness — a real box, not a paper-thin plane, so it
// reads as a solid object with a visible edge rather than a flat cutout.
// Tied to the pole's own diameter rather than picked arbitrarily (quartered
// from that baseline — a full pole-diameter edge read as too thick).
const FLAG_DEPTH = (POLE_RADIUS * 2) / 4;

const FLAG_TEXTURE_SIZE = 128;
// --vg-cream: the flag's "fabric" color — both the crest's canvas backdrop
// and the box's four plain edge faces (see the material array in build()).
const FLAG_BG_COLOR = '#fff8eb';
const BADGE_PADDING = 16;
const BADGE_URL = `${import.meta.env.BASE_URL}vgfc-badge.svg`;
// A self-lit floor so the flag stays legible regardless of which way it
// faces the sun (see main.ts's SUN_OFFSET — the sun sweeps as you orbit),
// applied to every face — front, back, and the four plain edges — so the
// side facing away from the light is never left unreadably dark;
// MeshLambertMaterial's lit term alone has no such floor.
const FLAG_EMISSIVE = 0x555555;

// Unselected poles are plain white — a corner flag's pole, not a saturated
// color. Selected pole is blue, not --vg-green: colorRamp.ts's TERRAIN_STOPS
// 200m land stop *is* --vg-green, and that band is exactly "populated
// lowlands, where markers live" — a green pole would camouflage into the
// ground it's usually standing on. Every TERRAIN_STOPS land color is some
// shade of green/white/gray; blue appears only in the (much darker,
// desaturated) ocean stops, and markers never sit on ocean, so blue is the
// one hue guaranteed not to collide with anything a marker could actually be
// standing on.
const DEFAULT_POLE_COLOR = 0xffffff;
const SELECTED_POLE_COLOR = 0x2ea8ff;
const SELECTED_POLE_EMISSIVE = 0x072e47;
// Multiplies the flag texture's color (MeshLambertMaterial.color is a tint,
// not an override) — white is "no tint"; the selected tint is a pale wash
// of the same blue as the pole, not a second unrelated color.
const SELECTED_FLAG_TINT = 0xcfe9ff;

// The pole's base sinks slightly into its facet instead of hovering above it
// with a visible gap — a landmark growing out of the terrain, not an object
// resting on top of it. Small relative to the pole's total height so it
// reads as "planted," not "buried." Halved along with the rest of the
// marker's dimensions, for the same proportions as before.
const MARKER_EMBED = 0.002;

// Selecting a marker scales the *pole* by this factor; the flag is a child
// of the pole (see build()) and inherits that scale automatically, so it
// grows and stays mounted at the pole's top rather than being left behind
// at its build-time size.
const SELECTED_SCALE = 1.9;

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/** Terrain radius lookup, e.g. IcosphereGlobe#terrainRadiusAt. Defaults to a
 * flat GLOBE_RADIUS so this module stays independently testable without a
 * globe instance. */
export type TerrainRadiusAt = (lat: number, lng: number) => number;

/** Composites the club crest (loaded async from BADGE_URL) onto an opaque
 * cream square, returning a texture that updates itself in place once the
 * crest image loads. Built once and shared by every flag mesh — the crest
 * doesn't vary per marker, so there's no reason to decode/composite it once
 * per cluster. */
function createFlagTexture(): THREE.Texture {
  // Vitest's default environment has no DOM at all (no `document`), unlike a
  // browser or jsdom — HometownMarkers is unit-tested there (see
  // HometownMarkers.test.ts), so this has to degrade to a plain, contentless
  // Texture rather than throw.
  if (typeof document === 'undefined') return new THREE.Texture();

  const canvas = document.createElement('canvas');
  canvas.width = FLAG_TEXTURE_SIZE;
  canvas.height = FLAG_TEXTURE_SIZE;
  const ctx = canvas.getContext('2d');

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  if (!ctx) return texture; // canvas element present but 2D context unavailable

  ctx.fillStyle = FLAG_BG_COLOR;
  ctx.fillRect(0, 0, FLAG_TEXTURE_SIZE, FLAG_TEXTURE_SIZE);

  const badge = new Image();
  badge.onload = () => {
    const size = FLAG_TEXTURE_SIZE - BADGE_PADDING * 2;
    ctx.drawImage(badge, BADGE_PADDING, BADGE_PADDING, size, size);
    texture.needsUpdate = true;
  };
  badge.src = BADGE_URL;

  return texture;
}

/** A real box, not a paper-thin double-sided plane — the flag has genuine
 * depth (FLAG_DEPTH) so it reads as a solid object with an edge, not a flat
 * cutout. A single plane with `side: DoubleSide` would show a *mirrored*
 * crest from behind (the same triangle, reused); BoxGeometry doesn't have
 * that problem — its six faces are independent, and its default per-face
 * UVs are already oriented so the same texture applied to both the front
 * (+Z) and back (-Z) faces reads correctly, not mirrored, from both sides.
 * Translated so the hoist (pole-side) edge sits at local x=0 and the top
 * edge at local y=0 — positioning the flag at
 * `(0, poleHeight * FLAG_ATTACH_FRACTION, 0)` in its pole's local space then
 * hangs it down-and-east from just under the pole's tip. */
function buildFlagGeometry(width: number, height: number, depth: number): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(width, height, depth);
  geo.translate(width / 2, -height / 2, 0);
  return geo;
}

/** The distinct materials backing a (possibly multi-material) mesh, deduped
 * — a flag's six BoxGeometry faces share just two material instances (crest,
 * edge), and disposing/inspecting each of the six would just repeat work on
 * the same two objects. */
function materialsOf(mesh: THREE.Mesh): THREE.Material[] {
  return Array.from(new Set(Array.isArray(mesh.material) ? mesh.material : [mesh.material]));
}

export class HometownMarkers {
  private group = new THREE.Group();
  private poles: THREE.Mesh[] = [];
  private flags: THREE.Mesh[] = [];
  // The crest-faced material for each flag, tracked separately from the
  // plain edge material that shares its mesh — setSelected only tints this
  // one, leaving the edge trim a constant cream regardless of selection.
  private flagCrestMaterials: THREE.MeshLambertMaterial[] = [];
  private clusters: Cluster[] = [];
  private selectedIndex: number | null = null;
  private flagTexture = createFlagTexture();

  /** (Re)build markers for the given (already-filtered, already-clustered)
   * clusters — see roster.ts's RosterView, whose `clusters` is this method's
   * intended input: one marker per cluster, not per hometown, since nearby
   * hometowns are merged before this is called (lib/cluster.ts). Safe to
   * call repeatedly — disposes the previous geometries/materials so filter
   * changes don't leak GPU memory, and clears any prior selection since a
   * rebuilt mesh list invalidates old indices. Returns the same THREE.Group
   * instance every time, so callers only need `scene.add()` once. */
  build(clusters: Cluster[], terrainRadiusAt: TerrainRadiusAt = () => GLOBE_RADIUS): THREE.Group {
    for (const pole of this.poles) {
      this.group.remove(pole); // detaches the pole and its flag child together
      pole.geometry.dispose();
      (pole.material as THREE.Material).dispose();
    }
    for (const flag of this.flags) {
      flag.geometry.dispose();
      for (const material of materialsOf(flag)) material.dispose();
    }
    this.poles = [];
    this.flags = [];
    this.flagCrestMaterials = [];
    this.clusters = [];
    this.selectedIndex = null;

    clusters.forEach((cluster, index) => {
      // Scale marker size logarithmically with total player count across
      // every hometown the cluster merged together — pole and flag scale
      // together so the whole marker stays proportional.
      const scale = 1 + Math.log(cluster.count) * 0.4;
      const poleRadius = POLE_RADIUS * scale;
      const poleHeight = POLE_HEIGHT * scale;

      const n = latLngToVec3(cluster.lat, cluster.lng, 1).normalize();
      const terrainRadius = terrainRadiusAt(cluster.lat, cluster.lng);
      const baseRadius = terrainRadius - MARKER_EMBED;

      const poleGeo = new THREE.CylinderGeometry(poleRadius, poleRadius, poleHeight, POLE_SIDES);
      poleGeo.translate(0, poleHeight / 2, 0); // base at local y=0
      const poleMaterial = new THREE.MeshLambertMaterial({ color: DEFAULT_POLE_COLOR, flatShading: true });
      const pole = new THREE.Mesh(poleGeo, poleMaterial);

      // Give the pole a full orthonormal basis, not just the minimal
      // rotation from setFromUnitVectors — that leaves local +X (and so the
      // flag's mounting direction) an unpredictable tangent that differs
      // per marker. Local +Y = surface normal (up the pole); local +X =
      // east, via cross(WORLD_UP, n) — verified against latLngToVec3's
      // convention (web/src/lib/geo.ts): at lat 0/lng 0, n=(1,0,0) and
      // cross(WORLD_UP, n)=(0,0,-1), which is the direction increasing
      // longitude actually moves in that convention. Local +Z completes a
      // right-handed frame (east × up) — its exact compass direction
      // doesn't matter, only that the basis is a proper (non-mirrored)
      // rotation, which a right-handed completion guarantees and a
      // "north-first" one would not.
      const east = new THREE.Vector3().crossVectors(WORLD_UP, n);
      if (east.lengthSq() < 1e-12) east.set(1, 0, 0); // degenerate at the poles
      east.normalize();
      // cross(east, n), not cross(n, east) — this points *south*, not
      // north (cross(n, east) is the true north tangent; verified the same
      // way east was, against latLngToVec3's convention: at lat 0/lng 0 it
      // works out to world -Y, away from the north pole at world +Y).
      // Still a valid right-handed frame either way for the basis below —
      // only the tilt's sign (rotateX's direction), just below, actually
      // cares which one it is.
      const southish = new THREE.Vector3().crossVectors(east, n);
      const basis = new THREE.Matrix4().makeBasis(east, n, southish);
      pole.quaternion.setFromRotationMatrix(basis);
      // Lean the pole off pure-radial, pivoting around its own base (local
      // X = east) rather than straight up. A perfectly radial pole is
      // exactly the case that reads worst: flyTo parks the camera on that
      // same radial line to center a selection (see the flag's own module
      // comment on "edge-on"), so the flag's plane — which contains the
      // pole's up axis — is staring straight down the view direction. A
      // fixed lean means that view direction is never exactly *in* the
      // flag's plane, for any marker, so a freshly-selected flag always
      // presents at an angle instead of vanishing edge-on. Negative angle:
      // rotateX(+angle) rotates local Y toward local Z (southish), so the
      // sign is flipped to lean toward north instead.
      pole.rotateX(-POLE_TILT_RAD);

      pole.position.copy(latLngToVec3(cluster.lat, cluster.lng, baseRadius));
      pole.userData.markerIndex = index;

      const flagGeo = buildFlagGeometry(FLAG_WIDTH * scale, FLAG_HEIGHT * scale, FLAG_DEPTH * scale);
      const crestMaterial = new THREE.MeshLambertMaterial({
        map: this.flagTexture,
        emissiveMap: this.flagTexture,
        emissive: FLAG_EMISSIVE,
      });
      const edgeMaterial = new THREE.MeshLambertMaterial({ color: FLAG_BG_COLOR, emissive: FLAG_EMISSIVE });
      // BoxGeometry's six default material groups, in order: +X, -X, +Y,
      // -Y, +Z, -Z — i.e. fly edge, hoist edge, top edge, bottom edge,
      // front, back. Only front/back carry the crest; the four thin edges
      // get the plain fabric-colored material instead of a texture that
      // would just stretch meaninglessly across them.
      const flag = new THREE.Mesh(flagGeo, [
        edgeMaterial,
        edgeMaterial,
        edgeMaterial,
        edgeMaterial,
        crestMaterial,
        crestMaterial,
      ]);
      // A child of the pole, in the pole's own local space — inherits the
      // pole's orientation and (on selection) its scale, so the two rotate
      // and grow as one rigid object instead of two independently
      // positioned world-space objects that can drift apart.
      flag.position.set(0, poleHeight * FLAG_ATTACH_FRACTION, 0);
      flag.userData.markerIndex = index;
      pole.add(flag);

      this.group.add(pole);
      this.poles.push(pole);
      this.flags.push(flag);
      this.flagCrestMaterials.push(crestMaterial);
      this.clusters.push(cluster);
    });

    return this.group;
  }

  /** Every raycastable marker part — both poles and flags, since either can
   * be clicked. `getIndexOf` maps a hit on either back to its cluster. Flags
   * are children of their pole in the scene graph, but intersectObjects only
   * needs each object's current world matrix (kept up to date regardless of
   * parentage), so passing them directly here still works. */
  getMeshes(): THREE.Object3D[] {
    return [...this.poles, ...this.flags];
  }

  getCluster(object: THREE.Object3D): Cluster | null {
    const idx = this.getIndexOf(object);
    return idx !== null ? this.clusters[idx] : null;
  }

  getIndexOf(object: THREE.Object3D): number | null {
    const idx: unknown = object.userData.markerIndex;
    return typeof idx === 'number' ? idx : null;
  }

  getClusterAt(index: number): Cluster | null {
    return this.clusters[index] ?? null;
  }

  /** Enlarge and blue-highlight the marker at `index` (restoring the
   * previously selected one to white first). `null` clears the selection
   * entirely, leaving every marker white. */
  setSelected(index: number | null): void {
    if (this.selectedIndex !== null) {
      this.restore(this.selectedIndex);
    }
    if (index !== null && this.poles[index]) {
      const pole = this.poles[index];
      // Scaling the pole alone is sufficient — the flag is its child and
      // inherits the transform, growing and staying mounted together.
      pole.scale.setScalar(SELECTED_SCALE);
      const poleMaterial = pole.material as THREE.MeshLambertMaterial;
      poleMaterial.color.setHex(SELECTED_POLE_COLOR);
      poleMaterial.emissive.setHex(SELECTED_POLE_EMISSIVE);
      // Only the crest faces tint — the edge material stays a constant
      // cream, so selection reads as "the flag lit up," not "the whole box
      // changed color."
      this.flagCrestMaterials[index].color.setHex(SELECTED_FLAG_TINT);
    }
    this.selectedIndex = index !== null && this.poles[index] ? index : null;
  }

  private restore(index: number): void {
    const pole = this.poles[index];
    const crestMaterial = this.flagCrestMaterials[index];
    if (!pole || !crestMaterial) return;
    pole.scale.setScalar(1);
    const poleMaterial = pole.material as THREE.MeshLambertMaterial;
    poleMaterial.color.setHex(DEFAULT_POLE_COLOR);
    poleMaterial.emissive.setHex(0x000000);
    crestMaterial.color.setHex(0xffffff);
  }
}
