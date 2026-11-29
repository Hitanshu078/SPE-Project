import {
  RiArrowLeftLine,
  RiCheckLine,
  RiCloseLine,
  RiDeleteBinLine,
  RiRestartLine,
  RiSaveLine,
  RiSparklingLine,
} from '@remixicon/react';
import type { ReviewEvent, SheetDetail } from '@yoursarthi/contracts';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, describeError } from '../../api/errors';
import { useAuth, useCurrentUser } from '../../auth/AuthProvider';
import { Badge, Banner, Button, Card, Spinner, TextAreaField } from '../../components/ui';
import { dateTime, LoadError, personLabel, useLoad } from '../assessment/shared';
import { percent, SHEET_STATUS_LABELS, SheetStatusBadge } from './shared';

const REVIEWABLE = new Set(['EVALUATED', 'NEEDS_REVIEW']);
const RETRYABLE = new Set(['FAILED', 'NEEDS_REVIEW', 'EVALUATED', 'REJECTED']);
const DELETABLE = new Set(['UPLOADED', 'FAILED', 'REJECTED']);
const POLL_MS = 4_000;

const EVENT_LABELS: Record<ReviewEvent['action'], string> = {
  OVERRIDE: 'Marks changed',
  APPROVE: 'Approved',
  REJECT: 'Rejected',
  RETRY: 'Sent for re-evaluation',
};

/** /evaluations/sheets/:id: one answer sheet, its AI marks, and the faculty decision. */
export function SheetReviewPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const sheet = useLoad(() => api.evaluations.getSheet(id).then((r) => r.sheet), [id]);

  // While the AI is still working on it, check back every few seconds.
  const pending = sheet.data?.status === 'QUEUED' || sheet.data?.status === 'PROCESSING';
  const { reload } = sheet;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(reload, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [pending, reload]);

  if (sheet.error !== null && sheet.data === null) {
    return (
      <div className="page-stack">
        <Link className="back-link" to="/evaluations">
          <RiArrowLeftLine size={15} aria-hidden="true" />
          AI evaluation
        </Link>
        {sheet.error instanceof ApiError && sheet.error.status === 404 ? (
          <Banner tone="warning">This sheet does not exist (it may have been deleted).</Banner>
        ) : (
          <LoadError error={sheet.error} onRetry={sheet.reload} />
        )}
      </div>
    );
  }
  if (sheet.data === null) {
    return (
      <Card className="users-loading">
        <Spinner label="Loading sheet" />
      </Card>
    );
  }
  return <SheetView key={sheet.data.id} sheet={sheet.data} onChange={sheet.setData} />;
}

/** Fetches the uploaded file with the access token and shows it inline. */
function SheetFile({ sheet }: { sheet: SheetDetail }) {
  const { api } = useAuth();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let objectUrl: string | null = null;
    let active = true;
    api.evaluations.getSheetFile(sheet.id).then(
      (blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      },
      (caught: unknown) => {
        if (active) setError(caught);
      },
    );
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, sheet.id]);

  if (error !== null)
    return <Banner tone="error">The file could not be loaded: {describeError(error)}</Banner>;
  if (!url) return <Spinner label="Loading the answer sheet" />;
  return sheet.mimeType === 'application/pdf' ? (
    <iframe className="sheet-file" src={url} title={`Answer sheet of ${sheet.rollNo}`} />
  ) : (
    <img
      className="sheet-file sheet-file--image"
      src={url}
      alt={`Answer sheet of ${sheet.rollNo}`}
    />
  );
}

interface Edit {
  marks: string;
  feedback: string;
}

function SheetView({
  sheet,
  onChange,
}: {
  sheet: SheetDetail;
  onChange: (s: SheetDetail) => void;
}) {
  const { api } = useAuth();
  const me = useCurrentUser();
  const navigate = useNavigate();
  const reviewable = REVIEWABLE.has(sheet.status);

  // Edits belong to the server version they were made on: when a newer version arrives (after a
  // save, approval or refresh), the form shows its values again.
  const fromServer = (): Record<string, Edit> =>
    Object.fromEntries(
      sheet.results.map((r) => [
        r.questionId,
        { marks: String(r.marksAwarded), feedback: r.feedback },
      ]),
    );
  const [draft, setDraft] = useState<{ version: string; values: Record<string, Edit> }>(() => ({
    version: sheet.updatedAt,
    values: fromServer(),
  }));
  const edits = draft.version === sheet.updatedAt ? draft.values : fromServer();
  const setEdit = (questionId: string, edit: Edit) => {
    setDraft({ version: sheet.updatedAt, values: { ...edits, [questionId]: edit } });
  };
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState('');

  const changed = sheet.results.filter((r) => {
    const e = edits[r.questionId];
    return e && (Number(e.marks) !== r.marksAwarded || e.feedback.trim() !== r.feedback);
  });
  const invalid = sheet.results.filter((r) => {
    const raw = edits[r.questionId]?.marks ?? '';
    const n = Number(raw);
    return (
      raw.trim() === '' ||
      !Number.isFinite(n) ||
      n < 0 ||
      n > r.maxMarks ||
      !Number.isInteger(n * 2)
    );
  });
  const draftTotal = sheet.results.reduce(
    (t, r) => t + (Number(edits[r.questionId]?.marks) || 0),
    0,
  );

  async function run(label: string, task: () => Promise<SheetDetail | null>, success: string) {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const updated = await task();
      if (updated) onChange(updated);
      setNotice(success);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  }

  const saveChanges = () =>
    api.evaluations
      .overrideMarks(
        sheet.id,
        changed.map((r) => {
          const e = edits[r.questionId] ?? { marks: '0', feedback: '' };
          return {
            questionId: r.questionId,
            marksAwarded: Number(e.marks),
            ...(e.feedback.trim() !== r.feedback &&
              e.feedback.trim() && { feedback: e.feedback.trim() }),
          };
        }),
      )
      .then((res) => res.sheet);

  return (
    <div className="page-stack page-stack--wide">
      <Link className="back-link" to={`/evaluations/${sheet.batchId}`}>
        <RiArrowLeftLine size={15} aria-hidden="true" />
        Back to the batch
      </Link>

      <Card>
        <div className="paper-header">
          <div>
            <h2 className="paper-header__title mono">{sheet.rollNo}</h2>
            <p className="toolbar__subtitle">
              {sheet.totalMarks === null
                ? 'Not evaluated yet'
                : `${sheet.totalMarks} / ${sheet.maxMarks} marks`}
              {sheet.evaluatedBy && ` · graded by ${sheet.evaluatedBy}`}
              {sheet.evaluatedAt && ` · ${dateTime.format(new Date(sheet.evaluatedAt))}`}
            </p>
          </div>
          <SheetStatusBadge status={sheet.status} />
        </div>
        {sheet.status === 'NEEDS_REVIEW' && sheet.lastError && (
          <Banner tone="warning">
            <strong>Check before approving:</strong> {sheet.lastError}
          </Banner>
        )}
        {sheet.status === 'FAILED' && (
          <Banner tone="error">
            <strong>Evaluation failed:</strong> {sheet.lastError ?? 'unknown error'}. You can retry
            it.
          </Banner>
        )}
        {(sheet.status === 'QUEUED' || sheet.status === 'PROCESSING') && (
          <Banner tone="info">
            {SHEET_STATUS_LABELS[sheet.status]}… this page refreshes automatically.
          </Banner>
        )}
        {sheet.status === 'APPROVED' && (
          <Banner tone="success">
            Approved. These marks are final and have been sent to results.
          </Banner>
        )}
      </Card>

      {error !== null && <Banner tone="error">{describeError(error)}</Banner>}
      {notice && <Banner tone="success">{notice}</Banner>}

      <div className="review-layout">
        <Card className="review-layout__file">
          <h3 className="card-title">Answer sheet</h3>
          <SheetFile sheet={sheet} />
        </Card>

        <Card className="review-layout__marks">
          <div className="section-header">
            <h3 className="card-title">Marks</h3>
            {sheet.results.length > 0 && (
              <span className="table__muted" aria-live="polite">
                Total {draftTotal} / {sheet.maxMarks}
              </span>
            )}
          </div>
          {sheet.results.length === 0 ? (
            <p className="card-text">No marks yet.</p>
          ) : (
            <ol className="marks-list">
              {sheet.results.map((r) => {
                const e = edits[r.questionId] ?? { marks: '', feedback: '' };
                const bad = invalid.includes(r);
                return (
                  <li key={r.questionId} className="marks-item">
                    <div className="marks-item__head">
                      <strong>Question {r.position}</strong>
                      <span className="marks-item__tags">
                        <Badge>{r.coCode}</Badge>
                        <Badge
                          tone={r.source === 'AI' ? 'accent' : 'success'}
                          icon={r.source === 'AI' ? RiSparklingLine : undefined}
                        >
                          {r.source === 'AI' ? 'AI' : 'Faculty'}
                        </Badge>
                        {r.illegible && <Badge tone="warning">Illegible</Badge>}
                        <span className="table__muted" title="AI confidence">
                          {percent(r.confidence)}
                        </span>
                      </span>
                    </div>
                    <div className="marks-item__row">
                      <span className="marks-item__marks">
                        <input
                          aria-label={`Marks for question ${r.position}`}
                          className="input"
                          type="number"
                          min={0}
                          max={r.maxMarks}
                          step={0.5}
                          value={e.marks}
                          disabled={!reviewable || busy !== null}
                          aria-invalid={bad || undefined}
                          onChange={(ev) => {
                            setEdit(r.questionId, { ...e, marks: ev.target.value });
                          }}
                        />
                        <span className="table__muted">/ {r.maxMarks}</span>
                      </span>
                      {r.aiMarks !== null && (
                        <span className="table__muted">AI suggested {r.aiMarks}</span>
                      )}
                    </div>
                    <TextAreaField
                      label={`Feedback for question ${r.position}`}
                      rows={2}
                      maxLength={1000}
                      value={e.feedback}
                      disabled={!reviewable || busy !== null}
                      onChange={(ev) => {
                        setEdit(r.questionId, { ...e, feedback: ev.target.value });
                      }}
                    />
                  </li>
                );
              })}
            </ol>
          )}

          {reviewable && (
            <>
              {invalid.length > 0 && (
                <p className="field__error">
                  Marks must be between 0 and the question maximum, in steps of 0.5.
                </p>
              )}
              <div className="form-actions">
                <Button
                  variant="ghost"
                  icon={RiSaveLine}
                  loading={busy === 'save'}
                  disabled={busy !== null || changed.length === 0 || invalid.length > 0}
                  onClick={() => void run('save', saveChanges, 'Marks saved')}
                >
                  Save changes{changed.length > 0 ? ` (${changed.length})` : ''}
                </Button>
                <Button
                  variant="primary"
                  icon={RiCheckLine}
                  loading={busy === 'approve'}
                  disabled={busy !== null || invalid.length > 0}
                  onClick={() =>
                    void run(
                      'approve',
                      async () => {
                        // Unsaved edits are saved first, so what is approved is what is on screen.
                        if (changed.length > 0) await saveChanges();
                        return (await api.evaluations.approveSheet(sheet.id)).sheet;
                      },
                      'Sheet approved',
                    )
                  }
                >
                  {changed.length > 0 ? 'Save and approve' : 'Approve'}
                </Button>
                <Button
                  variant="danger"
                  icon={RiCloseLine}
                  disabled={busy !== null}
                  onClick={() => {
                    setRejecting(true);
                  }}
                >
                  Reject
                </Button>
              </div>
              {rejecting && (
                <div className="reject-box">
                  <TextAreaField
                    label="Why is this sheet rejected?"
                    hint="For example: wrong student, unreadable scan, malpractice"
                    rows={2}
                    maxLength={2000}
                    value={comment}
                    onChange={(ev) => {
                      setComment(ev.target.value);
                    }}
                  />
                  <div className="form-actions">
                    <Button
                      variant="danger"
                      loading={busy === 'reject'}
                      disabled={busy !== null || !comment.trim()}
                      onClick={() =>
                        void run(
                          'reject',
                          async () =>
                            (await api.evaluations.rejectSheet(sheet.id, comment.trim())).sheet,
                          'Sheet rejected',
                        )
                      }
                    >
                      Confirm rejection
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setRejecting(false);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}

          {(RETRYABLE.has(sheet.status) || DELETABLE.has(sheet.status)) && (
            <div className="form-actions form-actions--secondary">
              {RETRYABLE.has(sheet.status) && (
                <Button
                  variant="ghost"
                  icon={RiRestartLine}
                  loading={busy === 'retry'}
                  disabled={busy !== null}
                  onClick={() =>
                    void run(
                      'retry',
                      async () => (await api.evaluations.retrySheet(sheet.id)).sheet,
                      'Sent for re-evaluation',
                    )
                  }
                >
                  Re-evaluate with AI
                </Button>
              )}
              {DELETABLE.has(sheet.status) && (
                <Button
                  variant="danger"
                  icon={RiDeleteBinLine}
                  disabled={busy !== null}
                  onClick={() =>
                    void run(
                      'delete',
                      async () => {
                        await api.evaluations.deleteSheet(sheet.id);
                        void navigate(`/evaluations/${sheet.batchId}`, { replace: true });
                        return null;
                      },
                      'Sheet deleted',
                    )
                  }
                >
                  Delete sheet
                </Button>
              )}
            </div>
          )}
        </Card>
      </div>

      {sheet.events.length > 0 && (
        <Card>
          <h3 className="card-title">Review history</h3>
          <ol className="timeline" aria-label="Review history">
            {sheet.events.map((e) => (
              <li key={e.id} className="timeline__item">
                <div className="timeline__head">
                  <strong>{EVENT_LABELS[e.action]}</strong>
                  <span className="table__muted">
                    {personLabel(e.actorId, me.id)} · {dateTime.format(new Date(e.createdAt))}
                  </span>
                </div>
                {describeEvent(e) && <div className="timeline__meta">{describeEvent(e)}</div>}
              </li>
            ))}
          </ol>
        </Card>
      )}
    </div>
  );
}

function describeEvent(event: ReviewEvent): string {
  const details = event.details as {
    changes?: { from?: number; to: number }[];
    comment?: string;
    previousStatus?: string;
  } | null;
  if (event.action === 'OVERRIDE' && details?.changes) {
    return details.changes.map((c) => `${c.from ?? '?'} → ${c.to}`).join(', ');
  }
  if (event.action === 'REJECT' && details?.comment) return details.comment;
  if (event.action === 'RETRY' && details?.previousStatus)
    return `was ${details.previousStatus.toLowerCase()}`;
  return '';
}
