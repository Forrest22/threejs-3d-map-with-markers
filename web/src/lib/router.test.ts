import { describe, expect, it } from 'vitest';
import { formatRoute, parseRoute } from './router';
import type { Route } from './router';

describe('parseRoute', () => {
  it('parses the bare list route', () => {
    expect(parseRoute('#/')).toEqual({ mode: 'list', team: 'all' });
  });

  it('parses a team-filtered list route', () => {
    expect(parseRoute('#/team/women')).toEqual({ mode: 'list', team: 'women' });
    expect(parseRoute('#/team/men')).toEqual({ mode: 'list', team: 'men' });
  });

  it('parses an area (cluster) route', () => {
    expect(parseRoute('#/area/dedham-ma')).toEqual({ mode: 'area', slug: 'dedham-ma' });
  });

  it('parses a player route', () => {
    expect(parseRoute('#/player/brooke-birtwistle')).toEqual({
      mode: 'player',
      slug: 'brooke-birtwistle',
    });
  });

  it.each(['', '#', '#/', '#/bogus', '#/team/coaches', '#/area/', '#/player/'])(
    'falls back to the list-all route for %j rather than throwing',
    (hash) => {
      expect(parseRoute(hash)).toEqual({ mode: 'list', team: 'all' });
    },
  );
});

describe('formatRoute', () => {
  it('formats the all-teams list route as the bare root', () => {
    expect(formatRoute({ mode: 'list', team: 'all' })).toBe('#/');
  });

  it('formats a team-filtered list route', () => {
    expect(formatRoute({ mode: 'list', team: 'men' })).toBe('#/team/men');
  });

  it('formats area and player routes', () => {
    expect(formatRoute({ mode: 'area', slug: 'dedham-ma' })).toBe('#/area/dedham-ma');
    expect(formatRoute({ mode: 'player', slug: 'brooke-birtwistle' })).toBe(
      '#/player/brooke-birtwistle',
    );
  });
});

describe('parseRoute(formatRoute(...)) round-trip', () => {
  const routes: Route[] = [
    { mode: 'list', team: 'all' },
    { mode: 'list', team: 'men' },
    { mode: 'list', team: 'women' },
    { mode: 'area', slug: 'dedham-ma' },
    { mode: 'player', slug: 'brooke-birtwistle' },
  ];

  it.each(routes)('round-trips %o', (route) => {
    expect(parseRoute(formatRoute(route))).toEqual(route);
  });
});
