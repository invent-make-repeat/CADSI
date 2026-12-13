import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Plus, UserMinus } from 'lucide-react';
import { Button, Dialog, Select, Spinner } from '@/ui';
import { toast } from '@/state/store';
import type { Product } from '@/state/products';
import styles from '@/review/FolderShare.module.css';

/**
 * Share a whole project: the Product, its Designs and Parts, its docs and every document they link (any depth), in one
 * action, with people by email as Reviewers or Editors (the same roles as folder share). The list of documents is shown
 * before anything changes; items you don't own are skipped and listed. Confidential cost access is never part of it (that
 * stays on each document's own grant). Making documents Public is off unless chosen, and then needs an explicit confirm.
 */
type Role = 'reviewer' | 'editor';
interface Item { type: 'product' | 'document' | 'page'; id: string; name: string; kind: string | null; public?: boolean; reason?: string }
interface Preview { documents: Item[]; will_share: Item[]; skipped: Item[]; will_become_public: Item[]; not_made_public: Item[]; already_public: Item[] }
interface Result { shared: Item[]; skipped: Item[]; made_public: Item[]; not_made_public: Item[]; invited: number }
const SAME_ORIGIN: RequestInit = { credentials: 'same-origin', cache: 'no-store' };

async function call<T>(path: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(path, { ...SAME_ORIGIN, method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => null) as { detail?: { message?: string; problems?: { email: string; problem: string }[] } } | null;
  if (!response.ok) {
    const problems = data?.detail?.problems?.map((item) => item.email + ': ' + item.problem).join(' ');
    throw new Error([data?.detail?.message, problems].filter(Boolean).join(' ') || 'Request failed (' + response.status + ').');
  }
  return data as T;
}
const label = (item: Item) => item.type === 'product' ? 'Product' : item.type === 'page' ? 'Docs' : item.kind === 'design' ? 'Design' : item.kind === 'part' ? 'Part' : 'Document';

export default function ProjectShareDialog({ product, onClose }: { product: Product; onClose: () => void }) {
  const base = '/studio/products/' + encodeURIComponent(product.id) + '/project-share';
  const [makePublic, setMakePublic] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [members, setMembers] = useState<{ email: string; role: Role }[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('reviewer');
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    setPreview(null); setConfirmPublic(false);
    call<Preview>(base + (makePublic ? '?make_public=1' : ''), 'GET').then((body) => { if (live) setPreview(body); }).catch((error: Error) => { if (live) setFailed(error.message); });
    return () => { live = false; };
  }, [base, makePublic]);

  const add = () => {
    const value = email.trim().toLowerCase();
    if (!value) return;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) { setProblem('Enter a valid email address.'); return; }
    if (members.some((m) => m.email === value)) { setProblem('That address is already on the list.'); return; }
    setMembers((list) => [...list, { email: value, role }]);
    setEmail(''); setProblem(null); input.current?.focus();
  };
  const publicCount = preview?.will_become_public.length ?? 0;
  const blocked = !members.length || saving || !preview || !preview.will_share.length || (publicCount > 0 && !confirmPublic);

  const share = async () => {
    setSaving(true); setProblem(null);
    try {
      const body: Record<string, unknown> = { members };
      if (makePublic) { body.make_public = true; if (confirmPublic) body.confirm_public = true; }
      const done = await call<Result>(base, 'POST', body);
      setResult(done);
      toast('success', 'Project shared', done.shared.length + ' item' + (done.shared.length === 1 ? '' : 's') + ' shared' + (done.skipped.length ? ', ' + done.skipped.length + ' skipped' : '') + (done.made_public.length ? ', ' + done.made_public.length + ' made Public' : '') + '.');
    } catch (error) { setProblem((error as Error).message); } finally { setSaving(false); }
  };

  const list = (items: Item[], why = false) => (
    <ul className={styles.projectList}>
      {items.map((item) => <li key={item.type + item.id} data-item-id={item.id}><span className={styles.projectKind}>{label(item)}</span> <span className={styles.who} title={item.name}>{item.name}</span>{item.public && <span className={styles.badge}>Public</span>}{why && item.reason && <small className={styles.projectWhy}>{item.reason}</small>}</li>)}
    </ul>
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }} width={640}
      title={'Share the project “' + product.name + '”'}
      description="Shares the Product and every document it links, at any depth, in one step. People see the live documents, never a copy. Confidential cost access is never included: that stays on each document's own grant."
      footer={result ? <Button variant="primary" onClick={onClose}>Done</Button> : (
        <>
          <Button onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="primary" id="project-share-confirm" onClick={() => { void share(); }} disabled={blocked}>
            {saving ? 'Sharing…' : preview ? 'Share ' + preview.will_share.length + ' item' + (preview.will_share.length === 1 ? '' : 's') + (publicCount ? ' · make ' + publicCount + ' Public' : '') : 'Share'}
          </Button>
        </>
      )}>
      {failed ? <p role="alert" className={styles.problem}>{failed}</p> : result ? (
        <div data-testid="project-share-result">
          <p className={styles.note}>Shared {result.shared.length} item{result.shared.length === 1 ? '' : 's'} with {members.length} {members.length === 1 ? 'person' : 'people'}{result.invited ? ' (' + result.invited + ' invited by email)' : ''}. Cost access was not changed.</p>
          {result.made_public.length > 0 && <><h4 className={styles.projectHead}>Made Public</h4>{list(result.made_public)}</>}
          {result.skipped.length > 0 && <><h4 className={styles.projectHead}>Skipped (not shared)</h4>{list(result.skipped, true)}</>}
          {result.not_made_public.length > 0 && <><h4 className={styles.projectHead}>Not made Public</h4>{list(result.not_made_public, true)}</>}
        </div>
      ) : (
        <>
          <form className={styles.add} onSubmit={(event) => { event.preventDefault(); add(); }}>
            <input ref={input} type="email" inputMode="email" autoComplete="off" placeholder="Email address" aria-label="Email address to share the project with" value={email} onChange={(event) => { setEmail(event.target.value); setProblem(null); }} />
            <Select value={role} onChange={setRole} ariaLabel="Role" options={[{ value: 'reviewer', label: 'Reviewer' }, { value: 'editor', label: 'Editor' }]} />
            <Button type="submit" icon={<Plus />} disabled={!email.trim()} id="project-share-add">Add</Button>
          </form>
          {members.length > 0 && (
            <ul className={styles.projectList} aria-label="People">
              {members.map((m) => <li key={m.email}><span className={styles.who}>{m.email}</span><span className={styles.badge}>{m.role === 'editor' ? 'Editor' : 'Reviewer'}</span>
                <Button size="sm" icon={<UserMinus />} aria-label={'Remove ' + m.email} onClick={() => setMembers((all) => all.filter((x) => x.email !== m.email))}>Remove</Button></li>)}
            </ul>
          )}
          {problem && <p role="alert" className={styles.problem} data-testid="project-share-problem">{problem}</p>}
          <label className={styles.projectOption}><input type="checkbox" checked={makePublic} onChange={(event) => setMakePublic(event.target.checked)} id="project-share-public" /> Also make these documents Public (anyone who can open them can see them)</label>
          {!preview ? <Spinner /> : (
            <>
              {publicCount > 0 && (
                <div role="alert" className={styles.publicWarning} data-testid="project-share-public-warning">
                  <p><AlertTriangle size={14} /> <b>{publicCount} document{publicCount === 1 ? '' : 's'} will become Public.</b> Anyone who can open {publicCount === 1 ? 'it' : 'them'} will see {publicCount === 1 ? 'it' : 'them'}, and what was seen can't be recalled by changing the class back.</p>
                  {list(preview.will_become_public)}
                  <label className={styles.projectOption}><input type="checkbox" checked={confirmPublic} onChange={(event) => setConfirmPublic(event.target.checked)} id="project-share-confirm-public" /> I understand: make these {publicCount} document{publicCount === 1 ? '' : 's'} Public</label>
                </div>
              )}
              {makePublic && preview.not_made_public.length > 0 && <><h4 className={styles.projectHead}>Will stay as they are (not made Public)</h4>{list(preview.not_made_public, true)}</>}
              <h4 className={styles.projectHead}>Will be shared ({preview.will_share.length})</h4>
              {list(preview.will_share)}
              {preview.skipped.length > 0 && <><h4 className={styles.projectHead}>Skipped ({preview.skipped.length})</h4>{list(preview.skipped, true)}</>}
            </>
          )}
        </>
      )}
    </Dialog>
  );
}
