import { describe, expect, it } from 'vitest';
import { GLOBE_RADIUS, latLngToVec3 } from './geo';

// Hand-derived expected coordinates from latLngToVec3's own phi/theta formula
// (phi = (90-lat)*pi/180, theta = (lng+180)*pi/180), not just a magnitude
// check — a sign error on one axis wouldn't be caught by length alone. Every
// marker and terrain vertex position ultimately depends on this function
// being right.
const TOL = 1e-9;

function expectVec(v: { x: number; y: number; z: number }, x: number, y: number, z: number) {
  expect(v.x).toBeCloseTo(x, 9);
  expect(v.y).toBeCloseTo(y, 9);
  expect(v.z).toBeCloseTo(z, 9);
}

describe('GLOBE_RADIUS', () => {
  it('is exactly 1.0', () => {
    // Every other module's radius math (relief, marker clearance, terrain
    // sampling) is relative to this constant — an accidental edit here would
    // silently rescale the whole globe.
    expect(GLOBE_RADIUS).toBe(1.0);
  });
});

describe('latLngToVec3', () => {
  it('places the north pole straight up the Y axis', () => {
    expectVec(latLngToVec3(90, 0, 1), 0, 1, 0);
  });

  it('places the south pole straight down the Y axis', () => {
    expectVec(latLngToVec3(-90, 0, 1), 0, -1, 0);
  });

  it('places equator/lng=0 on the +X axis, scaled by radius', () => {
    expectVec(latLngToVec3(0, 0, 2), 2, 0, 0);
  });

  it('places equator/lng=90 on the -Z axis', () => {
    expectVec(latLngToVec3(0, 90, 1), 0, 0, -1);
  });

  it('places equator/lng=-90 on the +Z axis', () => {
    expectVec(latLngToVec3(0, -90, 1), 0, 0, 1);
  });

  it('places equator/lng=180 on the -X axis', () => {
    expectVec(latLngToVec3(0, 180, 1), -1, 0, 0);
  });

  it('matches a non-reference point exactly', () => {
    expectVec(latLngToVec3(45, 45, 3), 1.5, 2.1213203435596424, -1.5);
  });

  it('always returns a vector of exactly the given radius', () => {
    const radius = 4.2;
    for (let lat = -89; lat <= 89; lat += 17) {
      for (let lng = -180; lng < 180; lng += 41) {
        const v = latLngToVec3(lat, lng, radius);
        const length = Math.hypot(v.x, v.y, v.z);
        expect(Math.abs(length - radius)).toBeLessThan(TOL);
      }
    }
    // Poles too, where the formula's sin(phi) term goes to zero.
    for (const lat of [90, -90]) {
      const v = latLngToVec3(lat, 0, radius);
      expect(Math.abs(Math.hypot(v.x, v.y, v.z) - radius)).toBeLessThan(TOL);
    }
  });
});
