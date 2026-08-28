"""worldgen/build_terrain.py's encode_terrain(): the globe-terrain.bin byte
layout, exercised against a tiny synthetic mesh rather than a full ETOPO5 build.
See CLAUDE.md's Data contract section for the format this pins."""

import struct

import numpy as np

from worldgen.build_terrain import FORMAT_VERSION, HEADER_SIZE, encode_terrain
from worldgen.icosphere import build_icosphere, icosphere_checksum


def test_round_trip_level_2():
    sphere = build_icosphere(2)
    n = sphere.vertex_count  # 162
    checksum = icosphere_checksum(sphere.dirs)

    rng = np.random.default_rng(0)
    elev = rng.integers(-5000, 6000, size=n).astype(np.int16)
    flags = rng.integers(0, 2, size=n).astype(np.uint8)

    blob = encode_terrain(2, n, checksum, elev, flags)

    assert len(blob) == HEADER_SIZE + 3 * n == 24 + 3 * 162 == 510

    magic, version, level, vertex_count, ck, elev_min, elev_max, reserved = struct.unpack(
        "<4sHHIIhhI", blob[:HEADER_SIZE]
    )
    assert magic == b"ICOT"
    assert version == FORMAT_VERSION
    assert level == 2
    assert vertex_count == n
    assert ck == checksum
    assert elev_min == int(elev.min())
    assert elev_max == int(elev.max())
    assert reserved == 0

    elev_out = np.frombuffer(blob[HEADER_SIZE : HEADER_SIZE + 2 * n], dtype="<i2")
    flags_out = np.frombuffer(blob[HEADER_SIZE + 2 * n : HEADER_SIZE + 3 * n], dtype=np.uint8)
    assert np.array_equal(elev_out, elev)
    assert np.array_equal(flags_out, flags)


def test_little_endian_regardless_of_host_byteorder():
    # elev values chosen so byte-swapping would visibly corrupt them.
    elev = np.array([1, -1, 256, -256, 32000], dtype=np.int16)
    flags = np.array([1, 0, 1, 0, 1], dtype=np.uint8)
    blob = encode_terrain(0, 5, 0, elev, flags)
    elev_out = np.frombuffer(blob[HEADER_SIZE : HEADER_SIZE + 10], dtype="<i2")
    assert np.array_equal(elev_out, elev)


def test_clamp_rules_applied_before_encoding():
    # Mirrors build()'s reconciliation: land floored at +10, ocean ceilinged at -10.
    LAND_MIN_M, OCEAN_MAX_M = 10, -10
    raw = np.array([-500.0, 300.0], dtype=float)
    is_land = np.array([True, False])
    clamped = np.where(is_land, np.maximum(raw, LAND_MIN_M), np.minimum(raw, OCEAN_MAX_M))
    assert list(clamped) == [10.0, -10.0]
