/**
 * DEVELOPMENT ONLY: creates the first administrator account.
 *
 *   BOOTSTRAP_ADMIN_PASSWORD='...' npm run bootstrap:admin -- --email admin@example.com --name "Admin"
 *
 * The password comes from an environment variable, never a command-line argument, because
 * arguments are visible to other users in the process list and are saved in shell history.
 *
 * Safeguards: refuses when NODE_ENV=production, refuses if any ADMIN already exists, never
 * promotes an existing account, and lives in scripts/ so it is not compiled into the production
 * build (dist/).
 */
import { parseArgs } from 'node:util';
import { Pool } from 'pg';
import { z } from 'zod';
import { postgresUrl } from '../src/config/env.js';
import { toValidationIssues } from '../src/middleware/validate.js';
import {
  AdminBootstrapError,
  bootstrapFirstAdmin,
} from '../src/services/admin-bootstrap.service.js';
import { AppError } from '../src/utils/errors.js';
import { registerSchema } from '../src/validators/auth.validators.js';

const USAGE =
  'usage: BOOTSTRAP_ADMIN_PASSWORD=<password> npm run bootstrap:admin -- --email <email> --name <name>';

function fail(message: string): never {
  console.error(`bootstrap:admin: ${message}`);
  process.exit(1);
}

if (process.env.NODE_ENV === 'production') {
  fail('refusing to run with NODE_ENV=production (this is a development-only tool)');
}

let args: { email?: string; name?: string };
try {
  ({ values: args } = parseArgs({
    options: { email: { type: 'string' }, name: { type: 'string' } },
    strict: true,
  }));
} catch (error) {
  fail(`${(error as Error).message}\n${USAGE}`);
}

const parsed = registerSchema.safeParse({
  name: args.name,
  email: args.email,
  password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
});
if (!parsed.success) {
  const problems = toValidationIssues(parsed.error)
    .map((issue) => {
      const field = issue.path === 'password' ? 'BOOTSTRAP_ADMIN_PASSWORD' : `--${issue.path}`;
      return `  ${field}: ${issue.message}`;
    })
    .join('\n');
  fail(`invalid input:\n${problems}\n${USAGE}`);
}

const databaseUrl = postgresUrl.safeParse(process.env.DATABASE_URL);
if (!databaseUrl.success) {
  fail(`DATABASE_URL ${z.prettifyError(databaseUrl.error)}`);
}

const pool = new Pool({ connectionString: databaseUrl.data, max: 1 });
try {
  const admin = await bootstrapFirstAdmin(pool, parsed.data);
  console.log(`Created administrator ${admin.email} (id ${admin.id}).`);
  console.log('Remember to clear BOOTSTRAP_ADMIN_PASSWORD from your shell.');
} catch (error) {
  if (error instanceof AdminBootstrapError || error instanceof AppError) fail(error.message);
  fail(`unexpected error: ${(error as Error).message}`);
} finally {
  await pool.end();
}
