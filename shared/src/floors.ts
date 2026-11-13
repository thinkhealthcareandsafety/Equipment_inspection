import type { Floor } from './types.ts';

/** A site can have several buildings (Paradigm A and B, NKP 1 and 2). A floor optionally names its building. */
export function blockLabel(block: string | null | undefined): string {
  const t = (block ?? '').trim();
  if (!t) return '';
  return /^[A-Za-z0-9]{1,3}$/.test(t) ? `Building ${t.toUpperCase()}` : t;
}

/** "Building A · 6th Floor", or just "6th Floor" when the site has one building. */
export function floorLabel(f: Pick<Floor, 'name' | 'block'> | null | undefined): string {
  if (!f) return '';
  const b = blockLabel(f.block);
  return b ? `${b} · ${f.name}` : f.name;
}

/** Building first (A before B, 1 before 2), then Ground → top. Floors with no building come first. */
export function compareFloors(a: Pick<Floor, 'name' | 'block' | 'sortOrder'>, b: Pick<Floor, 'name' | 'block' | 'sortOrder'>): number {
  return (a.block ?? '').trim().localeCompare((b.block ?? '').trim(), undefined, { numeric: true, sensitivity: 'base' })
    || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, undefined, { numeric: true });
}

/** The buildings named at a site, sorted. */
export function siteBlocks(floors: Pick<Floor, 'block'>[]): string[] {
  return [...new Set(floors.map((f) => (f.block ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
