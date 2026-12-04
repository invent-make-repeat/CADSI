import { Eye, Pencil } from 'lucide-react';
import { Tip } from '@/ui';
import { toast, useApp } from '@/state/store';
import { setReviewMode, useReview } from '@/review/review';
import styles from './TopBar.module.css';

/**
 * Review | Edit, where Share was (it keeps the id share-button). Review removes every control that changes the model;
 * Edit brings them back. A Reviewer of a shared folder stays in Review: Edit is shown, greyed out and disabled.
 * Blue is Review and orange is Edit, each with its label (never colour alone).
 */
export default function ReviewToggle({ compact = false }: { compact?: boolean }) {
  const role = useReview((state) => state.role);
  const reviewing = useApp((state) => state.reviewing);
  const locked = role === 'reviewer';
  return (
    <div id="share-button" className={styles.reviewToggle} role="radiogroup" aria-label="Review or edit" data-compact={compact || undefined}>
      <Tip label="Review" description="Look, measure and section. Every control that changes the model is put away.">
        <button type="button" role="radio" aria-checked={reviewing} data-mode="review" data-selected={reviewing || undefined} className={styles.reviewSegment}
          onClick={() => setReviewMode('review')}>
          <Eye size={14} />{!compact && <span>Review</span>}
        </button>
      </Tip>
      <Tip label="Edit" description={locked ? 'Shared with you as a Reviewer: the folder’s owner can make you an Editor.' : 'Change the model.'}>
        <button type="button" role="radio" aria-checked={!reviewing} aria-disabled={locked || undefined} data-mode="edit" data-selected={!reviewing || undefined}
          data-locked={locked || undefined} className={styles.reviewSegment}
          onClick={() => { if (locked) toast('info', 'You can review this', 'It was shared with you as a Reviewer.'); else setReviewMode('edit'); }}>
          <Pencil size={14} />{!compact && <span>Edit</span>}
        </button>
      </Tip>
    </div>
  );
}

