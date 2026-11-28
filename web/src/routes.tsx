import type { RouteObject } from 'react-router';
import { GuestOnly, RequireAuth, RequireRole } from './auth/guards';
import { AppShell, type RouteHandle } from './layout/AppShell';
import { AdminUsersPage } from './pages/AdminUsersPage';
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
            ],
          },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
