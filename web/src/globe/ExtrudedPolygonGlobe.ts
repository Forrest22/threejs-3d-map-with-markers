import * as THREE from 'three';
import earcut from 'earcut';
import { latLngToVec3, GLOBE_RADIUS, OCEAN_RADIUS } from '../lib/geo';
import type { GlobeBuilder, GeoFeatureCollection } from './GlobeBuilder';

const EXTRUDE = 0.01;      // land top at radius 1.01
const CAP_RADIUS = 0.98;   // solid underside — above the ocean (0.95) so top-surface cracks
                            // (T-junctions from adaptive subdivision) reveal land, not ocean
const WALL_BOTTOM = 0.93;  // wall base — below ocean sphere (0.95) so walls tuck under water

export class ExtrudedPolygonGlobe implements GlobeBuilder {
  build(worldGeoJSON: GeoFeatureCollection): THREE.Group {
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
        appendPolygon(rings, landPositions, wallPositions);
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

  // Precompute top (extruded) sphere positions for each vertex
  const tops: THREE.Vector3[] = new Array(n);
  for (let i = 0; i < n; i++) {
    tops[i] = latLngToVec3(flat[i * 2 + 1], flat[i * 2], GLOBE_RADIUS + EXTRUDE);
  }

  // Top face triangles — subdivided in lng/lat so large interior tris hug the sphere
  // instead of cutting through it and revealing what's underneath.
  //
  // Adjacent triangles subdivide independently (by their own edge lengths), so a big
  // triangle next to a small one can leave a T-junction crack between them. Rather than
  // stitching edges, we back the top surface with a solid underside (the cap, below) so
  // any such crack reveals land instead of ocean/void.
  const topRadius = GLOBE_RADIUS + EXTRUDE;
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i], ib = indices[i + 1], ic = indices[i + 2];
    const pa: [number, number] = [flat[ia * 2], flat[ia * 2 + 1]];
    const pb: [number, number] = [flat[ib * 2], flat[ib * 2 + 1]];
    const pc: [number, number] = [flat[ic * 2], flat[ic * 2 + 1]];
    subdivideTriangle(pa, pb, pc, topRadius, TOP_EDGE_THRESHOLD, landOut);
    // Cap: same winding (outward-facing normal) so it lights correctly under flatShading.
    subdivideTriangle(pa, pb, pc, CAP_RADIUS, CAP_EDGE_THRESHOLD, landOut);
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

// Recursively splits a lng/lat triangle until each piece's longest edge is
// under `threshold` degrees, then projects the final vertices onto the
// sphere at `radius` and appends them to `out`.
//
// The threshold isn't arbitrary: a flat triangle spanning a wide chord dips
// below the sphere at its middle (the "sagitta"). We only need to subdivide
// enough that this dip stays above the surface below it — anything finer just
// smooths away the low-poly faceting that gives the globe its terrain look.
// sagittaThreshold() computes the max edge span (in degrees) that keeps a
// triangle's dip above `floorRadius`, for a surface sitting at `radius`.
function sagittaThreshold(radius: number, floorRadius: number): number {
  const safeSagitta = (radius - floorRadius) * 0.85; // 85% of the gap, for margin
  return 2 * Math.acos(1 - safeSagitta / radius) * (180 / Math.PI);
}

const TOP_RADIUS = GLOBE_RADIUS + EXTRUDE;
const TOP_EDGE_THRESHOLD = sagittaThreshold(TOP_RADIUS, OCEAN_RADIUS);
// The cap sits closer to the ocean than the top does, so it needs finer subdivision
// to keep its own dip from poking through.
const CAP_EDGE_THRESHOLD = sagittaThreshold(CAP_RADIUS, OCEAN_RADIUS);
const MAX_DEPTH = 6;

function subdivideTriangle(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  radius: number,
  threshold: number,
  out: number[],
  depth = 0,
) {
  const longestEdge = Math.max(edgeLength(a, b), edgeLength(b, c), edgeLength(c, a));
  if (depth >= MAX_DEPTH || longestEdge < threshold) {
    const va = latLngToVec3(a[1], a[0], radius);
    const vb = latLngToVec3(b[1], b[0], radius);
    const vc = latLngToVec3(c[1], c[0], radius);
    out.push(va.x, va.y, va.z, vb.x, vb.y, vb.z, vc.x, vc.y, vc.z);
    return;
  }

  const ab = midpoint(a, b);
  const bc = midpoint(b, c);
  const ca = midpoint(c, a);
  subdivideTriangle(a, ab, ca, radius, threshold, out, depth + 1);
  subdivideTriangle(ab, b, bc, radius, threshold, out, depth + 1);
  subdivideTriangle(ca, bc, c, radius, threshold, out, depth + 1);
  subdivideTriangle(ab, bc, ca, radius, threshold, out, depth + 1);
}

function edgeLength(p: [number, number], q: [number, number]): number {
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

function midpoint(p: [number, number], q: [number, number]): [number, number] {
  return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
}

function makeNonIndexedMesh(positions: number[], material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Mesh(geometry, material);
}
