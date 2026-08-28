// Decoder for web/public/globe-terrain.bin — see CLAUDE.md's Data contract
// section for the byte layout, and worldgen/build_terrain.py for the encoder.

import { buildIcosphere, icosphereChecksum } from './icosphere';

const MAGIC = 0x49434f54; // "ICOT", big-endian read via DataView.getUint32
const SUPPORTED_FORMAT_VERSION = 1;
const HEADER_SIZE = 24;

export interface TerrainData {
  level: number;
  vertexCount: number;
  /** Metres, icosphere vertex-index order. */
  elevations: Int16Array;
  /** 1 = land, 0 = ocean, icosphere vertex-index order. */
  land: Uint8Array;
  /** Precomputed unit-direction vectors for every vertex — from rebuilding
   * the same icosphere the elevations were baked against, verified below. */
  dirs: Float64Array;
  faces: Uint32Array;
}

// Int16Array reads the underlying buffer in the PLATFORM's native byte order,
// not necessarily little-endian — the file is always little-endian, so this
// decides whether the zero-copy fast path is safe or a DataView fallback is
// needed. Every real browser is little-endian, but the check costs nothing.
const PLATFORM_IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export function decodeTerrain(buf: ArrayBuffer): TerrainData {
  const dv = new DataView(buf);
  if (dv.getUint32(0, false) !== MAGIC) {
    throw new Error('globe-terrain.bin: bad magic — not a terrain file, or it is corrupt');
  }
  const formatVersion = dv.getUint16(4, true);
  if (formatVersion !== SUPPORTED_FORMAT_VERSION) {
    throw new Error(`globe-terrain.bin: unsupported format_version ${formatVersion}`);
  }
  const level = dv.getUint16(6, true);
  const vertexCount = dv.getUint32(8, true);
  const checksum = dv.getUint32(12, true);
  // Bytes 16-19 (elev_min_m, elev_max_m) are informational only — not read here.

  const expectedSize = HEADER_SIZE + 3 * vertexCount;
  if (buf.byteLength !== expectedSize) {
    throw new Error(
      `globe-terrain.bin: truncated — expected ${expectedSize} bytes, got ${buf.byteLength}`,
    );
  }

  let elevations: Int16Array;
  if (PLATFORM_IS_LITTLE_ENDIAN) {
    elevations = new Int16Array(buf, HEADER_SIZE, vertexCount); // zero-copy fast path
  } else {
    elevations = new Int16Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) {
      elevations[i] = dv.getInt16(HEADER_SIZE + i * 2, true);
    }
  }

  const land = new Uint8Array(buf, HEADER_SIZE + 2 * vertexCount, vertexCount);

  // Rebuild the icosphere from the same algorithm the baker used, then verify
  // its vertex order matches what the elevations were actually sampled
  // against. This is the cross-language parity check — see icosphere.ts's
  // module comment and CLAUDE.md's Data contract section. A mismatch here
  // means the two implementations have diverged and every elevation would
  // land on the wrong vertex, so it throws rather than rendering a scrambled
  // globe.
  const sphere = buildIcosphere(level);
  if (sphere.vertexCount !== vertexCount) {
    throw new Error(
      `globe-terrain.bin: vertex count mismatch (file says ${vertexCount}, ` +
        `rebuilt icosphere has ${sphere.vertexCount}) — level ${level} may be wrong`,
    );
  }
  const rebuiltChecksum = icosphereChecksum(sphere.dirs);
  if (rebuiltChecksum !== checksum) {
    throw new Error(
      `globe-terrain.bin: order checksum mismatch (file: 0x${checksum.toString(16)}, ` +
        `rebuilt: 0x${rebuiltChecksum.toString(16)}) — icosphere.py and icosphere.ts ` +
        'have diverged',
    );
  }

  return { level, vertexCount, elevations, land, dirs: sphere.dirs, faces: sphere.faces };
}
