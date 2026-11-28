-- Up Migration

CREATE TABLE users (
  -- gen_random_uuid() is built into PostgreSQL 13+, so no extension is required.
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT        NOT NULL,
  email         TEXT        NOT NULL,
  password_hash TEXT        NOT NULL,
  role          TEXT        NOT NULL DEFAULT 'STUDENT'
                            REFERENCES roles (code) ON UPDATE CASCADE ON DELETE RESTRICT,
  is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT users_email_unique     UNIQUE (email),
  -- The application normalises email; the database refuses anything that is not normalised,
  -- so "Alice@X.com" and "alice@x.com" can never become two accounts.
  CONSTRAINT users_email_normalized CHECK (email = lower(btrim(email))),
  CONSTRAINT users_email_length     CHECK (char_length(email) BETWEEN 3 AND 254),
  CONSTRAINT users_name_length      CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  -- Guards against accidentally storing a plaintext password: argon2 PHC strings start with "$argon2".
  CONSTRAINT users_password_hash_format CHECK (password_hash LIKE '$argon2%')
);

CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Down Migration

DROP TABLE users;
