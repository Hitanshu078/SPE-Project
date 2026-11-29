import type { RouteObject } from 'react-router';
import { GuestOnly, RequireAuth, RequireRole } from './auth/guards';
import { AppShell, type RouteHandle } from './layout/AppShell';
import { AdminUsersPage } from './pages/AdminUsersPage';
import { PaperDetailPage } from './pages/assessment/PaperDetailPage';
import { PapersPage } from './pages/assessment/PapersPage';
import { QuestionFormPage } from './pages/assessment/QuestionFormPage';
import { QuestionsPage } from './pages/assessment/QuestionsPage';
import { BatchesPage } from './pages/evaluation/BatchesPage';
import { BatchPage } from './pages/evaluation/BatchPage';
import { SheetReviewPage } from './pages/evaluation/SheetReviewPage';
import { NotFoundPage, RouteErrorPage } from './pages/ErrorPages';
import { LoginPage } from './pages/LoginPage';
import { ProfilePage } from './pages/ProfilePage';
import { RegisterPage } from './pages/RegisterPage';

const profileHandle: RouteHandle = {
  title: 'My profile',
  subtitle: 'Your account details and sessions',
};

const usersHandle: RouteHandle = {
  title: 'Users',
  subtitle: 'Every account on YourSarthi',
};

const questionsHandle: RouteHandle = {
  title: 'Question bank',
  subtitle: 'Questions with Bloom level, difficulty, model answers and rubrics',
};
const questionHandle: RouteHandle = { title: 'Question', subtitle: 'Question bank' };
const papersHandle: RouteHandle = {
  title: 'Question papers',
  subtitle: 'Build papers and send them for moderation',
};
const paperHandle: RouteHandle = {
  title: 'Question paper',
  subtitle: 'Paper builder and moderation',
};
const moderationHandle: RouteHandle = {
  title: 'Moderation',
  subtitle: 'Papers from colleagues waiting for your review',
};

const batchesHandle: RouteHandle = {
  title: 'AI evaluation',
  subtitle: 'Answer sheets graded by AI, reviewed and approved by you',
};
const batchHandle: RouteHandle = { title: 'Evaluation batch', subtitle: 'AI evaluation' };
const sheetHandle: RouteHandle = { title: 'Review answer sheet', subtitle: 'AI evaluation' };

/** The route table, shared by the browser router (App) and the memory router in tests. */
export const routes: RouteObject[] = [
  {
    errorElement: <RouteErrorPage />,
    children: [
      {
        element: <GuestOnly />,
        children: [
          { path: '/login', element: <LoginPage /> },
          { path: '/register', element: <RegisterPage /> },
        ],
      },
      {
        element: <RequireAuth />,
        children: [
          {
            element: <AppShell />,
            children: [
              { index: true, element: <ProfilePage />, handle: profileHandle },
              {
                element: <RequireRole roles={['ADMIN']} />,
                children: [
                  { path: '/admin/users', element: <AdminUsersPage />, handle: usersHandle },
                ],
              },
              {
                // Staff only: questions carry model answers and rubrics.
                element: <RequireRole roles={['ADMIN', 'FACULTY']} />,
                children: [
                  { path: '/questions', element: <QuestionsPage />, handle: questionsHandle },
                  { path: '/questions/new', element: <QuestionFormPage />, handle: questionHandle },
                  { path: '/questions/:id', element: <QuestionFormPage />, handle: questionHandle },
                  { path: '/papers', element: <PapersPage />, handle: papersHandle },
                  { path: '/papers/:id', element: <PaperDetailPage />, handle: paperHandle },
                  { path: '/moderation', element: <PapersPage inbox />, handle: moderationHandle },
                  { path: '/evaluations', element: <BatchesPage />, handle: batchesHandle },
                  { path: '/evaluations/:id', element: <BatchPage />, handle: batchHandle },
                  {
                    path: '/evaluations/sheets/:id',
                    element: <SheetReviewPage />,
                    handle: sheetHandle,
                  },
                ],
              },
            ],
          },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
