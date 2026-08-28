// Data contract for web/public/players.json (see CLAUDE.md) plus the one
// shared view the panel and the marker layer both read from. Deliberately has
// no import of `three` — this is pure data, testable standalone.

export type TeamFilter = 'all' | 'men' | 'women';

export interface Player {
  name: string;
  number: string;
  position: string;
  college: string;
  photo_url: string | null;
  team: string | null;
  photo: string | null;
}

export interface Location {
  hometown: string;
  lat: number;
  lng: number;
  count: number;
  players: Player[];
}

export interface PlayersData {
  locations: Location[];
  unresolved: { name: string; hometown: string }[];
}

/** Apply a team filter, dropping locations that end up with no players and
 * recomputing count so marker size reflects the filtered roster, not the
 * full one. */
export function filterLocations(data: PlayersData, team: TeamFilter): Location[] {
  if (team === 'all') return data.locations;

  const filtered: Location[] = [];
  for (const loc of data.locations) {
    const players = loc.players.filter((p) => p.team === team);
    if (players.length === 0) continue;
    filtered.push({ ...loc, players, count: players.length });
  }
  return filtered;
}

/** One flattened roster row. `locationIndex` indexes the *same* `locations`
 * array a RosterView carries — and the same index `HometownMarkers.build()`
 * assigns to that location's marker, since both are derived from that one
 * `locations` array. (The roster itself is then sorted into display order —
 * see createRosterView — so `locationIndex` values are not necessarily
 * sequential in `roster`.) That shared indexing is what lets a roster entry
 * and its marker be found from each other with a plain array lookup, with no
 * separate id to keep in sync. */
export interface RosterEntry {
  player: Player;
  location: Location;
  locationIndex: number;
}

/** The one object both the panel and HometownMarkers read from, so they
 * cannot disagree about which players/locations are currently shown — see
 * CLAUDE.md and the "Spike markers, player navigation..." plan for why this
 * replaced separately recomputing the filtered list in two places. */
export interface RosterView {
  data: PlayersData;
  team: TeamFilter;
  /** filterLocations(data, team) — HometownMarkers.build()'s input. */
  locations: Location[];
  /** One entry per player, sorted women-then-men then ascending jersey
   * number (see createRosterView) — the panel's list-mode source and the
   * order ←/→ step through. */
  roster: RosterEntry[];
  selectedIndex: number | null;
}

/** Sort key for the default roster order: women's team first, then men's,
 * anything else last; within a team, ascending jersey number. Non-numeric
 * numbers sort after numeric ones rather than throwing off the whole order. */
function teamRank(team: string | null): number {
  if (team === 'women') return 0;
  if (team === 'men') return 1;
  return 2;
}

function numberRank(number: string): number {
  const n = parseInt(number, 10);
  return Number.isNaN(n) ? Infinity : n;
}

export function createRosterView(data: PlayersData, team: TeamFilter): RosterView {
  const locations = filterLocations(data, team);
  const roster: RosterEntry[] = [];
  locations.forEach((location, locationIndex) => {
    for (const player of location.players) {
      roster.push({ player, location, locationIndex });
    }
  });
  roster.sort((a, b) => {
    const teamDiff = teamRank(a.player.team) - teamRank(b.player.team);
    return teamDiff !== 0 ? teamDiff : numberRank(a.player.number) - numberRank(b.player.number);
  });
  return { data, team, locations, roster, selectedIndex: null };
}
