// Adds DOM matchers such as toBeInTheDocument() and toHaveAccessibleName() to Vitest's expect.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Unmount rendered components between tests so they cannot leak into each other.
afterEach(() => {
  cleanup();
});
