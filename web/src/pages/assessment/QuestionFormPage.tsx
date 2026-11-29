import { RiAddLine, RiArrowLeftLine, RiDeleteBinLine, RiSaveLine } from '@remixicon/react';
import { type BloomLevel, type Difficulty, type Question } from '@yoursarthi/contracts';
import { useState, type SyntheticEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { QuestionInput } from '../../api/client';
import { ApiError, describeError } from '../../api/errors';
import { useAuth, useCurrentUser } from '../../auth/AuthProvider';
import {
  Banner,
  Button,
  Card,
  SelectField,
  Spinner,
  TextAreaField,
  TextField,
} from '../../components/ui';
import { BLOOM_OPTIONS, DIFFICULTY_OPTIONS, LoadError, useLoad } from './shared';

interface Draft {
  courseCode: string;
  coCode: string;
  text: string;
  maxMarks: string;
  bloomLevel: BloomLevel;
  difficulty: Difficulty;
  modelAnswer: string;
  rubric: { criterion: string; marks: string }[];
}

const EMPTY: Draft = {
  courseCode: '',
  coCode: '',
  text: '',
  maxMarks: '',
  bloomLevel: 'L2',
  difficulty: 'MEDIUM',
  modelAnswer: '',
  rubric: [],
};

function toDraft(q: Question): Draft {
  return {
    courseCode: q.courseCode,
    coCode: q.coCode,
    text: q.text,
    maxMarks: String(q.maxMarks),
    bloomLevel: q.bloomLevel,
    difficulty: q.difficulty,
    modelAnswer: q.modelAnswer,
    rubric: q.rubric.map((c) => ({ criterion: c.criterion, marks: String(c.marks) })),
  };
}

function toInput(d: Draft): QuestionInput {
  return {
    courseCode: d.courseCode.trim().toUpperCase(),
    coCode: d.coCode.trim().toUpperCase(),
    text: d.text,
    maxMarks: Number(d.maxMarks),
    bloomLevel: d.bloomLevel,
    difficulty: d.difficulty,
    modelAnswer: d.modelAnswer,
    rubric: d.rubric
      .filter((c) => c.criterion.trim() || c.marks.trim())
      .map((c) => ({ criterion: c.criterion, marks: Number(c.marks) })),
  };
}

/** /questions/new and /questions/:id: create or edit one question. */
export function QuestionFormPage() {
  const { id } = useParams();
  const isNew = id === undefined;
  const { api } = useAuth();

  const { data, error, reload } = useLoad(
    () => (isNew ? Promise.resolve(null) : api.assessment.getQuestion(id).then((r) => r.question)),
    [id],
  );

  if (!isNew && error !== null) {
    return (
      <div className="page-stack">
        <BackLink />
        {error instanceof ApiError && error.status === 404 ? (
          <Banner tone="warning">This question does not exist (it may have been deleted).</Banner>
        ) : (
          <LoadError error={error} onRetry={reload} />
        )}
      </div>
    );
  }
  if (!isNew && data === null) {
    return (
      <Card className="users-loading">
        <Spinner label="Loading question" />
      </Card>
    );
  }
  // Keyed by id so switching questions resets the form state.
  return <QuestionForm key={id ?? 'new'} existing={data} />;
}

function BackLink() {
  return (
    <Link className="back-link" to="/questions">
      <RiArrowLeftLine size={15} aria-hidden="true" />
      Question bank
    </Link>
  );
}

function QuestionForm({ existing }: { existing: Question | null }) {
  const { api } = useAuth();
  const me = useCurrentUser();
  const navigate = useNavigate();
  const [draft, setDraft] = useState<Draft>(existing ? toDraft(existing) : EMPTY);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const canChange = !existing || existing.createdBy === me.id || me.role === 'ADMIN';
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setSaved(false);
  };
  const rubricSum = draft.rubric.reduce((t, c) => t + (Number(c.marks) || 0), 0);
  const maxMarks = Number(draft.maxMarks);

  async function save(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setFieldErrors({});
    try {
      const input = toInput(draft);
      if (existing) {
        const { question } = await api.assessment.updateQuestion(existing.id, input);
        setDraft(toDraft(question));
        setSaved(true);
      } else {
        const { question } = await api.assessment.createQuestion(input);
        void navigate(`/questions/${question.id}`, { replace: true, state: { created: true } });
      }
    } catch (caught) {
      if (caught instanceof ApiError) setFieldErrors(caught.fieldErrors());
      setError(caught);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!existing) return;
    setSaving(true);
    setError(null);
    try {
      await api.assessment.deleteQuestion(existing.id);
      void navigate('/questions', { replace: true });
    } catch (caught) {
      setError(caught);
      setSaving(false);
      setConfirmDelete(false);
    }
  }

  return (
    <div className="page-stack">
      <BackLink />
      <Card>
        <form className="form-grid" onSubmit={(e) => void save(e)} noValidate>
          <h2 className="card-title form-grid__full">
            {existing ? 'Edit question' : 'New question'}
          </h2>
          {!canChange && (
            <div className="form-grid__full">
              <Banner tone="info">
                Only the author or an administrator can change this question.
              </Banner>
            </div>
          )}
          {error !== null && (
            <div className="form-grid__full">
              <Banner tone="error">{describeError(error)}</Banner>
            </div>
          )}
          {saved && (
            <div className="form-grid__full">
              <Banner tone="success">Question saved.</Banner>
            </div>
          )}

          <fieldset
            className="form-grid form-grid__full fieldset-plain"
            disabled={!canChange || saving}
          >
            <TextField
              label="Course code"
              placeholder="CS816"
              required
              value={draft.courseCode}
              error={fieldErrors.courseCode}
              onChange={(e) => {
                set('courseCode', e.target.value);
              }}
            />
            <TextField
              label="Course outcome"
              placeholder="CO1"
              required
              value={draft.coCode}
              error={fieldErrors.coCode}
              onChange={(e) => {
                set('coCode', e.target.value);
              }}
            />
            <TextAreaField
              className="form-grid__full"
              label="Question"
              rows={4}
              required
              value={draft.text}
              error={fieldErrors.text}
              onChange={(e) => {
                set('text', e.target.value);
              }}
            />
            <TextField
              label="Maximum marks"
              type="number"
              min={0.5}
              max={100}
              step={0.5}
              required
              value={draft.maxMarks}
              error={fieldErrors.maxMarks}
              hint="In steps of 0.5"
              onChange={(e) => {
                set('maxMarks', e.target.value);
              }}
            />
            <SelectField
              label="Bloom level"
              options={BLOOM_OPTIONS}
              value={draft.bloomLevel}
              error={fieldErrors.bloomLevel}
              onChange={(e) => {
                set('bloomLevel', e.target.value as BloomLevel);
              }}
            />
            <SelectField
              label="Difficulty"
              options={DIFFICULTY_OPTIONS}
              value={draft.difficulty}
              error={fieldErrors.difficulty}
              onChange={(e) => {
                set('difficulty', e.target.value as Difficulty);
              }}
            />
            <TextAreaField
              className="form-grid__full"
              label="Model answer"
              rows={5}
              hint="Used by moderators and by the AI evaluator as the reference answer"
              value={draft.modelAnswer}
              error={fieldErrors.modelAnswer}
              onChange={(e) => {
                set('modelAnswer', e.target.value);
              }}
            />

            <div className="form-grid__full rubric">
              <div className="rubric__header">
                <span className="field__label">Rubric</span>
                <span
                  className={
                    draft.rubric.length > 0 && rubricSum !== maxMarks
                      ? 'field__error'
                      : 'field__hint'
                  }
                  aria-live="polite"
                >
                  {draft.rubric.length === 0
                    ? 'Optional. Criteria must add up to the maximum marks.'
                    : `Criteria add up to ${rubricSum} of ${Number.isFinite(maxMarks) ? maxMarks : 0} marks`}
                </span>
              </div>
              {fieldErrors.rubric && <span className="field__error">{fieldErrors.rubric}</span>}
              {draft.rubric.map((c, i) => (
                <div className="rubric__row" key={i}>
                  <input
                    className="input"
                    aria-label={`Criterion ${i + 1}`}
                    placeholder="What earns these marks"
                    value={c.criterion}
                    onChange={(e) => {
                      set(
                        'rubric',
                        draft.rubric.map((r, j) =>
                          j === i ? { ...r, criterion: e.target.value } : r,
                        ),
                      );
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
                      set(
                        'rubric',
                        draft.rubric.map((r, j) => (j === i ? { ...r, marks: e.target.value } : r)),
                      );
                    }}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove criterion ${i + 1}`}
                    onClick={() => {
                      set(
                        'rubric',
                        draft.rubric.filter((_, j) => j !== i),
                      );
                    }}
                  >
                    <RiDeleteBinLine size={16} />
                  </button>
                </div>
              ))}
              <div>
                <Button
                  variant="ghost"
                  icon={RiAddLine}
                  onClick={() => {
                    set('rubric', [...draft.rubric, { criterion: '', marks: '' }]);
                  }}
                >
                  Add criterion
                </Button>
              </div>
            </div>
          </fieldset>

          {canChange && (
            <div className="form-actions form-grid__full">
              <Button type="submit" variant="primary" icon={RiSaveLine} loading={saving}>
                {existing ? 'Save changes' : 'Create question'}
              </Button>
              {existing &&
                (confirmDelete ? (
                  <div className="confirm-row" role="group" aria-label="Confirm delete">
                    <span>Delete this question?</span>
                    <Button variant="danger" loading={saving} onClick={() => void remove()}>
                      Yes, delete
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setConfirmDelete(false);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="danger"
                    icon={RiDeleteBinLine}
                    disabled={saving}
                    onClick={() => {
                      setConfirmDelete(true);
                    }}
                  >
                    Delete
                  </Button>
                ))}
            </div>
          )}
        </form>
      </Card>
    </div>
  );
}
