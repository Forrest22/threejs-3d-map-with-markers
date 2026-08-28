"""Build the icosphere terrain asset (web/public/globe-terrain.bin).

Replaces the old build_world.py + build_elevation.py pair. Where those baked a
simplified land-polygon outline and a sparse city-elevation lookup grid, this
bakes real per-vertex elevation (ETOPO5, land and bathymetry) and a land/ocean
flag onto a shared icosphere mesh — see worldgen/icosphere.py's module
docstring for why the mesh construction must match web/src/globe/icosphere.ts
bit-for-bit, and CLAUDE.md's "Data contract" section for the file format.

Run as part of the world build:
    python3 -m worldgen
"""

from __future__ import annotations

import math
import struct
import sys
from pathlib import Path

import numpy as np

from . import etopo5, landmask, sources
from .icosphere import build_icosphere, icosphere_checksum

OUT_FILE = Path(__file__).parent.parent / "web" / "public" / "globe-terrain.bin"

ICOSPHERE_LEVEL = 6  # 40,962 vertices, 81,920 triangles, ~120km mean edge

# Facet edge length in degrees, used to size the ETOPO5 sampling window — half
# the edge length, so neighbouring vertices' windows overlap rather than
# leaving gaps. Matches the mean edge length measured at ICOSPHERE_LEVEL.
FACET_EDGE_KM = 235
EARTH_RADIUS_KM = 6371.0
FACET_EDGE_DEG = FACET_EDGE_KM / EARTH_RADIUS_KM * (180 / math.pi)
SAMPLE_RADIUS_DEG = FACET_EDGE_DEG / 2

# Blend the neighbourhood mean toward its max on land, to claw back peaks that
# area-averaging would otherwise flatten (Everest's own ETOPO5 cell reads
# ~6096m, but a plain average over a 120km disc drops to ~4500m). Ocean floor
# doesn't get this treatment — bathymetric peaks aren't the point here.
PEAK_BIAS = 0.35

# Mask/elevation reconciliation: land vertices are floored above sea level,
# ocean vertices are ceilinged below it. Together with the terrain color ramp's
# "highest vertex wins" face-coloring rule, this makes coastal snapping happen
# for free — see the module docstring below and colorRamp's face rule in
# IcosphereGlobe.ts.
LAND_MIN_M = 10
OCEAN_MAX_M = -10

FORMAT_VERSION = 1
HEADER_FORMAT = "<4sHHIIhhI"  # magic, format_version, level, vertex_count, checksum, elev_min, elev_max, reserved
HEADER_SIZE = struct.calcsize(HEADER_FORMAT)
assert HEADER_SIZE == 24, HEADER_SIZE


def encode_terrain(
    level: int,
    vertex_count: int,
    checksum: int,
    elev_i16: "np.ndarray",
    flags: "np.ndarray",
) -> bytes:
    """Pack the header + elevation + flags arrays into globe-terrain.bin's exact
    byte layout (see CLAUDE.md's Data contract section). Pulled out of build()
    so it's directly testable against a tiny synthetic mesh — see
    tests/test_terrain_format.py — without running the full ETOPO5 pipeline."""
    elev_min = int(elev_i16.min())
    elev_max = int(elev_i16.max())
    header = struct.pack(
        HEADER_FORMAT, b"ICOT", FORMAT_VERSION, level, vertex_count, checksum, elev_min, elev_max, 0
    )
    elev_bytes = elev_i16.astype("<i2").tobytes()  # explicit little-endian regardless of host
    flags_bytes = flags.astype(np.uint8).tobytes()
    return header + elev_bytes + flags_bytes


def _lat_lng_of(dirs: list[float], vid: int) -> tuple[float, float]:
    x, y, z = dirs[3 * vid], dirs[3 * vid + 1], dirs[3 * vid + 2]
    lat = math.degrees(math.asin(max(-1.0, min(1.0, y))))
    lng = math.degrees(math.atan2(z, -x)) - 180.0
    # Wrap into [-180, 180) — atan2 already returns (-180, 180], the -180 shift
    # above can push it to exactly -360..0, so normalize back.
    lng = ((lng + 180.0) % 360.0) - 180.0
    return lat, lng


def build() -> None:
    print("Building globe-terrain.bin ...")

    sources.download_if_missing(sources.NE_LAND_URL, sources.NE_LAND_FILE)
    sources.download_if_missing(
        sources.ETOPO5_URL, sources.ETOPO5_FILE, expected_bytes=sources.ETOPO5_EXPECTED_BYTES
    )

    sphere = build_icosphere(ICOSPHERE_LEVEL)
    n = sphere.vertex_count
    print(f"  icosphere level {ICOSPHERE_LEVEL}: {n} vertices, {sphere.face_count} triangles")

    checksum = icosphere_checksum(sphere.dirs)

    lats = np.empty(n)
    lngs = np.empty(n)
    for v in range(n):
        lat, lng = _lat_lng_of(sphere.dirs, v)
        lats[v] = lat
        lngs[v] = lng

    print("  classifying land/ocean ...")
    land_polygons = landmask.load_land_polygons(sources.NE_LAND_FILE)
    is_land = landmask.land_mask(land_polygons, lats, lngs)
    print(f"  {int(is_land.sum())} land vertices, {n - int(is_land.sum())} ocean vertices")

    print("  loading ETOPO5 ...")
    grid = etopo5.load_grid(sources.ETOPO5_FILE)

    print(f"  sampling elevation at {n} vertices (radius {SAMPLE_RADIUS_DEG:.3f} deg) ...")
    elev = np.empty(n)
    for v in range(n):
        mean, peak = etopo5.sample_window(grid, lats[v], lngs[v], SAMPLE_RADIUS_DEG)
        # Peak-bias only on land — see PEAK_BIAS's comment; ocean floor relief
        # isn't the point here, so bathymetry stays a plain area average.
        elev[v] = mean + PEAK_BIAS * (peak - mean) if is_land[v] else mean

    elev = np.where(is_land, np.maximum(elev, LAND_MIN_M), np.minimum(elev, OCEAN_MAX_M))
    elev_i16 = np.clip(np.round(elev), -32768, 32767).astype(np.int16)

    flags = is_land.astype(np.uint8)

    print(f"  elevation range: {int(elev_i16.min())}m .. {int(elev_i16.max())}m")

    blob = encode_terrain(ICOSPHERE_LEVEL, n, checksum, elev_i16, flags)

    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_bytes(blob)

    expected_size = HEADER_SIZE + 3 * n
    actual_size = OUT_FILE.stat().st_size
    assert actual_size == expected_size, (actual_size, expected_size)
    print(f"  written to {OUT_FILE} ({actual_size} bytes)")


if __name__ == "__main__":
    try:
        build()
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
