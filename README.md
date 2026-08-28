# threejs-3d-map-with-markers

Maps where a team's roster comes from: scrape a player roster (Name, Number, Position, Hometown,
College) from a URL and render the players on an exaggerated low-poly **3D globe**. Click a marker, pick a name from the roster list, or use
the arrow keys to browse — each player's stats and photo show in the side panel, and the camera
flies to their hometown as you go.

**[Live site](https://forrest22.github.io/threejs-3d-map-with-markers/)**

## Features

- **Real terrain.** The globe is a low-poly icosphere with actual per-vertex elevation and
  bathymetry baked in from ETOPO5, land/ocean from Natural Earth's 110m polygons — exaggerated well
  past realism so mountain ranges and ocean trenches read clearly at a glance.
- **Nearby hometowns cluster into one marker**, sized to how many players are behind it, so a real
  roster's tightly-packed hometowns don't visually collide into an unclickable blob. Markers are
  corner flags — a white pole topped with a small crest flag rigidly mounted to it, blue when
  selected — planted on the actual terrain surface (not a fixed height above the globe) so a
  marker never floats over a coastline or sinks below one.
- **Three ways to browse the roster**, all kept in sync: click a marker, click a row in the panel's
  player table, or use the arrow keys — any of them flies the camera to that player's hometown and
  enlarges their marker. The team filter (All / Men's / Women's) re-sorts and re-filters both the
  table and the markers together.
- **Deep-linkable.** Every player, hometown cluster, and team filter has its own URL
  (`#/player/…`, `#/area/…`, `#/team/…`) — share a link and it opens straight to that player's
  card or cluster's list, camera already in position, no click-through required.
- **Mobile friendly.** The layout reflows to a stacked globe-over-panel view on narrow screens,
  with the same marker taps, table rows, and filters as desktop.
- **Offline-first geocoding.** Hometowns resolve against a local GeoNames index first, falling back
  to a rate-limited Nominatim (OpenStreetMap) lookup only for what the offline index can't find —
  and every result is cached, so re-running the pipeline against an unchanged roster makes zero
  network calls.

## How it fits together

Two independent Python pipelines feed one static three.js site — each has its own lifecycle, and
neither knows how the other produces its output:

| Part | Lang | Lifecycle | Output |
| --- | --- | --- | --- |
| `worldgen/` | Python | built **once** | `web/public/globe-terrain.bin` (icosphere terrain) |
| `pipeline/` | Python | **re-run** on roster changes | `web/public/players.json` |
| `web/` | TS + three.js (Vite) | static, deploys to GitHub Pages | `web/dist/` |

See `CLAUDE.md` for the full data contracts, the icosphere cross-language parity requirement, and
other architecture invariants.

## Quick start

```bash
# Python pipeline
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
python3 -m worldgen                        # one-time terrain asset (downloads + caches source data)
python3 -m pipeline --url <ROSTER_URL>     # roster data (re-run anytime the roster changes)

# Frontend (Node.js 20.19+ / 22.12+)
cd web && npm install && npm run dev
```

## Development

```bash
# Python
pytest                        # unit tests for worldgen/ and pipeline/

# Frontend, from web/
npm run test                  # vitest — unit tests, including the icosphere golden-checksum
                               # parity check against tests/test_icosphere.py
npm run typecheck             # tsc --noEmit
npm run lint                  # eslint
npm run build                 # tsc + vite build -> web/dist (what GitHub Pages serves)
```

`pytest`, `npm run test`, and `npm run typecheck && npm run lint` each run as their own CI job on
every push and pull request, alongside `pip-audit` and `npm audit` dependency scans
(`.github/workflows/ci.yml`). `npm run build` isn't a CI check — it only runs as part of deploying:
pushes to `main` build `web/dist` and publish it to GitHub Pages (`.github/workflows/deploy.yml`).

## Data sources & attribution

- **Terrain:** [ETOPO5](https://www.ngdc.noaa.gov/mgg/global/etopo5.HTML) global relief, land/ocean
  mask from [Natural Earth](https://www.naturalearthdata.com/) 110m admin-0 polygons.
- **Low-poly globe approach:** visual reference and color-ramp mechanism ported from
  [mdiller/lowpoly-earth](https://github.com/mdiller/lowpoly-earth) — see `worldgen/icosphere.py`
  and `web/src/globe/colorRamp.ts` for the specific adaptations.
- **Geocoding:** [GeoNames](https://www.geonames.org/) `cities1000` offline index, with
  [Nominatim](https://nominatim.org/) (OpenStreetMap) as a rate-limited fallback.
- **Roster data:** scraped per-source; the deployed live site's roster and player photos are
  courtesy of [vermontgreenfc.com](https://vermontgreenfc.com/roster/). This is an unofficial fan
  project, not affiliated with Vermont Green FC.
