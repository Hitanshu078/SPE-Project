import { DatabaseError } from 'pg';

const UNIQUE_VIOLATION = '23505';

/** True if `error` is PostgreSQL's unique-violation error for the given constraint. */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  return (
    error instanceof DatabaseError &&
    error.code === UNIQUE_VIOLATION &&
    error.constraint === constraint
  );
}
