import * as THREE from 'three';
import earcut from 'earcut';
import { latLngToVec3, GLOBE_RADIUS, OCEAN_RADIUS } from '../lib/geo';
import type { GlobeBuilder, GeoFeatureCollection, ElevationGrid } from './GlobeBuilder';

// Target facet size — every land triangle subdivides down until its longest edge
// is at or below this. Vermont ≈ 24,000 km² → equilateral edge ≈ 235 km. Tunable:
// raise it for chunkier facets (fewer triangles), lower it for finer ones.
export const FACET_EDGE_KM = 235;
const EARTH_RADIUS_KM = 6371;
const FACET_EDGE_DEG = (FACET_EDGE_KM / EARTH_RADIUS_KM) * (180 / Math.PI); // ≈ 2.12°
const MAX_DEPTH = 6; // enough to bring a 60° source triangle down to FACET_EDGE_DEG

const BASE_EXTRUDE = 0.01; // flat baseline for all land — sea-level or unknown elevation
const CAP_RADIUS = 0.98;   // solid underside — above the ocean (0.95) so gaps in the top
                            // surface (subdivision T-junctions, or now elevation steps
                            // between differently-elevated neighbors) reveal land, not ocean
const WALL_BOTTOM = 0.93;  // wall base — below ocean sphere (0.95) so walls tuck under water

const EARTH_RADIUS_M = 6_371_000;
// Real elevation is a tiny fraction of Earth's radius (Everest is ~0.14% of it), so this
// needs genuine visual exaggeration to read at low-poly scale — there's no "correct" value,
// only one tuned by eye. ~29 puts Everest (~8,848m) at roughly +0.04 radius units above the
// flat baseline, comparable in scale to BASE_EXTRUDE itself.
const ELEVATION_EXAGGERATION = 29;

function elevationBump(demMeters: number): number {
  return (Math.max(0, demMeters) / EARTH_RADIUS_M) * ELEVATION_EXAGGERATION;
}

/** Nearest-cell lookup into the baked elevation grid. Missing cells (e.g. a
 * coastline triangle whose centroid rounds just past the grid's land cells)
 * and a missing grid entirely both fall back to sea level — the same flat
 * baseline every land triangle used before elevation existed. */
function lookupElevationMeters(elevation: ElevationGrid | undefined, lng: number, lat: number): number {
  if (!elevation) return 0;
  const cellLat = Math.floor(lat / elevation.cellSizeDeg);
  const cellLng = Math.floor(lng / elevation.cellSizeDeg);
  return elevation.cells[`${cellLat},${cellLng}`] ?? 0;
}

export class ExtrudedPolygonGlobe implements GlobeBuilder {
  build(worldGeoJSON: GeoFeatureCollection, elevation?: ElevationGrid): THREE.Group {
    const group = new THREE.Group();

    const landMaterial = new THREE.MeshLambertMaterial({
      color: 0x2d6a4f,
      flatShading: true,
      side: THREE.DoubleSide,
    });
    const wallMaterial = new THREE.MeshLambertMaterial({
      color: 0x1a4030,
      flatShading: true,
      side: THREE.DoubleSide,
    });

    const landPositions: number[] = [];
    const wallPositions: number[] = [];

    for (const feature of worldGeoJSON.features) {
      const geom = feature.geometry;
      if (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon') continue;
      const polys =
        geom.type === 'Polygon'
          ? [geom.coordinates]
          : geom.coordinates;

      for (const rings of polys) {
        appendPolygon(rings, landPositions, wallPositions, elevation);
      }
    }

    group.add(makeNonIndexedMesh(landPositions, landMaterial));
    if (wallPositions.length > 0) {
      group.add(makeNonIndexedMesh(wallPositions, wallMaterial));
    }

    return group;
  }
}

function appendPolygon(
  rings: number[][][],
  landOut: number[],
  wallOut: number[],
  elevation: ElevationGrid | undefined,
) {
  // Flatten rings for earcut: outer ring + holes
  const flat: number[] = [];
  const holeIndices: number[] = [];

  const outerRing = rings[0];
  const outerCount = outerRing.length - 1; // GeoJSON repeats first vertex at end
  for (let i = 0; i < outerCount; i++) {
    flat.push(outerRing[i][0], outerRing[i][1]);
  }

  for (let r = 1; r < rings.length; r++) {
    holeIndices.push(flat.length / 2);
    const hole = rings[r];
    const holeCount = hole.length - 1;
    for (let i = 0; i < holeCount; i++) {
      flat.push(hole[i][0], hole[i][1]);
    }
  }

  const indices = earcut(flat, holeIndices.length ? holeIndices : undefined, 2);
  if (!indices.length) return;

  const n = flat.length / 2;

  // Wall-top vertices follow the same elevation as the top surface at the coastline —
  // otherwise a mountainous coast (e.g. Norway's fjords) would show a flat wall ring
  // sitting visibly below the elevated interior surface right next to it.
  const tops: THREE.Vector3[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const lng = flat[i * 2];
    const lat = flat[i * 2 + 1];
    const radius = GLOBE_RADIUS + BASE_EXTRUDE + elevationBump(lookupElevationMeters(elevation, lng, lat));
    tops[i] = latLngToVec3(lat, lng, radius);
  }

  // Top face triangles — subdivided in lng/lat so large interior tris hug the sphere
  // instead of cutting through it and revealing what's underneath. Each final (leaf)
  // triangle gets a single elevation-derived radius shared by all three corners — a
  // flat plane per facet, matching the low-poly faceted look everywhere else on the globe.
  //
  // Adjacent triangles subdivide independently (by their own edge lengths), so a big
  // triangle next to a small one can leave a T-junction crack between them — and now
  // that elevation varies per triangle, neighbors can also sit at different heights,
  // opening a similar gap along every interior elevation step. Rather than stitching
  // edges or building interior walls, we back the top surface with a solid underside
  // (the cap, below) so any such gap reveals land instead of ocean/void — one mitigation
  // covering both cases.
  const topRadiusAt = (lng: number, lat: number) =>
    GLOBE_RADIUS + BASE_EXTRUDE + elevationBump(lookupElevationMeters(elevation, lng, lat));

  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i], ib = indices[i + 1], ic = indices[i + 2];
    const pa: [number, number] = [flat[ia * 2], flat[ia * 2 + 1]];
    const pb: [number, number] = [flat[ib * 2], flat[ib * 2 + 1]];
    const pc: [number, number] = [flat[ic * 2], flat[ic * 2 + 1]];
    subdivideTriangle(pa, pb, pc, topRadiusAt, FACET_EDGE_DEG, landOut);
    // Cap: fixed radius regardless of elevation — same winding (outward-facing
    // normal) so it lights correctly under flatShading.
    subdivideTriangle(pa, pb, pc, CAP_RADIUS, FACET_EDGE_DEG, landOut);
  }

  // Side walls along the outer ring only
  for (let i = 0; i < outerCount; i++) {
    const next = (i + 1) % outerCount;
    const top0 = tops[i];
    const top1 = tops[next];
    const bot0 = latLngToVec3(outerRing[i][1], outerRing[i][0], WALL_BOTTOM);
    const bot1 = latLngToVec3(outerRing[next][1], outerRing[next][0], WALL_BOTTOM);
    // Two triangles per wall quad
    wallOut.push(
      top0.x, top0.y, top0.z, top1.x, top1.y, top1.z, bot0.x, bot0.y, bot0.z,
      top1.x, top1.y, top1.z, bot1.x, bot1.y, bot1.z, bot0.x, bot0.y, bot0.z,
    );
  }
}

/** Either a fixed radius (the cap) or a function of the leaf triangle's centroid
 * (the top surface, so elevation can vary per facet). */
type RadiusSource = number | ((lng: number, lat: number) => number);

// Recursively splits a lng/lat triangle until each piece's longest edge is under
// `thresholdDeg`, then projects the final vertices onto the sphere and appends them
// to `out`. All three corners of one leaf triangle resolve to the same radius —
// see the RadiusSource comment above.
function subdivideTriangle(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  radiusSource: RadiusSource,
  thresholdDeg: number,
  out: number[],
  depth = 0,
) {
  const longestEdge = Math.max(edgeLength(a, b), edgeLength(b, c), edgeLength(c, a));
  if (depth >= MAX_DEPTH || longestEdge < thresholdDeg) {
    const radius =
      typeof radiusSource === 'function'
        ? radiusSource((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3)
        : radiusSource;
    const va = latLngToVec3(a[1], a[0], radius);
    const vb = latLngToVec3(b[1], b[0], radius);
    const vc = latLngToVec3(c[1], c[0], radius);
    out.push(va.x, va.y, va.z, vb.x, vb.y, vb.z, vc.x, vc.y, vc.z);
    return;
  }

  const ab = midpoint(a, b);
  const bc = midpoint(b, c);
  const ca = midpoint(c, a);
  subdivideTriangle(a, ab, ca, radiusSource, thresholdDeg, out, depth + 1);
  subdivideTriangle(ab, b, bc, radiusSource, thresholdDeg, out, depth + 1);
  subdivideTriangle(ca, bc, c, radiusSource, thresholdDeg, out, depth + 1);
  subdivideTriangle(ab, bc, ca, radiusSource, thresholdDeg, out, depth + 1);
}

// True angular distance in degrees between two lng/lat points on the sphere — not
// flat Δlng/Δlat, which is wrong away from the equator (at 80°N a degree of longitude
// is ~19km, not ~111km) and would badly over-subdivide near the poles.
function edgeLength(p: [number, number], q: [number, number]): number {
  const vp = latLngToVec3(p[1], p[0], 1);
  const vq = latLngToVec3(q[1], q[0], 1);
  const dot = THREE.MathUtils.clamp(vp.dot(vq), -1, 1);
  return Math.acos(dot) * (180 / Math.PI);
}

function midpoint(p: [number, number], q: [number, number]): [number, number] {
  return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
}

function makeNonIndexedMesh(positions: number[], material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Mesh(geometry, material);
}
