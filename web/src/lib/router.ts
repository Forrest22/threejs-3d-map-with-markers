// Hash-based routing (not History API pushState) because GitHub Pages —
// this app's only deploy target, per CLAUDE.md — serves no server-side
// rewrite rules; a path-based deep link would 404 on refresh. Hash changes
// also push their own history entries for free, so browser back/forward
// steps through selections with no extra bookkeeping — see main.ts's
// updateRoute/hashchange wiring.
//
// Pure functions only (no `location`, no DOM) so route parsing/formatting
// is unit-testable standalone, same as roster.ts and cluster.ts.
import type { TeamFilter } from '../roster';

export type Route =
  | { mode: 'list'; team: TeamFilter }
  | { mode: 'area'; slug: string }
  | { mode: 'player'; slug: string };

const TEAM_VALUES: readonly TeamFilter[] = ['all', 'men', 'women'];

function isTeamFilter(value: string | undefined): value is TeamFilter {
  return TEAM_VALUES.includes(value as TeamFilter);
}

/** Parses `location.hash` (or any string in that shape) into a Route.
 * Anything unrecognized — no hash, a bare `#`, garbage — falls back to the
 * full list rather than throwing, since a malformed/stale link shouldn't
 * break the page. */
export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [kind, key] = parts;

  if (kind === 'team' && isTeamFilter(key)) {
    return { mode: 'list', team: key };
  }
  if (kind === 'area' && key) {
    return { mode: 'area', slug: key };
  }
  if (kind === 'player' && key) {
    return { mode: 'player', slug: key };
  }
  return { mode: 'list', team: 'all' };
}

/** Inverse of parseRoute — always produces a value parseRoute can round-trip. */
export function formatRoute(route: Route): string {
  switch (route.mode) {
    case 'list':
      return route.team === 'all' ? '#/' : `#/team/${route.team}`;
    case 'area':
      return `#/area/${route.slug}`;
    case 'player':
      return `#/player/${route.slug}`;
  }
}
