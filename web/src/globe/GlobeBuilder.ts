import * as THREE from 'three';

export interface GeoFeatureCollection {
  type: 'FeatureCollection';
  features: GeoFeature[];
}

export interface GeoFeature {
  type: 'Feature';
  geometry: GeoPolygon | GeoMultiPolygon;
  properties: Record<string, unknown>;
}

export interface GeoPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

export interface GeoMultiPolygon {
  type: 'MultiPolygon';
  coordinates: number[][][][];
}

/** Sparse elevation lookup grid — see worldgen/build_world.py for how it's baked
 * and ExtrudedPolygonGlobe.ts for how it's sampled. Cells are keyed by
 * `${Math.floor(lat/cellSizeDeg)},${Math.floor(lng/cellSizeDeg)}` → meters. */
export interface ElevationGrid {
  cellSizeDeg: number;
  cells: Record<string, number>;
}

export interface GlobeBuilder {
  build(worldGeoJSON: GeoFeatureCollection, elevation?: ElevationGrid): THREE.Group;
}
