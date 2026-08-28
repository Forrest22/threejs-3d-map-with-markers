// Shared by cluster.ts (hometown -> cluster slug) and roster.ts (player name
// -> player slug) so the two URL-key schemes stay identical in behavior —
// see router.ts for where those slugs become #/area/... and #/player/...
// routes.

/** URL-safe slug from a free-text label, e.g. "Québec, Canada" ->
 * "quebec-canada". Strips diacritics rather than dropping the letters they
 * decorate, so accented names still produce a readable slug. */
export function slugify(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // combining diacritics split off by NFKD
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
