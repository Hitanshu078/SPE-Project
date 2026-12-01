import {
  ErrorCode,
  type ApiFailure,
  type ApiSuccess,
  type AuthTokenResponse,
  type Batch,
  type BatchRubric,
  type BloomLevel,
  type Difficulty,
  type Pagination,
  type PaperDetail,
  type PaperStatus,
  type PaperSummary,
  type PublicUser,
  type Question,
  type RubricCriterion,
  type RubricScope,
  type Role,
  type Sheet,
  type SheetDetail,
  type SheetStatus,
} from '@yoursarthi/contracts';
import { createTokenStore, type TokenStore } from '../auth/token-store';
import { ApiError, ClientErrorCode } from './errors';

/** Why a live session ended without the user asking for it. */
export type SessionEndReason = 'expired' | 'reused';

export interface ApiClientOptions {
  /** API root, relative to the page origin. The dev proxy and the ingress both serve /api. */
  baseUrl?: string;
  fetch?: typeof fetch;
  tokenStore?: TokenStore;
  /**
   * Runs `task` while holding a lock shared by every tab of this origin, so two tabs never
   * present the same refresh token (the server would treat that as token theft).
   * Default: the Web Locks API where available, otherwise no lock.
   */
  withRefreshLock?: <T>(task: () => Promise<T>) => Promise<T>;
  /** A live session ended (refresh token expired, revoked, or reused). */
  onSessionEnded?: (reason: SessionEndReason) => void;
  /** A new access token was obtained (login or refresh). */
  onSessionStarted?: (session: AuthTokenResponse) => void;
}

export interface ListUsersParams {
  page?: number;
  pageSize?: number;
  role?: Role;
}

export interface QuestionInput {
  courseCode: string;
  coCode: string;
  text: string;
  maxMarks: number;
  bloomLevel: BloomLevel;
  difficulty: Difficulty;
  modelAnswer: string;
  rubric: RubricCriterion[];
}

export interface ListQuestionsParams {
  page?: number;
  pageSize?: number;
  courseCode?: string;
  coCode?: string;
  bloomLevel?: BloomLevel;
  difficulty?: Difficulty;
  search?: string;
  mine?: boolean;
}

export interface ListPapersParams {
  page?: number;
  pageSize?: number;
  status?: PaperStatus;
  courseCode?: string;
  mine?: boolean;
  awaitingMyReview?: boolean;
}

export interface PaperInput {
  title: string;
  courseCode: string;
  instructions: string;
  durationMinutes: number | null;
}

export type ModerationAction = 'submit' | 'approve' | 'request-changes' | 'reject';

/** "?a=1&b=x" from the defined entries of `params`; "" when there are none. */
function queryString(params: Record<string, string | number | boolean | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const qs = query.toString();
  return qs ? `?${qs}` : '';
}

/** Refresh shortly before the token actually expires, rather than waiting for a 401. */
const EXPIRY_MARGIN_MS = 5_000;
/** Codes after which one refresh-and-retry can succeed. */
const RETRY_AFTER_REFRESH = new Set<string>([ErrorCode.TOKEN_EXPIRED, ErrorCode.INVALID_TOKEN]);
const KNOWN_CODES = new Set<string>(Object.values(ErrorCode));

const defaultRefreshLock = <T>(task: () => Promise<T>): Promise<T> =>
  'locks' in navigator ? navigator.locks.request('yoursarthi:auth-refresh', task) : task();

interface SendOptions {
  /** JSON-serialised, except FormData, which is sent as multipart (the browser sets the boundary). */
  body?: unknown;
  /** Attach the in-memory access token. */
  auth: boolean;
  /** Return the response body as a Blob (successful responses only; errors are still JSON). */
  blob?: boolean;
}

function isEnvelope(value: unknown): value is ApiSuccess<unknown> | ApiFailure {
  if (typeof value !== 'object' || value === null || !('success' in value)) return false;
  if (value.success === true) return 'data' in value;
  if (value.success !== false || !('error' in value)) return false;
  const { error } = value as { error: unknown };
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error;
}

export function createApiClient(options: ApiClientOptions = {}) {
  const baseUrl = options.baseUrl ?? '/api/v1';
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
  const tokens = options.tokenStore ?? createTokenStore();
  const withRefreshLock = options.withRefreshLock ?? defaultRefreshLock;

  /** One HTTP round trip: envelope in, data or ApiError out. */
  async function send<T>(method: string, path: string, opts: SendOptions): Promise<T> {
    const isForm = opts.body instanceof FormData;
    const headers = new Headers({ Accept: 'application/json' });
    if (opts.body !== undefined && !isForm) headers.set('Content-Type', 'application/json');
    const token = opts.auth ? tokens.get() : null;
    if (token) headers.set('Authorization', `Bearer ${token}`);

    let response: Response;
    try {
      response = await fetchFn(new URL(`${baseUrl}${path}`, window.location.origin), {
        method,
        headers,
        // Cookies go only to our own origin (the refresh cookie is scoped to /api/v1/auth).
        credentials: 'same-origin',
        ...(opts.body !== undefined && {
          body: isForm ? (opts.body as FormData) : JSON.stringify(opts.body),
        }),
      });
    } catch (cause) {
      throw new ApiError(0, ClientErrorCode.NETWORK_ERROR, 'Network request failed', { cause });
    }

    if (opts.blob && response.ok) return (await response.blob()) as T;

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (cause) {
      throw new ApiError(
        response.status,
        ClientErrorCode.UNEXPECTED_RESPONSE,
        'Response was not JSON',
        {
          cause,
        },
      );
    }
    if (!isEnvelope(payload)) {
      throw new ApiError(
        response.status,
        ClientErrorCode.UNEXPECTED_RESPONSE,
        'Unexpected response shape',
      );
    }
    if (payload.success) return payload.data as T;

    const { code, message, details } = payload.error;
    // A code this build does not know (e.g. a newer server) is treated as unexpected.
    const knownCode = KNOWN_CODES.has(code) ? code : ClientErrorCode.UNEXPECTED_RESPONSE;
    throw new ApiError(response.status, knownCode, message, { details });
  }

  let refreshInFlight: Promise<AuthTokenResponse> | null = null;

  /**
   * Exchanges the refresh cookie for a new access token. Concurrent callers share ONE request
   * (single flight), and the request runs under a cross-tab lock.
   */
  function refreshSession(): Promise<AuthTokenResponse> {
    refreshInFlight ??= (async () => {
      // Only a session that was actually live can "end"; a failed silent restore on page load
      // (the user simply is not logged in) must not be reported as an expired session.
      const hadSession = tokens.get() !== null;
      try {
        const session = await withRefreshLock(() =>
          send<AuthTokenResponse>('POST', '/auth/refresh', { body: {}, auth: false }),
        );
        tokens.set(session.accessToken, session.expiresIn);
        options.onSessionStarted?.(session);
        return session;
      } catch (error) {
        const ended =
          error instanceof ApiError &&
          (error.code === ErrorCode.INVALID_REFRESH_TOKEN ||
            error.code === ErrorCode.REFRESH_TOKEN_REUSED);
        if (ended) {
          tokens.clear();
          if (hadSession) {
            options.onSessionEnded?.(
              error.code === ErrorCode.REFRESH_TOKEN_REUSED ? 'reused' : 'expired',
            );
          }
        }
        // Network errors and 5xx keep the session: they are transient.
        throw error;
      } finally {
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  }

  /** An authenticated call: refreshes up front if the token is about to expire, retries once. */
  async function authed<T>(
    method: string,
    path: string,
    body?: unknown,
    extra: { blob?: boolean } = {},
  ): Promise<T> {
    const msLeft = tokens.msUntilExpiry();
    if (msLeft !== null && msLeft <= EXPIRY_MARGIN_MS) await refreshSession();

    try {
      return await send<T>(method, path, { body, auth: true, ...extra });
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.status !== 401 ||
        !RETRY_AFTER_REFRESH.has(error.code)
      ) {
        throw error;
      }
      await refreshSession();
      return send<T>(method, path, { body, auth: true, ...extra }); // exactly one retry
    }
  }

  function startSession(session: AuthTokenResponse): AuthTokenResponse {
    tokens.set(session.accessToken, session.expiresIn);
    options.onSessionStarted?.(session);
    return session;
  }

  return {
    tokens,
    refreshSession,

    auth: {
      register: (input: { name: string; email: string; password: string }) =>
        send<{ user: PublicUser }>('POST', '/auth/register', { body: input, auth: false }),

      login: async (credentials: { email: string; password: string }) =>
        startSession(
          await send<AuthTokenResponse>('POST', '/auth/login', { body: credentials, auth: false }),
        ),

      /** Ends this session. Local state is cleared even if the request fails (e.g. offline). */
      logout: async () => {
        try {
          await send<null>('POST', '/auth/logout', { body: {}, auth: false });
        } finally {
          tokens.clear();
        }
      },

      /**
       * Ends every session of the user (all devices). If the request fails, the session is
       * kept: the caller is still signed in (here and elsewhere) and can simply try again.
       */
      logoutAll: async () => {
        const result = await authed<{ revokedSessions: number }>('POST', '/auth/logout-all');
        tokens.clear();
        return result;
      },
    },

    users: {
      me: () => authed<{ user: PublicUser }>('GET', '/users/me'),

      list: (params: ListUsersParams = {}) => {
        const query = new URLSearchParams();
        if (params.page !== undefined) query.set('page', String(params.page));
        if (params.pageSize !== undefined) query.set('pageSize', String(params.pageSize));
        if (params.role) query.set('role', params.role);
        const qs = query.toString();
        return authed<{ users: PublicUser[]; pagination: Pagination }>(
          'GET',
          `/users${qs ? `?${qs}` : ''}`,
        );
      },
    },

    /** Assessment Service: question bank, papers and moderation (staff only). */
    assessment: {
      listQuestions: (params: ListQuestionsParams = {}) =>
        authed<{ questions: Question[]; pagination: Pagination }>(
          'GET',
          `/assessment/questions${queryString({ ...params })}`,
        ),
      getQuestion: (id: string) =>
        authed<{ question: Question }>('GET', `/assessment/questions/${encodeURIComponent(id)}`),
      createQuestion: (input: QuestionInput) =>
        authed<{ question: Question }>('POST', '/assessment/questions', input),
      updateQuestion: (id: string, input: QuestionInput) =>
        authed<{ question: Question }>(
          'PUT',
          `/assessment/questions/${encodeURIComponent(id)}`,
          input,
        ),
      deleteQuestion: (id: string) =>
        authed<null>('DELETE', `/assessment/questions/${encodeURIComponent(id)}`),

      listPapers: (params: ListPapersParams = {}) =>
        authed<{ papers: PaperSummary[]; pagination: Pagination }>(
          'GET',
          `/assessment/papers${queryString({ ...params })}`,
        ),
      getPaper: (id: string) =>
        authed<{ paper: PaperDetail }>('GET', `/assessment/papers/${encodeURIComponent(id)}`),
      createPaper: (input: PaperInput) =>
        authed<{ paper: PaperDetail }>('POST', '/assessment/papers', input),
      updatePaper: (id: string, input: Partial<Omit<PaperInput, 'courseCode'>>) =>
        authed<{ paper: PaperDetail }>(
          'PATCH',
          `/assessment/papers/${encodeURIComponent(id)}`,
          input,
        ),
      deletePaper: (id: string) =>
        authed<null>('DELETE', `/assessment/papers/${encodeURIComponent(id)}`),
      setPaperQuestions: (id: string, questionIds: string[]) =>
        authed<{ paper: PaperDetail }>(
          'PUT',
          `/assessment/papers/${encodeURIComponent(id)}/questions`,
          { questionIds },
        ),
      moderate: (id: string, action: ModerationAction, comment?: string) =>
        authed<{ paper: PaperDetail }>(
          'POST',
          `/assessment/papers/${encodeURIComponent(id)}/${action}`,
          comment?.trim() ? { comment: comment.trim() } : {},
        ),
    },

    /** Evaluation Service: AI answer-sheet evaluation and faculty review (staff only). */
    evaluations: {
      listBatches: (params: { page?: number; pageSize?: number } = {}) =>
        authed<{ batches: Batch[]; pagination: Pagination }>(
          'GET',
          `/evaluations/batches${queryString({ ...params })}`,
        ),
      createBatch: (input: { paperId: string; title?: string; generateRubric?: boolean }) =>
        authed<{ batch: Batch }>('POST', '/evaluations/batches', input),
      getBatch: (id: string) =>
        authed<{ batch: Batch }>('GET', `/evaluations/batches/${encodeURIComponent(id)}`),
      listSheets: (
        batchId: string,
        params: { status?: SheetStatus; page?: number; pageSize?: number } = {},
      ) =>
        authed<{ sheets: Sheet[]; pagination: Pagination }>(
          'GET',
          `/evaluations/batches/${encodeURIComponent(batchId)}/sheets${queryString({ ...params })}`,
        ),
      /** Uploads answer sheets; each file must be named after the student's roll number. */
      uploadSheets: (batchId: string, files: readonly File[]) => {
        const form = new FormData();
        for (const file of files) form.append('files', file, file.name);
        return authed<UploadResult>(
          'POST',
          `/evaluations/batches/${encodeURIComponent(batchId)}/sheets`,
          form,
        );
      },
      startBatch: (batchId: string) =>
        authed<{ queued: number }>(
          'POST',
          `/evaluations/batches/${encodeURIComponent(batchId)}/start`,
        ),
      /** The rubric the batch's sheets are graded against (generated first, then editable). */
      getRubric: (batchId: string) =>
        authed<{ rubric: BatchRubric }>(
          'GET',
          `/evaluations/batches/${encodeURIComponent(batchId)}/rubric`,
        ),
      generateRubric: (batchId: string, scope: RubricScope = 'missing') =>
        authed<{ rubric: BatchRubric }>(
          'POST',
          `/evaluations/batches/${encodeURIComponent(batchId)}/rubric/generate`,
          { scope },
        ),
      updateRubric: (
        batchId: string,
        questions: { questionId: string; criteria: RubricCriterion[] }[],
      ) =>
        authed<{ rubric: BatchRubric }>(
          'PUT',
          `/evaluations/batches/${encodeURIComponent(batchId)}/rubric`,
          { questions },
        ),
      approveAll: (batchId: string) =>
        authed<{ approved: number }>(
          'POST',
          `/evaluations/batches/${encodeURIComponent(batchId)}/approve-all`,
        ),
      getSheet: (id: string) =>
        authed<{ sheet: SheetDetail }>('GET', `/evaluations/sheets/${encodeURIComponent(id)}`),
      /** The uploaded file (it needs the access token, so it cannot be a plain link). */
      getSheetFile: (id: string) =>
        authed<Blob>('GET', `/evaluations/sheets/${encodeURIComponent(id)}/file`, undefined, {
          blob: true,
        }),
      overrideMarks: (
        id: string,
        results: { questionId: string; marksAwarded: number; feedback?: string }[],
      ) =>
        authed<{ sheet: SheetDetail }>(
          'PATCH',
          `/evaluations/sheets/${encodeURIComponent(id)}/results`,
          { results },
        ),
      approveSheet: (id: string) =>
        authed<{ sheet: SheetDetail }>(
          'POST',
          `/evaluations/sheets/${encodeURIComponent(id)}/approve`,
        ),
      rejectSheet: (id: string, comment: string) =>
        authed<{ sheet: SheetDetail }>(
          'POST',
          `/evaluations/sheets/${encodeURIComponent(id)}/reject`,
          { comment },
        ),
      retrySheet: (id: string) =>
        authed<{ sheet: SheetDetail }>(
          'POST',
          `/evaluations/sheets/${encodeURIComponent(id)}/retry`,
        ),
      deleteSheet: (id: string) =>
        authed<null>('DELETE', `/evaluations/sheets/${encodeURIComponent(id)}`),
    },
  };
}

export interface UploadResult {
  accepted: Sheet[];
  rejected: { filename: string; reason: string }[];
}

export type ApiClient = ReturnType<typeof createApiClient>;
