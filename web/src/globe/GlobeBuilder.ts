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

export interface GlobeBuilder {
  build(worldGeoJSON: GeoFeatureCollection): THREE.Group;
}
