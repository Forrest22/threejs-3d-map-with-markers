// Correctness for icosphere.ts, and the frozen order checksums that are the
// cross-language parity mechanism against worldgen/icosphere.py's matching
// GOLDEN_CHECKSUMS — see that file and CLAUDE.md's data contract. Neither side
// executes the other; both assert the same frozen constants, so a divergence
// in either implementation fails a test instead of shipping a scrambled globe.

import { describe, expect, it } from 'vitest';
import { buildIcosphere, icosphereChecksum } from './icosphere';

// Must match worldgen/icosphere.py's GOLDEN_CHECKSUMS exactly.
const GOLDEN_CHECKSUMS: Record<number, number> = {
  0: 0xae286f55,
  1: 0x07a04bfe,
  2: 0xf1cc19d6,
  3: 0xf5ca3216,
  4: 0x726d721e,
  5: 0x004dae1e,
  6: 0xd355246e,
};

describe('buildIcosphere', () => {
  it('produces the expected vertex and face counts', () => {
    for (let level = 0; level <= 6; level++) {
      const sphere = buildIcosphere(level);
      expect(sphere.vertexCount).toBe(10 * 4 ** level + 2);
      expect(sphere.faceCount).toBe(20 * 4 ** level);
    }
  });

  it('satisfies the Euler characteristic V - E + F = 2', () => {
    for (let level = 0; level <= 4; level++) {
      const sphere = buildIcosphere(level);
      const edges = (3 * sphere.faceCount) / 2;
      expect(sphere.vertexCount - edges + sphere.faceCount).toBe(2);
    }
  });

  it('places every vertex on the unit sphere', () => {
    const sphere = buildIcosphere(5);
    for (let i = 0; i < sphere.vertexCount; i++) {
      const x = sphere.dirs[3 * i];
      const y = sphere.dirs[3 * i + 1];
      const z = sphere.dirs[3 * i + 2];
      const length = Math.sqrt(x * x + y * y + z * z);
      expect(Math.abs(length - 1.0)).toBeLessThan(1e-12);
    }
  });

  it('has no duplicate vertex positions', () => {
    const sphere = buildIcosphere(4);
    const seen = new Set<string>();
    for (let i = 0; i < sphere.vertexCount; i++) {
      const key = [0, 1, 2].map((k) => Math.round(sphere.dirs[3 * i + k] * 1e9)).join(',');
      seen.add(key);
    }
    expect(seen.size).toBe(sphere.vertexCount);
  });

  it('winds every face outward', () => {
    const sphere = buildIcosphere(4);
    for (let t = 0; t < sphere.faceCount; t++) {
      const ia = sphere.faces[3 * t];
      const ib = sphere.faces[3 * t + 1];
      const ic = sphere.faces[3 * t + 2];
      const a = [sphere.dirs[3 * ia], sphere.dirs[3 * ia + 1], sphere.dirs[3 * ia + 2]];
      const b = [sphere.dirs[3 * ib], sphere.dirs[3 * ib + 1], sphere.dirs[3 * ib + 2]];
      const c = [sphere.dirs[3 * ic], sphere.dirs[3 * ic + 1], sphere.dirs[3 * ic + 2]];
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const normal = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
      ];
      const centroid = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      const dot = normal[0] * centroid[0] + normal[1] * centroid[1] + normal[2] * centroid[2];
      expect(dot).toBeGreaterThan(0);
    }
  });

  it('is deterministic across calls', () => {
    const a = buildIcosphere(4);
    const b = buildIcosphere(4);
    expect(Array.from(a.dirs)).toEqual(Array.from(b.dirs));
    expect(Array.from(a.faces)).toEqual(Array.from(b.faces));
  });

  it('matches the golden order checksums frozen against worldgen/icosphere.py', () => {
    for (const [levelStr, expected] of Object.entries(GOLDEN_CHECKSUMS)) {
      const level = Number(levelStr);
      const sphere = buildIcosphere(level);
      expect(icosphereChecksum(sphere.dirs)).toBe(expected);
    }
  });
});
