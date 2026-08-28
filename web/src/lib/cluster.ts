// Groups nearby hometowns into one Cluster so HometownMarkers can render a
// single marker per cluster instead of one per hometown. Exists because a
// typical roster's hometowns sit much closer together than a marker's own
// base — see HometownMarkers.ts's MARKER_RADIUS and this module's
// DEFAULT_CLUSTER_RADIUS_KM comment for the numbers. Pure data (no DOM, no
// scene graph) so it's testable standalone, same as roster.ts.
import type * as THREE from 'three';
import { latLngToVec3 } from './geo';
import { slugify } from './slug';
import type { Location } from '../roster';

export interface Cluster {
  /** Anchor hometown's coordinates — the cluster's seed (busiest member,
   * alphabetical tiebreak), not its geometric center. See buildCluster's
   * comment for why. Deliberately independent of `title`'s member pick
   * (below): the marker's physical position stays put even when the title
   * names a different member as the cluster's biggest place. */
  lat: number;
  lng: number;
  /** "Burlington, VT + 2 nearby" for a multi-member cluster, "Burlington,
   * VT" for a single-member one. Named after the member with the highest
   * known population — see buildCluster's comment — falling back to the
   * seed (busiest-by-player-count, alphabetical tiebreak) when no member's
   * population is known. */
  title: string;
  /** URL-safe key for this cluster's titled hometown (same member `title`
   * names), e.g. "burlington-vt". */
  slug: string;
  /** Total players across every member location. */
  count: number;
  /** Member locations, busiest-first then alphabetical — same order as the
   * group headers in the cluster panel. */
  locations: Location[];
}

const EARTH_RADIUS_KM = 6371;

// Just under one marker's own base diameter (~102km — MARKER_RADIUS=0.009 in
// unit-sphere units, ×2×6371km — see HometownMarkers.ts), so hometowns
// merge at roughly the point their markers would visibly collide, not
// before. Measured against the live roster: 70 hometowns -> ~40 clusters at
// this radius, and pushing it higher stops reducing the count much while
// swallowing genuinely distinct towns.
export const DEFAULT_CLUSTER_RADIUS_KM = 75;

/** Squared chord length (unit sphere) for a great-circle distance of `km` —
 * squared so callers can compare against Vector3#distanceToSquared without
 * an unnecessary sqrt in the hot path. */
function chordSquaredForKm(km: number): number {
  const chord = 2 * Math.sin(km / EARTH_RADIUS_KM / 2);
  return chord * chord;
}

/** Busiest hometown first, alphabetical tiebreak. Used both to pick a
 * deterministic seed order for clustering and to order each cluster's
 * member list for display. */
function bySizeThenName(a: Location, b: Location): number {
  return b.count - a.count || a.hometown.localeCompare(b.hometown);
}

interface Group {
  /** The group's first (busiest) member's position — fixed for the life of
   * the group. Later members are compared against this, never against a
   * running centroid, so one group can't chain-drift across an unbounded
   * span; every member ends up within radiusKm of the seed. */
  seed: THREE.Vector3;
  members: Location[];
}

/**
 * Groups hometowns within `radiusKm` of a shared seed into Clusters, for
 * rendering as one marker apiece.
 *
 * Single-pass greedy agglomeration, not full pairwise clustering: each
 * hometown (busiest-first, alphabetical tiebreak — deterministic regardless
 * of input order) joins the *first* existing group whose seed is within
 * radiusKm, or starts a new group. With hometown-scale data (tens, not
 * thousands, of points) that's fast and reproducible, and a fuller
 * algorithm wouldn't buy back much for the added complexity.
 */
export function clusterLocations(
  locations: Location[],
  radiusKm: number = DEFAULT_CLUSTER_RADIUS_KM,
): Cluster[] {
  const thresholdSq = chordSquaredForKm(radiusKm);
  const ordered = [...locations].sort(bySizeThenName);

  const groups: Group[] = [];
  for (const loc of ordered) {
    const vec = latLngToVec3(loc.lat, loc.lng, 1);
    const group = groups.find((g) => g.seed.distanceToSquared(vec) < thresholdSq);
    if (group) {
      group.members.push(loc);
    } else {
      groups.push({ seed: vec, members: [loc] });
    }
  }

  return groups.map(({ members }) => buildCluster(members));
}

function buildCluster(members: Location[]): Cluster {
  const count = members.reduce((sum, l) => sum + l.count, 0);

  // Marker position: the cluster's seed. members[0] is always the busiest
  // member (alphabetical tiebreak) that started this group during
  // clustering — see clusterLocations' `ordered` sort, which the grouping
  // loop preserves as members[0] since a group's array is seeded with
  // exactly that location.
  //
  // Deliberately NOT a geometric centroid. An earlier version placed the
  // marker at the real member nearest the count-weighted centroid, which
  // sounds more "central" but actually picks whichever town happens to sit
  // numerically between the others — e.g. a Burlington/Waterbury Center/
  // Williston, VT cluster anchored on Williston, the geographic midpoint,
  // over Burlington, the place everyone would actually call it. The seed is
  // more predictable, and — being a real hometown either way — just as
  // guaranteed to be on land.
  const anchor = members[0];

  const titleAnchor = pickTitleAnchor(members, anchor);
  const extra = members.length - 1;
  const title = extra > 0 ? `${titleAnchor.hometown} + ${extra} nearby` : titleAnchor.hometown;

  return {
    lat: anchor.lat,
    lng: anchor.lng,
    title,
    slug: slugify(titleAnchor.hometown),
    count,
    locations: [...members].sort(bySizeThenName),
  };
}

/** Picks which member names a cluster: the highest-population member, when
 * at least one member's population is known (pipeline/geocode.py only
 * captures it from the offline GeoNames index — a Nominatim-sourced or
 * international hometown may have none). Falls back to `seed` — the same
 * member the marker itself is anchored on — so a cluster with no
 * population data anywhere titles exactly as it did before this existed. */
function pickTitleAnchor(members: Location[], seed: Location): Location {
  let biggest: Location | null = null;
  let biggestPopulation = -Infinity;
  for (const loc of members) {
    if (loc.population == null) continue;
    if (loc.population > biggestPopulation) {
      biggest = loc;
      biggestPopulation = loc.population;
    }
  }
  return biggest ?? seed;
}
