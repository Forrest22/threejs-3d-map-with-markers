// Data contract for web/public/players.json (see CLAUDE.md) plus the one
// shared view the panel and the marker layer both read from. Imports
// cluster.ts (which does pull in `three`, for its vector math) — this module
// itself stays free of DOM/scene-graph state, so it's still testable
// standalone via createRosterView.

import { clusterLocations } from './lib/cluster';
import { slugify } from './lib/slug';
import type { Cluster } from './lib/cluster';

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
  /** GeoNames population of this hometown, when known — see
   * pipeline/geocode.py's module docstring. null for a Nominatim-sourced
   * hometown, or a legacy pipeline run predating this field. Used by
   * lib/cluster.ts to title a merged marker after its biggest place. */
  population: number | null;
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

/** One flattened roster row. `clusterIndex` indexes the *same* `clusters`
 * array a RosterView carries — and the same index `HometownMarkers.build()`
 * assigns to that cluster's marker, since both are derived from that one
 * `clusters` array. (The roster itself is then sorted into display order —
 * see createRosterView — so `clusterIndex` values are not necessarily
 * sequential in `roster`.) That shared indexing is what lets a roster entry
 * and its marker be found from each other with a plain array lookup, with no
 * separate id to keep in sync. `location` is always this player's own exact
 * hometown — even when `clusterIndex` points at a marker representing
 * several nearby hometowns merged together (see lib/cluster.ts) — so a
 * selected player always flies to where they actually grew up, never to a
 * cluster's anchor. */
export interface RosterEntry {
  player: Player;
  location: Location;
  clusterIndex: number;
  /** URL-safe key for `#/player/<slug>` deep links (router.ts). Unique
   * within one RosterView — see assignSlugs. */
  slug: string;
}

/** The one object both the panel and HometownMarkers read from, so they
 * cannot disagree about which players/locations are currently shown — see
 * CLAUDE.md and the "Spike markers, player navigation..." plan for why this
 * replaced separately recomputing the filtered list in two places. */
export interface RosterView {
  data: PlayersData;
  team: TeamFilter;
  /** filterLocations(data, team). */
  locations: Location[];
  /** clusterLocations(locations) — HometownMarkers.build()'s input, and
   * what RosterEntry.clusterIndex indexes into. Recomputed per team filter,
   * so e.g. the women's-only view clusters only women's hometowns. */
  clusters: Cluster[];
  /** One entry per player, sorted women-then-men then ascending jersey
   * number (see createRosterView) — the panel's list-mode source and the
   * order ←/→ step through. */
  roster: RosterEntry[];
  selectedIndex: number | null;
  /** Index into `clusters` for the cluster-list panel mode (main.ts's
   * renderCluster), or null when no cluster list is showing. Independent of
   * `selectedIndex` — both can be set at once when a player's detail card
   * was opened from within a cluster's list, which is how "back" knows to
   * return to that cluster rather than the full roster. */
  selectedClusterIndex: number | null;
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

/** Assigns each roster entry a URL-safe slug, in roster (sorted) order:
 * a name's first occurrence gets the bare slug, and any later collision
 * gets a jersey-number suffix so it stays unique. There are no collisions
 * in the live roster today (see cluster.ts's slug comment for the same
 * situation on hometowns) — this is a safety net for a future roster where
 * two players share a name, not the common case. */
function assignSlugs(roster: RosterEntry[]): void {
  const seen = new Set<string>();
  for (const entry of roster) {
    const base = slugify(entry.player.name);
    entry.slug = seen.has(base) ? `${base}-${entry.player.number}` : base;
    seen.add(base);
  }
}

export function createRosterView(data: PlayersData, team: TeamFilter): RosterView {
  const locations = filterLocations(data, team);
  const clusters = clusterLocations(locations);

  // Locations are the same object references inside `clusters` as in
  // `locations` (clusterLocations reorders and groups, never clones), so a
  // lookup map is enough to attach each location's cluster index without
  // changing the roster's own iteration order below.
  const clusterIndexByLocation = new Map<Location, number>();
  clusters.forEach((cluster, clusterIndex) => {
    for (const location of cluster.locations) {
      clusterIndexByLocation.set(location, clusterIndex);
    }
  });

  const roster: RosterEntry[] = [];
  for (const location of locations) {
    const clusterIndex = clusterIndexByLocation.get(location)!;
    for (const player of location.players) {
      roster.push({ player, location, clusterIndex, slug: '' });
    }
  }
  roster.sort((a, b) => {
    const teamDiff = teamRank(a.player.team) - teamRank(b.player.team);
    return teamDiff !== 0 ? teamDiff : numberRank(a.player.number) - numberRank(b.player.number);
  });
  assignSlugs(roster);

  return {
    data,
    team,
    locations,
    clusters,
    roster,
    selectedIndex: null,
    selectedClusterIndex: null,
  };
}
