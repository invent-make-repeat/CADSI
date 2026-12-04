import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Eye, Pencil, Plus, UserMinus } from 'lucide-react';
import { Button, Dialog, Spinner } from '@/ui';
import { toast } from '@/state/store';
import type { Folder } from '@/lib/api';
import styles from './FolderShare.module.css';

/**
 * Share a folder (and the folders inside it) with people by email. They see the live documents, never a copy.
 * Two columns: Reviewers look (Review mode only) and Editors change. People move between columns or are removed; the
 * current list stays on screen the whole time. Nothing is sent until Done: that saves the list and invites each person
 * newly on it, once. Only the folder's owner changes the list; anyone else sees a read-only note.
 */
type Role = 'reviewer' | 'editor';
interface Member { email: string; role: Role }
interface ShareState { can_manage: boolean; role: string; members: Member[] | null }
const SAME_ORIGIN: RequestInit = { credentials: 'same-origin', cache: 'no-store' };

async function call<T>(path: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(path, { ...SAME_ORIGIN, method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => null) as { detail?: { message?: string; problems?: { email: string; problem: string }[] } } | null;
  if (!response.ok) {
    const problems = data?.detail?.problems?.map((item) => `${item.email}: ${item.problem}`).join(' ');
    throw new Error([data?.detail?.message, problems].filter(Boolean).join(' ') || `Request failed (${response.status}).`);
  }
  return data as T;
}

export default function FolderShareDialog({ folder, onClose }: { folder: Folder; onClose: () => void }) {
  const base = `/studio/folders/${encodeURIComponent(folder.id)}/share`;
  const [state, setState] = useState<ShareState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [saved, setSaved] = useState<Member[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [email, setEmail] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    call<ShareState>(base, 'GET').then((body) => {
      if (!live) return;
      setState(body);
      setSaved(body.members ?? []);
      setMembers(body.members ?? []);
    }).catch((error: Error) => { if (live) setFailed(error.message); });
    return () => { live = false; };
  }, [base]);

  const manage = !!state?.can_manage;
  const added = new Set(saved.map((member) => member.email));
  const isNew = (member: Member) => !added.has(member.email.toLowerCase());
  const changed = members.length !== saved.length || members.some((member) => saved.find((old) => old.email === member.email)?.role !== member.role);
  const fresh = members.filter(isNew).length;

  const add = async () => {
    const value = email.trim().toLowerCase();
    if (!value || checking) return;
    if (members.some((member) => member.email === value)) { setProblem('That address is already on the list.'); return; }
    setChecking(true);
    setProblem(null);
    try {
      const checked = await call<{ email: string }>(`${base}/check`, 'POST', { email: value });
      setMembers((list) => [...list, { email: checked.email, role: 'reviewer' }]);
      setEmail('');
      input.current?.focus();
    } catch (error) { setProblem((error as Error).message); } finally { setChecking(false); }
  };
  const move = (target: string, role: Role) => setMembers((list) => list.map((member) => (member.email === target ? { ...member, role } : member)));
  const remove = (target: string) => setMembers((list) => list.filter((member) => member.email !== target));

  const done = async () => {
    if (!changed) { onClose(); return; }
    setSaving(true);
    setProblem(null);
    try {
      const result = await call<{ invited: number }>(base, 'PUT', { members });
      toast('success', 'Folder shared', result.invited ? `${result.invited} ${result.invited === 1 ? 'person was' : 'people were'} invited.` : 'The list was updated. Nobody new was invited.');
      onClose();
    } catch (error) { setProblem((error as Error).message); } finally { setSaving(false); }
  };

  const column = (role: Role) => {
    const list = members.filter((member) => member.role === role);
    const Icon = role === 'reviewer' ? Eye : Pencil;
    const other: Role = role === 'reviewer' ? 'editor' : 'reviewer';
    return (
      <section className={styles.column} data-role={role} aria-label={role === 'reviewer' ? 'Reviewers' : 'Editors'} data-testid={`share-${role}s`}>
        <h3><Icon size={14} />{role === 'reviewer' ? 'Reviewer' : 'Editor'}<small>{role === 'reviewer' ? 'Can look, measure and section' : 'Can change the models'}</small></h3>
        {list.length === 0 && <p className={styles.none}>No one yet.</p>}
        <ul>
          {list.map((member) => (
            <li key={member.email} data-email={member.email}>
              <span className={styles.who} title={member.email}>{member.email}</span>
              {isNew(member) && <span className={styles.badge}>New: invited on Done</span>}
              {manage && (
                <span className={styles.actions}>
                  <Button size="sm" icon={<ArrowLeftRight />} aria-label={`Make ${member.email} ${other === 'editor' ? 'an Editor' : 'a Reviewer'}`} onClick={() => move(member.email, other)}>{other === 'editor' ? 'Make Editor' : 'Make Reviewer'}</Button>
                  <Button size="sm" icon={<UserMinus />} aria-label={`Remove ${member.email}`} onClick={() => remove(member.email)}>Remove</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>
    );
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }} width={640}
      title={`Share “${folder.name}”`}
      description={manage ? 'People see the live documents in this folder and the folders inside it, never a copy. Add people, choose Reviewer or Editor, then press Done to invite the new ones.' : undefined}
      footer={manage ? (
        <>
          <Button onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="primary" id="share-done" onClick={() => { void done(); }} disabled={saving}>{saving ? 'Saving…' : fresh ? `Done · invite ${fresh}` : 'Done'}</Button>
        </>
      ) : <Button onClick={onClose}>Close</Button>}>
      {failed ? <p role="alert" className={styles.problem}>{failed}</p> : !state ? <Spinner /> : !manage ? (
        <p className={styles.note} data-testid="share-readonly">
          This folder was shared with you as {state.role === 'editor' ? 'an Editor' : 'a Reviewer'}. Only its owner changes who it is shared with.
        </p>
      ) : (
        <>
          <form className={styles.add} onSubmit={(event) => { event.preventDefault(); void add(); }}>
            <input ref={input} type="email" inputMode="email" autoComplete="off" placeholder="Email address" aria-label="Email address to share with" value={email} onChange={(event) => { setEmail(event.target.value); setProblem(null); }} />
            <Button type="submit" icon={<Plus />} disabled={!email.trim() || checking} id="share-add">{checking ? 'Checking…' : 'Add'}</Button>
          </form>
          {problem && <p role="alert" className={styles.problem} data-testid="share-problem">{problem}</p>}
          <div className={styles.columns}>{column('reviewer')}{column('editor')}</div>
        </>
      )}
    </Dialog>
  );
}
