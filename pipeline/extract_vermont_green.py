"""One-time extraction: Vermont Green FC men's + women's rosters, joined against
their locally-saved headshot card grids.

Why this exists instead of reusing `scrape.py`: the roster table itself has no
images — headshots live in a separate card grid elsewhere on the page, keyed by
jersey number in the card title (e.g. "28. Zach Barrett"). That join is specific
to this site's WordPress theme, so it doesn't belong in the general pipeline.

Source: Chrome "Save As -> Webpage, Complete" snapshots in data/vermont-green/
(gitignored — see .gitignore). Save both roster pages there before running this.
Safe to re-run: the geocode cache and photo files are just overwritten in place.

Run: python3 -m pipeline.extract_vermont_green
"""

import json
import re
import shutil
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

from bs4 import BeautifulSoup

from .aggregate import aggregate
from .geocode import Geocoder
from .scrape import COLUMN_MAP

REPO_ROOT = Path(__file__).parent.parent.resolve()
SAVED_DIR = REPO_ROOT / "data" / "vermont-green"
PHOTOS_DIR = REPO_ROOT / "web" / "public" / "photos"
OUT_FILE = REPO_ROOT / "web" / "public" / "players.json"

# /roster/ currently serves the men's squad; women's has its own URL.
# (Confirmed via each saved page's <link rel="canonical">.)
ROSTERS = {
    "men": {
        "html": SAVED_DIR / "mens-roster-2026.html",
        "source_url": "https://vermontgreenfc.com/roster/",
    },
    "women": {
        "html": SAVED_DIR / "womens-roster-2026.html",
        "source_url": "https://vermontgreenfc.com/2026-roster-women/",
    },
}

TARGET_WIDTH = 480  # px — small enough to keep the repo light, sharp enough for a headshot


def _strip_accents(s: str) -> str:
    s = unicodedata.normalize("NFD", s)
    return "".join(c for c in s if unicodedata.category(c) != "Mn")


def _norm(s: str) -> str:
    return _strip_accents(s).lower().strip()


def _slug(name: str) -> str:
    s = _strip_accents(name).lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s


def parse_table(soup: BeautifulSoup) -> list[dict]:
    """Return player dicts from the largest table.tablepress on the page.

    The saved (JS-rendered) DOM contains multiple table.tablepress elements —
    DataTables clones the table for its fixed header — and the first one has
    zero rows. Picking the table with the most rows sidesteps that.
    """
    tables = soup.select("table.tablepress")
    if not tables:
        raise ValueError("No table.tablepress found")
    table = max(tables, key=lambda t: len(t.select("tbody tr")))

    players = []
    for row in table.select("tbody tr"):
        player: dict = {}
        for cell in row.select("td"):
            for cls in cell.get("class", []):
                field = COLUMN_MAP.get(cls)
                if field:
                    player[field] = cell.get_text(strip=True)
        if player.get("name"):
            players.append(player)
    return players


def parse_photo_index(soup: BeautifulSoup) -> dict[str, tuple[str, str]]:
    """Return {jersey_number: (surname_norm, image_src)} from the card grid.

    Card titles read "28. Zach Barrett"; the headshot is the nearest <img>
    found walking up from the title. Each image has several srcset variants —
    pick the one closest to TARGET_WIDTH so the committed asset stays small.
    """
    index: dict[str, tuple[str, str]] = {}
    for title in soup.select("h3.t-entry-title"):
        m = re.match(r"^\s*(\d+)\.\s*(.+)$", title.get_text(strip=True))
        if not m:
            continue
        number, name = m.group(1), m.group(2).strip()

        container = title
        img = None
        for _ in range(6):
            if container is None:
                break
            container = container.parent
            img = container.find("img") if container else None
            if img is not None:
                break
        if img is None:
            continue

        src = _best_variant(img)
        surname = _norm(name.split()[-1])
        index[number] = (surname, src)
    return index


def _best_variant(img) -> str:
    srcset = img.get("srcset")
    if not srcset:
        return img.get("src", "")

    candidates = []
    for part in srcset.split(","):
        part = part.strip()
        m = re.match(r"^(\S+)\s+(\d+)w$", part)
        if m:
            candidates.append((m.group(1), int(m.group(2))))
    if not candidates:
        return img.get("src", "")

    return min(candidates, key=lambda c: abs(c[1] - TARGET_WIDTH))[0]


def extract_team(team: str, cfg: dict) -> list[dict]:
    html_path = cfg["html"]
    soup = BeautifulSoup(html_path.read_text(encoding="utf-8", errors="replace"), "html.parser")

    rows = parse_table(soup)
    photos = parse_photo_index(soup)

    team_photo_dir = PHOTOS_DIR / team
    team_photo_dir.mkdir(parents=True, exist_ok=True)

    matched = 0
    for row in rows:
        row["team"] = team
        row["photo_url"] = None
        row["photo"] = None

        number = row.get("number", "")
        card = photos.get(number)
        if card is None:
            continue

        card_surname, src_rel = card
        table_surname = _norm(row["name"].split()[-1])
        if card_surname != table_surname:
            # A stale/reused jersey number could otherwise silently attach the
            # wrong face — skip rather than trust the number join blindly.
            print(f"  ! skipping photo for #{number} {row['name']}: "
                  f"card surname {card_surname!r} != table surname {table_surname!r}")
            continue

        src_path = html_path.parent / src_rel
        if not src_path.exists():
            print(f"  ! missing image file for #{number} {row['name']}: {src_path}")
            continue

        ext = src_path.suffix.lower()
        dest_name = f"{_slug(row['name'])}{ext}"
        shutil.copyfile(src_path, team_photo_dir / dest_name)
        row["photo"] = f"photos/{team}/{dest_name}"
        matched += 1

    print(f"  {team}: {len(rows)} players, {matched} photos matched")
    return rows


def main():
    all_players = []
    sources = {}
    for team, cfg in ROSTERS.items():
        print(f"Extracting {team} roster from {cfg['html']}")
        if not cfg["html"].exists():
            raise FileNotFoundError(
                f"{cfg['html']} not found — save the roster page as "
                f"'Webpage, Complete' into {SAVED_DIR} first"
            )
        all_players.extend(extract_team(team, cfg))
        sources[team] = cfg["source_url"]

    geocoder = Geocoder()
    locations, unresolved = aggregate(all_players, geocoder)
    geocoder.save_cache()

    output = {
        "source_url": ROSTERS["men"]["source_url"],
        "sources": sources,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "locations": locations,
        "unresolved": unresolved,
    }
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(output, indent=2, ensure_ascii=False))

    s = geocoder.stats
    print(f"\n{len(all_players)} players, {len(locations)} locations, {len(unresolved)} unresolved")
    print(f"geocode sources — cache: {s['cache_geonames']} geonames / {s['cache_nominatim']} nominatim  |  "
          f"fresh: {s['fresh_geonames']} geonames / {s['fresh_nominatim']} nominatim  |  "
          f"failed: {s['unresolved']}")
    if unresolved:
        for p in unresolved:
            print(f"  ! unresolved: {p['name']} ({p['hometown']})")
    print(f"Written to {OUT_FILE}")


if __name__ == "__main__":
    main()
