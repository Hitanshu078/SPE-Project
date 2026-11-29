import { RiCloseLine, RiLogoutBoxRLine, RiMenuLine } from '@remixicon/react';
import { useState } from 'react';
import { NavLink, Outlet, useMatches } from 'react-router';
import { useAuth, useCurrentUser } from '../auth/AuthProvider';
import { Button } from '../components/ui';
import { cx } from '../lib/cx';
import { Avatar, Monogram } from './Brand';
import { navigationFor, ROLE_LABELS } from './navigation';

export interface RouteHandle {
  title?: string;
  subtitle?: string;
}

/** Signed-in layout: sidebar (role-aware navigation, user card) and a header with sign-out. */
export function AppShell() {
  const user = useCurrentUser();
  const { logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const handle = useMatches()
    .map((match) => match.handle as RouteHandle | undefined)
    .findLast((h) => h?.title);

  const closeMenu = () => {
    setMenuOpen(false);
  };

  return (
    <div className="shell">
      {menuOpen && <div className="shell__backdrop" onClick={closeMenu} aria-hidden="true" />}

      <aside className={cx('sidebar', menuOpen && 'sidebar--open')} aria-label="Main navigation">
        <div className="sidebar__brand">
          <Monogram />
          <div>
            <div className="sidebar__name">YourSarthi</div>
            <div className="sidebar__role">{ROLE_LABELS[user.role]} portal</div>
          </div>
          <button
            type="button"
            className="icon-button sidebar__close"
            onClick={closeMenu}
            aria-label="Close menu"
          >
            <RiCloseLine size={18} />
          </button>
        </div>

        <nav className="sidebar__nav">
          {navigationFor(user.role).map((section) => (
            <div key={section.label}>
              <div className="sidebar__section">{section.label}</div>
              {section.items.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={to === '/'}
                  onClick={closeMenu}
                  className={({ isActive }) =>
                    cx('sidebar__item', isActive && 'sidebar__item--active')
                  }
                >
                  <Icon size={17} aria-hidden="true" />
                  {label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar__user">
          <Avatar name={user.name} />
          <div className="sidebar__user-text">
            <div className="sidebar__user-name">{user.name}</div>
            <div className="sidebar__user-email">{user.email}</div>
          </div>
        </div>
      </aside>

      <div className="shell__main">
        <header className="topbar">
          <button
            type="button"
            className="icon-button topbar__menu"
            onClick={() => {
              setMenuOpen(true);
            }}
            aria-label="Open menu"
          >
            <RiMenuLine size={18} />
          </button>
          <div className="topbar__titles">
            <h1 className="topbar__title">{handle?.title ?? 'YourSarthi'}</h1>
            {handle?.subtitle && <p className="topbar__subtitle">{handle.subtitle}</p>}
          </div>
          <div className="topbar__actions">
            <Avatar name={user.name} size={32} />
            <Button
              variant="danger"
              icon={RiLogoutBoxRLine}
              loading={signingOut}
              onClick={() => {
                setSigningOut(true);
                void logout();
              }}
            >
              Sign out
            </Button>
          </div>
        </header>

        <main className="shell__content fade-in-up">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
