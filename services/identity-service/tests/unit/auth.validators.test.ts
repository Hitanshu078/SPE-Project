import { describe, expect, it } from 'vitest';
import { registerSchema } from '../../src/validators/auth.validators.js';

const valid = { name: 'Asha Rao', email: 'asha@example.com', password: 'a-long-passphrase' };

function issuesFor(input: unknown) {
  const result = registerSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => i.path.join('.'));
}

describe('registerSchema', () => {
  it('accepts valid input', () => {
    expect(registerSchema.parse(valid)).toEqual(valid);
  });

  it('normalises email (trim + lower-case) and trims the name', () => {
    expect(
      registerSchema.parse({ ...valid, name: '  Asha Rao  ', email: '  Asha@Example.COM ' }),
    ).toMatchObject({ name: 'Asha Rao', email: 'asha@example.com' });
  });

  it('does not trim or alter the password', () => {
    expect(registerSchema.parse({ ...valid, password: '  spaces count  ' }).password).toBe(
      '  spaces count  ',
    );
  });

  it.each([
    ['role', { ...valid, role: 'ADMIN' }],
    ['isActive', { ...valid, isActive: false }],
    ['id', { ...valid, id: '00000000-0000-0000-0000-000000000000' }],
  ])('rejects the unexpected field %s', (_field, input) => {
    expect(registerSchema.safeParse(input).success).toBe(false);
  });

  it.each([
    ['missing name', { email: valid.email, password: valid.password }, 'name'],
    ['blank name', { ...valid, name: '   ' }, 'name'],
    ['name too long', { ...valid, name: 'x'.repeat(101) }, 'name'],
    ['control character in name', { ...valid, name: 'Asha\u0000Rao' }, 'name'],
    ['missing email', { name: valid.name, password: valid.password }, 'email'],
    ['invalid email', { ...valid, email: 'not-an-email' }, 'email'],
    ['email too long', { ...valid, email: `${'a'.repeat(250)}@x.io` }, 'email'],
    ['password too short', { ...valid, password: 'short7!' }, 'password'],
    ['password too long', { ...valid, password: 'x'.repeat(129) }, 'password'],
    ['non-string password', { ...valid, password: 12345678 }, 'password'],
  ])('rejects %s', (_label, input, field) => {
    expect(issuesFor(input)).toContain(field);
  });

  it('accepts passwords at the length boundaries', () => {
    expect(registerSchema.safeParse({ ...valid, password: 'x'.repeat(8) }).success).toBe(true);
    expect(registerSchema.safeParse({ ...valid, password: 'x'.repeat(128) }).success).toBe(true);
  });
});
