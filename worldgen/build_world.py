"""Build the low-poly world asset (web/public/world.geojson).

Downloads Natural Earth 110m land polygons (if not already cached in worldgen/sources/),
simplifies them with shapely for a low-poly look, and writes a clean FeatureCollection.

Run once:
    python3 -m worldgen.build_world
"""

import json
import sys
from pathlib import Path

import requests
from shapely.geometry import shape, mapping
from shapely.validation import make_valid

SOURCES_DIR = Path(__file__).parent / "sources"
OUT_FILE = Path(__file__).parent.parent / "web" / "public" / "world.geojson"

# Natural Earth 110m land — small (~100 KB), already coarse, good base for low-poly
NE_LAND_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/"
    "master/geojson/ne_110m_land.geojson"
)
NE_LAND_FILE = SOURCES_DIR / "ne_110m_land.geojson"

# How aggressively to simplify (degrees). Higher = fewer polygons, more angular.
# 110m is ~1.8 deg resolution; 1.5 keeps continent shapes while looking hand-drawn.
SIMPLIFY_TOLERANCE = 1.5
# Minimum area (sq degrees) — drops tiny islands that become noise at this scale
MIN_AREA = 0.5


def download_if_missing(url: str, dest: Path):
    if dest.exists():
        print(f"  using cached {dest.name}")
        return
    print(f"  downloading {dest.name} ...")
    dest.parent.mkdir(parents=True, exist_ok=True)
    resp = requests.get(url, timeout=60, headers={"User-Agent": "maptonav/1.0"})
    resp.raise_for_status()
    dest.write_bytes(resp.content)
    print(f"  saved {len(resp.content) // 1024} KB")


def build():
    print("Building world.geojson ...")
    download_if_missing(NE_LAND_URL, NE_LAND_FILE)

    source = json.loads(NE_LAND_FILE.read_text())
    features_in = source.get("features", [])
    print(f"  {len(features_in)} source features")

    features_out = []
    dropped = 0
    for feat in features_in:
        geom = shape(feat["geometry"])

        # Repair any invalid geometry before simplifying
        if not geom.is_valid:
            geom = make_valid(geom)

        simplified = geom.simplify(SIMPLIFY_TOLERANCE, preserve_topology=True)

        # Drop geometries that become empty or too small after simplification
        if simplified.is_empty or simplified.area < MIN_AREA:
            dropped += 1
            continue

        features_out.append({
            "type": "Feature",
            "properties": {},  # renderer needs no metadata — keeps file small
            "geometry": mapping(simplified),
        })

    print(f"  {len(features_out)} features kept, {dropped} dropped (too small)")

    out = {
        "type": "FeatureCollection",
        "features": features_out,
    }

    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(out, separators=(",", ":")))  # compact — no indent
    size_kb = OUT_FILE.stat().st_size // 1024
    print(f"  written to {OUT_FILE} ({size_kb} KB)")


if __name__ == "__main__":
    try:
        build()
        from .build_elevation import build as build_elevation
        build_elevation()
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
