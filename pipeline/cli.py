"""Entry point: python -m pipeline --url <ROSTER_URL>"""

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from .scrape import scrape
from .geocode import Geocoder
from .aggregate import aggregate

REPO_ROOT = Path(__file__).parent.parent.resolve()
OUT_FILE = REPO_ROOT / "web" / "public" / "players.json"


def main():
    parser = argparse.ArgumentParser(description="Scrape roster and geocode hometowns.")
    parser.add_argument("--url", required=True, help="URL of the page with the TablePress roster table")
    parser.add_argument("--out", default=str(OUT_FILE), help="Output path for players.json")
    parser.add_argument("--nominatim-email", default="", help="Contact email for Nominatim User-Agent (OSM policy)")
    args = parser.parse_args()

    if (scheme := urlparse(args.url).scheme) not in ("http", "https"):
        parser.error(f"--url must be an http or https URL, got: {scheme!r}")

    print(f"Scraping {args.url} ...")
    players = scrape(args.url)
    print(f"  {len(players)} players found")

    geocoder = Geocoder(contact_email=args.nominatim_email)
    locations, unresolved = aggregate(players, geocoder)
    geocoder.save_cache()

    output = {
        "source_url": args.url,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "locations": locations,
        "unresolved": unresolved,
    }

    out_path = Path(args.out).resolve()
    if not out_path.is_relative_to(REPO_ROOT):
        print(f"Warning: --out is outside the project directory ({out_path})", flush=True)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(output, indent=2, ensure_ascii=False))

    s = geocoder.stats
    print(f"  {len(locations)} locations, {len(unresolved)} unresolved")
    print(f"  geocode sources — "
          f"cache: {s['cache_geonames']} geonames / {s['cache_nominatim']} nominatim  |  "
          f"fresh: {s['fresh_geonames']} geonames / {s['fresh_nominatim']} nominatim  |  "
          f"failed: {s['unresolved']}")
    if unresolved:
        for p in unresolved:
            print(f"  ! unresolved: {p['name']} ({p['hometown']})")
    print(f"Written to {out_path}")


if __name__ == "__main__":
    main()
