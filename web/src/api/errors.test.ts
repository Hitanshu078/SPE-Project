import { ErrorCode } from '@yoursarthi/contracts';
import { describe, expect, it } from 'vitest';
import { createTokenStore } from '../auth/token-store';
import { ApiError, ClientErrorCode, describeError } from './errors';

describe('describeError', () => {
  it.each([...Object.values(ErrorCode), ...Object.values(ClientErrorCode)])(
    'has a user-facing message for %s',
    (code) => {
      const message = describeError(new ApiError(400, code, 'raw server text'));
      expect(message.length).toBeGreaterThan(10);
      expect(message).not.toBe('raw server text');
    },
  );

  it('uses a generic message for anything that is not an ApiError', () => {
    expect(describeError(new TypeError('x is undefined'))).toBe(
      'Something went wrong on our side. Please try again.',
    );
    expect(describeError('a string')).toMatch(/Something went wrong/);
  });

  it('never exposes the raw server message', () => {
    expect(
      describeError(new ApiError(500, 'INTERNAL_ERROR', 'stack trace at db.js:42')),
    ).not.toMatch(/db\.js/);
  });
});

describe('ApiError.fieldErrors', () => {
  it('is empty for non-validation errors', () => {
    expect(new ApiError(401, 'INVALID_CREDENTIALS', 'x').fieldErrors()).toEqual({});
  });
});

describe('createTokenStore', () => {
  it('reports time left until expiry, and null without a token', () => {
    let now = 1000;
    const store = createTokenStore(() => now);
    expect(store.msUntilExpiry()).toBeNull();

    store.set('t', 60);
    expect(store.get()).toBe('t');
    expect(store.msUntilExpiry()).toBe(60_000);

    now += 61_000;
    expect(store.msUntilExpiry()).toBe(-1000);

    store.clear();
    expect(store.get()).toBeNull();
    expect(store.msUntilExpiry()).toBeNull();
  });
});
