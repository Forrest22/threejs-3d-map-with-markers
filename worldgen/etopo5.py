"""ETOPO5 global relief grid: loading, index math, and windowed area-average
sampling used to bake per-vertex elevation for the icosphere terrain.

Format (verified against the live file — see worldgen/sources.py):
2160 rows x 4320 cols, big-endian int16, no header, 5 arc-minute (1/12 degree)
cells. Row 0 = 90N; row increases southward. Col 0 = 0E; col increases eastward,
wrapping at 360. Cell (r, c) covers latitude [90 - (r+1)/12, 90 - r/12] and
longitude [c/12, (c+1)/12) — i.e. cell-centered on a 1/12-degree grid.

A single 5' sample is far too noisy for a ~120km icosphere facet (about 170
ETOPO5 cells fall inside one facet), so `sample_window` area-averages a
neighbourhood around each vertex rather than doing nearest or bilinear lookup.
See build_terrain.py for how the mean and max are then blended.

Uses numpy (already a transitive dependency of shapely, declared explicitly in
pyproject.toml) — the windowed sampling pass is ~40,962 vertex lookups, each a
fancy-indexed slice, which is 1-3s with numpy vs 25-40s of pure-Python loops.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

ROWS = 2160
COLS = 4320
CELL_DEG = 1.0 / 12.0  # 5 arc-minutes


def load_grid(path: Path) -> NDArray[np.int16]:
    """Load ETOPO5.DAT as a (ROWS, COLS) int16 array, byte-swapped from the
    file's big-endian storage to the host's native order."""
    raw = np.fromfile(path, dtype=">i2")  # big-endian int16, as stored
    if raw.size != ROWS * COLS:
        raise ValueError(f"expected {ROWS * COLS} ETOPO5 cells, got {raw.size}")
    return raw.reshape(ROWS, COLS).astype(np.int16)  # astype: native byte order


def rc(lat: float, lng: float) -> tuple[int, int]:
    """(row, col) of the ETOPO5 cell containing (lat, lng)."""
    row = int((90.0 - lat) * 12.0)
    row = min(ROWS - 1, max(0, row))
    col = int((lng % 360.0) * 12.0) % COLS
    return row, col


def sample_window(
    grid: NDArray[np.int16], lat: float, lng: float, radius_deg: float
) -> tuple[float, float]:
    """Mean and max elevation over a `radius_deg`-radius neighbourhood of
    (lat, lng), in metres. The longitude half-width is widened by 1/cos(lat) so
    the sampled footprint stays roughly circular on the ground rather than
    shrinking toward the poles; a floor on cos(lat) keeps the window from
    blowing up to unreasonable width right at the poles, where no icosphere
    vertex actually lands (see icosphere.py's module docstring)."""
    row0, col0 = rc(lat, lng)

    half_rows = max(1, math.ceil(radius_deg * 12.0))
    lat_cos = max(math.cos(math.radians(lat)), 0.02)
    half_cols = min(COLS // 2, max(1, math.ceil(radius_deg * 12.0 / lat_cos)))

    row_lo = max(0, row0 - half_rows)
    row_hi = min(ROWS - 1, row0 + half_rows)

    cols = (col0 + np.arange(-half_cols, half_cols + 1)) % COLS
    window = grid[row_lo : row_hi + 1][:, cols]

    return float(window.mean()), float(window.max())
