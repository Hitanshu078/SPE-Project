import { RiAddLine, RiQuestionAnswerLine, RiSearchLine } from '@remixicon/react';
import { BLOOM_LEVEL_LABELS, BloomLevel, Difficulty } from '@yoursarthi/contracts';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useAuth, useCurrentUser } from '../../auth/AuthProvider';
import { Badge, Card, Spinner } from '../../components/ui';
import {
  DIFFICULTY_LABELS,
  DIFFICULTY_TONES,
  excerpt,
  LoadError,
  marksText,
  PaginationBar,
  personLabel,
  useLoad,
} from './shared';

const PAGE_SIZE = 20;
const BLOOMS = Object.values(BloomLevel);
const DIFFICULTIES = Object.values(Difficulty);

/** Filters live in the URL, so they survive reloads and work with the back button. */
function readFilters(params: URLSearchParams) {
  const page = Number(params.get('page') ?? '1');
  return {
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    courseCode: params.get('course') ?? '',
    coCode: params.get('co') ?? '',
    bloomLevel: BLOOMS.find((b) => b === params.get('bloom')),
    difficulty: DIFFICULTIES.find((d) => d === params.get('difficulty')),
    search: params.get('q') ?? '',
    mine: params.get('mine') === 'true',
  };
}

export function QuestionsPage() {
  const { api } = useAuth();
  const me = useCurrentUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const [searchDraft, setSearchDraft] = useState(filters.search);

  const { data, error, loading, reload } = useLoad(
    () =>
      api.assessment.listQuestions({
        page: filters.page,
        pageSize: PAGE_SIZE,
        ...(filters.courseCode && { courseCode: filters.courseCode }),
        ...(filters.coCode && { coCode: filters.coCode }),
        ...(filters.bloomLevel && { bloomLevel: filters.bloomLevel }),
        ...(filters.difficulty && { difficulty: filters.difficulty }),
        ...(filters.search && { search: filters.search }),
        ...(filters.mine && { mine: true }),
      }),
    [params.toString()],
  );

  /** Changes one filter and goes back to page 1. */
  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete('page');
    setParams(next);
  };

  const invalidFilter =
    (filters.courseCode && !/^[A-Za-z0-9][A-Za-z0-9_-]{1,19}$/.test(filters.courseCode)) ||
    (filters.coCode && !/^co[0-9]{1,2}$/i.test(filters.coCode));

  return (
    <div className="page-stack page-stack--wide">
      <div className="toolbar">
        <div>
          <h2 className="toolbar__title">Question bank</h2>
          <p className="toolbar__subtitle" aria-live="polite">
            {data
              ? `${data.pagination.total} question${data.pagination.total === 1 ? '' : 's'}`
              : 'Loading…'}
          </p>
        </div>
        <Link className="btn btn--primary" to="/questions/new">
          <RiAddLine size={16} aria-hidden="true" />
          New question
        </Link>
      </div>

      <Card className="filters" role="search" aria-label="Filter questions">
        <form
          className="filters__search"
          onSubmit={(event) => {
            event.preventDefault();
            setFilter('q', searchDraft.trim());
          }}
        >
          <label className="sr-only" htmlFor="question-search">
            Search question text
          </label>
          <RiSearchLine size={15} className="filters__search-icon" aria-hidden="true" />
          <input
            id="question-search"
            className="input input--with-icon"
            placeholder="Search question text and press Enter"
            value={searchDraft}
            maxLength={100}
            onChange={(e) => {
              setSearchDraft(e.target.value);
            }}
          />
        </form>
        <input
          className="input filters__code"
          aria-label="Course code"
          placeholder="Course (e.g. CS816)"
          defaultValue={filters.courseCode}
          onBlur={(e) => {
            setFilter('course', e.target.value.trim().toUpperCase());
          }}
        />
        <input
          className="input filters__code"
          aria-label="Course outcome"
          placeholder="CO (e.g. CO2)"
          defaultValue={filters.coCode}
          onBlur={(e) => {
            setFilter('co', e.target.value.trim().toUpperCase());
          }}
        />
        <select
          className="input select"
          aria-label="Bloom level"
          value={filters.bloomLevel ?? ''}
          onChange={(e) => {
            setFilter('bloom', e.target.value);
          }}
        >
          <option value="">All Bloom levels</option>
          {BLOOMS.map((b) => (
            <option key={b} value={b}>
              {BLOOM_LEVEL_LABELS[b]}
            </option>
          ))}
        </select>
        <select
          className="input select"
          aria-label="Difficulty"
          value={filters.difficulty ?? ''}
          onChange={(e) => {
            setFilter('difficulty', e.target.value);
          }}
        >
          <option value="">Any difficulty</option>
          {DIFFICULTIES.map((d) => (
            <option key={d} value={d}>
              {DIFFICULTY_LABELS[d]}
            </option>
          ))}
        </select>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={filters.mine}
            onChange={(e) => {
              setFilter('mine', e.target.checked ? 'true' : '');
            }}
          />
          Only mine
        </label>
      </Card>

      {invalidFilter ? (
        <p className="card-text">Course codes look like CS816 and course outcomes like CO2.</p>
      ) : (
        <>
          {error !== null && <LoadError error={error} onRetry={reload} />}
          {data === null && error === null && (
            <Card className="users-loading">
              <Spinner label="Loading questions" />
            </Card>
          )}
          {data !== null && error === null && (
            <Card padded={false} aria-busy={loading}>
              {data.questions.length === 0 ? (
                <div className="empty-state">
                  <RiQuestionAnswerLine
                    size={36}
                    className="empty-state__icon"
                    aria-hidden="true"
                  />
                  <h3 className="empty-state__title">No questions found</h3>
                  <p className="card-text">Create one, or change the filters.</p>
                </div>
              ) : (
                <>
                  <div className="table-wrap">
                    <table className="table">
                      <caption className="sr-only">Questions, page {data.pagination.page}</caption>
                      <thead>
                        <tr>
                          <th scope="col">Question</th>
                          <th scope="col">Course · CO</th>
                          <th scope="col">Bloom</th>
                          <th scope="col">Difficulty</th>
                          <th scope="col">Marks</th>
                          <th scope="col">Author</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.questions.map((q) => (
                          <tr
                            key={q.id}
                            className="table__row-link"
                            onClick={() => {
                              void navigate(`/questions/${q.id}`);
                            }}
                          >
                            <td>
                              <Link to={`/questions/${q.id}`} className="table__link">
                                {excerpt(q.text)}
                              </Link>
                            </td>
                            <td className="table__muted">
                              {q.courseCode} · {q.coCode}
                            </td>
                            <td>
                              <Badge tone="accent">{q.bloomLevel}</Badge>
                            </td>
                            <td>
                              <Badge tone={DIFFICULTY_TONES[q.difficulty]}>
                                {DIFFICULTY_LABELS[q.difficulty]}
                              </Badge>
                            </td>
                            <td className="table__muted">{marksText(q.maxMarks)}</td>
                            <td className="table__muted">{personLabel(q.createdBy, me.id)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    pagination={data.pagination}
                    shown={data.questions.length}
                    disabled={loading}
                    onPage={(p) => {
                      const next = new URLSearchParams(params);
                      next.set('page', String(p));
                      setParams(next);
                    }}
                  />
                </>
              )}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
