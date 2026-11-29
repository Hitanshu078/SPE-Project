import { RiAddLine, RiFileList3Line, RiInboxLine } from '@remixicon/react';
import { PaperStatus } from '@yoursarthi/contracts';
import { useState, type SyntheticEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiError, describeError } from '../../api/errors';
import { useAuth, useCurrentUser } from '../../auth/AuthProvider';
import { Banner, Button, Card, Spinner, TextField } from '../../components/ui';
import {
  dateTime,
  LoadError,
  marksText,
  PaginationBar,
  PAPER_STATUS_LABELS,
  PaperStatusBadge,
  personLabel,
  useLoad,
} from './shared';

const PAGE_SIZE = 20;
const STATUSES = Object.values(PaperStatus);

/**
 * /papers: every paper (or only mine), filterable by status.
 * /moderation (`inbox`): submitted papers written by someone else, i.e. the ones I can moderate.
 */
export function PapersPage({ inbox = false }: { inbox?: boolean }) {
  const { api } = useAuth();
  const me = useCurrentUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const status = STATUSES.find((s) => s === params.get('status'));
  const mine = params.get('mine') === 'true';
  const [creating, setCreating] = useState(false);

  const { data, error, loading, reload } = useLoad(
    () =>
      api.assessment.listPapers({
        page,
        pageSize: PAGE_SIZE,
        ...(inbox
          ? { awaitingMyReview: true }
          : { ...(status && { status }), ...(mine && { mine: true }) }),
      }),
    [inbox, params.toString()],
  );

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next);
  };

  const total = data?.pagination.total ?? 0;

  return (
    <div className="page-stack page-stack--wide">
      <div className="toolbar">
        <div>
          <h2 className="toolbar__title">{inbox ? 'Moderation inbox' : 'Question papers'}</h2>
          <p className="toolbar__subtitle" aria-live="polite">
            {data
              ? inbox
                ? `${total} paper${total === 1 ? '' : 's'} waiting for your review`
                : `${total} paper${total === 1 ? '' : 's'}`
              : 'Loading…'}
          </p>
        </div>
        {!inbox && (
          <div className="toolbar__filters">
            <select
              className="input select"
              aria-label="Status"
              value={status ?? ''}
              onChange={(e) => {
                setParam('status', e.target.value);
              }}
            >
              <option value="">All statuses</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PAPER_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={mine}
                onChange={(e) => {
                  setParam('mine', e.target.checked ? 'true' : '');
                }}
              />
              Only mine
            </label>
            <Button
              variant="primary"
              icon={RiAddLine}
              onClick={() => {
                setCreating(true);
              }}
            >
              New paper
            </Button>
          </div>
        )}
      </div>

      {inbox && (
        <p className="card-text">
          Papers are moderated by a second staff member (four-eyes principle), so your own papers
          never appear here.
        </p>
      )}

      {creating && (
        <NewPaperForm
          onCancel={() => {
            setCreating(false);
          }}
          onCreated={(id) => {
            void navigate(`/papers/${id}`);
          }}
        />
      )}

      {error !== null && <LoadError error={error} onRetry={reload} />}
      {data === null && error === null && (
        <Card className="users-loading">
          <Spinner label="Loading papers" />
        </Card>
      )}
      {data !== null && error === null && (
        <Card padded={false} aria-busy={loading}>
          {data.papers.length === 0 ? (
            <div className="empty-state">
              {inbox ? (
                <RiInboxLine size={36} className="empty-state__icon" aria-hidden="true" />
              ) : (
                <RiFileList3Line size={36} className="empty-state__icon" aria-hidden="true" />
              )}
              <h3 className="empty-state__title">
                {inbox ? 'Nothing to review' : 'No papers found'}
              </h3>
              <p className="card-text">
                {inbox
                  ? 'Submitted papers from colleagues will appear here.'
                  : 'Create a paper to get started.'}
              </p>
            </div>
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <caption className="sr-only">Question papers</caption>
                  <thead>
                    <tr>
                      <th scope="col">Paper</th>
                      <th scope="col">Course</th>
                      <th scope="col">Status</th>
                      <th scope="col">Questions</th>
                      <th scope="col">Author</th>
                      <th scope="col">{inbox ? 'Submitted' : 'Updated'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.papers.map((p) => (
                      <tr
                        key={p.id}
                        className="table__row-link"
                        onClick={() => {
                          void navigate(`/papers/${p.id}`);
                        }}
                      >
                        <td>
                          <Link to={`/papers/${p.id}`} className="table__link">
                            {p.title}
                          </Link>
                        </td>
                        <td className="table__muted">{p.courseCode}</td>
                        <td>
                          <PaperStatusBadge status={p.status} />
                        </td>
                        <td className="table__muted">
                          {p.questionCount} · {marksText(p.totalMarks)}
                        </td>
                        <td className="table__muted">{personLabel(p.createdBy, me.id)}</td>
                        <td className="table__muted">
                          {dateTime.format(
                            new Date(inbox && p.submittedAt ? p.submittedAt : p.updatedAt),
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                pagination={data.pagination}
                shown={data.papers.length}
                disabled={loading}
                onPage={(p) => {
                  setParam('page', String(p));
                }}
              />
            </>
          )}
        </Card>
      )}
    </div>
  );
}

function NewPaperForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const { api } = useAuth();
  const [title, setTitle] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [duration, setDuration] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setErrors({});
    try {
      const { paper } = await api.assessment.createPaper({
        title,
        courseCode: courseCode.trim().toUpperCase(),
        instructions: '',
        durationMinutes: duration ? Number(duration) : null,
      });
      onCreated(paper.id);
    } catch (caught) {
      if (caught instanceof ApiError) setErrors(caught.fieldErrors());
      setError(caught);
      setSaving(false);
    }
  }

  return (
    <Card>
      <form
        className="form-grid"
        onSubmit={(e) => void submit(e)}
        noValidate
        aria-label="New paper"
      >
        <h3 className="card-title form-grid__full">New question paper</h3>
        {error !== null && (
          <div className="form-grid__full">
            <Banner tone="error">{describeError(error)}</Banner>
          </div>
        )}
        <TextField
          className="form-grid__full"
          label="Title"
          placeholder="Mid-term examination"
          required
          value={title}
          error={errors.title}
          onChange={(e) => {
            setTitle(e.target.value);
          }}
        />
        <TextField
          label="Course code"
          placeholder="CS816"
          required
          value={courseCode}
          error={errors.courseCode}
          hint="Only questions of this course can be added"
          onChange={(e) => {
            setCourseCode(e.target.value);
          }}
        />
        <TextField
          label="Duration (minutes)"
          type="number"
          min={1}
          max={600}
          value={duration}
          error={errors.durationMinutes}
          onChange={(e) => {
            setDuration(e.target.value);
          }}
        />
        <div className="form-actions form-grid__full">
          <Button type="submit" variant="primary" loading={saving}>
            Create paper
          </Button>
          <Button variant="ghost" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
