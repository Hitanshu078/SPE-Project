-- Up Migration

-- One row per issued refresh token. Rows sharing a family_id form one login session's rotation
-- chain; replaying an already-rotated token revokes the whole family.
CREATE TABLE refresh_tokens (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- SHA-256 of the opaque token. The raw token is never stored.
  token_hash           BYTEA       NOT NULL,
  family_id            UUID        NOT NULL,
  expires_at           TIMESTAMPTZ NOT NULL,
  revoked_at           TIMESTAMPTZ,
  revoked_reason       TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  replaced_by_token_id UUID        REFERENCES refresh_tokens (id) ON DELETE SET NULL,

  CONSTRAINT refresh_tokens_token_hash_unique UNIQUE (token_hash),
  CONSTRAINT refresh_tokens_token_hash_sha256 CHECK (octet_length(token_hash) = 32),
  CONSTRAINT refresh_tokens_expiry_after_creation CHECK (expires_at > created_at),
  -- revoked_at and revoked_reason are set together or not at all.
  CONSTRAINT refresh_tokens_revocation_consistent
    CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL)),
  CONSTRAINT refresh_tokens_revoked_reason_valid
    CHECK (revoked_reason IN ('ROTATED', 'LOGOUT', 'LOGOUT_ALL', 'REUSE_DETECTED')),
  -- A token can only point at its successor once it has itself been revoked by rotation.
  CONSTRAINT refresh_tokens_replacement_implies_rotated
    CHECK (replaced_by_token_id IS NULL OR revoked_reason = 'ROTATED'),
  CONSTRAINT refresh_tokens_not_self_replaced CHECK (replaced_by_token_id <> id)
);

-- Lookup by token is served by the UNIQUE constraint's index on token_hash.
-- Family revocation (logout, replay detection).
CREATE INDEX refresh_tokens_family_id_idx ON refresh_tokens (family_id);
-- logout-all, and the ON DELETE CASCADE from users (Postgres does not index FK columns itself).
CREATE INDEX refresh_tokens_user_id_idx ON refresh_tokens (user_id);

-- Down Migration

DROP TABLE refresh_tokens;
