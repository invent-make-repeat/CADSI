/**
 * Tolerance stack-up: a chain of dimensions, each a nominal with + and − tolerances and a direction (+1 adds to the
 * result, −1 subtracts, as a housing length minus the parts inside it). Pure, so the unit tests check it by hand.
 * - Worst case: every dimension at the end of its band that pushes the result the same way.
 * - RSS (statistical): each band's centre (nominal shifted for unequal tolerances) summed, ± the root sum of squares of
 *   the half-bands. Tolerances are taken as ±3σ, so the RSS band is the result's ±3σ (99.73%) if parts are independent.
 */
export interface StackRow { name: string; nominal: number; plus: number; minus: number; sign: 1 | -1 }
export interface StackResult { nominal: number; worst: { min: number; max: number }; rss: { mean: number; band: number; min: number; max: number }; rows: number }

export function stackup(rows: StackRow[]): StackResult {
  let nominal = 0, min = 0, max = 0, mean = 0, sq = 0;
  for (const r of rows) {
    const plus = Math.abs(r.plus), minus = Math.abs(r.minus);
    nominal += r.sign * r.nominal;
    if (r.sign > 0) { max += r.nominal + plus; min += r.nominal - minus; }
    else { max -= r.nominal - minus; min -= r.nominal + plus; }
    mean += r.sign * (r.nominal + (plus - minus) / 2);
    sq += ((plus + minus) / 2) ** 2;
  }
  const band = Math.sqrt(sq);
  return { nominal, worst: { min, max }, rss: { mean, band, min: mean - band, max: mean + band }, rows: rows.length };
}

/** Each row's share of the worst-case band (its tolerance width over the total), for the table. */
export const contributions = (rows: StackRow[]) => {
  const total = rows.reduce((s, r) => s + Math.abs(r.plus) + Math.abs(r.minus), 0);
  return rows.map((r) => (total > 0 ? (Math.abs(r.plus) + Math.abs(r.minus)) / total : 0));
};

/** Rows as kept with a check: cleaned to a fixed shape (the Worker cleans the same). */
export function cleanRows(rows: unknown): StackRow[] {
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 200).flatMap((r) => {
    const o = r as Record<string, unknown>;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const nominal = n(o?.nominal), plus = n(o?.plus), minus = n(o?.minus);
    if (nominal === null || plus === null || minus === null) return [];
    return [{ name: String(o.name ?? '').slice(0, 60), nominal, plus: Math.abs(plus), minus: Math.abs(minus), sign: o.sign === -1 ? -1 : 1 } as StackRow];
  }).slice(0, 30);
}
