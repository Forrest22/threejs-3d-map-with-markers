"""Geocoder: offline GeoNames first, Nominatim (OSM) fallback for misses.

Offline data needed in data/geonames/:
  cities1000.txt       — GeoNames city dump (cities with pop >= 1000)
  admin1CodesASCII.txt — state/province codes
  countryInfo.txt      — country names and ISO codes

Download from https://download.geonames.org/export/dump/

Cache format (data/cache/geocode.json):
  resolved  → {"lat": float, "lng": float, "src": "geonames"|"nominatim"}
  exhausted → {"lat": null,  "lng": null,  "src": "nominatim"}
  legacy [lat, lng] entries are read as resolved geonames hits (backward-compatible).
  legacy null entries are treated as offline-only misses eligible for online retry.
"""

import json
import time
import unicodedata
from pathlib import Path

import requests

DATA_DIR = Path(__file__).parent.parent / "data"
GEONAMES_DIR = DATA_DIR / "geonames"
CACHE_FILE = DATA_DIR / "cache" / "geocode.json"

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
NOMINATIM_MIN_INTERVAL = 1.1  # seconds between requests (OSM policy: max 1/s)

US_STATES = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas",
    "CA": "California", "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware",
    "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho",
    "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas",
    "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland",
    "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi",
    "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada",
    "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York",
    "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma",
    "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina",
    "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah",
    "VT": "Vermont", "VA": "Virginia", "WA": "Washington", "WV": "West Virginia",
    "WI": "Wisconsin", "WY": "Wyoming", "DC": "District of Columbia",
}


def _normalize(s: str) -> str:
    s = unicodedata.normalize("NFD", s)
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return s.lower().strip()


class Geocoder:
    """Resolve hometown strings to (lat, lng).

    Strategy: offline GeoNames index first; Nominatim online fallback for
    any hometown that the offline index can't resolve. All results are cached
    to disk so subsequent runs make zero network calls for known locations.
    """

    def __init__(self, contact_email: str = ""):
        base_agent = "threejs-3d-map-with-markers/1.0"
        self._user_agent = f"{base_agent} ({contact_email})" if contact_email else base_agent
        # Cache stores either (lat, lng, src) tuples for resolved entries,
        # or None for hometowns fully exhausted (tried Nominatim and failed).
        # Unresolved-offline-only are NOT stored as None — they stay absent
        # so the online fallback can attempt them on the next run.
        self._cache: dict[str, tuple[float, float, str] | None] = {}
        self._city_index: dict[str, list[tuple[float, float, str, str, int]]] = {}
        self._country_iso: dict[str, str] = {}
        self._loaded = False
        self._cache_dirty = False
        self._last_nominatim_ts: float = 0.0
        self.stats: dict[str, int] = {
            "cache_geonames": 0,
            "cache_nominatim": 0,
            "fresh_geonames": 0,
            "fresh_nominatim": 0,
            "unresolved": 0,
        }
        _load_cache(self)

    def resolve(self, hometown: str) -> tuple[float, float] | None:
        """Return (lat, lng) or None. Tries offline then Nominatim."""
        key = hometown.strip()

        if key in self._cache:
            entry = self._cache[key]
            if entry is None:
                self.stats["unresolved"] += 1
                return None  # already exhausted both sources
            src = entry[2]
            self.stats[f"cache_{src}" if src in ("geonames", "nominatim") else "cache_geonames"] += 1
            return (entry[0], entry[1])

        if not self._loaded:
            _load_index(self)

        # 1. Offline GeoNames
        coords = _lookup_offline(self, key)
        if coords is not None:
            self._cache[key] = (coords[0], coords[1], "geonames")
            self._cache_dirty = True
            self.stats["fresh_geonames"] += 1
            return coords

        # 2. Nominatim fallback
        print(f"  [nominatim] querying: {key!r}")
        coords = _lookup_nominatim(self, key)
        if coords is not None:
            self._cache[key] = (coords[0], coords[1], "nominatim")
            self.stats["fresh_nominatim"] += 1
        else:
            self._cache[key] = None  # exhausted — don't retry next run
            self.stats["unresolved"] += 1
        self._cache_dirty = True
        return coords

    def save_cache(self):
        if not self._cache_dirty:
            return
        CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        serializable = {}
        for k, v in self._cache.items():
            if v is None:
                serializable[k] = {"lat": None, "lng": None, "src": "nominatim"}
            else:
                serializable[k] = {"lat": v[0], "lng": v[1], "src": v[2]}
        CACHE_FILE.write_text(json.dumps(serializable, indent=2, ensure_ascii=False))
        self._cache_dirty = False


def _load_cache(geo: Geocoder):
    if not CACHE_FILE.exists():
        return
    raw = json.loads(CACHE_FILE.read_text())
    for k, v in raw.items():
        if v is None:
            # Legacy null → offline miss, eligible for online retry (don't store)
            pass
        elif isinstance(v, list):
            # Legacy [lat, lng] → treat as geonames hit
            geo._cache[k] = (float(v[0]), float(v[1]), "geonames")
        elif isinstance(v, dict):
            if v.get("lat") is None:
                geo._cache[k] = None  # exhausted
            else:
                geo._cache[k] = (float(v["lat"]), float(v["lng"]), v.get("src", "geonames"))


def _load_index(geo: Geocoder):
    cities_file = GEONAMES_DIR / "cities1000.txt"
    country_file = GEONAMES_DIR / "countryInfo.txt"

    if not cities_file.exists():
        raise FileNotFoundError(
            f"GeoNames data not found at {GEONAMES_DIR}.\n"
            "Download cities1000.zip, admin1CodesASCII.txt, and countryInfo.txt from\n"
            "https://download.geonames.org/export/dump/ and unzip into data/geonames/"
        )

    if country_file.exists():
        with open(country_file, encoding="utf-8") as f:
            for line in f:
                if line.startswith("#"):
                    continue
                parts = line.split("\t")
                if len(parts) > 4:
                    iso2 = parts[0].strip().upper()
                    name = parts[4].strip()
                    if iso2 and name:
                        geo._country_iso[_normalize(name)] = iso2

    # GeoNames cities columns (tab-separated):
    # 0=geonameid, 1=name, 2=asciiname, 4=lat, 5=lng,
    # 8=country_iso2, 10=admin1_code, 14=population
    with open(cities_file, encoding="utf-8") as f:
        for line in f:
            parts = line.split("\t")
            if len(parts) < 15:
                continue
            name = parts[1].strip()
            ascii_name = parts[2].strip()
            try:
                lat, lng = float(parts[4]), float(parts[5])
            except ValueError:
                continue
            country = parts[8].strip().upper()
            admin1_code = parts[10].strip().upper()
            try:
                population = int(parts[14].strip())
            except ValueError:
                population = 0

            for city_name in {name, ascii_name}:
                nkey = _normalize(city_name)
                if nkey not in geo._city_index:
                    geo._city_index[nkey] = []
                geo._city_index[nkey].append((lat, lng, country, admin1_code, population))

    for entries in geo._city_index.values():
        entries.sort(key=lambda e: e[4], reverse=True)

    geo._loaded = True


def _lookup_offline(geo: Geocoder, hometown: str) -> tuple[float, float] | None:
    """Parse 'City, ST' or 'City, Country' against the local index."""
    parts = [p.strip() for p in hometown.split(",", 1)]
    if len(parts) != 2:
        return _match_city(geo, hometown, country_filter=None, state_filter=None)

    city_raw, region_raw = parts
    region_upper = region_raw.strip().upper()

    if region_upper in US_STATES:
        return _match_city(geo, city_raw, country_filter="US", state_filter=region_upper)

    iso2 = geo._country_iso.get(_normalize(region_raw))
    return _match_city(geo, city_raw, country_filter=iso2, state_filter=None)


def _match_city(
    geo: Geocoder,
    city: str,
    country_filter: str | None,
    state_filter: str | None,
) -> tuple[float, float] | None:
    candidates = geo._city_index.get(_normalize(city), [])
    if not candidates:
        return None

    for lat, lng, country, admin1_code, _ in candidates:
        if country_filter and country != country_filter:
            continue
        if state_filter and admin1_code != state_filter:
            continue
        return (lat, lng)

    # Relax state filter — at least match the country
    if state_filter and country_filter:
        for lat, lng, country, _, _ in candidates:
            if country == country_filter:
                return (lat, lng)

    return (candidates[0][0], candidates[0][1])


def _lookup_nominatim(geo: Geocoder, hometown: str) -> tuple[float, float] | None:
    """Query OSM Nominatim (rate-limited). Returns (lat, lng) or None on failure."""
    elapsed = time.monotonic() - geo._last_nominatim_ts
    if elapsed < NOMINATIM_MIN_INTERVAL:
        time.sleep(NOMINATIM_MIN_INTERVAL - elapsed)

    try:
        resp = requests.get(
            NOMINATIM_URL,
            params={"q": hometown, "format": "json", "limit": 1},
            headers={"User-Agent": geo._user_agent},
            timeout=10,
        )
        geo._last_nominatim_ts = time.monotonic()
        resp.raise_for_status()
        results = resp.json()
        if results:
            return (float(results[0]["lat"]), float(results[0]["lon"]))
    except Exception as exc:
        print(f"  [nominatim] error for {hometown!r}: {exc}")
        geo._last_nominatim_ts = time.monotonic()

    return None
