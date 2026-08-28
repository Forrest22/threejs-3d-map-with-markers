"""Shared source-download infrastructure for the terrain build.

Both raw datasets the terrain pipeline needs — Natural Earth land polygons (for
the coastline/land mask) and ETOPO5 (for elevation and bathymetry) — are cached
here in worldgen/sources/, which is gitignored. Downloaded once; re-runs of
`python3 -m worldgen` make zero network calls once both files exist.
"""

from pathlib import Path

import requests

USER_AGENT = "threejs-3d-map-with-markers/1.0"

SOURCES_DIR = Path(__file__).parent / "sources"

# Natural Earth 110m land — small (~100 KB), used as the land/ocean mask for
# terrain vertices (worldgen/landmask.py). NOT used for coastline geometry
# directly; the icosphere mesh is the only geometry the renderer draws.
NE_LAND_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/"
    "master/geojson/ne_110m_land.geojson"
)
NE_LAND_FILE = SOURCES_DIR / "ne_110m_land.geojson"

# ETOPO5: 5 arc-minute global relief (land + bathymetry), 2160 rows x 4320 cols,
# big-endian int16, no header. Row 0 = 90N, col 0 = 0E going east. See
# worldgen/etopo5.py for the index math.
ETOPO5_URL = "https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO5/TOPO/ETOPO5/ETOPO5.DAT"
ETOPO5_FILE = SOURCES_DIR / "ETOPO5.DAT"
ETOPO5_EXPECTED_BYTES = 2160 * 4320 * 2  # 18,662,400 — see module docstring


def download_if_missing(url: str, dest: Path, expected_bytes: int | None = None) -> None:
    """Download `url` to `dest` unless it's already cached. When `expected_bytes`
    is given, assert the cached (or freshly downloaded) file matches it exactly —
    NOAA has migrated hosts before (ngdc -> ncei), and a silent redirect to an
    HTML error page would otherwise bake a garbage globe with no obvious error."""
    if dest.exists():
        size = dest.stat().st_size
        if expected_bytes is not None and size != expected_bytes:
            raise ValueError(
                f"{dest.name} is cached but wrong size ({size} != {expected_bytes} bytes) "
                "— delete it and re-run to re-download"
            )
        print(f"  using cached {dest.name}")
        return

    print(f"  downloading {dest.name} ...")
    dest.parent.mkdir(parents=True, exist_ok=True)
    resp = requests.get(url, timeout=120, headers={"User-Agent": USER_AGENT})
    resp.raise_for_status()
    content = resp.content
    if expected_bytes is not None and len(content) != expected_bytes:
        raise ValueError(
            f"downloaded {dest.name} is {len(content)} bytes, expected {expected_bytes} "
            "— source may have moved or changed format"
        )
    dest.write_bytes(content)
    print(f"  saved {len(content) // 1024} KB")
