/**
 * Hosted CAD SI feedback panel (the toolbar's feedback icon). "Send feedback": a required type (Bug or Enhancement), a
 * title, a description, and an optional context (page, document id, app version, browser) shown exactly as it is sent.
 * The reports list: a person sees their own reports and what became of each; the workspace owner sees everyone's,
 * filters by type and status, and approves or declines. Approving only records the decision; the owner's agent reads
 * approved reports when asked. Nothing from a design (geometry, files, exports) can be attached.
 */
import { useEffect } from 'react';
import { AlertTriangle, Ban, Bug, Check, CheckCircle2, CircleDot, Lightbulb, MessageSquarePlus, Send } from 'lucide-react';
import { Button, Dialog, Segmented, Spinner } from '@/ui';
import { set } from '@/state/store';
import ui from '@/ui/ui.module.css';
import styles from './StudioFeedbackDialog.module.css';
import {
  DESCRIPTION_MAX, STATUS_LABEL, TITLE_MAX, TYPES, TYPE_LABEL, contextLines, ownerActions, shortDate, statusNote,
  type FeedbackDraft, type FeedbackItem, type FeedbackStatus, type FeedbackType,
} from './studioFeedbackCore';
import { currentContext, decideFeedback, refreshFeedback, refreshWaiting, submitDraft, useStudioFeedback, type FeedbackTab } from './studioFeedback';

const TYPE_ICON = { bug: Bug, enhancement: Lightbulb } as const;
const STATUS_ICON = { new: CircleDot, approved: CheckCircle2, declined: Ban } as const;
const TYPE_HINT: Record<FeedbackType, string> = { bug: 'Something is broken or wrong', enhancement: 'An idea to make it better' };

export function TypeBadge({ type }: { type: FeedbackType }) {
  const Icon = TYPE_ICON[type];
  return <span className={styles.badge} data-kind={type}><Icon size={12} aria-hidden />{TYPE_LABEL[type]}</span>;
}
export function StatusBadge({ status }: { status: FeedbackStatus }) {
  const Icon = STATUS_ICON[status];
  return <span className={styles.badge} data-kind={status}><Icon size={12} aria-hidden />{STATUS_LABEL[status]}</span>;
}

function SendForm() {
  const { draft, withContext, sending, sendError } = useStudioFeedback();
  const setDraft = (next: FeedbackDraft) => useStudioFeedback.setState({ draft: next, sendError: '' });
  const context = contextLines(currentContext());
  return (
    <form className={styles.form} id="feedback-form" onSubmit={(event) => { event.preventDefault(); void submitDraft(); }}>
      <fieldset className={styles.field} aria-required>
        <legend>Type <em>(required)</em></legend>
        <div className={styles.types} role="radiogroup" aria-label="Type of feedback" id="feedback-type">
          {TYPES.map((type) => {
            const Icon = TYPE_ICON[type];
            return (
              <button key={type} type="button" role="radio" aria-checked={draft.type === type} data-type={type} className={styles.choice}
                disabled={sending} onClick={() => setDraft({ ...draft, type })}>
                <Icon size={16} aria-hidden />
                <span>{TYPE_LABEL[type]}<small>{TYPE_HINT[type]}</small></span>
                <Check size={14} className={styles.tick} aria-hidden />
              </button>
            );
          })}
        </div>
      </fieldset>
      <label className={styles.field}>
        Title
        <input className={ui.input} id="feedback-title" value={draft.title} maxLength={TITLE_MAX} disabled={sending} autoComplete="off"
          placeholder={draft.type === 'enhancement' ? 'What would you like to see?' : 'What went wrong?'}
          onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
      </label>
      <label className={styles.field}>
        Description
        <textarea className={`${ui.input} ${styles.text}`} id="feedback-description" rows={6} value={draft.description} maxLength={DESCRIPTION_MAX} disabled={sending}
          placeholder={draft.type === 'enhancement' ? 'What it should do, and how you’d use it' : 'What you did, what happened, and what you expected'}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
        <span className={styles.count}>{draft.description.length.toLocaleString()} / {DESCRIPTION_MAX.toLocaleString()}</span>
      </label>
      <div className={styles.disclosure}>
        <label className={styles.check}>
          <input type="checkbox" id="feedback-include-context" checked={withContext} disabled={sending}
            onChange={(event) => useStudioFeedback.setState({ withContext: event.target.checked })} />
          <span>Include where I am: page, document id, app version and browser</span>
        </label>
        <details open={withContext}>
          <summary>{withContext ? 'What’s sent with your report' : 'Nothing but your text is sent'}</summary>
          {withContext && (
            <dl className={styles.facts} id="feedback-context">
              {context.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
            </dl>
          )}
          <p className={styles.muted}>Never your designs, geometry, files or exports.</p>
        </details>
      </div>
      {sendError && <div className={styles.error} role="alert"><AlertTriangle size={15} aria-hidden /><span>{sendError}</span></div>}
    </form>
  );
}

function ReportCard({ item, owner, busy }: { item: FeedbackItem; owner: boolean; busy: boolean }) {
  const actions = ownerActions(item);
  const lines = contextLines(item.context);
  return (
    <li className={styles.item} data-status={item.status} data-type={item.type} data-id={item.id}>
      <div className={styles.head}>
        <TypeBadge type={item.type} />
        <span className={styles.title}>{item.title}</span>
        <StatusBadge status={item.status} />
      </div>
      <div className={styles.meta}>
        <span>{shortDate(item.created_at)}</span>
        {owner && item.reporter && <span>From {item.reporter}</span>}
        <span>{statusNote(item)}</span>
      </div>
      <p className={styles.body}>{item.description}</p>
      {lines.length > 0 && (
        <details className={styles.more}>
          <summary>Sent with it</summary>
          <dl>{lines.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
        </details>
      )}
      {owner && (
        <div className={styles.actions}>
          <Button size="sm" icon={<Check size={13} aria-hidden />} disabled={busy || !actions.approve} onClick={() => void decideFeedback(item.id, 'approve')}>Approve</Button>
          <Button size="sm" icon={<Ban size={13} aria-hidden />} disabled={busy || !actions.decline} onClick={() => void decideFeedback(item.id, 'decline')}>Decline</Button>
        </div>
      )}
    </li>
  );
}

function Reports() {
  const { owner, reports, loading, error, typeFilter, statusFilter, deciding } = useStudioFeedback();
  const filtered = typeFilter !== 'all' || statusFilter !== 'all';
  return (
    <>
      {owner && (
        <div className={styles.filters}>
          <label>Type
            <Segmented size="sm" value={typeFilter} onChange={(value) => { useStudioFeedback.setState({ typeFilter: value }); void refreshFeedback(); }}
              options={[{ value: 'all', label: 'All' }, { value: 'bug', label: 'Bug', icon: <Bug size={12} aria-hidden /> }, { value: 'enhancement', label: 'Enhancement', icon: <Lightbulb size={12} aria-hidden /> }]} />
          </label>
          <label>Status
            <Segmented size="sm" value={statusFilter} onChange={(value) => { useStudioFeedback.setState({ statusFilter: value }); void refreshFeedback(); }}
              options={[{ value: 'all', label: 'All' }, { value: 'new', label: 'New' }, { value: 'approved', label: 'Approved' }, { value: 'declined', label: 'Declined' }]} />
          </label>
        </div>
      )}
      {error && <div className={styles.error} role="alert"><AlertTriangle size={15} aria-hidden /><span>{error}</span></div>}
      {!reports && loading ? <div className={styles.empty}><Spinner size={14} /></div>
        : !reports?.length ? <div className={styles.empty} id="feedback-empty">{filtered ? 'No reports match these filters.' : owner ? 'No reports yet.' : 'You haven’t sent any feedback yet.'}</div>
        : <ul className={styles.list} id="feedback-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {reports.map((item) => <ReportCard key={item.id} item={item} owner={!!owner} busy={deciding !== null} />)}
        </ul>}
      {owner && <p className={styles.muted}>Approving only adds a report to the agent’s queue. Nothing starts until you ask for it.</p>}
    </>
  );
}

export default function StudioFeedbackDialog({ open }: { open: boolean }) {
  const { tab, owner, waiting, sending } = useStudioFeedback();
  useEffect(() => { if (open) void refreshFeedback(); }, [open]);
  const close = () => { set({ dialog: null }); void refreshWaiting(); };
  const setTab = (value: FeedbackTab) => useStudioFeedback.setState({ tab: value });

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!value) close(); }} width={640} title="Feedback"
      description="Report a bug or suggest an enhancement." icon={<div className={styles.icon}><MessageSquarePlus size={18} /></div>}
      footer={tab === 'send' ? (
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" icon={sending ? <Spinner size={13} /> : <Send size={14} aria-hidden />} disabled={sending} onClick={() => void submitDraft()}>Send feedback</Button>
        </>
      ) : <Button onClick={close}>Close</Button>}>
      <div className={styles.root}>
        <div className={styles.tabs}>
          <Segmented value={tab} onChange={setTab} options={[
            { value: 'send', label: 'Send feedback' },
            { value: 'reports', label: owner ? `All reports${waiting ? ` (${waiting} new)` : ''}` : 'My reports' },
          ]} />
        </div>
        {tab === 'send' ? <SendForm /> : <Reports />}
      </div>
    </Dialog>
  );
}
