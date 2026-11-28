import {
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiRefreshLine,
  RiUserSearchLine,
} from '@remixicon/react';
import { Role, type Pagination, type PublicUser } from '@yoursarthi/contracts';
import { useEffect, useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ApiError, describeError } from '../api/errors';
import { useAuth, useCurrentUser } from '../auth/AuthProvider';
import { Badge, Banner, Button, Card, Spinner } from '../components/ui';
import { Avatar } from '../layout/Brand';
import { ROLE_LABELS, ROLE_TONES } from '../layout/navigation';
import { NotAllowed } from './ErrorPages';

export const USERS_PAGE_SIZE = 20;

const ROLES = Object.values(Role);
/** The server's upper bound for `page`; anything larger would be a 400. */
const MAX_PAGE = 100_000;
const joinedFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

interface UsersQuery {
  page: number;
  role: Role | undefined;
}

/**
 * Page and filter live in the URL (?page=2&role=FACULTY), so they survive reloads, can be
 * bookmarked, and work with the back button. The server rejects unknown or out-of-range
 * values, so anything hand-edited into the URL is normalised here first.
 */
export function readUsersQuery(params: URLSearchParams): UsersQuery {
  const page = Number(params.get('page') ?? '1');
  const role = params.get('role');
  return {
    page: Number.isInteger(page) && page >= 1 && page <= MAX_PAGE ? page : 1,
    role: ROLES.find((r) => r === role),
  };
}

function writeUsersQuery({ page, role }: UsersQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (role) params.set('role', role);
  if (page > 1) params.set('page', String(page));
  return params;
}

interface UsersPage {
  users: PublicUser[];
  pagination: Pagination;
}

interface LoadResult {
  /** Which request this result answers; a different key means a newer request is pending. */
  key: string;
  /** The last successfully loaded page, kept on screen while the next one loads. */
  data: UsersPage | null;
  error: unknown;
}

export function AdminUsersPage() {
  const { api } = useAuth();
  const me = useCurrentUser();
  const filterId = useId();
  const [searchParams, setSearchParams] = useSearchParams();
  const { page, role } = readUsersQuery(searchParams);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<LoadResult | null>(null);

  const requestKey = `${page}|${role ?? ''}|${attempt}`;

  useEffect(() => {
    // Responses for a page or filter the user has already left are ignored.
    let active = true;
    api.users.list({ page, pageSize: USERS_PAGE_SIZE, ...(role && { role }) }).then(
      (data) => {
        if (active) setResult({ key: requestKey, data, error: null });
      },
      (error: unknown) => {
        if (active) setResult((prev) => ({ key: requestKey, data: prev?.data ?? null, error }));
      },
    );
    return () => {
      active = false;
    };
  }, [api, page, role, requestKey]);

  const loading = result?.key !== requestKey;
  const error = loading ? null : result.error;
  const data = result?.data ?? null;

  // The server is the authority: a 403 here means this account may not list users, whatever
  // the UI believed (for example, the role was changed since sign-in).
  if (error instanceof ApiError && error.status === 403) return <NotAllowed />;

  const go = (next: Partial<UsersQuery>) => {
    setSearchParams(writeUsersQuery({ page, role, ...next }));
  };

  return (
    <div className="page-stack page-stack--wide">
      <div className="toolbar">
        <div>
          <h2 className="toolbar__title">All users</h2>
          <p className="toolbar__subtitle" aria-live="polite">
            {data ? countText(data.pagination.total, role) : 'Loading…'}
          </p>
        </div>
        <div className="toolbar__filters">
          <label className="field__label" htmlFor={filterId}>
            Role
          </label>
          <select
            id={filterId}
            className="input select"
            value={role ?? ''}
            onChange={(event) => {
              // A new filter starts again at page 1.
              go({ role: ROLES.find((r) => r === event.target.value), page: 1 });
            }}
          >
            <option value="">All roles</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error !== null && (
        <Banner tone="error">
          <div className="banner__row">
            <span>{describeError(error)}</span>
            <Button
              variant="ghost"
              icon={RiRefreshLine}
              onClick={() => {
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          </div>
        </Banner>
      )}

      {data === null && error === null && (
        <Card className="users-loading">
          <Spinner label="Loading users" />
        </Card>
      )}

      {data !== null && error === null && (
        <Card padded={false} aria-busy={loading}>
          {data.users.length === 0 ? (
            <EmptyState
              pageOutOfRange={data.pagination.total > 0}
              onFirstPage={() => {
                go({ page: 1 });
              }}
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <caption className="sr-only">
                    Users{role ? `, ${ROLE_LABELS[role]} only` : ''}, page {data.pagination.page}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">User</th>
                      <th scope="col">Role</th>
                      <th scope="col">Status</th>
                      <th scope="col">Joined</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.users.map((u) => (
                      <tr key={u.id}>
                        <td>
                          <div className="user-cell">
                            <Avatar name={u.name} size={34} />
                            <div className="user-cell__text">
                              <div className="user-cell__name">
                                {u.name}
                                {u.id === me.id && <span className="user-cell__you"> (you)</span>}
                              </div>
                              <div className="user-cell__email">{u.email}</div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <Badge tone={ROLE_TONES[u.role]}>{ROLE_LABELS[u.role]}</Badge>
                        </td>
                        <td>
                          <Badge tone={u.isActive ? 'success' : 'danger'}>
                            {u.isActive ? 'Active' : 'Disabled'}
                          </Badge>
                        </td>
                        <td className="table__muted">
                          {joinedFormat.format(new Date(u.createdAt))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                pagination={data.pagination}
                shown={data.users.length}
                disabled={loading}
                onPage={(p) => {
                  go({ page: p });
                }}
              />
            </>
          )}
        </Card>
      )}
    </div>
  );
}

function countText(total: number, role: Role | undefined): string {
  const noun = total === 1 ? 'user' : 'users';
  return role ? `${total} ${noun} with the ${ROLE_LABELS[role]} role` : `${total} ${noun} in total`;
}

function EmptyState({
  pageOutOfRange,
  onFirstPage,
}: {
  pageOutOfRange: boolean;
  onFirstPage: () => void;
}) {
  return (
    <div className="empty-state">
      <RiUserSearchLine size={36} className="empty-state__icon" aria-hidden="true" />
      <h3 className="empty-state__title">
        {pageOutOfRange ? 'This page is empty' : 'No users found'}
      </h3>
      <p className="card-text">
        {pageOutOfRange
          ? 'There are fewer users than this page number needs.'
          : 'No accounts match this filter.'}
      </p>
      {pageOutOfRange && (
        <Button variant="ghost" onClick={onFirstPage}>
          Go to the first page
        </Button>
      )}
    </div>
  );
}

function PaginationBar({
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
