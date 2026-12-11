/**
 * DEVELOPMENT ONLY: creates the demo accounts (one admin, two faculty, four students) that
 * `npm run seed:demo` (scripts/seed-demo.mjs in the repository root) builds its demo data on.
 *
 *   DEMO_PASSWORD='...' npm run seed:demo-users -w @yoursarthi/identity-service
 *
 * There is no HTTP route that sets a role (public registration always creates a STUDENT), so,
 * like bootstrap:admin, this writes to the Identity database directly (DATABASE_URL).
 *
 * Idempotent: an existing demo account gets its role, name and password reset and is
 * re-activated, so a rerun always leaves the accounts in a known state. Only the demo emails
 * below are touched. Refuses to run with NODE_ENV=production.
 */
import { Role } from '@yoursarthi/contracts';
import { Pool } from 'pg';
import { z } from 'zod';
import { postgresUrl } from '../src/config/env.js';
import { withTransaction } from '../src/db/transaction.js';
import { findUserByEmail } from '../src/repositories/users.repository.js';
import { createAccount } from '../src/services/accounts.service.js';
import { hashPassword } from '../src/utils/password.js';
import { passwordSchema } from '../src/validators/auth.validators.js';

/** Keep in sync with DEMO_USERS in scripts/seed-demo.mjs. */
const DEMO_USERS = [
  { email: 'admin@yoursarthi.test', name: 'Neha Kulkarni', role: Role.ADMIN },
  { email: 'priya.sharma@yoursarthi.test', name: 'Dr. Priya Sharma', role: Role.FACULTY },
  { email: 'arjun.mehta@yoursarthi.test', name: 'Dr. Arjun Mehta', role: Role.FACULTY },
  { email: 'ananya.rao@yoursarthi.test', name: 'Ananya Rao', role: Role.STUDENT },
  { email: 'rohan.gupta@yoursarthi.test', name: 'Rohan Gupta', role: Role.STUDENT },
  { email: 'kavya.nair@yoursarthi.test', name: 'Kavya Nair', role: Role.STUDENT },
  { email: 'vikram.singh@yoursarthi.test', name: 'Vikram Singh', role: Role.STUDENT },
] as const;

function fail(message: string): never {
  console.error(`seed:demo-users: ${message}`);
  process.exit(1);
}

if (process.env.NODE_ENV === 'production') {
  fail('refusing to run with NODE_ENV=production (this is a development-only tool)');
}

const password = passwordSchema.safeParse(process.env.DEMO_PASSWORD);
if (!password.success) {
  fail(`DEMO_PASSWORD ${z.prettifyError(password.error)}`);
}

const databaseUrl = postgresUrl.safeParse(process.env.DATABASE_URL);
if (!databaseUrl.success) {
  fail(`DATABASE_URL ${z.prettifyError(databaseUrl.error)}`);
}

const pool = new Pool({ connectionString: databaseUrl.data, max: 1 });
try {
  for (const demo of DEMO_USERS) {
    const outcome = await withTransaction(pool, async (client) => {
      const existing = await findUserByEmail(client, demo.email);
      if (!existing) {
        await createAccount(client, { ...demo, password: password.data }, demo.role);
        return 'created';
      }
      await client.query(
        `UPDATE users SET name = $2, role = $3, password_hash = $4, is_active = TRUE WHERE id = $1`,
        [existing.id, demo.name, demo.role, await hashPassword(password.data)],
      );
      return 'reset';
    });
    console.log(`  ${outcome.padEnd(7)} ${demo.role.padEnd(7)} ${demo.email}`);
  }
} catch (error) {
  fail(`unexpected error: ${(error as Error).message}`);
} finally {
  await pool.end();
}
