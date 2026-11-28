import { RiLockLine, RiMailLine, RiUser3Line, RiUserAddLine } from '@remixicon/react';
import { ErrorCode } from '@yoursarthi/contracts';
import { useState, type SyntheticEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, describeError } from '../api/errors';
import { useAuth } from '../auth/AuthProvider';
import { Banner, Button, TextField } from '../components/ui';
import { AuthLayout } from '../layout/AuthLayout';

export function RegisterPage() {
  const { register } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const apiError = error instanceof ApiError ? error : null;
  const fieldErrors = apiError?.fieldErrors() ?? {};
  const emailTaken = apiError?.code === ErrorCode.EMAIL_ALREADY_REGISTERED;

  const update = (field: keyof typeof form) => (event: { target: { value: string } }) => {
    setForm((current) => ({ ...current, [field]: event.target.value }));
  };

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await register(form); // signs in afterwards; GuestOnly then redirects
    } catch (caught) {
      setError(caught);
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout title="Create your account" subtitle="Join YourSarthi as a student">
      <form className="auth-form" onSubmit={(e) => void handleSubmit(e)}>
        {error !== null && (
          <Banner tone="error">
            {describeError(error)}
            {emailTaken && (
              <>
                {' '}
                <Link to="/login">Sign in</Link>
              </>
            )}
          </Banner>
        )}

        <TextField
          label="Full name"
          icon={RiUser3Line}
          name="name"
          autoComplete="name"
          placeholder="Asha Rao"
          required
          maxLength={100}
          value={form.name}
          error={fieldErrors.name}
          onChange={update('name')}
        />
        <TextField
          label="Email address"
          icon={RiMailLine}
          type="email"
          name="email"
          autoComplete="email"
          placeholder="you@example.com"
          required
          value={form.email}
          error={fieldErrors.email ?? (emailTaken ? 'Already registered' : undefined)}
          onChange={update('email')}
        />
        <TextField
          label="Password"
          icon={RiLockLine}
          type="password"
          name="password"
          autoComplete="new-password"
          placeholder="At least 8 characters"
          hint="At least 8 characters. A passphrase of a few words works well."
          required
          minLength={8}
          maxLength={128}
          value={form.password}
          error={fieldErrors.password}
          onChange={update('password')}
        />

        <Button
          type="submit"
          variant="primary"
          size="lg"
          full
          icon={RiUserAddLine}
          loading={submitting}
        >
          {submitting ? 'Creating account…' : 'Create account'}
        </Button>
      </form>

      <p className="auth-panel__switch">
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </AuthLayout>
  );
}
