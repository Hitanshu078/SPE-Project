import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertTestDatabaseUrl, MIGRATIONS_DIR } from '../../src/db/migrate.js';

describe('assertTestDatabaseUrl', () => {
  it.each([
    'postgres://u:p@localhost:5432/identity_test_db',
    'postgres://u:p@localhost:5432/identity_test',
  ])('accepts %s', (url) => {
    expect(() => {
      assertTestDatabaseUrl(url);
    }).not.toThrow();
  });

  it.each([
    'postgres://u:p@localhost:5432/identity_db',
    'postgres://u:p@localhost:5432/test_identity_db',
    'postgres://u:p@localhost:5432/identity_test_db_backup',
    'postgres://u:p@localhost:5432/',
  ])('refuses %s', (url) => {
    expect(() => {
      assertTestDatabaseUrl(url);
    }).toThrow(/Refusing to use database/);
  });
});

describe('migration files', () => {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'));

  it('resolves the migrations directory', () => {
    expect(existsSync(MIGRATIONS_DIR)).toBe(true);
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s has a timestamp prefix and both Up and Down sections', (file) => {
    expect(file).toMatch(/^\d{13}_[a-z0-9-]+\.sql$/);
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    expect(sql).toMatch(/^-- Up Migration$/m);
    expect(sql).toMatch(/^-- Down Migration$/m);
  });
});
