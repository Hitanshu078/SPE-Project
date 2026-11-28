/**
 * Roles issued by the Identity Service. The `roles` table in identity_db is the source of truth;
 * this constant mirrors it so other services can type-check role names. Adding a role means a
 * migration in the Identity Service plus an entry here.
 */
export const Role = {
  ADMIN: 'ADMIN',
  FACULTY: 'FACULTY',
  STUDENT: 'STUDENT',
} as const;

export type Role = (typeof Role)[keyof typeof Role];

/** A user as exposed over the API. Never contains credentials. */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  isActive: boolean;
  /** ISO-8601 timestamp. */
  createdAt: string;
  /** ISO-8601 timestamp. */
  updatedAt: string;
}
