import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('App (F0 placeholder)', () => {
  it('renders the product name', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'YourSarthi' })).toBeInTheDocument();
  });

  it('renders every role from @yoursarthi/contracts (workspace package resolves)', () => {
    render(<App />);
    for (const role of ['ADMIN', 'FACULTY', 'STUDENT']) {
      expect(screen.getByText(role)).toBeInTheDocument();
    }
  });
});
