# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`threejs-3d-map-with-markers` scrapes a player roster table (Name, Number, Position, Hometown,
College) from a URL and renders the players on an exaggerated low-poly **3D globe** (three.js),
with a corner-flag marker at each player's **hometown**. Clicking a marker opens a panel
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
- **Nearby hometowns are clustered into one marker** (`web/src/lib/cluster.ts`). A marker's base
  is ~100km wide (`MARKER_RADIUS` in `web/src/markers/HometownMarkers.ts`), but a real roster's
  hometowns are typically much closer together than that — clustering keeps markers from
  visually merging into an unclickable blob. Clustering is greedy and radius-based
  (`DEFAULT_CLUSTER_RADIUS_KM`), recomputed per team filter. A cluster's two "identities" are
  deliberately independent: its marker sits at the *seed* (busiest member, alphabetical
  tiebreak — always a real hometown, never a synthesized point, since a geometric centroid can
  land in open water for a coastal cluster), while its `title`/`slug` name whichever member has
  the highest known GeoNames population, falling back to the seed when no member's population
  is known. `RosterEntry.clusterIndex` is what both the marker layer and the panel use to link
  a player back to their marker; see `roster.ts`'s doc comments for the full indexing contract.
- **Markers are corner flags — a white pole (`THREE.Mesh`) topped with a small rectangular flag
  bearing the club crest (also a `THREE.Mesh`, parented to the pole)** (`web/src/markers/HometownMarkers.ts`),
  not the earlier gold cone spikes, faceted post-and-ball pin, camera-facing sprite flag, or the
  flat floating house-icon this replaced (twice — the corner flag is the one design tried more
  than once; see git history). A sprite was tried first for guaranteed legibility from every
  angle, but it read as a flat sticker that didn't turn with the globe and always hung to the
  same screen-side regardless of camera angle — physical attachment won instead: the flag is
  real geometry, a child of its pole (`pole.add(flag)`), so the two rotate and scale together as
  one rigid object. The pole gets a full orthonormal basis (local +Y = surface normal, +X =
  east, via `cross(WORLD_UP, n)` — not just the minimal rotation from `setFromUnitVectors`,
  which leaves +X an unpredictable tangent per marker), so every flag mounts facing the same
  compass direction. On top of that basis, every pole additionally leans by `POLE_TILT_RAD`
  (22°) toward true north — `pole.rotateX(-POLE_TILT_RAD)`, pivoting around its own planted base
  (local X = east), not straight up. This exists specifically so a marker centered by `flyTo`
  (which parks the camera exactly on that marker's own radial line) never sees its flag exactly
  edge-on: a perfectly radial pole's flag plane *contains* that viewing direction, and no fixed
  lean angle can be in that plane for every marker simultaneously, so the degenerate case is
  ruled out globally, not patched per-marker. The flag geometry is a `THREE.BoxGeometry`, not a
  paper-thin plane —
  `FLAG_DEPTH` (tied to the pole's own diameter) gives it a real edge instead of reading as a
  flat cutout. BoxGeometry's six faces are independent with their own UVs (unlike a single
  `DoubleSide` plane, which reuses one triangle for both faces and shows a *mirrored* crest from
  behind), and its default per-face UV orientation already reads correctly on both the front
  (+Z) and back (-Z) faces with the same texture applied to both — no manual mirroring needed.
  Only those two faces (of the box's six material groups) carry the crest; the four thin edge
  faces get a plain `--vg-cream` material instead of a texture that would just stretch
  meaninglessly across them, tracked as a separate `flagCrestMaterials[]` so `setSelected` can
  tint just the crest and leave the edge trim a constant color. Both pole and flag carry
  `userData.markerIndex`, which `getIndexOf`/`getCluster` and
  the raycaster key off — `getMeshes()` returns both per marker, since either can be clicked.
  The crest itself is `web/public/vgfc-badge.svg` (just the circular emblem, cropped from the
  club's full lockup — the wordmark half doesn't read at marker scale), composited at runtime
  onto an opaque `--vg-cream` square via a shared `THREE.CanvasTexture` (one crest image decoded
  once, reused by every flag's material, not redecoded per marker), set as both `map` and
  `emissiveMap` on every face — crest and edges alike — with a fairly bright gray `emissive`
  (`0x555555`) so no face is ever left unreadably dark regardless of which way it happens to
  face the sun (the sun sweeps as the camera orbits — see `SUN_OFFSET` in `main.ts`);
  `MeshLambertMaterial`'s lit term alone has no such floor. Selected state turns the pole blue
  (`0x2ea8ff`) and tints the flag's crest faces with a pale wash of the same blue — scaling only
  the pole (`SELECTED_SCALE`), since the flag inherits that transform as its child — not
  `--vg-green`: `colorRamp.ts`'s `TERRAIN_STOPS[200]` land color *is* `--vg-green`, and that band
  is exactly "populated lowlands, where markers live" — a green marker would camouflage into the
  ground it's usually standing on. Every `TERRAIN_STOPS` land color is some shade of
  green/white/gray; blue appears only in the (much darker, desaturated) ocean stops, and markers
  never sit on ocean, so blue is the one hue guaranteed not to collide with anything a marker
  could actually be standing on. White-by-default keeps saturation reserved for the one marker
  actually selected, matching `colorRamp.ts`'s "markers are the only saturated color in the
  scene" design intent even with ~40 always-visible markers on screen. All of `POLE_RADIUS`,
  `POLE_HEIGHT`, `FLAG_WIDTH`, `FLAG_HEIGHT`, and `MARKER_EMBED` are half their original values
  — the smaller footprint from the flat-icon experiment was kept even after reverting the shape
  itself back to a corner flag.
- **The app deep-links via hash routing** (`web/src/lib/router.ts`), not the History API's
  `pushState` — GitHub Pages serves no rewrite rules, so a path-based route would 404 on
  refresh. Three shapes: `#/team/<team>`, `#/area/<cluster-slug>` (opens a cluster's player
  list), `#/player/<player-slug>` (opens one player's detail card, resolved against the
  unfiltered roster so a shared link can't land on a filter that hides its own subject). Slugs
  live on `Cluster.slug` and `RosterEntry.slug`.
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
    { "hometown": "Tampa, FL", "lat": 27.95, "lng": -82.46, "population": 384959, "count": 2,
      "players": [ {"name":"…","number":"12","position":"QB","college":"…",
                    "photo_url": null, "team": "men", "photo": "photos/men/nash-barlow.jpg"} ] }
  ],
  "unresolved": [ {"name":"…","hometown":"…","team": "men"} ]
}
```

`team` and `photo` are nullable — the general `--url` pipeline (below) doesn't populate them.
`photo` is a repo-relative path under `web/public/photos/`, resolved through `import.meta.env.BASE_URL`
on the frontend; `photo_url` is a remote URL scraped from the source page's name-cell `<img>`, when
present. `population` is also nullable — GeoNames' population for the hometown, only known when the
offline geocoder resolved it (`pipeline/geocode.py`); null for a Nominatim-sourced hometown. The
frontend uses it to title a merged marker after its biggest place (`web/src/lib/cluster.ts`).
`sources` only appears when a run has more than one source page (see below); otherwise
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
