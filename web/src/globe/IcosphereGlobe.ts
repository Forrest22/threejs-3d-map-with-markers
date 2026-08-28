// The default GlobeBuilder: a low-poly icosphere with real per-vertex terrain
// relief, replacing the old ExtrudedPolygonGlobe (earcut over simplified land
// polygons, elevation flat per-facet). See CLAUDE.md's architecture section
// and worldgen/build_terrain.py for how web/public/globe-terrain.bin is baked.
//
// Visual reference: https://github.com/mdiller/lowpoly-earth — uniform
// triangles from an icosphere, per-vertex displacement so corners sit at
// different heights, and per-face color from an elevation ramp (the highest
// vertex's color wins, so a face touching any land vertex reads as land —
// see colorRamp.ts and build_terrain.py's mask/elevation reconciliation).

import * as THREE from 'three';
import { GLOBE_RADIUS, latLngToVec3 } from '../lib/geo';
import { sampleTerrainColor } from './colorRamp';
import type { GlobeBuilder } from './GlobeBuilder';
import type { TerrainData } from './terrain';

export const EARTH_RADIUS_M = 6_371_000;

// Two exaggeration scales, not one: the ocean is 71% of the surface, so a
// single land-tuned scale would turn the sphere into a golf ball. mdiller's
// reference scale (elevation_scale=400, on feet) would put Everest at +0.56
// radius units — half an Earth — and must not be ported directly.
//
// LAND_RELIEF_SCALE was tripled from an initial by-eye tuning of 45 (Everest
// ~6100m post-averaging -> +0.043) to 135 (-> +0.127) for a dramatically more
// mountainous look, on user request. SEA_RELIEF_SCALE deliberately did NOT
// scale with it — tripling it too would dent the silhouette everywhere,
// since ocean is 71% of the surface, vs. land relief's comparatively
// localized peaks — so it stays at its original by-eye tuning (Mariana-depth
// bathymetry -> -0.029). The land/sea ratio is now 7.5:1, not the original
// 2.5:1.
export const LAND_RELIEF_SCALE = 135;
export const SEA_RELIEF_SCALE = 18;

// Exported so tests can assert exact radii without duplicating these constants.
export function relief(metres: number): number {
  const scale = metres >= 0 ? LAND_RELIEF_SCALE : SEA_RELIEF_SCALE;
  return (scale * metres) / EARTH_RADIUS_M;
}

export class IcosphereGlobe implements GlobeBuilder {
  private dirs: Float64Array = new Float64Array(0);
  private radii: Float64Array = new Float64Array(0);
  private land: Uint8Array = new Uint8Array(0);

  build(terrain: TerrainData): THREE.Group {
    const { vertexCount, elevations, dirs, land, faces } = terrain;

    const radii = new Float64Array(vertexCount);
    for (let v = 0; v < vertexCount; v++) {
      radii[v] = GLOBE_RADIUS + relief(elevations[v]);
    }
    this.dirs = dirs;
    this.radii = radii;
    this.land = land;

    // Non-indexed: per-face color requires each triangle to own its three
    // vertices (an indexed icosphere shares each vertex among ~6 faces, which
    // would smear one color across all of them). Build indexed internally
    // (above) so elevation maps onto shared vertices, expand here as the last
    // step.
    const faceCount = faces.length / 3;
    const positions = new Float32Array(faceCount * 9);
    const colors = new Float32Array(faceCount * 9);
    const faceColor = new THREE.Color();

    for (let t = 0; t < faceCount; t++) {
      const ia = faces[3 * t];
      const ib = faces[3 * t + 1];
      const ic = faces[3 * t + 2];

      // Face color = the ramp color of the highest-elevation corner (the
      // reference's default "max" triangle-coloring rule).
      let hi = ia;
      if (elevations[ib] > elevations[hi]) hi = ib;
      if (elevations[ic] > elevations[hi]) hi = ic;
      sampleTerrainColor(elevations[hi], faceColor);

      const corners = [ia, ib, ic];
      for (let k = 0; k < 3; k++) {
        const v = corners[k];
        const r = radii[v];
        const base = t * 9 + k * 3;
        positions[base] = dirs[v * 3] * r;
        positions[base + 1] = dirs[v * 3 + 1] * r;
        positions[base + 2] = dirs[v * 3 + 2] * r;
        colors[base] = faceColor.r;
        colors[base + 1] = faceColor.g;
        colors[base + 2] = faceColor.b;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    // Deliberately no computeVertexNormals(): under flatShading the fragment
    // shader derives the normal from screen-space position derivatives
    // (dFdx/dFdy), computed from the already-displaced position — exactly
    // right for faceted terrain, and a `normal` attribute would just be 3MB
    // the GPU never reads. NOTE: this means the mesh renders solid black if
    // `flatShading` is ever turned off — there's nothing else supplying a
    // normal.
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    // No `side` override: the icosphere is a closed, watertight, outward-wound
    // manifold (verified in icosphere.py/.ts's tests), so the default
    // FrontSide is correct and cheaper than DoubleSide.

    const mesh = new THREE.Mesh(geometry, material);
    const group = new THREE.Group();
    group.add(mesh);
    return group;
  }

  /** Terrain radius at (lat, lng), via nearest baked *land* vertex — used to
   * sit hometown markers on the actual ground. Restricted to land vertices,
   * not just the nearest vertex of any kind, because a hometown is always a
   * real place on land, but the icosphere's vertices are sparse (~120km mean
   * edge — see CLAUDE.md): the angularly-nearest vertex to a coastal
   * hometown can be an offshore *ocean* vertex, whose SEA_RELIEF_SCALE
   * radius sits below GLOBE_RADIUS and plants the marker's base below the
   * visible coastline at that point — sometimes low enough to be entirely
   * hidden under the terrain mesh. Falls back to the nearest vertex of any
   * kind only if the mesh has no land vertices at all (never true for real
   * terrain data — this is just so the method can't return nothing).
   *
   * Brute-force over ~41k vertices is fine here: it's only called once per
   * marker (~45 total), not per frame. */
  terrainRadiusAt(lat: number, lng: number): number {
    const count = this.radii.length;
    if (count === 0) return GLOBE_RADIUS;

    const target = latLngToVec3(lat, lng, 1);
    let bestLandDot = -Infinity;
    let bestLandIdx = -1;
    let bestAnyDot = -Infinity;
    let bestAnyIdx = 0;
    for (let v = 0; v < count; v++) {
      const dot =
        this.dirs[v * 3] * target.x +
        this.dirs[v * 3 + 1] * target.y +
        this.dirs[v * 3 + 2] * target.z;
      if (dot > bestAnyDot) {
        bestAnyDot = dot;
        bestAnyIdx = v;
      }
      if (this.land[v] && dot > bestLandDot) {
        bestLandDot = dot;
        bestLandIdx = v;
      }
    }
    return this.radii[bestLandIdx >= 0 ? bestLandIdx : bestAnyIdx];
  }
}
