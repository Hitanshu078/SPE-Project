import {
  RiAddLine,
  RiArrowDownLine,
  RiArrowLeftLine,
  RiArrowUpLine,
  RiCheckLine,
  RiCloseLine,
  RiDeleteBinLine,
  RiEditLine,
  RiSaveLine,
  RiSendPlaneLine,
} from '@remixicon/react';
import {
  type ModerationAction as EventAction,
  type PaperDetail,
  type PaperQuestion,
  type Question,
} from '@yoursarthi/contracts';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { ModerationAction } from '../../api/client';
import { ApiError, describeError } from '../../api/errors';
import { useAuth, useCurrentUser } from '../../auth/AuthProvider';
import {
  Badge,
  Banner,
  Button,
  Card,
  Spinner,
  TextAreaField,
  TextField,
} from '../../components/ui';
import {
  dateTime,
  DIFFICULTY_LABELS,
  DIFFICULTY_TONES,
  excerpt,
  LoadError,
  marksText,
  PAPER_STATUS_LABELS,
  PaperStatusBadge,
  personLabel,
  useLoad,
} from './shared';

const EDITABLE = new Set(['DRAFT', 'CHANGES_REQUESTED']);

const EVENT_LABELS: Record<EventAction, string> = {
  CREATE: 'Created',
  SUBMIT: 'Submitted for moderation',
  APPROVE: 'Approved',
  REQUEST_CHANGES: 'Changes requested',
  REJECT: 'Rejected',
};

export function PaperDetailPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const { data, error, reload, setData } = useLoad(
    () => api.assessment.getPaper(id).then((r) => r.paper),
    [id],
  );

  if (error !== null && data === null) {
    return (
      <div className="page-stack">
        <BackLink />
        {error instanceof ApiError && error.status === 404 ? (
          <Banner tone="warning">This paper does not exist (it may have been deleted).</Banner>
        ) : (
          <LoadError error={error} onRetry={reload} />
        )}
      </div>
    );
  }
  if (data === null) {
    return (
      <Card className="users-loading">
        <Spinner label="Loading paper" />
      </Card>
    );
  }
  return <PaperView key={data.id} paper={data} onChange={setData} onReload={reload} />;
}

function BackLink() {
  return (
    <Link className="back-link" to="/papers">
      <RiArrowLeftLine size={15} aria-hidden="true" />
      Question papers
    </Link>
  );
}

function PaperView({
  paper,
  onChange,
  onReload,
}: {
  paper: PaperDetail;
  onChange: (paper: PaperDetail) => void;
  onReload: () => void;
}) {
  const { api } = useAuth();
  const me = useCurrentUser();
  const navigate = useNavigate();
  const isAuthor = paper.createdBy === me.id;
  const canEdit = (isAuthor || me.role === 'ADMIN') && EDITABLE.has(paper.status);
  const canModerate = !isAuthor && paper.status === 'SUBMITTED';

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [commentError, setCommentError] = useState<string | undefined>();
  const [editingQuestions, setEditingQuestions] = useState(false);

  async function run(label: string, task: () => Promise<PaperDetail | null>, success?: string) {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const updated = await task();
      if (updated) onChange(updated);
      if (success) setNotice(success);
      return true;
    } catch (caught) {
      setError(caught);
      // The paper may have moved on (e.g. someone else moderated it): show the current state.
      if (caught instanceof ApiError && caught.status === 409) onReload();
      return false;
    } finally {
      setBusy(null);
    }
  }

  const moderate = (action: ModerationAction, success: string) => {
    if ((action === 'request-changes' || action === 'reject') && !comment.trim()) {
      setCommentError('Explain what needs to change');
      return;
    }
    setCommentError(undefined);
    void run(
      action,
      () => api.assessment.moderate(paper.id, action, comment).then((r) => r.paper),
      success,
    ).then((ok) => {
      if (ok) setComment('');
    });
  };

  const latestDecision = [...paper.events]
    .reverse()
    .find((e) => e.action === 'REQUEST_CHANGES' || e.action === 'REJECT');

  return (
    <div className="page-stack page-stack--wide">
      <BackLink />

      <Card>
        <div className="paper-header">
          <div>
            <h2 className="paper-header__title">{paper.title}</h2>
            <p className="toolbar__subtitle">
              {paper.courseCode} · {paper.questionCount} question
              {paper.questionCount === 1 ? '' : 's'} · {marksText(paper.totalMarks)}
              {paper.durationMinutes ? ` · ${paper.durationMinutes} minutes` : ''} · by{' '}
              {personLabel(paper.createdBy, me.id)}
            </p>
          </div>
          <PaperStatusBadge status={paper.status} />
        </div>
        {paper.instructions && <p className="paper-instructions">{paper.instructions}</p>}
        {paper.status === 'CHANGES_REQUESTED' && latestDecision?.comment && (
          <Banner tone="warning">
            <strong>Moderator feedback:</strong> {latestDecision.comment}
          </Banner>
        )}
        {paper.status === 'APPROVED' && (
          <Banner tone="success">
            Approved and frozen: these questions are exactly what evaluation will grade against,
            even if the questions are edited later.
          </Banner>
        )}
      </Card>

      {error !== null && <Banner tone="error">{describeError(error)}</Banner>}
      {notice && <Banner tone="success">{notice}</Banner>}

      {canEdit && (
        <DetailsEditor
          paper={paper}
          busy={busy !== null}
          onSave={(input) =>
            run(
              'details',
              () => api.assessment.updatePaper(paper.id, input).then((r) => r.paper),
              'Details saved',
            )
          }
        />
      )}

      {editingQuestions ? (
        <QuestionPicker
          paper={paper}
          onCancel={() => {
            setEditingQuestions(false);
          }}
          onSave={async (ids) => {
            const ok = await run(
              'questions',
              () => api.assessment.setPaperQuestions(paper.id, ids).then((r) => r.paper),
              'Questions saved',
            );
            if (ok) setEditingQuestions(false);
          }}
          saving={busy === 'questions'}
        />
      ) : (
        <Card>
          <div className="section-header">
            <h3 className="card-title">Questions</h3>
            {canEdit && (
              <Button
                variant="ghost"
                icon={RiEditLine}
                onClick={() => {
                  setEditingQuestions(true);
                }}
              >
                Choose questions
              </Button>
            )}
          </div>
          {paper.questions.length === 0 ? (
            <p className="card-text">
              No questions yet.{canEdit ? ' Choose some from the question bank.' : ''}
            </p>
          ) : (
            <ol className="paper-questions">
              {paper.questions.map((q) => (
                <PaperQuestionItem key={q.questionId} question={q} />
              ))}
            </ol>
          )}
        </Card>
      )}

      {canEdit && (
        <Card>
          <h3 className="card-title">Moderation</h3>
          <p className="card-text">
            When the paper is ready, submit it. A colleague (or an administrator) reviews it; you
            cannot edit it while it is under review.
          </p>
          <div className="form-actions">
            <Button
              variant="primary"
              icon={RiSendPlaneLine}
              loading={busy === 'submit'}
              disabled={busy !== null || paper.questions.length === 0}
              onClick={() => {
                moderate('submit', 'Submitted for moderation');
              }}
            >
              Submit for moderation
            </Button>
            {paper.status === 'DRAFT' && paper.submittedAt === null && (
              <Button
                variant="danger"
                icon={RiDeleteBinLine}
                disabled={busy !== null}
                onClick={() => {
                  void run('delete', async () => {
                    await api.assessment.deletePaper(paper.id);
                    void navigate('/papers', { replace: true });
                    return null;
                  });
                }}
              >
                Delete draft
              </Button>
            )}
          </div>
        </Card>
      )}

      {canModerate && (
        <Card>
          <h3 className="card-title">Review this paper</h3>
          <p className="card-text">
            Check each question, its marks, model answer and rubric, then decide.
          </p>
          <TextAreaField
            label="Comment for the author"
            hint="Required when requesting changes or rejecting"
            rows={3}
            maxLength={2000}
            value={comment}
            error={commentError}
            onChange={(e) => {
              setComment(e.target.value);
            }}
          />
          <div className="form-actions">
            <Button
              variant="primary"
              icon={RiCheckLine}
              loading={busy === 'approve'}
              disabled={busy !== null}
              onClick={() => {
                moderate('approve', 'Paper approved');
              }}
            >
              Approve
            </Button>
            <Button
              variant="ghost"
              icon={RiEditLine}
              loading={busy === 'request-changes'}
              disabled={busy !== null}
              onClick={() => {
                moderate('request-changes', 'Changes requested');
              }}
            >
              Request changes
            </Button>
            <Button
              variant="danger"
              icon={RiCloseLine}
              loading={busy === 'reject'}
              disabled={busy !== null}
              onClick={() => {
                moderate('reject', 'Paper rejected');
              }}
            >
              Reject
            </Button>
          </div>
        </Card>
      )}
      {isAuthor && paper.status === 'SUBMITTED' && (
        <Banner tone="info">Waiting for a colleague to moderate this paper.</Banner>
      )}

      <Card>
        <h3 className="card-title">History</h3>
        <ol className="timeline" aria-label="Moderation history">
          {paper.events.map((e) => (
            <li key={e.id} className="timeline__item">
              <div className="timeline__head">
                <strong>{EVENT_LABELS[e.action]}</strong>
                <span className="table__muted">
                  {personLabel(e.actorId, me.id)} · {dateTime.format(new Date(e.createdAt))}
                </span>
              </div>
              {e.fromStatus && (
                <div className="timeline__meta">
                  {PAPER_STATUS_LABELS[e.fromStatus]} → {PAPER_STATUS_LABELS[e.toStatus]}
                </div>
              )}
              {e.comment && <blockquote className="timeline__comment">{e.comment}</blockquote>}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}

function PaperQuestionItem({ question: q }: { question: PaperQuestion }) {
  return (
    <li className="paper-question">
      <div className="paper-question__head">
        <span className="paper-question__text">{q.text}</span>
        <span className="paper-question__marks">{marksText(q.maxMarks)}</span>
      </div>
      <div className="paper-question__tags">
        <Badge>{q.coCode}</Badge>
        <Badge tone="accent">{q.bloomLevel}</Badge>
        <Badge tone={DIFFICULTY_TONES[q.difficulty]}>{DIFFICULTY_LABELS[q.difficulty]}</Badge>
      </div>
      <details className="paper-question__details">
        <summary>Model answer and rubric</summary>
        <p className="paper-question__answer">{q.modelAnswer || 'No model answer provided.'}</p>
        {q.rubric.length > 0 && (
          <ul className="paper-question__rubric">
            {q.rubric.map((c, i) => (
              <li key={i}>
                {c.criterion} <span className="table__muted">({marksText(c.marks)})</span>
              </li>
            ))}
          </ul>
        )}
      </details>
    </li>
  );
}

function DetailsEditor({
  paper,
  busy,
  onSave,
}: {
  paper: PaperDetail;
  busy: boolean;
  onSave: (input: {
    title: string;
    instructions: string;
    durationMinutes: number | null;
  }) => Promise<boolean>;
}) {
  const [title, setTitle] = useState(paper.title);
  const [instructions, setInstructions] = useState(paper.instructions);
  const [duration, setDuration] = useState(
    paper.durationMinutes ? String(paper.durationMinutes) : '',
  );
  const dirty =
    title !== paper.title ||
    instructions !== paper.instructions ||
    duration !== (paper.durationMinutes ? String(paper.durationMinutes) : '');

  return (
    <Card>
      <form
        className="form-grid"
        aria-label="Paper details"
        onSubmit={(e) => {
          e.preventDefault();
          void onSave({ title, instructions, durationMinutes: duration ? Number(duration) : null });
        }}
      >
        <h3 className="card-title form-grid__full">Details</h3>
        <TextField
          label="Title"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
          }}
        />
        <TextField
          label="Duration (minutes)"
          type="number"
          min={1}
          max={600}
          value={duration}
          onChange={(e) => {
            setDuration(e.target.value);
          }}
        />
        <TextAreaField
          className="form-grid__full"
          label="Instructions for students"
          rows={3}
          value={instructions}
          onChange={(e) => {
            setInstructions(e.target.value);
          }}
        />
        <div className="form-actions form-grid__full">
          <Button type="submit" variant="ghost" icon={RiSaveLine} disabled={!dirty || busy}>
            Save details
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Pick and order the paper's questions from the bank (same course only). */
function QuestionPicker({
  paper,
  onCancel,
  onSave,
  saving,
}: {
  paper: PaperDetail;
  onCancel: () => void;
  onSave: (questionIds: string[]) => Promise<void>;
  saving: boolean;
}) {
  const { api } = useAuth();
  const [selected, setSelected] = useState<{ id: string; text: string; maxMarks: number }[]>(
    paper.questions.map((q) => ({ id: q.questionId, text: q.text, maxMarks: q.maxMarks })),
  );
  const [search, setSearch] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const bank = useLoad(
    () =>
      api.assessment.listQuestions({
        courseCode: paper.courseCode,
        pageSize: 100,
        ...(submittedSearch && { search: submittedSearch }),
      }),
    [paper.courseCode, submittedSearch],
  );

  const chosen = new Set(selected.map((s) => s.id));
  const total = selected.reduce((t, s) => t + s.maxMarks, 0);
  const move = (index: number, delta: number) => {
    const next = [...selected];
    const [item] = next.splice(index, 1);
    if (item) next.splice(index + delta, 0, item);
    setSelected(next);
  };
  const add = (q: Question) => {
    setSelected((s) => [...s, { id: q.id, text: q.text, maxMarks: q.maxMarks }]);
  };

  return (
    <Card>
      <div className="section-header">
        <h3 className="card-title">Choose questions</h3>
        <span className="table__muted" aria-live="polite">
          {selected.length} selected · {marksText(total)}
        </span>
      </div>

      <div className="picker">
        <section aria-label="Selected questions">
          <h4 className="picker__heading">In this paper (in order)</h4>
          {selected.length === 0 ? (
            <p className="card-text">Nothing selected yet.</p>
          ) : (
            <ol className="picker__list">
              {selected.map((s, i) => (
                <li key={s.id} className="picker__item">
                  <span className="picker__text">
                    {i + 1}. {excerpt(s.text, 80)}{' '}
                    <span className="table__muted">({marksText(s.maxMarks)})</span>
                  </span>
                  <span className="picker__actions">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move question ${i + 1} up`}
                      disabled={i === 0}
                      onClick={() => {
                        move(i, -1);
                      }}
                    >
                      <RiArrowUpLine size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move question ${i + 1} down`}
                      disabled={i === selected.length - 1}
                      onClick={() => {
                        move(i, 1);
                      }}
                    >
                      <RiArrowDownLine size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Remove question ${i + 1}`}
                      onClick={() => {
                        setSelected(selected.filter((x) => x.id !== s.id));
                      }}
                    >
                      <RiCloseLine size={15} />
                    </button>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section aria-label="Question bank">
          <h4 className="picker__heading">Question bank · {paper.courseCode}</h4>
          <form
            className="picker__search"
            onSubmit={(e) => {
              e.preventDefault();
              setSubmittedSearch(search.trim());
            }}
          >
            <input
              className="input"
              aria-label="Search the question bank"
              placeholder="Search and press Enter"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
            />
          </form>
          {bank.error !== null && <LoadError error={bank.error} onRetry={bank.reload} />}
          {bank.data === null && bank.error === null && <Spinner label="Loading question bank" />}
          {bank.data !== null && (
            <ul className="picker__list">
              {bank.data.questions.length === 0 && (
                <li className="card-text">
                  No questions for {paper.courseCode} yet.{' '}
                  <Link to="/questions/new">Create one</Link>.
                </li>
              )}
              {bank.data.questions.map((q) => (
                <li key={q.id} className="picker__item">
                  <span className="picker__text">
                    {excerpt(q.text, 80)}{' '}
                    <span className="table__muted">
                      ({q.coCode} · {q.bloomLevel} · {marksText(q.maxMarks)})
                    </span>
                  </span>
                  <Button
                    variant="ghost"
                    icon={RiAddLine}
                    disabled={chosen.has(q.id)}
                    onClick={() => {
                      add(q);
                    }}
                    aria-label={`Add: ${excerpt(q.text, 60)}`}
                  >
                    {chosen.has(q.id) ? 'Added' : 'Add'}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="form-actions">
        <Button
          variant="primary"
          icon={RiSaveLine}
          loading={saving}
          onClick={() => void onSave(selected.map((s) => s.id))}
        >
          Save questions
        </Button>
        <Button variant="ghost" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Card>
  );
}
