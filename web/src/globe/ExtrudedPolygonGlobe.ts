import * as THREE from 'three';
import earcut from 'earcut';
import { latLngToVec3, GLOBE_RADIUS } from '../lib/geo';
import type { GlobeBuilder, GeoFeatureCollection } from './GlobeBuilder';

const EXTRUDE = 0.12;      // land top at radius 1.12
const WALL_BOTTOM = 0.96;  // wall base — matches ocean sphere radius in main.ts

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

  // Top face triangles
  for (let i = 0; i < indices.length; i += 3) {
    const a = tops[indices[i]];
    const b = tops[indices[i + 1]];
    const c = tops[indices[i + 2]];
    landOut.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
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

function makeNonIndexedMesh(positions: number[], material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Mesh(geometry, material);
}
