"""Fetch and parse a TablePress/DataTables roster into a list of player dicts."""

import requests
from bs4 import BeautifulSoup
from urllib.parse import urljoin, urlparse

COLUMN_MAP = {
    "column-1": "name",
    "column-2": "number",
    "column-3": "position",
    "column-4": "hometown",
    "column-5": "college",
}


def scrape(url: str, timeout: int = 30) -> list[dict]:
    """Return a list of player dicts scraped from the TablePress roster at *url*.

    Each dict has keys: name, number, position, hometown, college, photo_url (str | None).
    """
    resp = requests.get(
        url, timeout=timeout, headers={"User-Agent": "threejs-3d-map-with-markers/1.0"}
    )
    resp.raise_for_status()
    soup = BeautifulSoup(resp.text, "html.parser")

    table = soup.select_one("table.tablepress")
    if table is None:
        raise ValueError(f"No table.tablepress found at {url}")

    players = []
    for row in table.select("tbody tr"):
        cells = row.select("td")
        if not cells:
            continue

        player: dict = {"photo_url": None}
        for cell in cells:
            classes = cell.get("class", [])
            for cls in classes:
                field = COLUMN_MAP.get(cls)
                if field:
                    player[field] = cell.get_text(strip=True)
                    if field == "name":
                        player["photo_url"] = _extract_photo(cell, url)

        if "name" in player:
            players.append(player)

    return players


def _extract_photo(name_cell, page_url: str) -> str | None:
    """Best-effort: pull a photo URL from an <img> inside the name cell, or None.

    Only http/https URLs are returned; javascript:, data:, and other schemes are
    rejected here so they never reach players.json.
    """
    img = name_cell.find("img")
    if img and img.get("src"):
        resolved = urljoin(page_url, img["src"])
        if urlparse(resolved).scheme in ("http", "https"):
            return resolved
    return None
