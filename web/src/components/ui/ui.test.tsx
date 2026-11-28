import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Badge, Banner, Button, Spinner, TextField } from './index';

describe('Button', () => {
  it('defaults to type="button" so it never submits a form by accident', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button');
  });

  it('calls onClick', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Save</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('is disabled and marked busy while loading, and ignores clicks', async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Signing in…
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Signing in…' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('applies the variant class', () => {
    render(<Button variant="primary">Go</Button>);
    expect(screen.getByRole('button', { name: 'Go' })).toHaveClass('btn', 'btn--primary');
  });
});

describe('TextField', () => {
  it('associates the label with the input', () => {
    render(<TextField label="Email address" type="email" />);
    expect(screen.getByLabelText('Email address')).toHaveAttribute('type', 'email');
  });

  it('marks the input invalid and links the error message to it', () => {
    render(<TextField label="Email address" error="must be a valid email address" />);
    const input = screen.getByLabelText('Email address');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('must be a valid email address');
  });

  it('shows a hint when there is no error', () => {
    render(<TextField label="Password" hint="At least 8 characters" />);
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription('At least 8 characters');
  });

  it('lets the user reveal and hide a password', async () => {
    render(<TextField label="Password" type="password" />);
    const input = screen.getByLabelText('Password');
    expect(input).toHaveAttribute('type', 'password');

    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(input).toHaveAttribute('type', 'password');
  });

  it('has no reveal toggle for non-password fields', () => {
    render(<TextField label="Name" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Banner', () => {
  it('announces errors immediately (role="alert")', () => {
    render(<Banner tone="error">Invalid email or password</Banner>);
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid email or password');
  });

  it('uses a polite status role for other tones', () => {
    render(<Banner tone="success">Saved</Banner>);
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
  });
});

describe('Badge and Spinner', () => {
  it('renders badge text with its tone', () => {
    render(<Badge tone="accent">ADMIN</Badge>);
    expect(screen.getByText('ADMIN')).toHaveClass('badge', 'badge--accent');
  });

  it('is decorative without a label and announced with one', () => {
    const { rerender } = render(<Spinner />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    rerender(<Spinner label="Loading users" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading users');
  });
});
