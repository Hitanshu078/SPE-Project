import type { PublicUser } from '@yoursarthi/contracts';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AuthProvider } from '../../auth/AuthProvider';
import { routes } from '../../routes';
import { createFakeAssessment } from '../../test/fake-assessment';
import { createFakeBackend } from '../../test/fake-backend';
import { server, testUser } from '../../test/msw';

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const faculty: PublicUser = {
  ...testUser,
  id: '5a1f0d2e-1111-4c2b-9d55-6d0f3a1c9e02',
  name: 'Dr. Meera Iyer',
  email: 'meera@example.com',
  role: 'FACULTY',
};
const colleague: PublicUser = {
  ...faculty,
  id: '5a1f0d2e-2222-4c2b-9d55-6d0f3a1c9e03',
  name: 'Prof. Rao',
};

function renderAs(user: PublicUser, path: string) {
  const identity = createFakeBackend({
    session: true,
    sessionUser: user,
    users: [faculty, colleague],
  });
  const assessment = createFakeAssessment({ currentUser: () => identity.state.current });
  server.use(...assessment.handlers, ...identity.handlers);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return { assessment, router, user: userEvent.setup() };
}

describe('access', () => {
  it('shows the Assessment section to faculty', async () => {
    renderAs(faculty, '/');
    const nav = await screen.findByRole('navigation');
    expect(within(nav).getByRole('link', { name: 'Question bank' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Moderation' })).toBeInTheDocument();
  });

  it('hides it from students and refuses the page if typed in', async () => {
    renderAs(testUser, '/questions');
    expect(
      await screen.findByRole('heading', { name: "You don't have access to this page" }),
    ).toBeInTheDocument();
    const nav = screen.getByRole('navigation');
    expect(within(nav).queryByRole('link', { name: 'Question bank' })).not.toBeInTheDocument();
  });
});

describe('question bank', () => {
  it('lists questions with their tags', async () => {
    const { assessment } = renderAs(faculty, '/');
    assessment.addQuestion({
      text: 'Explain canary releases',
      coCode: 'CO3',
      bloomLevel: 'L4',
      difficulty: 'HARD',
    });
    // Navigate after seeding, so the list loads the seeded question.
    await screen.findByRole('navigation');
    await userEvent.click(screen.getByRole('link', { name: 'Question bank' }));
    const table = await screen.findByRole('table');
    expect(
      within(table).getByRole('link', { name: 'Explain canary releases' }),
    ).toBeInTheDocument();
    expect(within(table).getByText('CS816 · CO3')).toBeInTheDocument();
    expect(within(table).getByText('Hard')).toBeInTheDocument();
  });

  it('creates a question with a rubric and shows server validation errors', async () => {
    const { assessment, router, user } = renderAs(faculty, '/questions/new');
    await user.type(await screen.findByLabelText('Course code'), 'cs816');
    await user.type(screen.getByLabelText('Course outcome'), 'co2');
    await user.type(screen.getByLabelText('Question'), 'Compare blue-green and canary.');
    await user.type(screen.getByLabelText('Maximum marks'), '5');
    await user.click(screen.getByRole('button', { name: 'Add criterion' }));
    await user.type(screen.getByLabelText('Criterion 1'), 'Explains both');
    await user.type(screen.getByLabelText('Marks for criterion 1'), '3');
    expect(screen.getByText('Criteria add up to 3 of 5 marks')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Create question' }));
    expect(
      await screen.findByText('criteria add up to 3 marks but the question is worth 5'),
    ).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Marks for criterion 1'));
    await user.type(screen.getByLabelText('Marks for criterion 1'), '5');
    await user.click(screen.getByRole('button', { name: 'Create question' }));

    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/questions\/[0-9a-f-]+$/);
    });
    const created = assessment.state.requests
      .filter((r) => r.method === 'POST' && r.path.endsWith('/questions'))
      .at(-1);
    expect(created?.body).toMatchObject({
      courseCode: 'CS816',
      coCode: 'CO2',
      maxMarks: 5,
      rubric: [{ criterion: 'Explains both', marks: 5 }],
    });
  });
});

describe('paper builder and moderation', () => {
  it('lets the author choose questions and submit the paper', async () => {
    const identity = createFakeBackend({ session: true, sessionUser: faculty });
    const assessment = createFakeAssessment({ currentUser: () => identity.state.current });
    const q1 = assessment.addQuestion({ text: 'Define a readiness probe', maxMarks: 4 });
    assessment.addQuestion({ text: 'Another course question', courseCode: 'CS700' });
    const paper = assessment.addPaper();
    server.use(...assessment.handlers, ...identity.handlers);
    const router = createMemoryRouter(routes, { initialEntries: [`/papers/${paper.id}`] });
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    const user = userEvent.setup();

    expect(await screen.findByRole('heading', { name: 'DevOps mid-term' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit for moderation' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Choose questions' }));
    const bank = await screen.findByRole('region', { name: 'Question bank' });
    // Only questions of the paper's course are offered.
    expect(within(bank).queryByText(/Another course question/)).not.toBeInTheDocument();
    await user.click(
      await within(bank).findByRole('button', { name: /Add: Define a readiness probe/ }),
    );
    await user.click(screen.getByRole('button', { name: 'Save questions' }));

    expect(await screen.findByText('Questions saved')).toBeInTheDocument();
    expect(assessment.state.requests.find((r) => r.method === 'PUT')?.body).toEqual({
      questionIds: [q1.id],
    });

    await user.click(screen.getByRole('button', { name: 'Submit for moderation' }));
    expect(
      await screen.findByText('Submitted for moderation', { selector: '.banner *' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Awaiting moderation').length).toBeGreaterThan(0);
    expect(screen.getByText('Waiting for a colleague to moderate this paper.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('lets a colleague review: a comment is required to request changes, then approve', async () => {
    const identity = createFakeBackend({ session: true, sessionUser: colleague });
    const assessment = createFakeAssessment({ currentUser: () => identity.state.current });
    const q = assessment.addQuestion({ createdBy: faculty.id });
    const paper = assessment.addPaper({
      createdBy: faculty.id,
      status: 'SUBMITTED',
      questions: [
        {
          questionId: q.id,
          position: 1,
          text: q.text,
          maxMarks: q.maxMarks,
          coCode: q.coCode,
          bloomLevel: q.bloomLevel,
          difficulty: q.difficulty,
          modelAnswer: q.modelAnswer,
          rubric: [],
        },
      ],
    });
    server.use(...assessment.handlers, ...identity.handlers);
    const router = createMemoryRouter(routes, { initialEntries: ['/moderation'] });
    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole('link', { name: 'DevOps mid-term' }));
    await screen.findByRole('heading', { name: 'Review this paper' });

    await user.click(screen.getByRole('button', { name: 'Request changes' }));
    expect(screen.getByText('Explain what needs to change')).toBeInTheDocument();
    expect(assessment.state.requests.some((r) => r.path.endsWith('/request-changes'))).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Paper approved')).toBeInTheDocument();
    expect(paper.status).toBe('APPROVED');
    expect(screen.getByText(/Approved and frozen/)).toBeInTheDocument();
    const history = screen.getByRole('list', { name: 'Moderation history' });
    expect(within(history).getByText('Approved')).toBeInTheDocument();
  });

  it('shows an empty inbox with the four-eyes explanation', async () => {
    renderAs(faculty, '/moderation');
    expect(await screen.findByRole('heading', { name: 'Nothing to review' })).toBeInTheDocument();
    expect(screen.getByText(/four-eyes principle/)).toBeInTheDocument();
  });
});
