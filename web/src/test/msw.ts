import type { AuthTokenResponse, PublicUser } from '@yoursarthi/contracts';
import { HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';

/** A fake network for tests: requests are intercepted below fetch, so real client code runs. */
export const server = setupServer();

/** Absolute URL of an API path, as the client requests it (jsdom page origin + /api/v1). */
export const apiUrl = (path: string) => `${window.location.origin}/api/v1${path}`;

export const testUser: PublicUser = {
  id: '4d16b0ef-623a-4ea4-8e85-1b8f2526ff39',
  name: 'Asha Rao',
  email: 'asha@example.com',
  role: 'STUDENT',
  isActive: true,
  createdAt: '2026-11-28T09:27:11.087Z',
  updatedAt: '2026-11-28T09:27:11.087Z',
};

export function tokenResponse(accessToken: string, expiresIn = 900): AuthTokenResponse {
  return { accessToken, tokenType: 'Bearer', expiresIn, user: testUser };
}

export const ok = (data: unknown, message?: string) =>
  HttpResponse.json({ success: true, data, ...(message && { message }) });

export const fail = (status: number, code: string, message = 'error') =>
  HttpResponse.json({ success: false, error: { code, message } }, { status });
