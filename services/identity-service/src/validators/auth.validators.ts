import { z } from 'zod';

/**
 * Normalise first, then validate. (`z.email().trim()` would check the format before trimming.)
 * Lower-casing matches the `users_email_normalized` CHECK constraint in the database.
 */
export const emailSchema = z
  .string({ error: 'is required' })
  .trim()
  .toLowerCase()
  .max(254, 'must be at most 254 characters')
  .pipe(z.email({ error: 'must be a valid email address' }));

/**
 * NIST SP 800-63B: length matters, composition rules ("one symbol, one digit") do not.
 * The upper bound stops someone submitting a huge password to make hashing slow.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const passwordSchema = z
  .string({ error: 'is required' })
  .min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `must be at most ${PASSWORD_MAX_LENGTH} characters`);

export const nameSchema = z
  .string({ error: 'is required' })
  .trim()
  .min(1, 'must not be empty')
  .max(100, 'must be at most 100 characters')
  // `*`, not `+`: emptiness is min(1)'s job, so a blank name reports one error, not two.
  .regex(/^[^\p{Cc}]*$/u, 'must not contain control characters');

/**
 * Public self-registration. Strict: unknown fields, in particular `role`, are rejected, so a
 * client can never choose its own role. Every self-registered account is a STUDENT.
 */
export const registerSchema = z.strictObject({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
});

export type RegisterInput = z.infer<typeof registerSchema>;

/**
 * Login. The password is checked only for presence and the upper bound, not the registration
 * policy: a policy change must never lock out accounts created under the old one.
 */
export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z
    .string({ error: 'is required' })
    .min(1, 'is required')
    .max(PASSWORD_MAX_LENGTH, `must be at most ${PASSWORD_MAX_LENGTH} characters`),
});

export type LoginInput = z.infer<typeof loginSchema>;
