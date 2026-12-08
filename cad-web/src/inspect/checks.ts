/**
 * Saved checks: Inspect results pinned with a pass/fail limit, per saved document. Hosted CAD SI keeps them in the Worker
 * (GET/PUT /studio/checks/<id>, where agents read them too); the desktop app keeps them in this browser. They re-run on
 * every save (fast, on the mesh) and show stale when the geometry they measured has changed since their last run.
 */
import { create } from 'zustand';
import { get, toast, useApp } from '@/state/store';
import { isHostedWorkspace } from '@/hosted';
import { viewer } from '@/viewport/viewer';
import type { ModelRuntime } from '@/viewport/model';
import { addCheck, fingerprint, newCheckId, withResult, type CheckOp, type SavedCheck } from './checkMath';
import { clearanceResult, massResult, soupOf, wallResult, wholeModel, type Target } from './run';
import { soupBox } from './core';
import { stackup, type StackRow } from './stackup';
import type { InspectResult } from './state';

interface ChecksState {
  documentId: string | null; checks: SavedCheck[]; canWrite: boolean; loaded: boolean; error: string | null;
  /** The current geometry's fingerprint per check (stale when it differs from its last run's). */
  current: Record<string, string | null>;
}
export const useChecks = create<ChecksState>(() => ({ documentId: null, checks: [], canWrite: false, loaded: false, error: null, current: {} }));

const local = (id: string) => `cadsi-checks:${id}`;
const url = (id: string) => `/studio/checks/${encodeURIComponent(id)}`;

export async function loadChecks(documentId: string | null) {
  if (!documentId) { useChecks.setState({ documentId: null, checks: [], loaded: false, canWrite: false, current: {} }); return; }
  if (useChecks.getState().documentId !== documentId) useChecks.setState({ documentId, checks: [], loaded: false, current: {} });
  try {
    if (isHostedWorkspace()) {
      const response = await fetch(url(documentId), { credentials: 'same-origin', headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error(`The checks couldn’t be read (${response.status}).`);
      const body = await response.json() as { checks: SavedCheck[]; can_write: boolean };
      if (useChecks.getState().documentId === documentId) useChecks.setState({ checks: body.checks ?? [], canWrite: !!body.can_write, loaded: true, error: null });
    } else {
      const raw = localStorage.getItem(local(documentId));
      useChecks.setState({ checks: raw ? JSON.parse(raw) as SavedCheck[] : [], canWrite: true, loaded: true, error: null });
    }
    refreshStale();
  } catch (error) { useChecks.setState({ loaded: true, error: (error as Error).message }); }
}

async function persist(checks: SavedCheck[]): Promise<boolean> {
  const { documentId } = useChecks.getState();
  if (!documentId) return false;
  useChecks.setState({ checks });
  try {
    if (isHostedWorkspace()) {
      const response = await fetch(url(documentId), { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ checks }) });
      const body = await response.json().catch(() => null) as { checks?: SavedCheck[]; detail?: { message?: string } } | null;
      if (!response.ok) throw new Error(body?.detail?.message ?? `The checks couldn’t be saved (${response.status}).`);
      if (body?.checks && useChecks.getState().documentId === documentId) useChecks.setState({ checks: body.checks });
    } else localStorage.setItem(local(documentId), JSON.stringify(checks));
    return true;
  } catch (error) { toast('warning', 'Checks', (error as Error).message); return false; }
}

/** The check's targets in the model now: its nodes when they still carry the same label, else found by label. */
function targetsFor(model: ModelRuntime, check: SavedCheck): Target[] | null {
  if (!check.nodes.length) return wholeModel(model);
  const out: Target[] = [];
  check.nodes.forEach((node, i) => {
    const label = check.targets[i];
    const id = model.tree[node] && (!label || model.tree[node].name === label) ? node : Object.values(model.tree).find((n) => n.name === label)?.id;
    const meshes: Target['meshes'] = [];
    if (id) model.objects.get(id)?.traverse((o) => { if ((o as THREE_Mesh).isMesh && o.userData.face && !o.userData.lazyFace && model.isShown(o)) meshes.push(o as never); });
    if (id && meshes.length) out.push({ node: id, label: label ?? model.tree[id].name, meshes });
  });
  return out.length === check.nodes.length ? out : null;
}
type THREE_Mesh = { isMesh?: boolean };

function printOf(targets: Target[]): string {
  const numbers: number[] = [];
  for (const target of targets) {
    const soup = soupOf(target.meshes);
    const box = soupBox(soup);
    numbers.push(soup.length / 9, box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z);
  }
  return fingerprint(numbers);
}

/** Each check's fingerprint for the model now (null where its targets are gone). */
export function refreshStale() {
  const model = viewer.model;
  const current: Record<string, string | null> = {};
  for (const check of useChecks.getState().checks) {
    if (check.kind !== 'clearance' && check.kind !== 'mass' && check.kind !== 'wall') continue;
    const targets = model ? targetsFor(model, check) : null;
    current[check.id] = targets ? printOf(targets) : null;
  }
  useChecks.setState({ current });
}

/** Runs one check on the model now (fast, on the mesh): the check with its new result, or a reason it can't run. */
export function runCheck(check: SavedCheck): SavedCheck | string {
  const model = viewer.model;
  if (check.kind === 'stackup') {
    if (!check.stack?.length) return 'This stack-up check has no dimensions.';
    const r = stackup(check.stack);
    return withResult(check, check.metric === 'rss_min' ? r.rss.min : r.worst.min, 'exact', 'stack', get().doc.saved?.revision ?? null);
  }
  if (!model) return 'There’s no geometry yet.';
  if (check.kind !== 'clearance' && check.kind !== 'mass' && check.kind !== 'wall') return 'Re-run this check from its own tool.';
  const targets = targetsFor(model, check);
  if (!targets) return `${check.targets.join(', ')} isn’t in the model any more.`;
  const version = get().modelVersion;
  const result = check.kind === 'mass' ? massResult(model, targets, version) : check.kind === 'clearance' ? clearanceResult(targets, version) : wallResult(targets, version);
  if (typeof result === 'string') return result;
  return withResult(check, result.value, 'mesh', printOf(targets), get().doc.saved?.revision ?? null);
}

export async function rerunChecks(ids?: string[]) {
  const { checks, canWrite } = useChecks.getState();
  if (!checks.length) return;
  let changed = false;
  const next = checks.map((check) => {
    if (ids && !ids.includes(check.id)) return check;
    const done = runCheck(check);
    if (typeof done === 'string') return check;
    changed = true;
    return done;
  });
  if (changed) { if (canWrite) await persist(next); else useChecks.setState({ checks: next }); }
  refreshStale();
}

/** Pins an Inspect result as a check with a limit (in the result's own unit: mm or g). */
export async function pinCheck(result: InspectResult, op: CheckOp, limit: number, name: string, nodes: string[], stack?: StackRow[]): Promise<boolean> {
  const { checks, documentId, canWrite } = useChecks.getState();
  if (!documentId) { toast('info', 'Checks', 'Save the design first: checks are kept with a saved design.'); return false; }
  if (!canWrite) { toast('info', 'Checks', 'You’re a Reviewer here, so checks can’t be added.'); return false; }
  const model = viewer.model;
  const base: SavedCheck = {
    id: newCheckId(), name: name.trim().slice(0, 80) || result.title, kind: result.mode, metric: result.mode === 'clearance' ? 'gap' : result.mode === 'mass' ? 'mass' : result.mode === 'stackup' ? 'worst_min' : 'min_wall',
    op, limit, unit: result.unit, targets: nodes.length || result.mode === 'stackup' || result.mode === 'profile' ? result.targets : [], nodes, created_at: new Date().toISOString(), last: null,
    ...(result.mode === 'stackup' && stack?.length ? { stack } : {}),
  };
  const targets = model && result.mode !== 'stackup' && result.mode !== 'profile' ? targetsFor(model, base) : null;
  const pinned = withResult(base, result.value, result.basis, result.mode === 'stackup' ? 'stack' : targets ? printOf(targets) : '', get().doc.saved?.revision ?? null);
  const next = addCheck(checks, pinned);
  if (typeof next === 'string') { toast('warning', 'Checks', next); return false; }
  const saved = await persist(next);
  if (saved) { refreshStale(); toast('success', 'Check pinned', `${pinned.name}: ${pinned.last?.pass ? 'passes' : pinned.last?.pass === false ? 'fails' : 'no value yet'}.`); }
  return saved;
}

export async function removeCheck(id: string) {
  await persist(useChecks.getState().checks.filter((check) => check.id !== id));
}

// Load with the open document; re-run after each save (again once the saved source's build shows, if it changes the model);
// recompute stale marks when the model changes.
let lastRevision: string | null = null;
let rerunUntil = 0;
useApp.subscribe((state) => {
  const id = state.doc.saved?.id ?? null;
  if (id !== useChecks.getState().documentId) void loadChecks(id);
  const revision = id ? `${id}:${state.doc.saved?.revision}` : null;
  if (revision && lastRevision && revision !== lastRevision && lastRevision.startsWith(`${id}:`)) {
    rerunUntil = Date.now() + 120_000;
    setTimeout(() => { void rerunChecks(); }, 0);
  }
  lastRevision = revision;
});
useApp.subscribe((state) => state.modelVersion, () => {
  if (!useChecks.getState().checks.length) return;
  if (Date.now() < rerunUntil) { rerunUntil = 0; void rerunChecks(); } else refreshStale();
});
