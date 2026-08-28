# threejs-3d-map-with-markers

Maps where a team's roster comes from: scrape a player roster (Name, Number, Position, Hometown,
College) from a URL and render the players on an exaggerated low-poly **3D globe**, with a gold
spike marker at each player's hometown. Click a marker to see that player's stats and photo.

**[Live site](https://forrest22.github.io/threejs-3d-map-with-markers/)**

## How it fits together

Two independent Python pipelines feed one static three.js site:

| Part | Lang | Lifecycle | Output |
| --- | --- | --- | --- |
| `worldgen/` | Python | built **once** | `web/public/globe-terrain.bin` (icosphere terrain) |
| `pipeline/` | Python | **re-run** on roster changes | `web/public/players.json` |
| `web/` | TS + three.js (Vite) | static, deploys to GitHub Pages | `web/dist/` |

Geocoding is offline-first (local GeoNames dataset), with a rate-limited Nominatim fallback for
hometowns the offline index can't resolve. All results are cached, so re-runs make zero network
calls for locations already resolved. See `CLAUDE.md` for the data contract and architecture
invariants.

## Quick start

```bash
# Python pipeline
pip install -e .
python -m worldgen                        # one-time terrain asset
python -m pipeline --url <ROSTER_URL>     # roster data (re-run anytime)

# Frontend (Node.js)
cd web && npm install && npm run dev
```
