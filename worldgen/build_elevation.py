"""Build the elevation lookup grid (web/public/elevation.json).

Sourced from data/geonames/cities1000.txt — already downloaded for
pipeline/geocode.py, so this needs no new download, no API key, and no new
dependency. GeoNames' `dem` column (SRTM-derived elevation, meters) is populated
for essentially every entry, even where its separately-curated `elevation`
column is empty.

Cities are populated places, not a uniform grid, so a land cell far from any
city inherits an approximation from whichever GeoNames point is nearest —
understating remote extremes (a peak reads closer to a nearby valley town's
elevation) rather than being wrong in a visually jarring way. Good enough for
a stylized, deliberately exaggerated low-poly relief; not survey-grade.

Run as part of the world build:
    python3 -m worldgen.build_world
"""

import json
import math
from pathlib import Path

from shapely.geometry import Point, shape

DATA_DIR = Path(__file__).parent.parent / "data"
CITIES_FILE = DATA_DIR / "geonames" / "cities1000.txt"
WORLD_FILE = Path(__file__).parent.parent / "web" / "public" / "world.geojson"
OUT_FILE = Path(__file__).parent.parent / "web" / "public" / "elevation.json"

# Must match ExtrudedPolygonGlobe.ts's FACET_EDGE_DEG exactly — both derive it the
# same way from the same two constants, so a triangle's centroid and this grid's
# cells always line up. Verify the two stay in sync if either constant changes.
FACET_EDGE_KM = 235
EARTH_RADIUS_KM = 6371
CELL_SIZE_DEG = FACET_EDGE_KM / EARTH_RADIUS_KM * (180 / math.pi)  # ≈ 2.1137°

MAX_SEARCH_RADIUS_CELLS = 8  # ~17° worst case — should only ever bind over ice sheets


def _cell_key(lat: float, lng: float) -> str:
    return f"{int(lat // CELL_SIZE_DEG)},{int(lng // CELL_SIZE_DEG)}"


def _nearest_dem(
    points_by_cell: dict[str, list[tuple[float, float, float]]],
    cell_lat: int,
    cell_lng: int,
    lat: float,
    lng: float,
) -> float | None:
    """Nearest dem value to (lat, lng), searching outward ring by ring from the
    cell it falls in. Not a perfect nearest-neighbor (a closer point could sit
    diagonally in the ring just past the first hit) — checks one extra ring past
    the first hit to catch that case, which is enough precision for a coarse,
    already-approximate lookup grid."""
    best = None
    best_dist = float("inf")
    first_hit_radius = None

    for radius in range(MAX_SEARCH_RADIUS_CELLS + 1):
        ring_has_point = False
        for dlat in range(-radius, radius + 1):
            for dlng in range(-radius, radius + 1):
                if max(abs(dlat), abs(dlng)) != radius:
                    continue  # only the new ring at this radius, inner cells already checked
                for plat, plng, pdem in points_by_cell.get(f"{cell_lat + dlat},{cell_lng + dlng}", []):
                    ring_has_point = True
                    dist = (plat - lat) ** 2 + (plng - lng) ** 2
                    if dist < best_dist:
                        best_dist = dist
                        best = pdem

        if ring_has_point and first_hit_radius is None:
            first_hit_radius = radius
        if first_hit_radius is not None and radius >= first_hit_radius + 1:
            break

    return best


def build():
    if not CITIES_FILE.exists():
        raise FileNotFoundError(
            f"GeoNames data not found at {CITIES_FILE}.\n"
            "See pipeline/geocode.py's module docstring for the download source."
        )
    if not WORLD_FILE.exists():
        raise FileNotFoundError(f"{WORLD_FILE} not found — run the land-polygon build first")

    print("Building elevation.json ...")

    # 1. Bucket every GeoNames point's (lat, lng, dem) by cell. Keep every point
    #    per cell, not just one, so the nearest-neighbor search below is exact
    #    within a cell rather than picking an arbitrary first-seen point.
    points_by_cell: dict[str, list[tuple[float, float, float]]] = {}
    with open(CITIES_FILE, encoding="utf-8") as f:
        for line in f:
            parts = line.split("\t")
            if len(parts) < 17:
                continue
            try:
                lat, lng, dem = float(parts[4]), float(parts[5]), float(parts[16])
            except ValueError:
                continue
            if dem <= -9999:
                # GeoNames' "no data" sentinel (361 points, mostly small islands/coastal
                # spots SRTM didn't cover) — not a real elevation. Left in, this would
                # still render correctly today only by accident (the runtime clamps
                # negative elevation to 0 anyway), but it could win a nearest-neighbor
                # search over a real nearby point and wrongly flatten that cell instead
                # of using the real point's value.
                continue
            points_by_cell.setdefault(_cell_key(lat, lng), []).append((lat, lng, dem))
    print(f"  {sum(len(v) for v in points_by_cell.values())} geonames points indexed")

    # 2. Which cells actually intersect land — skip ocean cells entirely, which
    #    is most of the globe. Land polygons are already heavily simplified
    #    (~93 features), so scanning each one's bounding box is cheap.
    world = json.loads(WORLD_FILE.read_text())
    land_shapes = [shape(f["geometry"]) for f in world["features"]]

    cells: dict[str, float] = {}
    checked = 0
    skipped_no_point = 0
    for land_shape in land_shapes:
        minx, miny, maxx, maxy = land_shape.bounds
        lat_start, lat_end = int(miny // CELL_SIZE_DEG), int(maxy // CELL_SIZE_DEG)
        lng_start, lng_end = int(minx // CELL_SIZE_DEG), int(maxx // CELL_SIZE_DEG)

        for cell_lat in range(lat_start, lat_end + 1):
            for cell_lng in range(lng_start, lng_end + 1):
                key = f"{cell_lat},{cell_lng}"
                if key in cells:
                    continue
                cell_center = Point(
                    (cell_lng + 0.5) * CELL_SIZE_DEG, (cell_lat + 0.5) * CELL_SIZE_DEG
                )
                if not land_shape.intersects(cell_center):
                    continue
                checked += 1

                # 3. Nearest GeoNames dem value to this cell's center.
                dem = _nearest_dem(points_by_cell, cell_lat, cell_lng, cell_center.y, cell_center.x)
                if dem is None:
                    skipped_no_point += 1
                    continue
                cells[key] = dem

    print(f"  {checked} land cells checked, {len(cells)} resolved, "
          f"{skipped_no_point} skipped (no nearby geonames point within "
          f"{MAX_SEARCH_RADIUS_CELLS} cells — falls back to flat baseline at render time)")

    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(
        json.dumps({"cellSizeDeg": CELL_SIZE_DEG, "cells": cells}, separators=(",", ":"))
    )
    print(f"  written to {OUT_FILE} ({OUT_FILE.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    build()
