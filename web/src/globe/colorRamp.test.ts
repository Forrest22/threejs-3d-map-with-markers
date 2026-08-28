import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { sampleTerrainColor, TERRAIN_STOPS } from './colorRamp';

describe('TERRAIN_STOPS', () => {
  it('is strictly descending by elevation', () => {
    for (let i = 1; i < TERRAIN_STOPS.length; i++) {
      expect(TERRAIN_STOPS[i][0]).toBeLessThan(TERRAIN_STOPS[i - 1][0]);
    }
  });
});

describe('sampleTerrainColor', () => {
  it('reproduces a stop exactly, sRGB->linear converted', () => {
    const out = new THREE.Color();
    sampleTerrainColor(200, out);

    const expected = new THREE.Color().setHex(0x00ba42, THREE.SRGBColorSpace);
    expect(out.r).toBeCloseTo(expected.r, 6);
    expect(out.g).toBeCloseTo(expected.g, 6);
    expect(out.b).toBeCloseTo(expected.b, 6);
  });

  it('actually applies sRGB->linear conversion, not a raw pass-through', () => {
    const out = new THREE.Color();
    sampleTerrainColor(200, out); // stop color 0x00ba42, green channel 0xba = 186
    const naiveLinear = 186 / 255;
    expect(out.g).not.toBeCloseTo(naiveLinear, 3);
  });

  it('interpolates at the midpoint between two adjacent stops', () => {
    // Stops include [600, 0x2a8f47] and [200, 0x00ba42]; midpoint elevation 400.
    const atMid = new THREE.Color();
    sampleTerrainColor(400, atMid);
    const atHi = new THREE.Color().setHex(0x2a8f47, THREE.SRGBColorSpace);
    const atLo = new THREE.Color().setHex(0x00ba42, THREE.SRGBColorSpace);

    // Interpolation happens in sRGB space before conversion, so the linear
    // midpoint isn't exactly the average of the two linear endpoints — just
    // assert it lands strictly between them on every channel.
    for (const channel of ['r', 'g', 'b'] as const) {
      const lo = Math.min(atHi[channel], atLo[channel]);
      const hi = Math.max(atHi[channel], atLo[channel]);
      expect(atMid[channel]).toBeGreaterThanOrEqual(lo);
      expect(atMid[channel]).toBeLessThanOrEqual(hi);
    }
  });

  it('clamps above the highest stop', () => {
    const out = new THREE.Color();
    sampleTerrainColor(50_000, out);
    const expected = new THREE.Color().setHex(0xeef4ef, THREE.SRGBColorSpace);
    expect(out.r).toBeCloseTo(expected.r, 6);
    expect(out.g).toBeCloseTo(expected.g, 6);
    expect(out.b).toBeCloseTo(expected.b, 6);
  });

  it('clamps below the lowest stop', () => {
    const out = new THREE.Color();
    sampleTerrainColor(-50_000, out);
    const expected = new THREE.Color().setHex(0x071829, THREE.SRGBColorSpace);
    expect(out.r).toBeCloseTo(expected.r, 6);
    expect(out.g).toBeCloseTo(expected.g, 6);
    expect(out.b).toBeCloseTo(expected.b, 6);
  });
});
