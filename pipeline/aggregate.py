"""Group geocoded players by location into the players.json contract."""

from .geocode import Geocoder


def aggregate(players: list[dict], geocoder: Geocoder) -> tuple[list[dict], list[dict]]:
    """Return (locations, unresolved).

    locations — one entry per distinct hometown lat/lng, with count + players[].
    unresolved — players whose hometown could not be geocoded.
    """
    buckets: dict[tuple[float, float], dict] = {}
    unresolved: list[dict] = []

    for player in players:
        hometown = player.get("hometown", "").strip()
        coords = geocoder.resolve(hometown)

        if coords is None:
            unresolved.append({
                "name": player.get("name", ""),
                "hometown": hometown,
                "team": player.get("team"),
            })
            continue

        # Round to 4 decimal places (~11 m precision) as bucket key
        key = (round(coords[0], 4), round(coords[1], 4))

        if key not in buckets:
            buckets[key] = {
                "hometown": hometown,
                "lat": key[0],
                "lng": key[1],
                "count": 0,
                "players": [],
            }

        buckets[key]["count"] += 1
        buckets[key]["players"].append({
            "name": player.get("name", ""),
            "number": player.get("number", ""),
            "position": player.get("position", ""),
            "college": player.get("college", ""),
            "photo_url": player.get("photo_url"),
            "team": player.get("team"),
            "photo": player.get("photo"),
        })

    locations = sorted(buckets.values(), key=lambda loc: (-loc["count"], loc["hometown"]))
    return locations, unresolved
