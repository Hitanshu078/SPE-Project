/**
 * Migration CLI (see runMigrationCli in @yoursarthi/common):
 *
 *   node dist/db/migrate-cli.js up | down [n|all] [--test] [--allow-production]
 */
import { runMigrationCli } from '@yoursarthi/common';
import { MIGRATIONS_DIR } from './migrate.js';

await runMigrationCli(MIGRATIONS_DIR);
