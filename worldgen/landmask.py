"""Land/ocean classification for icosphere vertices, against the un-simplified
Natural Earth 110m land polygons (worldgen/sources.py's NE_LAND_FILE).

Deliberately NOT web/public/world.geojson (which no longer exists after this
change) — and, before that file was retired, would have been the wrong source
regardless: it's simplified to 753 total coordinate points for the whole
planet (a 1.5-degree Douglas-Peucker tolerance), while the raw 110m source has
5,143. At ~1.08-degree icosphere facets, only the unsimplified source has
enough resolution to mask against.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from numpy.typing import NDArray
from shapely import STRtree, points as make_points
from shapely.geometry import shape


def load_land_polygons(path: Path) -> list:
    data = json.loads(path.read_text())
    return [shape(f["geometry"]) for f in data["features"]]


def land_mask(land_polygons: list, lats: NDArray, lngs: NDArray) -> NDArray[np.bool_]:
    """True where (lat, lng) falls on land. Vectorized via STRtree — `intersects`
    (rather than `contains`) so points exactly on a boundary count as land, and
    so the Natural Earth land dataset's one interior ring (the Caspian Sea —
    verified: 127 Polygon features, 128 rings, exactly 1 hole) is honoured for
    free: a point inside the hole does not intersect the polygon."""
    tree = STRtree(land_polygons)
    pts = make_points(lngs, lats)  # shapely points are (x, y) = (lng, lat)
    left, _right = tree.query(pts, predicate="intersects")
    mask = np.zeros(len(lats), dtype=bool)
    mask[left] = True
    return mask
