/**
 * Saved checks, the parts without the app: a check's shape, its verdict, a geometry fingerprint and how a value reads.
 * Pure, so the unit tests run it (checks/inspect_checks_test.ts). The Worker cleans the same shape (studio-worker/src/checks.ts).
 */
export type CheckKind = 'clearance' | 'mass' | 'wall' | 'profile' | 'stackup' | 'frame';
export type CheckOp = '>=' | '<=';
export interface CheckResult { value: number | null; unit: string; basis: 'mesh' | 'exact'; pass: boolean | null; at: string; fingerprint: string; revision: number | null }
export interface SavedCheck {
  id: string; name: string; kind: CheckKind; metric: string; op: CheckOp; limit: number; unit: string;
  /** Tree labels it measures (shown), and the viewport nodes they were (to find them again). Empty: the whole model. */
  targets: string[]; nodes: string[]; created_at: string; last: CheckResult | null;
  /** A stack-up check's dimension chain. */
  stack?: import('./stackup').StackRow[];
}

export const verdict = (value: number | null, op: CheckOp, limit: number): boolean | null =>
  value === null || !Number.isFinite(value) ? null : op === '>=' ? value >= limit : value <= limit;

/** A short stable hash of geometry numbers (triangle count, rounded bounds and volume): equal geometry, equal print. */
export function fingerprint(numbers: number[]): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (const n of numbers) {
    const s = Number.isFinite(n) ? n.toFixed(3) : 'x';
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; }
    h1 = Math.imul(h1 ^ 44, 16777619) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** Whether a check's last result is for other geometry than now (a fingerprint it doesn't match), or was never run. */
export const isStale = (check: SavedCheck, current: string | null | undefined) => !check.last || (!!current && current !== check.last.fingerprint);

/** A check's result recorded: the verdict recomputed from the value and the limit. */
export function withResult(check: SavedCheck, value: number | null, basis: 'mesh' | 'exact', print: string, revision: number | null, at = new Date().toISOString()): SavedCheck {
  return { ...check, last: { value, unit: check.unit, basis, pass: verdict(value, check.op, check.limit), at, fingerprint: print, revision } };
}

export const newCheckId = () => `chk_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** The checks a list holds after pinning one (the newest last), within the 100 a document keeps. */
export function addCheck(list: SavedCheck[], check: SavedCheck): SavedCheck[] | string {
  if (list.length >= 100) return 'A document can have at most 100 checks. Remove one first.';
  return [...list, check];
}
