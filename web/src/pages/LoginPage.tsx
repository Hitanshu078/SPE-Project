import { RiLockLine, RiLoginCircleLine, RiMailLine } from '@remixicon/react';
import { useState, type SyntheticEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, describeError } from '../api/errors';
import { useAuth, type SignedOutNotice } from '../auth/AuthProvider';
import { Banner, Button, TextField, type BannerTone } from '../components/ui';
import { AuthLayout } from '../layout/AuthLayout';

const NOTICES: Record<SignedOutNotice, { tone: BannerTone; text: string }> = {
  session_expired: { tone: 'info', text: 'Your session has ended. Please sign in again.' },
  session_reused: {
    tone: 'warning',
    text: 'For your security, your session was ended because it was used from somewhere else. Please sign in again.',
  },
  signed_out_everywhere: { tone: 'success', text: 'You have been signed out on all devices.' },
  server_unreachable: {
    tone: 'warning',
    text: 'We could not reach the server to restore your session. Check your connection and sign in again.',
  },
};

export function LoginPage() {
  const { state, login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const notice = state.status === 'anonymous' && state.notice ? NOTICES[state.notice] : null;
  const fieldErrors = error instanceof ApiError ? error.fieldErrors() : {};

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await login({ email, password });
      // GuestOnly now redirects to where the user was going.
    } catch (caught) {
      setError(caught);
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout title="Welcome back" subtitle="Faster exam grading with AI, approved by faculty">
      <form className="auth-form" onSubmit={(e) => void handleSubmit(e)}>
        {notice && !error && <Banner tone={notice.tone}>{notice.text}</Banner>}
        {error !== null && <Banner tone="error">{describeError(error)}</Banner>}

        <TextField
          label="Email address"
          icon={RiMailLine}
          type="email"
          name="email"
          autoComplete="username"
          placeholder="you@example.com"
          required
          value={email}
          error={fieldErrors.email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
        />
        <TextField
          label="Password"
          icon={RiLockLine}
          type="password"
          name="password"
          autoComplete="current-password"
          placeholder="Your password"
          required
          value={password}
          error={fieldErrors.password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
        />

        <Button
          type="submit"
          variant="primary"
          size="lg"
          full
          icon={RiLoginCircleLine}
          loading={submitting}
        >
          {submitting ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>

      <p className="auth-panel__switch">
        New to YourSarthi? <Link to="/register">Create an account</Link>
      </p>
    </AuthLayout>
  );
}
