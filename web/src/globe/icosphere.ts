// Deterministic icosphere mesh generation. This is a line-for-line port of
// worldgen/icosphere.py — the two MUST produce bit-identical vertex order and
// positions, because a vertex's index here is the same index the elevation
// baker (worldgen/build_terrain.py) writes to. See CLAUDE.md's "Data contract"
// section and that Python file's module docstring for the full rationale
// (why not recursive-midpoint subdivision, why no transcendental functions).
//
// Deliberately has NO import of three or anything else — it must be runnable
// under a bare Node/vitest environment with no DOM or WebGL, since its test
// is the cross-language parity check against worldgen/icosphere.py's own
// golden checksums (see icosphere.test.ts).

const T = (1.0 + Math.sqrt(5.0)) / 2.0;

// Copied verbatim from three/src/geometries/IcosahedronGeometry.js — see
// icosphere.py's matching comment. Order matters: edge ids are assigned by a
// first-seen scan over BASE_FACES in this exact order.
export const BASE_VERTICES: readonly (readonly [number, number, number])[] = [
  [-1, T, 0],
  [1, T, 0],
  [-1, -T, 0],
  [1, -T, 0],
  [0, -1, T],
  [0, 1, T],
  [0, -1, -T],
  [0, 1, -T],
  [T, 0, -1],
  [T, 0, 1],
  [-T, 0, -1],
  [-T, 0, 1],
];

export const BASE_FACES: readonly (readonly [number, number, number])[] = [
  [0, 11, 5],
  [0, 5, 1],
  [0, 1, 7],
  [0, 7, 10],
  [0, 10, 11],
  [1, 5, 9],
  [5, 11, 4],
  [11, 10, 2],
  [10, 7, 6],
  [7, 1, 8],
  [3, 9, 4],
  [3, 4, 2],
  [3, 2, 6],
  [3, 6, 8],
  [3, 8, 9],
  [4, 9, 5],
  [2, 4, 11],
  [6, 2, 10],
  [8, 6, 7],
  [9, 8, 1],
];

function normalize(v: readonly [number, number, number]): [number, number, number] {
  const [x, y, z] = v;
  const length = Math.sqrt(x * x + y * y + z * z);
  return [x / length, y / length, z / length];
}

function lerp3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export interface Icosphere {
  level: number;
  /** Flat [x0,y0,z0, x1,y1,z1, ...] — unit-length directions, vertex-index order. */
  dirs: Float64Array;
  /** Flat [ia0,ib0,ic0, ia1,...] — vertex-index triples, one per triangle. */
  faces: Uint32Array;
  vertexCount: number;
  faceCount: number;
}

/** First-seen scan over BASE_FACES's edges, canonicalized (low, high).
 * Assigns exactly 30 ids — one per icosahedron edge. Deterministic: depends
 * only on BASE_FACES, so it reproduces identically to icosphere.py's copy. */
function edgeIds(): Map<string, number> {
  const ids = new Map<string, number>();
  for (const [a, b, c] of BASE_FACES) {
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const lo = Math.min(u, v);
      const hi = Math.max(u, v);
      const key = `${lo},${hi}`;
      if (!ids.has(key)) ids.set(key, ids.size);
    }
  }
  if (ids.size !== 30) throw new Error(`expected 30 icosahedron edges, got ${ids.size}`);
  return ids;
}

/** Build a level-`level` icosphere. vertexCount = 10*4^level + 2,
 * faceCount = 20*4^level. See the module comment for why this exact
 * construction (not three.js's IcosahedronGeometry) is used. */
export function buildIcosphere(level: number): Icosphere {
  if (level < 0) throw new Error('level must be >= 0');

  const n = 1 << level; // subdivisions per base-face edge
  const edgeIdOf = edgeIds();

  const vertexCount = 10 * 4 ** level + 2;
  const edgeBase = 12;
  const edgeBlock = n - 1; // points per edge, excluding its two corners
  const interiorBlock = ((n - 1) * (n - 2)) / 2; // interior points per base face
  const interiorBaseOfFace: number[] = [];
  for (let f = 0; f < 20; f++) {
    interiorBaseOfFace.push(edgeBase + 30 * edgeBlock + f * interiorBlock);
  }

  const dirs = new Float64Array(vertexCount * 3);
  const faces: number[] = [];

  function setPos(vid: number, pos: readonly [number, number, number]): void {
    dirs[vid * 3] = pos[0];
    dirs[vid * 3 + 1] = pos[1];
    dirs[vid * 3 + 2] = pos[2];
  }

  // Corners: identity mapping onto the base icosahedron's own vertex ids.
  for (let i = 0; i < BASE_VERTICES.length; i++) {
    setPos(i, normalize(BASE_VERTICES[i]));
  }

  for (let faceIndex = 0; faceIndex < BASE_FACES.length; faceIndex++) {
    const [ia, ib, ic] = BASE_FACES[faceIndex];
    const a = BASE_VERTICES[ia];
    const b = BASE_VERTICES[ib];
    const c = BASE_VERTICES[ic];

    // Local (i, j) -> global vertex id, for i, j >= 0, i + j <= n.
    // i = barycentric weight on A, j = weight on B, k = n - i - j = weight on C.
    const grid = new Map<string, number>();
    const key = (i: number, j: number) => `${i},${j}`;
    grid.set(key(n, 0), ia);
    grid.set(key(0, n), ib);
    grid.set(key(0, 0), ic);

    // Edge A-B (k=0), local param j (weight on B) in 1..n-1, A->B.
    {
      const [low, high] = ia < ib ? [ia, ib] : [ib, ia];
      const eid = edgeIdOf.get(`${low},${high}`)!;
      for (let j = 1; j < n; j++) {
        const t = ia < ib ? j : n - j;
        const vid = edgeBase + eid * edgeBlock + (t - 1);
        grid.set(key(n - j, j), vid);
        setPos(vid, normalize(lerp3(BASE_VERTICES[low], BASE_VERTICES[high], t / n)));
      }
    }

    // Edge B-C (i=0), local param k (weight on C) in 1..n-1, B->C.
    {
      const [low, high] = ib < ic ? [ib, ic] : [ic, ib];
      const eid = edgeIdOf.get(`${low},${high}`)!;
      for (let k = 1; k < n; k++) {
        const t = ib < ic ? k : n - k;
        const vid = edgeBase + eid * edgeBlock + (t - 1);
        grid.set(key(0, n - k), vid);
        setPos(vid, normalize(lerp3(BASE_VERTICES[low], BASE_VERTICES[high], t / n)));
      }
    }

    // Edge C-A (j=0), local param i (weight on A) in 1..n-1, C->A.
    {
      const [low, high] = ic < ia ? [ic, ia] : [ia, ic];
      const eid = edgeIdOf.get(`${low},${high}`)!;
      for (let i = 1; i < n; i++) {
        const t = ic < ia ? i : n - i;
        const vid = edgeBase + eid * edgeBlock + (t - 1);
        grid.set(key(i, 0), vid);
        setPos(vid, normalize(lerp3(BASE_VERTICES[low], BASE_VERTICES[high], t / n)));
      }
    }

    // Interior points (i, j >= 1, i + j <= n - 1), assigned sequentially in
    // (outer i, inner j) order — must match icosphere.py's loop order exactly.
    let counter = 0;
    const interiorBase = interiorBaseOfFace[faceIndex];
    for (let i = 1; i < n - 1; i++) {
      for (let j = 1; j < n - i; j++) {
        const vid = interiorBase + counter;
        counter++;
        const k = n - i - j;
        const pos: [number, number, number] = [
          (i * a[0] + j * b[0] + k * c[0]) / n,
          (i * a[1] + j * b[1] + k * c[1]) / n,
          (i * a[2] + j * b[2] + k * c[2]) / n,
        ];
        grid.set(key(i, j), vid);
        setPos(vid, normalize(pos));
      }
    }
    if (counter !== interiorBlock) {
      throw new Error(`interior point count mismatch: ${counter} !== ${interiorBlock}`);
    }

    // Emit this face's n^2 triangles from the local grid.
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n - i; j++) {
        faces.push(grid.get(key(i + 1, j))!, grid.get(key(i, j + 1))!, grid.get(key(i, j))!);
        if (i + j < n - 1) {
          faces.push(
            grid.get(key(i + 1, j))!,
            grid.get(key(i + 1, j + 1))!,
            grid.get(key(i, j + 1))!,
          );
        }
      }
    }
  }

  if (dirs.length !== vertexCount * 3) throw new Error('dirs length mismatch');
  if (faces.length !== 20 * 4 ** level * 3) throw new Error('faces length mismatch');

  return {
    level,
    dirs,
    faces: Uint32Array.from(faces),
    vertexCount,
    faceCount: faces.length / 3,
  };
}

/** FNV-1a over each vertex direction quantized to 1e-6 and packed as three
 * little-endian uint32s. Must match worldgen/icosphere.py's icosphere_checksum
 * exactly — this is the cross-language parity check baked into
 * globe-terrain.bin's header and re-verified at load in terrain.ts. */
export function icosphereChecksum(dirs: Float64Array): number {
  let h = 0x811c9dc5; // FNV-1a 32-bit offset basis
  const prime = 0x01000193;
  for (let i = 0; i < dirs.length; i++) {
    const q = Math.round(dirs[i] * 1_000_000) >>> 0; // wrap negatives into uint32
    for (const shift of [0, 8, 16, 24]) {
      const byte = (q >>> shift) & 0xff;
      h ^= byte;
      h = Math.imul(h, prime) >>> 0;
    }
  }
  return h;
}
