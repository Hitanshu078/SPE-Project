import { RiArrowLeftLine, RiCompass3Line, RiErrorWarningLine, RiLock2Line } from '@remixicon/react';
import { Link } from 'react-router';
import { Card } from '../components/ui';

function ErrorCard({
  icon: Icon,
  title,
  text,
}: {
  icon: typeof RiCompass3Line;
  title: string;
  text: string;
}) {
  return (
    <div className="error-page">
      <Card className="error-page__card">
        <Icon size={36} className="error-page__icon" aria-hidden="true" />
        <h1 className="error-page__title">{title}</h1>
        <p className="card-text">{text}</p>
        <Link className="btn btn--ghost" to="/">
          <RiArrowLeftLine size={16} aria-hidden="true" />
          Back to YourSarthi
        </Link>
      </Card>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <ErrorCard
      icon={RiCompass3Line}
      title="Page not found"
      text="The page you were looking for does not exist or has moved."
    />
  );
}

/** Shown if a page crashes while rendering, instead of a blank screen. */
export function RouteErrorPage() {
  return (
    <ErrorCard
      icon={RiErrorWarningLine}
      title="Something went wrong"
      text="This page hit an unexpected error. Going back usually helps; if it keeps happening, please report it."
    />
  );
}

/**
 * Shown inside the app shell when the signed-in user's role may not open a page: by the
 * RequireRole guard, or when the server answers 403 (for example after a role change).
 */
export function NotAllowed() {
  return (
    <Card className="not-allowed" role="region" aria-labelledby="not-allowed-title">
      <RiLock2Line size={32} className="error-page__icon" aria-hidden="true" />
      <h2 id="not-allowed-title" className="error-page__title">
        You don't have access to this page
      </h2>
      <p className="card-text">
        Your account's role doesn't include this page. If you think it should, ask an administrator.
      </p>
      <Link className="btn btn--ghost" to="/">
        <RiArrowLeftLine size={16} aria-hidden="true" />
        Back to my profile
      </Link>
    </Card>
  );
}
