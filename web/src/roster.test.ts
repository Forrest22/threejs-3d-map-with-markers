import { describe, expect, it } from 'vitest';
import { createRosterView, filterLocations } from './roster';
import type { Location, Player, PlayersData } from './roster';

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

function makeData(locations: Location[]): PlayersData {
  return { locations, unresolved: [] };
}

describe('filterLocations', () => {
  it("returns all locations unchanged for team 'all'", () => {
    const locs = [makeLocation(), makeLocation({ hometown: 'Boston, MA' })];
    expect(filterLocations(makeData(locs), 'all')).toBe(locs);
  });

  it('drops players not on the selected team and recomputes count', () => {
    const loc = makeLocation({
      count: 2,
      players: [makePlayer({ name: 'A', team: 'men' }), makePlayer({ name: 'B', team: 'women' })],
    });
    const result = filterLocations(makeData([loc]), 'men');
    expect(result).toHaveLength(1);
    expect(result[0].count).toBe(1);
    expect(result[0].players.map((p) => p.name)).toEqual(['A']);
  });

  it('drops a location entirely when no players match the filter', () => {
    const loc = makeLocation({ players: [makePlayer({ team: 'women' })] });
    expect(filterLocations(makeData([loc]), 'men')).toHaveLength(0);
  });
});

describe('createRosterView', () => {
  it('starts with no selection', () => {
    const view = createRosterView(makeData([makeLocation()]), 'all');
    expect(view.selectedIndex).toBeNull();
    expect(view.selectedClusterIndex).toBeNull();
  });

  it('flattens locations into one roster entry per player, in locations order', () => {
    const locs = [
      makeLocation({ hometown: 'A', players: [makePlayer({ name: 'P1' })], count: 1 }),
      makeLocation({
        hometown: 'B',
        players: [makePlayer({ name: 'P2' }), makePlayer({ name: 'P3' })],
        count: 2,
      }),
    ];
    const view = createRosterView(makeData(locs), 'all');

    expect(view.locations).toBe(locs); // 'all' passes the array through unchanged
    expect(view.roster.map((e) => e.player.name)).toEqual(['P1', 'P2', 'P3']);
  });

  it("every entry's clusterIndex indexes the same view's clusters array, and its location is a member of that cluster", () => {
    const locs = [
      makeLocation({ hometown: 'A', lat: 10, lng: 10 }),
      makeLocation({
        hometown: 'B',
        lat: -30,
        lng: 140,
        players: [makePlayer(), makePlayer()],
        count: 2,
      }),
    ];
    const view = createRosterView(makeData(locs), 'all');

    for (const entry of view.roster) {
      expect(view.clusters[entry.clusterIndex].locations).toContain(entry.location);
    }
    // A and B are far enough apart (opposite hemispheres) that they must
    // land in different clusters.
    const clusterIndexFor = (hometown: string) =>
      view.roster.find((e) => e.location.hometown === hometown)!.clusterIndex;
    expect(clusterIndexFor('A')).not.toBe(clusterIndexFor('B'));
  });

  it('gives two consecutive roster entries sharing one clusterIndex for a 2-player hometown', () => {
    const shared = makeLocation({
      hometown: 'Hopkinton, MA',
      lat: 42.23,
      lng: -71.52,
      players: [makePlayer({ name: 'A' }), makePlayer({ name: 'B' })],
      count: 2,
    });
    const solo = makeLocation({ hometown: 'Solo', lat: 34.05, lng: -118.24 }); // Los Angeles — far away
    const view = createRosterView(makeData([solo, shared]), 'all');

    const sharedEntries = view.roster.filter((e) => e.location.hometown === 'Hopkinton, MA');
    expect(sharedEntries).toHaveLength(2);
    expect(sharedEntries[0].clusterIndex).toBe(sharedEntries[1].clusterIndex);
    // And they're adjacent in roster order, not split apart.
    const indices = view.roster.map((e, i) => (e.location.hometown === 'Hopkinton, MA' ? i : -1)).filter((i) => i >= 0);
    expect(indices[1] - indices[0]).toBe(1);
  });

  it('assigns every roster entry a slug, deduplicated by jersey number on a name collision', () => {
    const loc = makeLocation({
      players: [
        makePlayer({ name: 'Alex Player', number: '10' }),
        makePlayer({ name: 'Alex Player', number: '11' }), // same name, different jersey
      ],
      count: 2,
    });
    const view = createRosterView(makeData([loc]), 'all');
    const slugs = view.roster.map((e) => e.slug);
    expect(slugs).toEqual(['alex-player', 'alex-player-11']);
    expect(new Set(slugs).size).toBe(2);
  });

  it('gives empty locations and empty roster when the filter matches nothing', () => {
    const loc = makeLocation({ players: [makePlayer({ team: 'women' })] });
    const view = createRosterView(makeData([loc]), 'men');
    expect(view.locations).toEqual([]);
    expect(view.roster).toEqual([]);
  });

  it('sorts the default roster women-first-then-men, ascending by number within each team', () => {
    const loc = makeLocation({
      players: [
        makePlayer({ name: 'Men-10', team: 'men', number: '10' }),
        makePlayer({ name: 'Women-7', team: 'women', number: '7' }),
        makePlayer({ name: 'Men-2', team: 'men', number: '2' }),
        makePlayer({ name: 'Women-23', team: 'women', number: '23' }),
      ],
      count: 4,
    });
    const view = createRosterView(makeData([loc]), 'all');
    expect(view.roster.map((e) => e.player.name)).toEqual(['Women-7', 'Women-23', 'Men-2', 'Men-10']);
  });

  it('sorts by ascending number even within a single-team filter', () => {
    const loc = makeLocation({
      players: [
        makePlayer({ name: 'Ten', team: 'men', number: '10' }),
        makePlayer({ name: 'Two', team: 'men', number: '2' }),
      ],
      count: 2,
    });
    const view = createRosterView(makeData([loc]), 'men');
    expect(view.roster.map((e) => e.player.name)).toEqual(['Two', 'Ten']);
  });

  it('recomputes the roster against the filtered (not full) player set', () => {
    const loc = makeLocation({
      count: 2,
      players: [makePlayer({ name: 'A', team: 'men' }), makePlayer({ name: 'B', team: 'women' })],
    });
    const view = createRosterView(makeData([loc]), 'men');
    expect(view.roster).toHaveLength(1);
    expect(view.roster[0].player.name).toBe('A');
    expect(view.roster[0].location.count).toBe(1);
  });
});
