import { describe, expect, it } from 'vitest';
import { clusterLocations, DEFAULT_CLUSTER_RADIUS_KM } from './cluster';
import type { Location, Player } from '../roster';

function makePlayer(overrides: Partial<Player> = {}): Player {
  return {
    name: 'Alex Player',
    number: '10',
    position: 'MF',
    college: 'UVM',
    photo_url: null,
    team: 'men',
    photo: null,
    ...overrides,
  };
}

function makeLocation(overrides: Partial<Location> = {}): Location {
  return {
    hometown: 'Burlington, VT',
    lat: 44.48,
    lng: -73.21,
    population: null,
    count: 1,
    players: [makePlayer()],
    ...overrides,
  };
}

describe('clusterLocations', () => {
  it('merges two hometowns ~40km apart at the default radius', () => {
    // Boston, MA and Cambridge, MA — real coordinates, ~5km apart, well
    // under DEFAULT_CLUSTER_RADIUS_KM.
    const boston = makeLocation({ hometown: 'Boston, MA', lat: 42.36, lng: -71.06 });
    const cambridge = makeLocation({ hometown: 'Cambridge, MA', lat: 42.37, lng: -71.11 });
    const clusters = clusterLocations([boston, cambridge]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].locations).toHaveLength(2);
  });

  it('keeps two hometowns ~300km apart as separate clusters', () => {
    const burlington = makeLocation({ hometown: 'Burlington, VT', lat: 44.48, lng: -73.21 });
    const nyc = makeLocation({ hometown: 'New York, NY', lat: 40.71, lng: -74.01 });
    const clusters = clusterLocations([burlington, nyc]);
    expect(clusters).toHaveLength(2);
  });

  it('sums count across every member of a cluster', () => {
    const a = makeLocation({ hometown: 'Boston, MA', lat: 42.36, lng: -71.06, count: 2, players: [makePlayer(), makePlayer()] });
    const b = makeLocation({ hometown: 'Cambridge, MA', lat: 42.37, lng: -71.11, count: 3, players: [makePlayer(), makePlayer(), makePlayer()] });
    const [cluster] = clusterLocations([a, b]);
    expect(cluster.count).toBe(5);
  });

  it('produces identical clusters regardless of input order', () => {
    const locs = [
      makeLocation({ hometown: 'Boston, MA', lat: 42.36, lng: -71.06 }),
      makeLocation({ hometown: 'Cambridge, MA', lat: 42.37, lng: -71.11 }),
      makeLocation({ hometown: 'Burlington, VT', lat: 44.48, lng: -73.21 }),
    ];
    const forward = clusterLocations(locs);
    const shuffled = clusterLocations([locs[2], locs[0], locs[1]]);
    const titles = (cs: ReturnType<typeof clusterLocations>) =>
      cs.map((c) => c.title).sort();
    expect(titles(shuffled)).toEqual(titles(forward));
  });

  it('anchors the marker on the seed (busiest, alphabetical tiebreak), not a geometric center', () => {
    // Three points along a line of longitude, all count=1 — seed is
    // whichever sorts first alphabetically: "Mid Town" < "North Town" <
    // "South Town".
    const north = makeLocation({ hometown: 'North Town', lat: 42.40, lng: -71.06 });
    const mid = makeLocation({ hometown: 'Mid Town', lat: 42.36, lng: -71.06 });
    const south = makeLocation({ hometown: 'South Town', lat: 42.32, lng: -71.06 });
    const [cluster] = clusterLocations([north, mid, south]);
    // The marker position must be one of the actual member coordinates.
    const memberCoords = [north, mid, south].map((l) => `${l.lat},${l.lng}`);
    expect(memberCoords).toContain(`${cluster.lat},${cluster.lng}`);
    expect(cluster.lat).toBe(mid.lat);
    expect(cluster.lng).toBe(mid.lng);
  });

  it('groups correctly across the antimeridian (vector distance, not scalar lng difference)', () => {
    // Two hometowns straddling +/-180 lng, close together in real space
    // (~15km apart near the Alaska/Russia area) — a naive scalar |lng1-lng2|
    // distance would see them as ~360deg apart, the opposite side of the
    // planet, and never merge them.
    const a = makeLocation({ hometown: 'West Side', lat: 65.0, lng: 179.9 });
    const b = makeLocation({ hometown: 'East Side', lat: 65.0, lng: -179.9 });
    const [cluster] = clusterLocations([a, b], 50);
    expect(cluster.locations).toHaveLength(2);
    // Marker position must be one of the two real members, not a
    // synthesized point.
    expect([a.lat, b.lat]).toContain(cluster.lat);
    expect([a.lng, b.lng]).toContain(cluster.lng);
  });

  it('gives a lone hometown a single-member cluster with no "+N nearby" suffix', () => {
    const loc = makeLocation({ hometown: 'Solo, VT' });
    const [cluster] = clusterLocations([loc]);
    expect(cluster.title).toBe('Solo, VT');
    expect(cluster.locations).toEqual([loc]);
  });

  it('titles a multi-member cluster as "<seed> + N nearby" when no member has a known population', () => {
    const a = makeLocation({ hometown: 'Boston, MA', lat: 42.36, lng: -71.06, count: 5 });
    const b = makeLocation({ hometown: 'Cambridge, MA', lat: 42.37, lng: -71.11, count: 1 });
    const c = makeLocation({ hometown: 'Quincy, MA', lat: 42.25, lng: -71.0, count: 1 });
    const [cluster] = clusterLocations([a, b, c]);
    // Boston is busiest, so it's the seed, and — with no population data on
    // any member — the title falls back to it.
    expect(cluster.title).toBe('Boston, MA + 2 nearby');
  });

  it('titles a cluster after its biggest-population member, even when a smaller place is the seed', () => {
    // The real bug report this fixes: a Vermont cluster where the seed
    // (alphabetically first among equal counts) is "Burlington, VT" itself
    // here, but Williston — the geographic middle — used to win under the
    // old centroid-based rule. Pin the regression the other way: make a
    // *less* populous, *earlier*-alphabetical town the seed, and confirm
    // population overrides it for the title.
    const alphaTown = makeLocation({ hometown: 'Alpha Town, VT', lat: 44.30, lng: -73.10, population: 500 });
    const burlington = makeLocation({ hometown: 'Burlington, VT', lat: 44.4759, lng: -73.2121, population: 42452 });
    const williston = makeLocation({ hometown: 'Williston, VT', lat: 44.4359, lng: -73.0851, population: 8314 });
    const [cluster] = clusterLocations([alphaTown, burlington, williston], 60);
    expect(cluster.locations).toHaveLength(3); // sanity: all three actually merged
    expect(cluster.title).toBe('Burlington, VT + 2 nearby');
    expect(cluster.slug).toBe('burlington-vt');
    // The marker's own position is unaffected — still the seed, not the
    // titled member.
    expect(cluster.lat).toBe(alphaTown.lat);
    expect(cluster.lng).toBe(alphaTown.lng);
  });

  it('ignores members with unknown population when picking the title', () => {
    const known = makeLocation({ hometown: 'Smallville, VT', lat: 44.30, lng: -73.10, population: 100 });
    const unknown = makeLocation({ hometown: 'Unknown Falls, VT', lat: 44.31, lng: -73.11, population: null });
    const [cluster] = clusterLocations([unknown, known], 60);
    // "Smallville" has a (tiny) known population; "Unknown Falls" has none
    // at all — known beats unknown regardless of magnitude.
    expect(cluster.title).toContain('Smallville, VT');
  });

  it('respects a custom radius', () => {
    const a = makeLocation({ hometown: 'Boston, MA', lat: 42.36, lng: -71.06 });
    const b = makeLocation({ hometown: 'Cambridge, MA', lat: 42.37, lng: -71.11 });
    expect(clusterLocations([a, b], 1)).toHaveLength(2); // 1km — too tight to merge
    expect(clusterLocations([a, b], DEFAULT_CLUSTER_RADIUS_KM)).toHaveLength(1);
  });

  it('produces a URL-safe slug from the anchor hometown, stripping accents', () => {
    const loc = makeLocation({ hometown: 'Montréal, Québec' });
    const [cluster] = clusterLocations([loc]);
    expect(cluster.slug).toBe('montreal-quebec');
  });

  it('sorts a cluster\'s member locations busiest-first, alphabetical tiebreak', () => {
    const a = makeLocation({ hometown: 'Zeta, MA', lat: 42.36, lng: -71.06, count: 1 });
    const b = makeLocation({ hometown: 'Alpha, MA', lat: 42.37, lng: -71.11, count: 3 });
    const c = makeLocation({ hometown: 'Beta, MA', lat: 42.38, lng: -71.05, count: 1 });
    const [cluster] = clusterLocations([a, b, c]);
    expect(cluster.locations.map((l) => l.hometown)).toEqual(['Alpha, MA', 'Beta, MA', 'Zeta, MA']);
  });
});
