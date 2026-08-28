import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GLOBE_RADIUS } from '../lib/geo';
import { sampleTerrainColor } from './colorRamp';
import { buildIcosphere } from './icosphere';
import { EARTH_RADIUS_M, IcosphereGlobe, LAND_RELIEF_SCALE, SEA_RELIEF_SCALE, relief } from './IcosphereGlobe';
import type { TerrainData } from './terrain';

// Shared level-2 icosphere (162 vertices) reused across tests as the fixture's
// geometry — only elevations/land vary per test. Small enough to reason about
// by hand, but with real neighbor structure (no need to round-trip through
// the binary format for that).
const SPHERE = buildIcosphere(2);

function makeTerrain(elevations: Int16Array, land?: Uint8Array): TerrainData {
  return {
    level: SPHERE.level,
    vertexCount: SPHERE.vertexCount,
    elevations,
    // Defaults to all-zero (every vertex "ocean") when the test doesn't
    // care about land/ocean — see terrainRadiusAt's fallback for why that's
    // still meaningful: with no land vertices at all, it degrades to plain
    // nearest-vertex, so tests that never set `land` exercise that fallback
    // path and don't need to know it exists.
    land: land ?? new Uint8Array(SPHERE.vertexCount),
    dirs: SPHERE.dirs,
    faces: SPHERE.faces,
  };
}

function flatElevations(value = 0): Int16Array {
  return new Int16Array(SPHERE.vertexCount).fill(value);
}

/** Invert latLngToVec3 (web/src/lib/geo.ts) to get back (lat, lng) for a
 * given unit direction, so a vertex can be queried by its own position. */
function dirToLatLng(x: number, y: number, z: number): { lat: number; lng: number } {
  const lat = 90 - (Math.acos(y) * 180) / Math.PI;
  const lng = (Math.atan2(z, -x) * 180) / Math.PI - 180;
  return { lat, lng };
}

describe('relief', () => {
  it('scales land elevation by LAND_RELIEF_SCALE / EARTH_RADIUS_M', () => {
    expect(relief(1000)).toBeCloseTo((LAND_RELIEF_SCALE * 1000) / EARTH_RADIUS_M, 12);
  });

  it('scales ocean (negative) elevation by SEA_RELIEF_SCALE / EARTH_RADIUS_M', () => {
    expect(relief(-1000)).toBeCloseTo((SEA_RELIEF_SCALE * -1000) / EARTH_RADIUS_M, 12);
  });

  it('rises farther for land than it sinks for the same-magnitude ocean depth', () => {
    // This is what would catch LAND_RELIEF_SCALE/SEA_RELIEF_SCALE being
    // swapped or accidentally collapsed into one constant.
    const up = relief(1000);
    const down = -relief(-1000);
    expect(up / down).toBeCloseTo(LAND_RELIEF_SCALE / SEA_RELIEF_SCALE, 9);
  });
});

describe('IcosphereGlobe.terrainRadiusAt', () => {
  it('returns GLOBE_RADIUS before build() has ever run', () => {
    const globe = new IcosphereGlobe();
    expect(globe.terrainRadiusAt(10, 20)).toBe(GLOBE_RADIUS);
  });

  it("returns GLOBE_RADIUS + relief(elevation) for a vertex's own (lat, lng)", () => {
    const elevations = flatElevations(0);
    const target = 5; // arbitrary vertex, distinctive elevation
    elevations[target] = 3000;
    const globe = new IcosphereGlobe();
    globe.build(makeTerrain(elevations));

    const { lat, lng } = dirToLatLng(
      SPHERE.dirs[target * 3],
      SPHERE.dirs[target * 3 + 1],
      SPHERE.dirs[target * 3 + 2],
    );
    expect(globe.terrainRadiusAt(lat, lng)).toBeCloseTo(GLOBE_RADIUS + relief(3000), 9);
  });

  it('picks the nearest vertex for an arbitrary (non-vertex-aligned) point', () => {
    const elevations = flatElevations(0);
    for (let v = 0; v < elevations.length; v++) elevations[v] = (v * 37) % 5000; // distinct-ish
    const globe = new IcosphereGlobe();
    globe.build(makeTerrain(elevations));

    // Arbitrary query point, not any vertex's exact direction.
    const lat = 12.3;
    const lng = -47.8;
    const phi = ((90 - lat) * Math.PI) / 180;
    const theta = ((lng + 180) * Math.PI) / 180;
    const target = [-Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)];

    // Brute-force expected nearest vertex, computed independently of the
    // method under test.
    let bestDot = -Infinity;
    let bestIdx = 0;
    for (let v = 0; v < SPHERE.vertexCount; v++) {
      const dot =
        SPHERE.dirs[v * 3] * target[0] +
        SPHERE.dirs[v * 3 + 1] * target[1] +
        SPHERE.dirs[v * 3 + 2] * target[2];
      if (dot > bestDot) {
        bestDot = dot;
        bestIdx = v;
      }
    }

    expect(globe.terrainRadiusAt(lat, lng)).toBeCloseTo(GLOBE_RADIUS + relief(elevations[bestIdx]), 9);
  });

  it('skips an ocean vertex even when it is the single closest, and uses the nearest land vertex instead', () => {
    // Every vertex is land except `target` itself, which is ocean — so
    // querying target's own (lat, lng) exercises exactly the coastal-marker
    // bug this restriction fixes: the angularly-nearest vertex (target,
    // dot=1) must be skipped in favor of some other, land, vertex.
    const elevations = flatElevations(0);
    const target = 9;
    elevations[target] = -500; // a real ocean depth, not just "not land"
    const land = new Uint8Array(SPHERE.vertexCount).fill(1);
    land[target] = 0;

    const globe = new IcosphereGlobe();
    globe.build(makeTerrain(elevations, land));

    const { lat, lng } = dirToLatLng(
      SPHERE.dirs[target * 3],
      SPHERE.dirs[target * 3 + 1],
      SPHERE.dirs[target * 3 + 2],
    );

    // Reference: nearest *land* vertex to target's own direction, computed
    // independently of the method under test.
    const targetVec = [SPHERE.dirs[target * 3], SPHERE.dirs[target * 3 + 1], SPHERE.dirs[target * 3 + 2]];
    let bestDot = -Infinity;
    let bestIdx = -1;
    for (let v = 0; v < SPHERE.vertexCount; v++) {
      if (v === target) continue; // the one ocean vertex — must be excluded
      const dot =
        SPHERE.dirs[v * 3] * targetVec[0] +
        SPHERE.dirs[v * 3 + 1] * targetVec[1] +
        SPHERE.dirs[v * 3 + 2] * targetVec[2];
      if (dot > bestDot) {
        bestDot = dot;
        bestIdx = v;
      }
    }

    const result = globe.terrainRadiusAt(lat, lng);
    // Must not be target's own (ocean, sunken) radius...
    expect(result).not.toBeCloseTo(GLOBE_RADIUS + relief(-500), 9);
    // ...and must be the nearest land vertex's (elevation 0) radius instead.
    expect(result).toBeCloseTo(GLOBE_RADIUS + relief(elevations[bestIdx]), 9);
  });

  it('falls back to the nearest vertex of any kind when the mesh has no land vertices at all', () => {
    const elevations = flatElevations(0);
    elevations[3] = 1234;
    const land = new Uint8Array(SPHERE.vertexCount); // all-ocean
    const globe = new IcosphereGlobe();
    globe.build(makeTerrain(elevations, land));

    const { lat, lng } = dirToLatLng(SPHERE.dirs[3 * 3], SPHERE.dirs[3 * 3 + 1], SPHERE.dirs[3 * 3 + 2]);
    expect(globe.terrainRadiusAt(lat, lng)).toBeCloseTo(GLOBE_RADIUS + relief(1234), 9);
  });
});

describe('IcosphereGlobe.build', () => {
  it('produces a non-indexed mesh with faceCount*3 position and color entries', () => {
    const globe = new IcosphereGlobe();
    const group = globe.build(makeTerrain(flatElevations(0)));

    const mesh = group.children[0] as THREE.Mesh;
    const expectedVerts = SPHERE.faceCount * 3;
    expect(mesh.geometry.attributes.position.count).toBe(expectedVerts);
    expect(mesh.geometry.attributes.color.count).toBe(expectedVerts);
    expect(mesh.geometry.index).toBeNull();
  });

  it("colors every face touching a vertex by that vertex's ramp color, when it is the face max", () => {
    const elevations = flatElevations(-1000); // everything else clearly lower
    const target = 7;
    elevations[target] = 5000;
    const globe = new IcosphereGlobe();
    const group = globe.build(makeTerrain(elevations));
    const mesh = group.children[0] as THREE.Mesh;
    const positions = mesh.geometry.attributes.position;
    const colors = mesh.geometry.attributes.color;

    const expected = new THREE.Color();
    sampleTerrainColor(5000, expected);

    const targetPos = new THREE.Vector3(
      SPHERE.dirs[target * 3] * (GLOBE_RADIUS + relief(5000)),
      SPHERE.dirs[target * 3 + 1] * (GLOBE_RADIUS + relief(5000)),
      SPHERE.dirs[target * 3 + 2] * (GLOBE_RADIUS + relief(5000)),
    );

    let matched = 0;
    for (let i = 0; i < positions.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(positions, i);
      // Positions are stored as Float32Array (see IcosphereGlobe.build's
      // comment on why), so this needs float32-precision tolerance, not
      // the double-precision tolerance the terrainRadiusAt tests use above.
      if (p.distanceTo(targetPos) < 1e-5) {
        matched++;
        expect(colors.getX(i)).toBeCloseTo(expected.r, 6);
        expect(colors.getY(i)).toBeCloseTo(expected.g, 6);
        expect(colors.getZ(i)).toBeCloseTo(expected.b, 6);
      }
    }
    // The target vertex is shared by several faces in a level-2 icosphere;
    // if this is 0 the position math above doesn't match the vertex at all.
    expect(matched).toBeGreaterThan(0);
  });
});
