"""worldgen/icosphere.py correctness, and the frozen order checksums that are
the cross-language parity mechanism against web/src/globe/icosphere.test.ts —
see that file's matching GOLDEN_CHECKSUMS and CLAUDE.md's data contract."""

import math

from worldgen.icosphere import build_icosphere, icosphere_checksum

# Frozen literals — re-derived from the actual implementation, not guessed.
# A change to worldgen/icosphere.py that alters vertex order MUST update both
# this dict and web/src/globe/icosphere.test.ts's copy in lockstep, or the
# terrain data silently lands on the wrong vertices.
GOLDEN_CHECKSUMS = {
    0: 0xAE286F55,
    1: 0x07A04BFE,
    2: 0xF1CC19D6,
    3: 0xF5CA3216,
    4: 0x726D721E,
    5: 0x004DAE1E,
    6: 0xD355246E,
}


def test_counts():
    for level in range(7):
        sph = build_icosphere(level)
        assert sph.vertex_count == 10 * 4**level + 2
        assert sph.face_count == 20 * 4**level


def test_euler_characteristic():
    for level in range(5):
        sph = build_icosphere(level)
        edges = 3 * sph.face_count // 2
        assert sph.vertex_count - edges + sph.face_count == 2


def test_unit_length():
    sph = build_icosphere(5)
    for i in range(sph.vertex_count):
        x, y, z = sph.dirs[3 * i : 3 * i + 3]
        length = math.sqrt(x * x + y * y + z * z)
        assert abs(length - 1.0) < 1e-12


def test_no_duplicate_vertices():
    sph = build_icosphere(4)
    positions = {
        tuple(round(c, 9) for c in sph.dirs[3 * i : 3 * i + 3])
        for i in range(sph.vertex_count)
    }
    assert len(positions) == sph.vertex_count


def test_outward_winding():
    sph = build_icosphere(4)
    for t in range(sph.face_count):
        ia, ib, ic = sph.faces[3 * t : 3 * t + 3]
        a = sph.dirs[3 * ia : 3 * ia + 3]
        b = sph.dirs[3 * ib : 3 * ib + 3]
        c = sph.dirs[3 * ic : 3 * ic + 3]
        e1 = [b[k] - a[k] for k in range(3)]
        e2 = [c[k] - a[k] for k in range(3)]
        normal = [
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
        ]
        centroid = [(a[k] + b[k] + c[k]) / 3 for k in range(3)]
        assert sum(normal[k] * centroid[k] for k in range(3)) > 0


def test_deterministic():
    a = build_icosphere(4)
    b = build_icosphere(4)
    assert a.dirs == b.dirs
    assert a.faces == b.faces


def test_golden_order_checksums():
    for level, expected in GOLDEN_CHECKSUMS.items():
        sph = build_icosphere(level)
        assert icosphere_checksum(sph.dirs) == expected, f"level {level} checksum drifted"
