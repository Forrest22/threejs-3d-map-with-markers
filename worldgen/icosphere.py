"""Deterministic icosphere mesh generation.

Produces the exact same vertex order and positions as `web/src/globe/icosphere.ts` —
this is the one invariant the whole terrain pipeline depends on: a vertex's index
here must be the same index the elevation baker (`build_terrain.py`) writes to, and
the same index the renderer reads back. See CLAUDE.md's "Data contract" section.

Why not the classic recursive-midpoint-with-a-cache construction (as used by
https://github.com/mdiller/lowpoly-earth, our visual reference)? That approach keys
its cache on stringified floats, which is fragile to port bit-for-bit across
languages. Instead every vertex position here is computed only from `+`, `*`, `/`,
and `sqrt` — all IEEE-754 correctly-rounded, in both CPython and V8, both using
binary64 — so Python and JavaScript produce bit-identical results. Deliberately
avoided: `sin`, `cos`, `acos`, `atan2`, `slerp` — libm transcendentals are not
guaranteed correctly-rounded and can differ in the last ulp between runtimes.

Algorithm: subdivide each of the icosahedron's 20 faces into a barycentric lattice
of n = 2**level rows, sharing vertices along edges (and at the 12 original
corners) between adjacent faces via a first-seen edge-id assignment, exactly like
a triangulated mesh's shared-edge topology anywhere else — just computed by hand
instead of relying on an indexed-geometry library, so the same code can be ported
to TypeScript with no dependencies at all.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

# The 12 base icosahedron vertices and 20 faces, copied verbatim from
# three.js's IcosahedronGeometry (three/src/geometries/IcosahedronGeometry.js)
# so the base mesh — and therefore everything subdivided from it — is identical
# to what the renderer's `three.IcosahedronGeometry`-adjacent hand-rolled code
# produces. Order matters: edge ids are assigned by a first-seen scan over
# BASE_FACES in this exact order, and must match `icosphere.ts`'s copy exactly.
_T = (1.0 + math.sqrt(5.0)) / 2.0

BASE_VERTICES: tuple[tuple[float, float, float], ...] = (
    (-1.0, _T, 0.0),
    (1.0, _T, 0.0),
    (-1.0, -_T, 0.0),
    (1.0, -_T, 0.0),
    (0.0, -1.0, _T),
    (0.0, 1.0, _T),
    (0.0, -1.0, -_T),
    (0.0, 1.0, -_T),
    (_T, 0.0, -1.0),
    (_T, 0.0, 1.0),
    (-_T, 0.0, -1.0),
    (-_T, 0.0, 1.0),
)

BASE_FACES: tuple[tuple[int, int, int], ...] = (
    (0, 11, 5),
    (0, 5, 1),
    (0, 1, 7),
    (0, 7, 10),
    (0, 10, 11),
    (1, 5, 9),
    (5, 11, 4),
    (11, 10, 2),
    (10, 7, 6),
    (7, 1, 8),
    (3, 9, 4),
    (3, 4, 2),
    (3, 2, 6),
    (3, 6, 8),
    (3, 8, 9),
    (4, 9, 5),
    (2, 4, 11),
    (6, 2, 10),
    (8, 6, 7),
    (9, 8, 1),
)


def _normalize(v: tuple[float, float, float]) -> tuple[float, float, float]:
    x, y, z = v
    length = math.sqrt(x * x + y * y + z * z)
    return (x / length, y / length, z / length)


def _lerp3(
    a: tuple[float, float, float], b: tuple[float, float, float], t: float
) -> tuple[float, float, float]:
    return (
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    )


@dataclass(frozen=True)
class Icosphere:
    level: int
    # Flat [x0, y0, z0, x1, y1, z1, ...] — unit-length directions, vertex-index order.
    dirs: list[float]
    # Flat [ia0, ib0, ic0, ia1, ...] — vertex-index triples, one per triangle.
    faces: list[int]

    @property
    def vertex_count(self) -> int:
        return len(self.dirs) // 3

    @property
    def face_count(self) -> int:
        return len(self.faces) // 3


def _edge_ids() -> dict[tuple[int, int], int]:
    """First-seen scan over BASE_FACES's edges, canonicalized (low, high).
    Assigns exactly 30 ids — one per icosahedron edge — in a deterministic
    order that only depends on BASE_FACES, so it reproduces identically
    wherever this scan is re-run (including in the TS port)."""
    ids: dict[tuple[int, int], int] = {}
    for a, b, c in BASE_FACES:
        for u, v in ((a, b), (b, c), (c, a)):
            key = (u, v) if u < v else (v, u)
            if key not in ids:
                ids[key] = len(ids)
    assert len(ids) == 30, f"expected 30 icosahedron edges, got {len(ids)}"
    return ids


def build_icosphere(level: int) -> Icosphere:
    """Build a level-`level` icosphere. Vertex count = 10*4**level + 2,
    face count = 20*4**level. See the module docstring for why this exact
    construction (not recursive midpoints, not three.js's PolyhedronGeometry)
    is used."""
    if level < 0:
        raise ValueError("level must be >= 0")

    n = 1 << level  # subdivisions per base-face edge
    edge_id_of = _edge_ids()

    vertex_count = 10 * (4**level) + 2
    edge_base = 12
    edge_block = n - 1  # points per edge, excluding its two corners
    interior_block = (n - 1) * (n - 2) // 2  # interior points per base face
    interior_base_of_face = [
        edge_base + 30 * edge_block + f * interior_block for f in range(20)
    ]

    dirs: list[float] = [0.0] * (vertex_count * 3)
    faces: list[int] = []

    def set_pos(vid: int, pos: tuple[float, float, float]) -> None:
        dirs[vid * 3] = pos[0]
        dirs[vid * 3 + 1] = pos[1]
        dirs[vid * 3 + 2] = pos[2]

    # Corners: identity mapping onto the base icosahedron's own vertex ids.
    for i, v in enumerate(BASE_VERTICES):
        set_pos(i, _normalize(v))

    for face_index, (ia, ib, ic) in enumerate(BASE_FACES):
        a = BASE_VERTICES[ia]
        b = BASE_VERTICES[ib]
        c = BASE_VERTICES[ic]

        # Local (i, j) -> global vertex id, for i, j >= 0, i + j <= n.
        # i = barycentric weight on A, j = weight on B, k = n - i - j = weight on C.
        grid: dict[tuple[int, int], int] = {}
        grid[(n, 0)] = ia
        grid[(0, n)] = ib
        grid[(0, 0)] = ic

        # Edge A-B (k=0), local param j (weight on B) in 1..n-1, A->B.
        low, high = (ia, ib) if ia < ib else (ib, ia)
        eid = edge_id_of[(low, high)]
        for j in range(1, n):
            t = j if ia < ib else n - j
            vid = edge_base + eid * edge_block + (t - 1)
            grid[(n - j, j)] = vid
            set_pos(vid, _normalize(_lerp3(BASE_VERTICES[low], BASE_VERTICES[high], t / n)))

        # Edge B-C (i=0), local param k (weight on C) in 1..n-1, B->C.
        low, high = (ib, ic) if ib < ic else (ic, ib)
        eid = edge_id_of[(low, high)]
        for k in range(1, n):
            t = k if ib < ic else n - k
            vid = edge_base + eid * edge_block + (t - 1)
            grid[(0, n - k)] = vid
            set_pos(vid, _normalize(_lerp3(BASE_VERTICES[low], BASE_VERTICES[high], t / n)))

        # Edge C-A (j=0), local param i (weight on A) in 1..n-1, C->A.
        low, high = (ic, ia) if ic < ia else (ia, ic)
        eid = edge_id_of[(low, high)]
        for i in range(1, n):
            t = i if ic < ia else n - i
            vid = edge_base + eid * edge_block + (t - 1)
            grid[(i, 0)] = vid
            set_pos(vid, _normalize(_lerp3(BASE_VERTICES[low], BASE_VERTICES[high], t / n)))

        # Interior points (i, j >= 1, i + j <= n - 1), assigned sequentially in
        # (outer i, inner j) order — this loop order is the ordering contract
        # the TS port must copy verbatim.
        counter = 0
        interior_base = interior_base_of_face[face_index]
        for i in range(1, n - 1):
            for j in range(1, n - i):
                vid = interior_base + counter
                counter += 1
                k = n - i - j
                pos = (
                    (i * a[0] + j * b[0] + k * c[0]) / n,
                    (i * a[1] + j * b[1] + k * c[1]) / n,
                    (i * a[2] + j * b[2] + k * c[2]) / n,
                )
                grid[(i, j)] = vid
                set_pos(vid, _normalize(pos))
        assert counter == interior_block

        # Emit this face's n**2 triangles from the local grid.
        for i in range(n):
            for j in range(n - i):
                faces.append(grid[(i + 1, j)])
                faces.append(grid[(i, j + 1)])
                faces.append(grid[(i, j)])
                if i + j < n - 1:
                    faces.append(grid[(i + 1, j)])
                    faces.append(grid[(i + 1, j + 1)])
                    faces.append(grid[(i, j + 1)])

    assert len(dirs) == vertex_count * 3
    assert len(faces) == 20 * (4**level) * 3

    return Icosphere(level=level, dirs=dirs, faces=faces)


def icosphere_checksum(dirs: list[float]) -> int:
    """FNV-1a over each vertex direction quantized to 1e-6 and packed as three
    little-endian uint32s. Deterministic (no transcendentals), and used as the
    cross-language parity check baked into `globe-terrain.bin`'s header — see
    `build_terrain.py` and `web/src/globe/terrain.ts`."""
    h = 0x811C9DC5  # FNV-1a 32-bit offset basis
    prime = 0x01000193
    mask = 0xFFFFFFFF
    for v in dirs:
        q = int(round(v * 1_000_000)) & mask  # wrap negative values into uint32
        for shift in (0, 8, 16, 24):  # 4 little-endian bytes
            byte = (q >> shift) & 0xFF
            h ^= byte
            h = (h * prime) & mask
    return h
