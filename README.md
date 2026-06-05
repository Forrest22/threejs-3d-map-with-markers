# maptonav

Scrape a player roster (Name, Number, Position, Hometown, College) from a URL and render the
players on an exaggerated low-poly **3D globe**, with a big red marker at each player's
hometown. Click a marker to see that player's stats and photo.

## How it fits together

Two independent Python pipelines feed one static three.js site:

| Part | Lang | Lifecycle | Output |
| --- | --- | --- | --- |
| `worldgen/` | Python | built **once** | `web/public/world.geojson` (low-poly land) |
| `pipeline/` | Python | **re-run** on roster changes | `web/public/players.json` |
| `web/` | TS + three.js (Vite) | static, deploys to GitHub Pages | `web/dist/` |

Geocoding is fully offline (local GeoNames dataset) and cached, so re-runs are fast and need
no network. See `CLAUDE.md` for the data contract and architecture invariants.

## Quick start

```bash
# Python pipeline
pip install -e .
python -m worldgen.build_world            # one-time world asset
python -m pipeline --url <ROSTER_URL>     # roster data (re-run anytime)

# Frontend (Node.js)
cd web && npm install && npm run dev
```
