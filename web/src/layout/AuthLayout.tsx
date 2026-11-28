import {
  RiBarChartBoxLine,
  RiFileCheckLine,
  RiShieldCheckLine,
  RiUserSettingsLine,
  type RemixiconComponentType,
} from '@remixicon/react';
import type { ReactNode } from 'react';
import { Monogram } from './Brand';

const FEATURES: { icon: RemixiconComponentType; title: string; text: string }[] = [
  { icon: RiFileCheckLine, title: 'AI-assisted evaluation', text: 'Faster, consistent marking' },
  { icon: RiBarChartBoxLine, title: 'Outcome analytics', text: 'Course outcomes at a glance' },
  { icon: RiUserSettingsLine, title: 'Role-based access', text: 'Admin, faculty and students' },
  {
    icon: RiShieldCheckLine,
    title: 'Secure by design',
    text: 'Short-lived tokens, rotating sessions',
  },
];

/** Split screen for sign-in and registration: brand hero on the left, the form on the right. */
export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <div className="auth-layout">
      <aside className="auth-hero" aria-hidden="true">
        <div className="auth-hero__brand">
          <Monogram size={44} />
          <div>
            <div className="auth-hero__name">YourSarthi</div>
            <div className="auth-hero__tagline-small">Learning management</div>
          </div>
        </div>

        <div className="auth-hero__body">
          <span className="auth-hero__pill">
            <span className="auth-hero__dot" />
            AI-powered learning management
          </span>
          <h1 className="auth-hero__title">
            Learning, <span className="auth-hero__accent">assessed fairly.</span>
          </h1>
          <p className="auth-hero__lead">
            Courses, assessments and evaluation in one place, for faculty, students and
            administrators.
          </p>
          <ul className="auth-hero__features">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <li key={title} className="auth-hero__feature">
                <span className="auth-hero__feature-icon">
                  <Icon size={17} />
                </span>
                <span>
                  <strong>{title}</strong>
                  <small>{text}</small>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <p className="auth-hero__footer">YourSarthi · CSE 816 capstone</p>
      </aside>

      <main className="auth-panel">
        <div className="auth-panel__inner fade-in-up">
          <div className="auth-panel__mobile-brand">
            <Monogram size={36} />
            <span>YourSarthi</span>
          </div>
          <h1 className="auth-panel__title">{title}</h1>
          <p className="auth-panel__subtitle">{subtitle}</p>
          {children}
        </div>
      </main>
    </div>
  );
}
