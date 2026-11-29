import { RiArrowLeftSLine, RiArrowRightSLine, RiRefreshLine } from '@remixicon/react';
import {
  BLOOM_LEVEL_LABELS,
  BloomLevel,
  Difficulty,
  type Pagination,
  type PaperStatus,
} from '@yoursarthi/contracts';
import { useCallback, useEffect, useState, type DependencyList } from 'react';
import { describeError } from '../../api/errors';
import { Badge, Banner, Button, type Tone } from '../../components/ui';

export const BLOOM_OPTIONS = Object.values(BloomLevel).map((value) => ({
  value,
  label: BLOOM_LEVEL_LABELS[value],
}));

export const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  EASY: 'Easy',
  MEDIUM: 'Medium',
  HARD: 'Hard',
};
export const DIFFICULTY_TONES: Record<Difficulty, Tone> = {
  EASY: 'success',
  MEDIUM: 'warning',
  HARD: 'danger',
};
export const DIFFICULTY_OPTIONS = Object.values(Difficulty).map((value) => ({
  value,
  label: DIFFICULTY_LABELS[value],
}));

export const PAPER_STATUS_LABELS: Record<PaperStatus, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Awaiting moderation',
  CHANGES_REQUESTED: 'Changes requested',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
};
export const PAPER_STATUS_TONES: Record<PaperStatus, Tone> = {
  DRAFT: 'neutral',
  SUBMITTED: 'accent',
  CHANGES_REQUESTED: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
};

export function PaperStatusBadge({ status }: { status: PaperStatus }) {
  return <Badge tone={PAPER_STATUS_TONES[status]}>{PAPER_STATUS_LABELS[status]}</Badge>;
}

/** "4 marks", "1 mark", "2.5 marks". */
export function marksText(marks: number): string {
  return `${marks} ${marks === 1 ? 'mark' : 'marks'}`;
}

export const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});
export const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** "You" for the signed-in user; otherwise a short, stable label for another account. */
export function personLabel(userId: string, meId: string): string {
  return userId === meId ? 'You' : `Staff ${userId.slice(0, 8)}`;
}

interface LoadState<T> {
  key: string;
  data: T | null;
  error: unknown;
}

/**
 * Loads data for the current `deps`, ignoring responses for requests the user has already
 * moved away from, and keeping the last good data on screen while the next request loads.
 */
export function useLoad<T>(load: () => Promise<T>, deps: DependencyList) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LoadState<T> | null>(null);
  const key = `${JSON.stringify(deps)}|${attempt}`;

  useEffect(() => {
    let active = true;
    load().then(
      (data) => {
        if (active) setState({ key, data, error: null });
      },
      (error: unknown) => {
        if (active) setState((prev) => ({ key, data: prev?.data ?? null, error }));
      },
    );
    return () => {
      active = false;
    };
    // `load` is recreated every render; `key` captures everything it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);
  const loading = state?.key !== key;
  return {
    data: state?.data ?? null,
    error: loading ? null : state.error,
    loading,
    reload,
    /** Replace the data locally after a successful mutation. */
    setData: (data: T) => {
      setState({ key, data, error: null });
    },
  };
}

export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <Banner tone="error">
      <div className="banner__row">
        <span>{describeError(error)}</span>
        <Button variant="ghost" icon={RiRefreshLine} onClick={onRetry}>
          Try again
        </Button>
      </div>
    </Banner>
  );
}

export function PaginationBar({
  pagination: { page, pageSize, total, totalPages },
  shown,
  disabled,
  onPage,
}: {
  pagination: Pagination;
  shown: number;
  disabled: boolean;
  onPage: (page: number) => void;
}) {
  if (totalPages <= 1) return null;
  const first = (page - 1) * pageSize + 1;
  return (
    <nav className="pagination" aria-label="Pagination">
      <span className="pagination__info">
        Showing {first}–{first + shown - 1} of {total} · Page {page} of {totalPages}
      </span>
      <div className="pagination__buttons">
        <Button
          variant="ghost"
          icon={RiArrowLeftSLine}
          disabled={disabled || page <= 1}
          onClick={() => {
            onPage(page - 1);
          }}
        >
          Previous
        </Button>
        <Button
          variant="ghost"
          disabled={disabled || page >= totalPages}
          onClick={() => {
            onPage(page + 1);
          }}
        >
          Next
          <RiArrowRightSLine size={16} aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}

/** First line of a long text, for table cells. */
export function excerpt(text: string, max = 110): string {
  const line = text.split('\n')[0]?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
