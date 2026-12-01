import { RiAddLine, RiDeleteBinLine, RiEditLine, RiMagicLine } from '@remixicon/react';
import type {
  BatchRubric,
  BatchRubricQuestion,
  RubricScope,
  RubricSource,
  RubricStatus,
} from '@yoursarthi/contracts';
import { useEffect, useState } from 'react';
import { describeError } from '../../api/errors';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Banner, Button, Card, Spinner, type Tone } from '../../components/ui';
import { LoadError, marksText, useLoad } from '../assessment/shared';

const POLL_MS = 3_000;

const SOURCE_LABELS: Record<RubricSource, string> = {
  PAPER: 'From the paper',
  AI: 'AI generated',
  FACULTY: 'Edited by you',
  NONE: 'No rubric',
};
const SOURCE_TONES: Record<RubricSource, Tone> = {
  PAPER: 'neutral',
  AI: 'accent',
  FACULTY: 'success',
  NONE: 'warning',
};
const STATUS_LABELS: Record<RubricStatus, string> = {
  GENERATING: 'Generating',
  READY: 'Ready',
  FAILED: 'Failed',
};
const STATUS_TONES: Record<RubricStatus, Tone> = {
  GENERATING: 'accent',
  READY: 'success',
  FAILED: 'danger',
};

/**
 * Step 1 of rubric-first grading: the AI writes mark-by-mark criteria for every question the
 * paper's rubric leaves open; faculty check and correct them; then every sheet of the batch is
 * graded against the same rubric. Editable until grading starts.
 */
export function RubricCard({
  batchId,
  rubricStatus,
  onChanged,
}: {
  batchId: string;
  /** The batch's rubric status, so the card reloads when the batch does. */
  rubricStatus: RubricStatus;
  /** The rubric changed state: the batch (and its Start button) should reload. */
  onChanged: () => void;
}) {
  const { api } = useAuth();
  const rubric = useLoad(
    () => api.evaluations.getRubric(batchId).then((r) => r.rubric),
    [batchId, rubricStatus],
  );
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  // While the worker writes the rubric, poll until it is done, then refresh the batch.
  const generating = rubric.data?.status === 'GENERATING';
  useEffect(() => {
    if (!generating) return;
    const timer = setInterval(onChanged, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [generating, onChanged]);

  async function act(label: string, task: () => Promise<unknown>) {
    setBusy(label);
    setError(null);
    try {
      await task();
      setEditing(null);
      rubric.reload();
      onChanged();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  }

  const generate = (scope: RubricScope) =>
    void act(`generate-${scope}`, () => api.evaluations.generateRubric(batchId, scope));

  if (rubric.data === null) {
    return (
      <Card>
        <h3 className="card-title">Marking rubric</h3>
        {rubric.error !== null ? (
          <LoadError error={rubric.error} onRetry={rubric.reload} />
        ) : (
          <Spinner label="Loading rubric" />
        )}
      </Card>
    );
  }

  const r: BatchRubric = rubric.data;
  const canChange = !r.locked && busy === null;
  return (
    <Card aria-busy={rubric.loading || generating}>
      <div className="section-header">
        <div>
          <h3 className="card-title">Marking rubric</h3>
          <p className="card-text">
            {r.locked
              ? 'Grading has started: every sheet is marked against this rubric.'
              : 'The AI writes mark-by-mark criteria for questions the paper does not cover. Check them before starting: every sheet is graded against this rubric.'}
          </p>
        </div>
        <div className="batch-header__badges">
          {r.locked && <Badge>Locked</Badge>}
          <Badge tone={STATUS_TONES[r.status]}>{STATUS_LABELS[r.status]}</Badge>
        </div>
      </div>

      {generating && (
        <p className="field__hint" aria-live="polite">
          <Spinner size={14} /> Writing the rubric… the Start button unlocks when it is ready.
          {r.error && ` (${r.error})`}
        </p>
      )}
      {r.status === 'FAILED' && (
        <Banner tone="error">
          {r.error ?? 'Rubric generation failed.'} Generate it again, or write the criteria
          yourself.
        </Banner>
      )}
      {r.status === 'READY' && r.error && <Banner tone="warning">{r.error}</Banner>}
      {error !== null && <Banner tone="error">{describeError(error)}</Banner>}

      <ol className="paper-questions">
        {r.questions.map((q) =>
          editing === q.questionId ? (
            <CriteriaEditor
              key={q.questionId}
              question={q}
              saving={busy === 'save'}
              onCancel={() => {
                setEditing(null);
              }}
              onSave={(criteria) =>
                void act('save', () =>
                  api.evaluations.updateRubric(batchId, [{ questionId: q.questionId, criteria }]),
                )
              }
            />
          ) : (
            <li className="paper-question" key={q.questionId}>
              <div className="paper-question__head">
                <span className="paper-question__text">{q.text}</span>
                <span className="paper-question__marks">{marksText(q.maxMarks)}</span>
              </div>
              <div className="paper-question__tags">
                <Badge tone={SOURCE_TONES[q.source]}>{SOURCE_LABELS[q.source]}</Badge>
                {canChange && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Edit the rubric of question ${q.position}`}
                    onClick={() => {
                      setEditing(q.questionId);
                    }}
                  >
                    <RiEditLine size={16} />
                  </button>
                )}
              </div>
              {q.criteria.length > 0 ? (
                <ul className="paper-question__rubric">
                  {q.criteria.map((c, i) => (
                    <li key={i}>
                      {c.criterion} <span className="table__muted">({marksText(c.marks)})</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="table__muted">No criteria: graded against the model answer.</p>
              )}
            </li>
          ),
        )}
      </ol>

      {!r.locked && (
        <div className="form-actions">
          <Button
            variant="ghost"
            icon={RiMagicLine}
            loading={busy === 'generate-missing'}
            disabled={!canChange || generating}
            onClick={() => {
              generate('missing');
            }}
          >
            Generate missing criteria
          </Button>
          <Button
            variant="ghost"
            icon={RiMagicLine}
            loading={busy === 'generate-all'}
            disabled={!canChange || generating}
            onClick={() => {
              generate('all');
            }}
          >
            Regenerate all
          </Button>
        </div>
      )}
    </Card>
  );
}

function CriteriaEditor({
  question,
  saving,
  onSave,
  onCancel,
}: {
  question: BatchRubricQuestion;
  saving: boolean;
  onSave: (criteria: { criterion: string; marks: number }[]) => void;
  onCancel: () => void;
}) {
  const [rows, setRows] = useState(() =>
    question.criteria.length > 0
      ? question.criteria.map((c) => ({ criterion: c.criterion, marks: String(c.marks) }))
      : [{ criterion: '', marks: String(question.maxMarks) }],
  );
  const total = rows.reduce((t, c) => t + (Number(c.marks) || 0), 0);
  const valid =
    rows.length > 0 &&
    total === question.maxMarks &&
    rows.every(
      (c) => c.criterion.trim() && Number(c.marks) > 0 && Number.isInteger(Number(c.marks) * 2),
    );
  const update = (i: number, field: 'criterion' | 'marks', value: string) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, [field]: value } : r)));
  };

  return (
    <li className="paper-question">
      <div className="paper-question__head">
        <span className="paper-question__text">{question.text}</span>
        <span className="paper-question__marks">{marksText(question.maxMarks)}</span>
      </div>
      <div className="rubric">
        <div className="rubric__header">
          <span className="field__label">Criteria</span>
          <span className={valid ? 'field__hint' : 'field__error'} aria-live="polite">
            Criteria add up to {total} of {question.maxMarks} marks (steps of 0.5)
          </span>
        </div>
        {rows.map((c, i) => (
          <div className="rubric__row" key={i}>
            <input
              className="input"
              aria-label={`Criterion ${i + 1}`}
              placeholder="What earns these marks"
              value={c.criterion}
              onChange={(e) => {
                update(i, 'criterion', e.target.value);
              }}
            />
            <input
              className="input rubric__marks"
              aria-label={`Marks for criterion ${i + 1}`}
              type="number"
              min={0}
              step={0.5}
              value={c.marks}
              onChange={(e) => {
                update(i, 'marks', e.target.value);
              }}
            />
            <button
              type="button"
              className="icon-button"
              aria-label={`Remove criterion ${i + 1}`}
              disabled={rows.length === 1}
              onClick={() => {
                setRows(rows.filter((_, j) => j !== i));
              }}
            >
              <RiDeleteBinLine size={16} />
            </button>
          </div>
        ))}
        <div className="form-actions">
          <Button
            variant="ghost"
            icon={RiAddLine}
            disabled={rows.length >= 8}
            onClick={() => {
              setRows([...rows, { criterion: '', marks: '' }]);
            }}
          >
            Add criterion
          </Button>
          <Button variant="ghost" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!valid || saving}
            onClick={() => {
              onSave(rows.map((c) => ({ criterion: c.criterion.trim(), marks: Number(c.marks) })));
            }}
          >
            Save criteria
          </Button>
        </div>
      </div>
    </li>
  );
}
