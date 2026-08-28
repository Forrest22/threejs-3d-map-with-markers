# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`threejs-3d-map-with-markers` scrapes a player roster table (Name, Number, Position, Hometown,
College) from a URL and renders the players on an exaggerated low-poly **3D globe** (three.js),
with a low-poly gold spike marker at each player's **hometown**. Clicking a marker opens a panel
with that player's stats and photo (when available).

## Architecture: two pipelines, one static site

The design is split by lifecycle. Understand this before changing things:

- **`worldgen/` (Python) — built once.** Bakes a shared low-poly **icosphere** mesh (identical
  vertex order to `web/src/globe/icosphere.ts` — see below) with real per-vertex elevation and
  bathymetry (ETOPO5) and a land/ocean flag (Natural Earth 110m polygons) into
  `web/public/globe-terrain.bin`. Expensive, static, rarely re-run.
- **`pipeline/` (Python) — re-runnable.** scrape → geocode → aggregate → writes
  `web/public/players.json`. Run every time the roster changes. Must stay cheap and offline.
- **`web/` (TypeScript + three.js, Vite) — pure static site.** Loads the two data files and
  renders. No server, no runtime API. Deploys to **GitHub Pages** as static assets.

The seam between Python and TS is the two files in `web/public/`. The renderer must never
assume *how* they were produced — this is what lets the world style be swapped and the
roster be refreshed independently.

### Key invariants

- **Geocoding is offline-first** (local GeoNames `cities1000.txt`) with a **rate-limited
  Nominatim (OSM) fallback** for any hometown the offline index can't resolve (≥1 s between
  requests, per OSM policy). All results are cached in `data/cache/geocode.json` — re-runs
  make zero network calls for known locations. Hometowns come in two formats —
  `"City, US State"` and `"City, Country"` — the resolver disambiguates the second token.
  Exhausted misses (tried both sources) stay in `players.json.unresolved` and are cached
  with `"src": "nominatim"` so they aren't re-queried on every run.
- **Multiple players can share a hometown.** Data is aggregated into one `location` with a
  `count` and a `players[]` list; the renderer reflects this in one marker.
- **The globe builder is pluggable** (`web/src/globe/GlobeBuilder` interface, default
  `IcosphereGlobe`). Alternative styles can be added without touching markers or the scene.
- **The icosphere mesh generator must match bit-for-bit between `worldgen/icosphere.py` and
  `web/src/globe/icosphere.ts`.** A vertex's index in the baked file is only meaningful if both
  sides construct the exact same mesh in the exact same order — enforced by an `order_checksum`
  in `globe-terrain.bin`'s header, recomputed and checked at load time (`web/src/globe/terrain.ts`),
  and pinned by matching golden-checksum tests on both sides
  (`tests/test_icosphere.py` / `web/src/globe/icosphere.test.ts`). See `worldgen/icosphere.py`'s
  module docstring for why the construction avoids the reference implementation's recursive-
  midpoint approach (float-keyed caches don't port bit-for-bit across languages) and avoids all
  transcendental functions (`sin`/`cos`/`acos`/`atan2`/`slerp` are not guaranteed correctly-rounded
  across runtimes).

## Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

Always use `python3` (not `python`) and activate the venv before running pipeline commands.

## Commands

```bash
# activate venv first
source .venv/bin/activate

# one-time: build the icosphere terrain asset. Downloads and caches Natural Earth
# 110m land polygons (land mask) and ETOPO5 (elevation + bathymetry) into
# worldgen/sources/ (gitignored) on first run — see worldgen/sources.py.
python3 -m worldgen                     # → web/public/globe-terrain.bin

# re-runnable: refresh roster data (the common loop)
python3 -m pipeline --url <ROSTER_URL>  # → web/public/players.json

# frontend — the user runs all npm commands; hand them off rather than invoking npm yourself
cd web && npm install
npm run dev                             # vite dev server
npm run build                           # static bundle → web/dist (what GitHub Pages serves)
```

## Data contract (`web/public/players.json`)

```json
{
  "source_url": "…", "sources": {"men": "…", "women": "…"}, "generated_at": "<iso8601>",
  "locations": [
    { "hometown": "Tampa, FL", "lat": 27.95, "lng": -82.46, "count": 2,
      "players": [ {"name":"…","number":"12","position":"QB","college":"…",
                    "photo_url": null, "team": "men", "photo": "photos/men/nash-barlow.jpg"} ] }
  ],
  "unresolved": [ {"name":"…","hometown":"…","team": "men"} ]
}
```

`team` and `photo` are nullable — the general `--url` pipeline (below) doesn't populate them.
`photo` is a repo-relative path under `web/public/photos/`, resolved through `import.meta.env.BASE_URL`
on the frontend; `photo_url` is a remote URL scraped from the source page's name-cell `<img>`, when
present. `sources` only appears when a run has more than one source page (see below); otherwise
`source_url` alone is authoritative.

## Data contract (`web/public/globe-terrain.bin`)

Binary, little-endian throughout. Written by `worldgen/build_terrain.py`, read by
`web/src/globe/terrain.ts`.

| offset | size | type | field |
|---|---|---|---|
| 0 | 4 | char[4] | magic `"ICOT"` |
| 4 | 2 | uint16 | `format_version` (currently 1) |
| 6 | 2 | uint16 | `level` — icosphere subdivision level (6 today: 40,962 vertices) |
| 8 | 4 | uint32 | `vertex_count` |
| 12 | 4 | uint32 | `order_checksum` — see the invariant above |
| 16 | 2+2 | int16×2 | `elev_min_m`, `elev_max_m` (informational) |
| 20 | 4 | uint32 | reserved |
| 24 | 2×N | int16[] | elevation in metres, one per vertex, icosphere vertex-index order |
| 24+2N | N | uint8[] | land flag (1 = land, 0 = ocean), same order |

Elevation is real terrain relief (ETOPO5, land and bathymetry — area-averaged per vertex, peak-
biased on land to recover some of what averaging flattens), not the old city-DEM lookup. The land
flag and elevation are reconciled at bake time — every land vertex is floored to at least +10m and
every ocean vertex ceilinged to at most −10m — so the renderer's "face gets the color of its
highest vertex" rule (`web/src/globe/colorRamp.ts`) produces crisp coastlines for free, with no
separate coastal branch.

## Scrape source notes

Target roster tables are TablePress/DataTables: `table.tablepress` → `tbody tr.row-*` →
`td.column-1` Name, `td.column-2` Number, `td.column-3` Position, `td.column-4` Hometown,
`td.column-5` College. The column→field mapping is config so other sources can be added.

### Vermont Green FC extraction

`pipeline/extract_vermont_green.py` is a purpose-built variant of the pipeline above, not part of
the general `--url` flow. Two things are specific to this source:

- **Photos live outside the roster table**, in a separate card grid keyed by jersey number
  (`h3.t-entry-title` reads `"28. Zach Barrett"`). The join is on jersey number — names alone are
  unreliable (e.g. table `"Nicholas Christoffersen"` vs. card `"Nick Christoffersen"`) — guarded by
  a normalized surname check so a stale/reused number can't silently attach the wrong photo.
- **Input is a locally-saved page**, not a live fetch. `vermontgreenfc.com` returns 403 to
  automated requests, so each roster page must be saved via Chrome's "Save As → Webpage, Complete"
  into `data/vermont-green/` (gitignored — see `.gitignore`) before running the script. The saved
  `_files/` bundles are extraction input only; nothing under `data/vermont-green/` is committed.
