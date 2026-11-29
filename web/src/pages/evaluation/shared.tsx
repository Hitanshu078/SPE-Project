import { SheetStatus, type SheetCounts } from '@yoursarthi/contracts';
import { Badge, type Tone } from '../../components/ui';

export const SHEET_STATUS_LABELS: Record<SheetStatus, string> = {
  UPLOADED: 'Uploaded',
  QUEUED: 'Queued',
  PROCESSING: 'Evaluating',
  EVALUATED: 'Evaluated',
  NEEDS_REVIEW: 'Needs review',
  FAILED: 'Failed',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
};

export const SHEET_STATUS_TONES: Record<SheetStatus, Tone> = {
  UPLOADED: 'neutral',
  QUEUED: 'neutral',
  PROCESSING: 'accent',
  EVALUATED: 'success',
  NEEDS_REVIEW: 'warning',
  FAILED: 'danger',
  APPROVED: 'success',
  REJECTED: 'danger',
};

export const SHEET_STATUSES = Object.values(SheetStatus);

export function SheetStatusBadge({ status }: { status: SheetStatus }) {
  return <Badge tone={SHEET_STATUS_TONES[status]}>{SHEET_STATUS_LABELS[status]}</Badge>;
}

/** Sheets still moving through the pipeline (the page keeps refreshing while any exist). */
export function activeCount(counts: SheetCounts): number {
  return counts.QUEUED + counts.PROCESSING;
}

/** Sheets that have an AI result or a final decision. */
export function doneCount(counts: SheetCounts): number {
  return counts.EVALUATED + counts.NEEDS_REVIEW + counts.FAILED + counts.APPROVED + counts.REJECTED;
}

/**
 * A segmented bar: approved, evaluated, needs review, failed, in progress, waiting. Each segment
 * is labelled for screen readers by the summary text next to it.
 */
export function ProgressBar({ counts }: { counts: SheetCounts }) {
  if (counts.total === 0) return <div className="progress" aria-hidden="true" />;
  const segments: [string, number][] = [
    ['progress__seg--approved', counts.APPROVED],
    ['progress__seg--evaluated', counts.EVALUATED],
    ['progress__seg--review', counts.NEEDS_REVIEW],
    ['progress__seg--failed', counts.FAILED + counts.REJECTED],
    ['progress__seg--active', counts.PROCESSING + counts.QUEUED],
  ];
  return (
    <div className="progress" aria-hidden="true">
      {segments.map(([cls, n]) =>
        n > 0 ? (
          <span
            key={cls}
            className={`progress__seg ${cls}`}
            style={{ width: `${(n / counts.total) * 100}%` }}
          />
        ) : null,
      )}
    </div>
  );
}

export function countsSummary(counts: SheetCounts): string {
  if (counts.total === 0) return 'No sheets uploaded yet';
  const parts = [
    `${doneCount(counts)} of ${counts.total} evaluated`,
    counts.NEEDS_REVIEW > 0 && `${counts.NEEDS_REVIEW} need review`,
    counts.FAILED > 0 && `${counts.FAILED} failed`,
    counts.APPROVED > 0 && `${counts.APPROVED} approved`,
    activeCount(counts) > 0 && `${activeCount(counts)} in progress`,
    counts.UPLOADED > 0 && `${counts.UPLOADED} not started`,
  ].filter(Boolean);
  return parts.join(' · ');
}

export function percent(value: number | null): string {
  return value === null ? '–' : `${Math.round(value * 100)}%`;
}
