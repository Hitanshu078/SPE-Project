-- Up Migration

-- Roles are rows, not a Postgres ENUM or a CHECK list: adding a role later is an INSERT in a
-- new migration, with no table rewrite and no change to the users table.
CREATE TABLE roles (
  code        TEXT        PRIMARY KEY,
  description TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT roles_code_format CHECK (code ~ '^[A-Z][A-Z_]{1,31}$')
);

INSERT INTO roles (code, description) VALUES
  ('ADMIN',   'Platform administrator: manages users and institution-wide settings'),
  ('FACULTY', 'Teaching staff: manages courses, assessments and evaluation review'),
  ('STUDENT', 'Learner: enrols in courses and views own submissions and results');

-- Shared trigger function that keeps updated_at accurate on every UPDATE.
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- Down Migration

DROP FUNCTION set_updated_at();
DROP TABLE roles;
