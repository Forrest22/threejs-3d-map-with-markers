import { describe, expect, it } from 'vitest';
import { buildIcosphere, icosphereChecksum } from './icosphere';
import { decodeTerrain } from './terrain';

const HEADER_SIZE = 24;

function encode(opts: {
  magic?: number;
  formatVersion?: number;
  level: number;
  vertexCount: number;
  checksum: number;
  elevations?: Int16Array;
  land?: Uint8Array;
  truncateBy?: number;
}): ArrayBuffer {
  const n = opts.vertexCount;
  const buf = new ArrayBuffer(HEADER_SIZE + 3 * n - (opts.truncateBy ?? 0));
  const dv = new DataView(buf);
  dv.setUint32(0, opts.magic ?? 0x49434f54, false);
  dv.setUint16(4, opts.formatVersion ?? 1, true);
  dv.setUint16(6, opts.level, true);
  dv.setUint32(8, n, true);
  dv.setUint32(12, opts.checksum, true);
  dv.setInt16(16, 0, true);
  dv.setInt16(18, 0, true);
  dv.setUint32(20, 0, true);
  const elev = opts.elevations ?? new Int16Array(n);
  const land = opts.land ?? new Uint8Array(n);
  for (let i = 0; i < n && HEADER_SIZE + i * 2 + 1 < buf.byteLength; i++) {
    dv.setInt16(HEADER_SIZE + i * 2, elev[i] ?? 0, true);
  }
  for (let i = 0; i < n && HEADER_SIZE + 2 * n + i < buf.byteLength; i++) {
    dv.setUint8(HEADER_SIZE + 2 * n + i, land[i] ?? 0);
  }
  return buf;
}

describe('decodeTerrain', () => {
  it('decodes a valid file built against a real icosphere checksum', () => {
    const level = 2;
    const sphere = buildIcosphere(level);
    const checksum = icosphereChecksum(sphere.dirs);
    const elevations = new Int16Array(sphere.vertexCount).fill(100);
    const land = new Uint8Array(sphere.vertexCount).fill(1);

    const buf = encode({ level, vertexCount: sphere.vertexCount, checksum, elevations, land });
    const terrain = decodeTerrain(buf);

    expect(terrain.level).toBe(level);
    expect(terrain.vertexCount).toBe(sphere.vertexCount);
    expect(Array.from(terrain.elevations)).toEqual(Array.from(elevations));
    expect(Array.from(terrain.land)).toEqual(Array.from(land));
    expect(terrain.dirs.length).toBe(sphere.vertexCount * 3);
  });

  it('throws on bad magic', () => {
    const buf = encode({ magic: 0xdeadbeef, level: 0, vertexCount: 12, checksum: 0 });
    expect(() => decodeTerrain(buf)).toThrow(/magic/);
  });

  it('throws on unsupported format version', () => {
    const sphere = buildIcosphere(0);
    const checksum = icosphereChecksum(sphere.dirs);
    const buf = encode({ formatVersion: 2, level: 0, vertexCount: 12, checksum });
    expect(() => decodeTerrain(buf)).toThrow(/format_version/);
  });

  it('throws on a truncated file', () => {
    const sphere = buildIcosphere(0);
    const checksum = icosphereChecksum(sphere.dirs);
    const buf = encode({ level: 0, vertexCount: 12, checksum, truncateBy: 5 });
    expect(() => decodeTerrain(buf)).toThrow(/truncated/);
  });

  it('throws on a checksum mismatch (simulated cross-language divergence)', () => {
    const buf = encode({ level: 0, vertexCount: 12, checksum: 0x12345678 });
    expect(() => decodeTerrain(buf)).toThrow(/checksum mismatch/);
  });
});
