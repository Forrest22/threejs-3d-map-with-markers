# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`maptonav` scrapes a player roster table (Name, Number, Position, Hometown, College) from a
URL and renders the players on an exaggerated low-poly **3D globe** (three.js), with a big
red marker at each player's **hometown**. Clicking a marker opens a panel with that player's
stats and photo (when available).

## Architecture: two pipelines, one static site

The design is split by lifecycle. Understand this before changing things:

- **`worldgen/` (Python) — built once.** Turns Natural Earth land/country GeoJSON into a
  simplified, low-poly `web/public/world.geojson`. Expensive, static, rarely re-run.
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
  `ExtrudedPolygonGlobe`). Alternative styles (elevation terrain, stylized continents) can
  be added without touching markers or the scene.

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

# one-time: build the low-poly world asset (also bakes web/public/elevation.json —
# a lookup grid sourced from data/geonames/cities1000.txt's dem column, no new
# download or dependency — see worldgen/build_elevation.py)
python3 -m worldgen.build_world         # → web/public/world.geojson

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
