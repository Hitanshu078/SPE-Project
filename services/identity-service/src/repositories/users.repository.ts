import type { Role } from '@yoursarthi/contracts';
import type { Db } from '../db/transaction.js';

/** A user row as the service sees it. Contains the password hash: never send it to clients. */
export interface UserRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: Role;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

const USER_COLUMNS = 'id, name, email, password_hash, role, is_active, created_at, updated_at';

function toRecord(row: UserRow): UserRecord {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface NewUser {
  name: string;
  /** Must already be normalised (trimmed, lower-case); the database enforces this. */
  email: string;
  passwordHash: string;
  role: Role;
}

/** Inserts a user. Throws a unique violation on `users_email_unique` if the email is taken. */
export async function insertUser(db: Db, user: NewUser): Promise<UserRecord> {
  const { rows } = await db.query<UserRow>(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, $4)
     RETURNING ${USER_COLUMNS}`,
    [user.name, user.email, user.passwordHash, user.role],
  );
  const [row] = rows;
  if (!row) throw new Error('INSERT ... RETURNING returned no row');
  return toRecord(row);
}

// `column` is interpolated into SQL, so it is restricted to known literals by its type.
async function findOne(db: Db, column: 'email' | 'id', value: string): Promise<UserRecord | null> {
  const { rows } = await db.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE ${column} = $1`,
    [value],
  );
  const [row] = rows;
  return row ? toRecord(row) : null;
}

/** `email` must already be normalised. */
export function findUserByEmail(db: Db, email: string): Promise<UserRecord | null> {
  return findOne(db, 'email', email);
}

export function findUserById(db: Db, id: string): Promise<UserRecord | null> {
  return findOne(db, 'id', id);
}

export async function updatePasswordHash(db: Db, id: string, passwordHash: string): Promise<void> {
  await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [id, passwordHash]);
}

export async function existsUserWithRole(db: Db, role: Role): Promise<boolean> {
  const { rows } = await db.query<{ exists: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM users WHERE role = $1) AS exists',
    [role],
  );
  return rows[0]?.exists === true;
}
