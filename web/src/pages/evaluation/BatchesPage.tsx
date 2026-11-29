import { RiAddLine, RiRobot2Line } from '@remixicon/react';
import { useState, type SyntheticEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { describeError } from '../../api/errors';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Banner, Button, Card, SelectField, Spinner, TextField } from '../../components/ui';
import { dateTime, LoadError, marksText, PaginationBar, useLoad } from '../assessment/shared';
import { countsSummary, ProgressBar } from './shared';

const PAGE_SIZE = 20;

/** /evaluations: the caller's evaluation batches (admins see all). */
export function BatchesPage() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const [creating, setCreating] = useState(false);

  const { data, error, loading, reload } = useLoad(
    () => api.evaluations.listBatches({ page, pageSize: PAGE_SIZE }),
    [page],
  );

  return (
    <div className="page-stack page-stack--wide">
      <div className="toolbar">
        <div>
          <h2 className="toolbar__title">AI evaluation</h2>
          <p className="toolbar__subtitle" aria-live="polite">
            {data
              ? `${data.pagination.total} batch${data.pagination.total === 1 ? '' : 'es'}`
              : 'Loading…'}
          </p>
        </div>
        <Button
          variant="primary"
          icon={RiAddLine}
          onClick={() => {
            setCreating(true);
          }}
        >
          New batch
        </Button>
      </div>

      <p className="card-text">
        A batch grades one class&apos;s answer sheets for an approved question paper. The AI
        proposes marks and feedback per question; nothing counts until you approve it.
      </p>

      {creating && (
        <NewBatchForm
          onCancel={() => {
            setCreating(false);
          }}
          onCreated={(id) => {
            void navigate(`/evaluations/${id}`);
          }}
        />
      )}

      {error !== null && <LoadError error={error} onRetry={reload} />}
      {data === null && error === null && (
        <Card className="users-loading">
          <Spinner label="Loading batches" />
        </Card>
      )}
      {data !== null && error === null && (
        <Card padded={false} aria-busy={loading}>
          {data.batches.length === 0 ? (
            <div className="empty-state">
              <RiRobot2Line size={36} className="empty-state__icon" aria-hidden="true" />
              <h3 className="empty-state__title">No batches yet</h3>
              <p className="card-text">
                Create a batch for an approved paper, then upload the sheets.
              </p>
            </div>
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <caption className="sr-only">Evaluation batches</caption>
                  <thead>
                    <tr>
                      <th scope="col">Batch</th>
                      <th scope="col">Course</th>
                      <th scope="col">Progress</th>
                      <th scope="col">Status</th>
                      <th scope="col">Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.batches.map((b) => (
                      <tr
                        key={b.id}
                        className="table__row-link"
                        onClick={() => {
                          void navigate(`/evaluations/${b.id}`);
                        }}
                      >
                        <td>
                          <Link to={`/evaluations/${b.id}`} className="table__link">
                            {b.title}
                          </Link>
                          <div className="table__muted">
                            {b.questionCount} questions · {marksText(b.totalMarks)}
                          </div>
                        </td>
                        <td className="table__muted">{b.courseCode}</td>
                        <td className="batch-progress-cell">
                          <ProgressBar counts={b.counts} />
                          <span className="table__muted">{countsSummary(b.counts)}</span>
                        </td>
                        <td>
                          <Badge tone={b.status === 'OPEN' ? 'accent' : 'success'}>
                            {b.status === 'OPEN' ? 'Open' : 'Closed'}
                          </Badge>
                        </td>
                        <td className="table__muted">{dateTime.format(new Date(b.createdAt))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                pagination={data.pagination}
                shown={data.batches.length}
                disabled={loading}
                onPage={(p) => {
                  setParams({ page: String(p) });
                }}
              />
            </>
          )}
        </Card>
      )}
    </div>
  );
}

function NewBatchForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const { api } = useAuth();
  const papers = useLoad(
    () => api.assessment.listPapers({ status: 'APPROVED', pageSize: 100 }),
    ['approved-papers'],
  );
  const [paperId, setPaperId] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  const approved = papers.data?.papers ?? [];
  const selected = paperId !== '' ? paperId : (approved[0]?.id ?? '');

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setSaving(true);
    setError(null);
    try {
      const { batch } = await api.evaluations.createBatch({
        paperId: selected,
        ...(title.trim() && { title: title.trim() }),
      });
      onCreated(batch.id);
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  }

  return (
    <Card>
      <form className="form-grid" onSubmit={(e) => void submit(e)} aria-label="New batch">
        <h3 className="card-title form-grid__full">New evaluation batch</h3>
        {error !== null && (
          <div className="form-grid__full">
            <Banner tone="error">{describeError(error)}</Banner>
          </div>
        )}
        {papers.error !== null && (
          <div className="form-grid__full">
            <LoadError error={papers.error} onRetry={papers.reload} />
          </div>
        )}
        {papers.data === null && papers.error === null && (
          <Spinner label="Loading approved papers" />
        )}
        {papers.data !== null && approved.length === 0 && (
          <div className="form-grid__full">
            <Banner tone="info">
              No approved papers yet. Build a paper and get it moderated first:{' '}
              <Link to="/papers">Question papers</Link>.
            </Banner>
          </div>
        )}
        {approved.length > 0 && (
          <>
            <SelectField
              label="Approved paper"
              value={selected}
              options={approved.map((p) => ({
                value: p.id,
                label: `${p.title} · ${p.courseCode} · ${marksText(p.totalMarks)}`,
              }))}
              onChange={(e) => {
                setPaperId(e.target.value);
              }}
            />
            <TextField
              label="Batch title (optional)"
              placeholder="e.g. Mid-term, section A"
              maxLength={200}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
              }}
            />
          </>
        )}
        <div className="form-actions form-grid__full">
          <Button type="submit" variant="primary" loading={saving} disabled={!selected}>
            Create batch
          </Button>
          <Button variant="ghost" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
