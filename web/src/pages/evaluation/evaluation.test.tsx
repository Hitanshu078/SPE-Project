import type { PublicUser } from '@yoursarthi/contracts';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { File as NodeFile } from 'node:buffer';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../auth/AuthProvider';
import { routes } from '../../routes';
import { createFakeAssessment } from '../../test/fake-assessment';
import { createFakeBackend } from '../../test/fake-backend';
import { createFakeEvaluation, createFakeProgress } from '../../test/fake-evaluation';
import { server, testUser } from '../../test/msw';
import { setProgressConnector, socketIoConnector } from './progress';

const faculty: PublicUser = {
  ...testUser,
  id: '5a1f0d2e-1111-4c2b-9d55-6d0f3a1c9e02',
  name: 'Dr. Meera Iyer',
  email: 'meera@example.com',
  role: 'FACULTY',
};

let progress: ReturnType<typeof createFakeProgress>;

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  // jsdom has no object URLs; the review page uses one to show the fetched file.
  URL.createObjectURL = vi.fn(() => 'blob:sheet');
  URL.revokeObjectURL = vi.fn();
});
beforeEach(() => {
  progress = createFakeProgress();
  setProgressConnector(progress.connector);
});
afterEach(() => {
  server.resetHandlers();
  setProgressConnector(socketIoConnector);
  vi.unstubAllGlobals();
});
afterAll(() => {
  server.close();
});

function setup(path: string) {
  const identity = createFakeBackend({ session: true, sessionUser: faculty });
  const currentUser = () => identity.state.current;
  const assessment = createFakeAssessment({ currentUser });
  const evaluation = createFakeEvaluation({ currentUser });
  const render_ = (at = path) => {
    server.use(...evaluation.handlers, ...assessment.handlers, ...identity.handlers);
    const router = createMemoryRouter(routes, { initialEntries: [at] });
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    return router;
  };
  return { assessment, evaluation, render: render_, user: userEvent.setup() };
}

describe('batches', () => {
  it('appears in the navigation for faculty', async () => {
    const { render: go } = setup('/');
    go();
    const nav = await screen.findByRole('navigation');
    expect(within(nav).getByRole('link', { name: 'AI evaluation' })).toBeInTheDocument();
  });

  it('creates a batch for an approved paper and opens it', async () => {
    const t = setup('/evaluations');
    t.assessment.addPaper({ title: 'Draft paper' });
    const approved = t.assessment.addPaper({ title: 'Approved mid-term', status: 'APPROVED' });
    const router = t.render();

    expect(await screen.findByRole('heading', { name: 'No batches yet' })).toBeInTheDocument();
    await t.user.click(screen.getByRole('button', { name: 'New batch' }));
    const select = await screen.findByLabelText('Approved paper');
    // Only approved papers are offered.
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([expect.stringContaining('Approved mid-term')]);
    await t.user.type(screen.getByLabelText('Batch title (optional)'), 'Section A');
    await t.user.click(screen.getByRole('button', { name: 'Create batch' }));

    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/evaluations\/[0-9a-f-]+$/);
    });
    expect(t.evaluation.state.requests.find((r) => r.method === 'POST')?.body).toEqual({
      paperId: approved.id,
      title: 'Section A',
    });
    expect(await screen.findByRole('heading', { name: 'Section A' })).toBeInTheDocument();
  });

  it('explains what to do when no paper is approved yet', async () => {
    const t = setup('/evaluations');
    t.render();
    await t.user.click(await screen.findByRole('button', { name: 'New batch' }));
    expect(await screen.findByText(/No approved papers yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create batch' })).toBeDisabled();
  });
});

describe('batch page', () => {
  it('uploads sheets, reports rejected files, and starts the evaluation', async () => {
    const t = setup('');
    const batch = t.evaluation.addBatch();
    const { user } = t;
    window.history.replaceState(null, '');
    const router = createMemoryRouter(routes, { initialEntries: [`/evaluations/${batch.id}`] });
    server.use(
      ...t.evaluation.handlers,
      ...t.assessment.handlers,
      ...createFakeBackend({ session: true, sessionUser: faculty }).handlers,
    );
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );

    expect(await screen.findByRole('heading', { name: 'DevOps mid-term' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Start evaluation/ })).toBeDisabled();

    // jsdom's FormData loses file names when Node's fetch serialises it (a browser keeps them),
    // so this test uses Node's own FormData and File, as the browser would use its own.
    const NodeFormData = (await new Response(new URLSearchParams('a=1')).formData())
      .constructor as typeof FormData;
    vi.stubGlobal('FormData', NodeFormData);
    const files = ['21CS001.pdf', '21cs002.pdf', 'bad name!.pdf'].map(
      (name) => new NodeFile(['%PDF-1.7'], name, { type: 'application/pdf' }) as unknown as File,
    );
    await user.upload(screen.getByLabelText('Choose answer sheet files'), files);

    await new Promise((r) => setTimeout(r, 800));
    process.stdout.write(
      `\nDBG ${document.querySelector('.dropzone')?.parentElement?.textContent ?? 'none'} REQ ${JSON.stringify(t.evaluation.state.requests)}\n`,
    );
    expect(await screen.findByText(/2 sheets uploaded, 1 rejected/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Rejected files' })).getByText('bad name!.pdf'),
    ).toBeInTheDocument();
    expect(t.evaluation.state.requests.find((r) => r.path.endsWith('/sheets'))?.body).toEqual([
      '21CS001.pdf',
      '21cs002.pdf',
      'bad name!.pdf',
    ]);

    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: '21CS002' })).toBeInTheDocument();

    const start = await screen.findByRole('button', { name: 'Start evaluation (2)' });
    await user.click(start);
    expect(await screen.findByText('2 sheets sent for AI evaluation')).toBeInTheDocument();
    await waitFor(() => {
      expect(within(screen.getByRole('table')).getAllByText('Queued')).toHaveLength(2);
    });
  });

  it('updates sheet rows live from progress events', async () => {
    const t = setup('');
    const batch = t.evaluation.addBatch();
    const sheet = t.evaluation.addSheet(batch.id, { rollNo: '21CS010', status: 'QUEUED' });
    const router = createMemoryRouter(routes, { initialEntries: [`/evaluations/${batch.id}`] });
    server.use(
      ...t.evaluation.handlers,
      ...t.assessment.handlers,
      ...createFakeBackend({ session: true, sessionUser: faculty }).handlers,
    );
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );

    const row = (await screen.findByRole('link', { name: '21CS010' })).closest('tr');
    if (!row) throw new Error('row not found');
    expect(within(row).getByText('Queued')).toBeInTheDocument();
    expect(await screen.findByText('Live')).toBeInTheDocument();

    act(() => {
      progress.emit({
        batchId: batch.id,
        sheetId: sheet.id,
        rollNo: '21CS010',
        status: 'EVALUATED',
        totalMarks: 7.5,
        at: new Date().toISOString(),
      });
    });
    expect(within(row).getByText('Evaluated')).toBeInTheDocument();
    expect(within(row).getByText('7.5 / 10')).toBeInTheDocument();
  });
});

describe('marking rubric', () => {
  it('blocks the start while the AI is writing the rubric', async () => {
    const t = setup('');
    const batch = t.evaluation.addBatch({ rubricStatus: 'GENERATING' });
    t.evaluation.addSheet(batch.id);
    t.render(`/evaluations/${batch.id}`);

    expect(await screen.findByText(/Writing the rubric/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Start evaluation/ })).toBeDisabled();
    expect(
      screen.getByText('Evaluation can start once the marking rubric below is ready.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Regenerate all' })).toBeDisabled();
  });

  it('shows where each criterion came from and saves faculty edits', async () => {
    const t = setup('');
    const batch = t.evaluation.addBatch();
    t.render(`/evaluations/${batch.id}`);

    expect(await screen.findByText('Explains canary')).toBeInTheDocument();
    expect(screen.getByText('From the paper')).toBeInTheDocument();
    expect(screen.getByText('AI generated')).toBeInTheDocument();

    await t.user.click(screen.getByRole('button', { name: 'Edit the rubric of question 2' }));
    const save = screen.getByRole('button', { name: 'Save criteria' });
    await t.user.clear(screen.getByLabelText('Marks for criterion 2'));
    await t.user.type(screen.getByLabelText('Marks for criterion 2'), '2');
    expect(screen.getByText(/add up to 5 of 6 marks/)).toBeInTheDocument();
    expect(save).toBeDisabled();

    await t.user.click(screen.getByRole('button', { name: 'Add criterion' }));
    await t.user.type(screen.getByLabelText('Criterion 3'), 'Mentions rollback');
    await t.user.type(screen.getByLabelText('Marks for criterion 3'), '1');
    await t.user.click(save);

    expect(await screen.findByText('Mentions rollback')).toBeInTheDocument();
    expect(screen.getByText('Edited by you')).toBeInTheDocument();
    expect(t.evaluation.state.requests.find((r) => r.method === 'PUT')?.body).toEqual({
      questions: [
        {
          questionId: '30000000-0000-4000-8000-000000000002',
          criteria: [
            { criterion: 'Explains blue-green', marks: 3 },
            { criterion: 'Explains canary', marks: 2 },
            { criterion: 'Mentions rollback', marks: 1 },
          ],
        },
      ],
    });
  });

  it('asks the AI to regenerate, and locks the rubric once grading has started', async () => {
    const t = setup('');
    const batch = t.evaluation.addBatch();
    t.render(`/evaluations/${batch.id}`);

    await t.user.click(await screen.findByRole('button', { name: 'Regenerate all' }));
    expect(await screen.findByText(/Writing the rubric/)).toBeInTheDocument();
    expect(
      t.evaluation.state.requests.find((r) => r.path.endsWith('/rubric/generate'))?.body,
    ).toEqual({ scope: 'all' });

    const locked = t.evaluation.addBatch({ title: 'Graded batch' });
    t.evaluation.addSheet(locked.id, { status: 'EVALUATED' });
    cleanup();
    t.render(`/evaluations/${locked.id}`);
    expect(await screen.findByText('Locked')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Regenerate all' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Edit the rubric of question/ }),
    ).not.toBeInTheDocument();
  });
});

describe('sheet review', () => {
  const Q1 = '30000000-0000-4000-8000-000000000001';
  const Q2 = '30000000-0000-4000-8000-000000000002';

  function evaluatedSheet(
    t: ReturnType<typeof setup>,
    status: 'EVALUATED' | 'NEEDS_REVIEW' = 'NEEDS_REVIEW',
  ) {
    const batch = t.evaluation.addBatch();
    return t.evaluation.addSheet(batch.id, {
      rollNo: '21CS042',
      status,
      totalMarks: 6,
      minConfidence: 0.4,
      evaluatedBy: 'gemini:gemini-2.5-flash',
      lastError: 'question 2: AI confidence 0.40 is below 0.6',
      results: [
        {
          questionId: Q1,
          position: 1,
          coCode: 'CO1',
          marksAwarded: 4,
          maxMarks: 4,
          feedback: 'Correct.',
          confidence: 0.9,
          illegible: false,
          source: 'AI',
          aiMarks: null,
        },
        {
          questionId: Q2,
          position: 2,
          coCode: 'CO2',
          marksAwarded: 2,
          maxMarks: 6,
          feedback: 'Partly right.',
          confidence: 0.4,
          illegible: false,
          source: 'AI',
          aiMarks: null,
        },
      ],
    });
  }

  function renderSheet(t: ReturnType<typeof setup>, id: string) {
    const router = createMemoryRouter(routes, { initialEntries: [`/evaluations/sheets/${id}`] });
    server.use(
      ...t.evaluation.handlers,
      ...t.assessment.handlers,
      ...createFakeBackend({ session: true, sessionUser: faculty }).handlers,
    );
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    return router;
  }

  it('shows the file, the AI marks and why it needs review', async () => {
    const t = setup('');
    const sheet = evaluatedSheet(t);
    renderSheet(t, sheet.id);

    expect(await screen.findByRole('heading', { name: '21CS042' })).toBeInTheDocument();
    expect(screen.getByText(/AI confidence 0.40 is below 0.6/)).toBeInTheDocument();
    expect(await screen.findByTitle('Answer sheet of 21CS042')).toHaveAttribute(
      'src',
      'blob:sheet',
    );
    expect(screen.getByLabelText('Marks for question 2')).toHaveValue(2);
    expect(screen.getByText('Total 6 / 10')).toBeInTheDocument();
  });

  it('saves changed marks before approving', async () => {
    const t = setup('');
    const sheet = evaluatedSheet(t);
    renderSheet(t, sheet.id);
    const marks = await screen.findByLabelText('Marks for question 2');

    await t.user.clear(marks);
    await t.user.type(marks, '7');
    expect(await screen.findByText(/between 0 and the question maximum/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save and approve' })).toBeDisabled();

    await t.user.clear(marks);
    await t.user.type(marks, '4.5');
    expect(screen.getByText('Total 8.5 / 10')).toBeInTheDocument();
    await t.user.click(screen.getByRole('button', { name: 'Save and approve' }));

    expect(await screen.findByText('Sheet approved')).toBeInTheDocument();
    const calls = t.evaluation.state.requests.map(
      (r) => `${r.method} ${r.path.split('/').slice(-1)[0] ?? ''}`,
    );
    expect(calls).toEqual(['PATCH results', 'POST approve']);
    expect(t.evaluation.state.requests[0]?.body).toEqual({
      results: [{ questionId: Q2, marksAwarded: 4.5 }],
    });
    expect(screen.getByText(/These marks are final/)).toBeInTheDocument();
    expect(screen.getByText('AI suggested 2')).toBeInTheDocument();
  });

  it('requires a reason to reject', async () => {
    const t = setup('');
    const sheet = evaluatedSheet(t, 'EVALUATED');
    renderSheet(t, sheet.id);

    await t.user.click(await screen.findByRole('button', { name: 'Reject' }));
    const confirm = screen.getByRole('button', { name: 'Confirm rejection' });
    expect(confirm).toBeDisabled();
    await t.user.type(screen.getByLabelText('Why is this sheet rejected?'), 'Wrong student');
    await t.user.click(confirm);
    expect(await screen.findByText('Sheet rejected')).toBeInTheDocument();
    expect(sheet.status).toBe('REJECTED');
  });

  it('offers a retry for a failed sheet', async () => {
    const t = setup('');
    const batch = t.evaluation.addBatch();
    const sheet = t.evaluation.addSheet(batch.id, {
      status: 'FAILED',
      lastError: 'Failed after 3 attempts: HTTP 503',
      attempts: 3,
    });
    renderSheet(t, sheet.id);

    expect(await screen.findByText(/Failed after 3 attempts/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    await t.user.click(screen.getByRole('button', { name: 'Re-evaluate with AI' }));
    expect(await screen.findByText('Sent for re-evaluation')).toBeInTheDocument();
    expect(sheet.status).toBe('QUEUED');
  });
});
