import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Role } from '@yoursarthi/contracts';
import { createAccount } from '../../src/services/accounts.service.js';
import {
  AdminBootstrapError,
  bootstrapFirstAdmin,
} from '../../src/services/admin-bootstrap.service.js';
import { verifyPassword } from '../../src/utils/password.js';
import { createTestPool, resetDatabase } from '../helpers/db.js';

const pool = createTestPool();
const admin = { name: 'First Admin', email: 'admin@example.com', password: 'admin-passphrase' };

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
});

async function adminCount(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN'`,
  );
  return rows[0]?.n ?? 0;
}

describe('bootstrapFirstAdmin', () => {
  it('creates an ADMIN with a hashed password when none exists', async () => {
    const created = await bootstrapFirstAdmin(pool, admin);

    expect(created).toMatchObject({ email: 'admin@example.com', role: 'ADMIN', isActive: true });
    await expect(verifyPassword(created.passwordHash, admin.password)).resolves.toBe(true);
    expect(await adminCount()).toBe(1);
  });

  it('refuses once any administrator exists', async () => {
    await bootstrapFirstAdmin(pool, admin);

    await expect(
      bootstrapFirstAdmin(pool, { ...admin, email: 'second@example.com' }),
    ).rejects.toBeInstanceOf(AdminBootstrapError);
    expect(await adminCount()).toBe(1);
  });

  it('never promotes an existing account that uses the same email', async () => {
    await createAccount(pool, { ...admin, name: 'A Student' }, Role.STUDENT);

    await expect(bootstrapFirstAdmin(pool, admin)).rejects.toMatchObject({
      code: 'EMAIL_ALREADY_REGISTERED',
    });
    expect(await adminCount()).toBe(0);
  });

  it('creates exactly one admin when several bootstraps race', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) =>
        bootstrapFirstAdmin(pool, { ...admin, email: `admin${i}@example.com` }),
      ),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(4);
    for (const r of rejected) expect(r.reason).toBeInstanceOf(AdminBootstrapError);
    expect(await adminCount()).toBe(1);
  });
});
