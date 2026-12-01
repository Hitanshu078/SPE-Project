import {
  RiArrowLeftLine,
  RiCheckDoubleLine,
  RiFileWarningLine,
  RiPlayLine,
  RiUploadCloud2Line,
} from '@remixicon/react';
import type { Batch, Sheet, SheetStatus } from '@yoursarthi/contracts';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import type { UploadResult } from '../../api/client';
import { ApiError, describeError } from '../../api/errors';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, Banner, Button, Card, Spinner } from '../../components/ui';
import { LoadError, marksText, PaginationBar, useLoad } from '../assessment/shared';
import { useBatchProgress } from './progress';
import { RubricCard } from './RubricCard';
import {
  activeCount,
  countsSummary,
  percent,
  ProgressBar,
  SHEET_STATUS_LABELS,
  SHEET_STATUSES,
  SheetStatusBadge,
} from './shared';

const PAGE_SIZE = 50;
const POLL_MS = 5_000;
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp';

/** /evaluations/:id: upload sheets, start the AI evaluation, watch it live, approve. */
export function BatchPage() {
  const { id = '' } = useParams();
  const { api } = useAuth();
  const batch = useLoad(() => api.evaluations.getBatch(id).then((r) => r.batch), [id]);

  if (batch.error !== null && batch.data === null) {
    return (
      <div className="page-stack">
        <BackLink />
        {batch.error instanceof ApiError && batch.error.status === 404 ? (
          <Banner tone="warning">This batch does not exist, or it belongs to someone else.</Banner>
        ) : (
          <LoadError error={batch.error} onRetry={batch.reload} />
        )}
      </div>
    );
  }
  if (batch.data === null) {
    return (
      <Card className="users-loading">
        <Spinner label="Loading batch" />
      </Card>
    );
  }
  return <BatchView batch={batch.data} reloadBatch={batch.reload} />;
}

function BackLink() {
  return (
    <Link className="back-link" to="/evaluations">
      <RiArrowLeftLine size={15} aria-hidden="true" />
      AI evaluation
    </Link>
  );
}

function BatchView({ batch, reloadBatch }: { batch: Batch; reloadBatch: () => void }) {
  const { api } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const status = SHEET_STATUSES.find((s) => s === params.get('status'));

  const sheets = useLoad(
    () =>
      api.evaluations.listSheets(batch.id, {
        page,
        pageSize: PAGE_SIZE,
        ...(status && { status }),
      }),
    [batch.id, page, status ?? ''],
  );
  // Live patches from progress events, valid only for the sheet list they were received on:
  // once fresh data arrives from the server, it supersedes them.
  const [live, setLive] = useState<{
    base: unknown;
    patches: Record<string, Pick<Sheet, 'status' | 'totalMarks'>>;
  }>({ base: null, patches: {} });
  const patches = live.base === sheets.data ? live.patches : {};
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Progress events patch rows immediately; a debounced reload then brings counts up to date.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reloadAll = () => {
    reloadBatch();
    sheets.reload();
  };
  const scheduleRefresh = () => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(reloadAll, 1_000);
  };
  useEffect(
    () => () => {
      clearTimeout(refreshTimer.current);
    },
    [],
  );

  const connected = useBatchProgress(
    batch.id,
    () => api.tokens.get(),
    (event) => {
      const base = sheets.data;
      setLive((prev) => ({
        base,
        patches: {
          ...(prev.base === base ? prev.patches : {}),
          [event.sheetId]: { status: event.status, totalMarks: event.totalMarks },
        },
      }));
      scheduleRefresh();
    },
  );

  // Fallback while the live connection is down: poll as long as sheets are in progress.
  const inProgress = activeCount(batch.counts) > 0;
  useEffect(() => {
    if (connected || !inProgress) return;
    const timer = setInterval(reloadAll, POLL_MS);
    return () => {
      clearInterval(timer);
    };
    // reloadAll only calls stable reload functions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, inProgress]);

  async function act(label: string, task: () => Promise<string>) {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      setNotice(await task());
      reloadAll();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  }

  const open = batch.status === 'OPEN';
  const setFilter = (value: string) => {
    setParams(value ? { status: value } : {});
  };

  return (
    <div className="page-stack page-stack--wide">
      <BackLink />

      <Card>
        <div className="paper-header">
          <div>
            <h2 className="paper-header__title">{batch.title}</h2>
            <p className="toolbar__subtitle">
              {batch.courseCode} · {batch.questionCount} questions · {marksText(batch.totalMarks)} ·{' '}
              <Link to={`/papers/${batch.paperId}`}>question paper</Link>
            </p>
          </div>
          <div className="batch-header__badges">
            <Badge tone={connected ? 'success' : 'neutral'}>
              {connected ? 'Live' : 'Not live'}
            </Badge>
            <Badge tone={open ? 'accent' : 'success'}>{open ? 'Open' : 'Closed'}</Badge>
          </div>
        </div>
        <div className="batch-summary">
          <ProgressBar counts={batch.counts} />
          <p className="table__muted" aria-live="polite">
            {countsSummary(batch.counts)}
          </p>
        </div>
        <div className="form-actions">
          <Button
            variant="primary"
            icon={RiPlayLine}
            loading={busy === 'start'}
            disabled={
              busy !== null || batch.counts.UPLOADED === 0 || batch.rubricStatus !== 'READY'
            }
            onClick={() =>
              void act('start', async () => {
                const { queued } = await api.evaluations.startBatch(batch.id);
                return `${queued} sheet${queued === 1 ? '' : 's'} sent for AI evaluation`;
              })
            }
          >
            Start evaluation{batch.counts.UPLOADED > 0 ? ` (${batch.counts.UPLOADED})` : ''}
          </Button>
          <Button
            variant="ghost"
            icon={RiCheckDoubleLine}
            loading={busy === 'approve-all'}
            disabled={busy !== null || batch.counts.EVALUATED === 0}
            onClick={() =>
              void act('approve-all', async () => {
                const { approved } = await api.evaluations.approveAll(batch.id);
                return `${approved} sheet${approved === 1 ? '' : 's'} approved`;
              })
            }
          >
            Approve all evaluated{batch.counts.EVALUATED > 0 ? ` (${batch.counts.EVALUATED})` : ''}
          </Button>
        </div>
        {batch.rubricStatus !== 'READY' && batch.counts.UPLOADED > 0 && (
          <p className="field__hint">
            {batch.rubricStatus === 'GENERATING'
              ? 'Evaluation can start once the marking rubric below is ready.'
              : 'Fix the marking rubric below before starting the evaluation.'}
          </p>
        )}
        {batch.counts.NEEDS_REVIEW > 0 && (
          <p className="field__hint">
            Sheets that need review are never approved in bulk: open each one and check the marks.
          </p>
        )}
      </Card>

      {error !== null && <Banner tone="error">{describeError(error)}</Banner>}
      {notice && <Banner tone="success">{notice}</Banner>}

      <RubricCard batchId={batch.id} rubricStatus={batch.rubricStatus} onChanged={reloadBatch} />

      {open && <UploadCard batchId={batch.id} onUploaded={reloadAll} />}

      <Card padded={false} aria-busy={sheets.loading}>
        <div className="section-header section-header--padded">
          <h3 className="card-title">Answer sheets</h3>
          <select
            className="input select"
            aria-label="Filter by status"
            value={status ?? ''}
            onChange={(e) => {
              setFilter(e.target.value);
            }}
          >
            <option value="">All statuses</option>
            {SHEET_STATUSES.map((s) => (
              <option key={s} value={s}>
                {SHEET_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </div>
        {sheets.error !== null && (
          <div className="card--padded">
            <LoadError error={sheets.error} onRetry={sheets.reload} />
          </div>
        )}
        {sheets.data === null && sheets.error === null && (
          <div className="users-loading">
            <Spinner label="Loading sheets" />
          </div>
        )}
        {sheets.data !== null && sheets.data.sheets.length === 0 && (
          <div className="empty-state">
            <RiFileWarningLine size={36} className="empty-state__icon" aria-hidden="true" />
            <h3 className="empty-state__title">No sheets{status ? ' with this status' : ' yet'}</h3>
            {!status && <p className="card-text">Upload the scanned answer sheets above.</p>}
          </div>
        )}
        {sheets.data !== null && sheets.data.sheets.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="table">
                <caption className="sr-only">Answer sheets</caption>
                <thead>
                  <tr>
                    <th scope="col">Roll number</th>
                    <th scope="col">Status</th>
                    <th scope="col">Marks</th>
                    <th scope="col">AI confidence</th>
                    <th scope="col">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {sheets.data.sheets.map((sheet) => {
                    const current = { ...sheet, ...patches[sheet.id] };
                    return (
                      <tr
                        key={sheet.id}
                        className="table__row-link"
                        onClick={() => {
                          void navigate(`/evaluations/sheets/${sheet.id}`);
                        }}
                      >
                        <td>
                          <Link to={`/evaluations/sheets/${sheet.id}`} className="table__link mono">
                            {sheet.rollNo}
                          </Link>
                        </td>
                        <td>
                          <SheetStatusBadge status={current.status} />
                        </td>
                        <td className="table__muted">
                          {current.totalMarks === null
                            ? '–'
                            : `${current.totalMarks} / ${sheet.maxMarks}`}
                        </td>
                        <td className="table__muted">{percent(sheet.minConfidence)}</td>
                        <td className="table__muted sheet-note">
                          {noteFor(current.status, sheet.lastError, sheet.attempts)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <PaginationBar
              pagination={sheets.data.pagination}
              shown={sheets.data.sheets.length}
              disabled={sheets.loading}
              onPage={(p) => {
                const next = new URLSearchParams(params);
                next.set('page', String(p));
                setParams(next);
              }}
            />
          </>
        )}
      </Card>
    </div>
  );
}

function noteFor(status: SheetStatus, lastError: string | null, attempts: number): string {
  if (status === 'QUEUED' && attempts > 0) return `Retrying (attempt ${attempts + 1})`;
  if (status === 'FAILED' || status === 'NEEDS_REVIEW') return lastError ?? '';
  return '';
}

function UploadCard({ batchId, onUploaded }: { batchId: string; onUploaded: () => void }) {
  const { api } = useAuth();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function upload(files: File[]) {
    if (files.length === 0) return;
    setUploading(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.evaluations.uploadSheets(batchId, files));
      onUploaded();
    } catch (caught) {
      setError(caught);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    void upload([...event.dataTransfer.files]);
  };

  // A 400 with per-file details means every file was rejected; show them like partial rejects.
  const rejectedFromError =
    error instanceof ApiError && error.code === 'VALIDATION_ERROR' && Array.isArray(error.details)
      ? (error.details as { path: string; message: string }[]).map((d) => ({
          filename: d.path,
          reason: d.message,
        }))
      : null;

  return (
    <Card>
      <h3 className="card-title">Upload answer sheets</h3>
      <p className="card-text">
        Name each file after the student&apos;s roll number, for example{' '}
        <span className="mono">21CS1042.pdf</span>. PDF, PNG, JPEG or WebP; you can select many
        files at once.
      </p>
      <label
        className={`dropzone${dragging ? ' dropzone--active' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => {
          setDragging(false);
        }}
        onDrop={onDrop}
      >
        {uploading ? (
          <Spinner label="Uploading" />
        ) : (
          <RiUploadCloud2Line size={28} aria-hidden="true" />
        )}
        <span>{uploading ? 'Uploading…' : 'Drop files here, or click to choose'}</span>
        <input
          ref={inputRef}
          className="sr-only"
          type="file"
          multiple
          accept={ACCEPT}
          aria-label="Choose answer sheet files"
          disabled={uploading}
          onChange={(e) => {
            void upload([...(e.target.files ?? [])]);
          }}
        />
      </label>

      {result && (
        <Banner tone={result.rejected.length > 0 ? 'warning' : 'success'}>
          {result.accepted.length} sheet{result.accepted.length === 1 ? '' : 's'} uploaded
          {result.rejected.length > 0 && `, ${result.rejected.length} rejected`}.
        </Banner>
      )}
      {error !== null && !rejectedFromError && <Banner tone="error">{describeError(error)}</Banner>}
      {(rejectedFromError ?? result?.rejected ?? []).length > 0 && (
        <ul className="rejected-list" aria-label="Rejected files">
          {(rejectedFromError ?? result?.rejected ?? []).map((r) => (
            <li key={r.filename}>
              <span className="mono">{r.filename}</span>: {r.reason}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
