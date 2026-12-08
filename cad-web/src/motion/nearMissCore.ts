/** Near-miss pairs from world-space triangle soups (pure, for the unit tests): closer than `limit`, overlaps first. */
import { clearance, soupBox, type Soup } from '@/inspect/core';

export interface PairHit { i: number; j: number; distance: number; overlaps: boolean }

export function pairsWithin(soups: Soup[], limit: number): { found: PairHit[]; checked: number } {
  const boxes = soups.map((s) => soupBox(s).expandByScalar(limit / 2 + 1e-6));
  const found: PairHit[] = [];
  let checked = 0;
  for (let i = 0; i < soups.length; i++) for (let j = i + 1; j < soups.length; j++) {
    if (!boxes[i].intersectsBox(boxes[j])) continue;
    checked++;
    const r = clearance(soups[i], soups[j], 6);
    if (r.intersects || r.distance < limit) found.push({ i, j, distance: r.intersects ? 0 : r.distance, overlaps: r.intersects });
  }
  found.sort((x, y) => Number(y.overlaps) - Number(x.overlaps) || x.distance - y.distance);
  return { found, checked };
}
