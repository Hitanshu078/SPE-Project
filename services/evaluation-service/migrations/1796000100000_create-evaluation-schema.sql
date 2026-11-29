-- Up Migration

CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- One evaluation run of one approved paper (e.g. "CS816 mid-term, section A").
CREATE TABLE batches (
  id             UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The Assessment Service paper. No FK: it lives in another service's database.
  paper_id       UUID         NOT NULL,
  title          TEXT         NOT NULL,
  course_code    TEXT         NOT NULL,
  -- Copy of the approved paper taken at creation, so grading never depends on the Assessment
  -- Service being up, and never changes if the paper's questions are edited later.
  paper_snapshot JSONB        NOT NULL,
  total_marks    NUMERIC(6,1) NOT NULL,
  question_count INTEGER      NOT NULL,
  status         TEXT         NOT NULL DEFAULT 'OPEN',
  created_by     UUID         NOT NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),

  CONSTRAINT batches_status_valid   CHECK (status IN ('OPEN', 'CLOSED')),
  CONSTRAINT batches_title_length   CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  CONSTRAINT batches_question_count CHECK (question_count >= 1)
);

CREATE TRIGGER batches_set_updated_at
  BEFORE UPDATE ON batches FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX batches_listing_idx ON batches (created_by, created_at DESC, id DESC);

-- One student's answer sheet. The file itself is in object storage under object_key.
CREATE TABLE sheets (
  id                UUID         PRIMARY KEY,
  batch_id          UUID         NOT NULL REFERENCES batches (id) ON DELETE CASCADE,
  roll_no           TEXT         NOT NULL,
  original_filename TEXT         NOT NULL,
  object_key        TEXT         NOT NULL,
  mime_type         TEXT         NOT NULL,
  size_bytes        INTEGER      NOT NULL,
  status            TEXT         NOT NULL DEFAULT 'UPLOADED',
  -- Evaluation attempts, including ones lost to a worker crash (a poison file cannot loop forever).
  attempts          INTEGER      NOT NULL DEFAULT 0,
  last_error        TEXT,
  total_marks       NUMERIC(6,1),
  max_marks         NUMERIC(6,1) NOT NULL,
  min_confidence    NUMERIC(4,3),
  evaluated_by      TEXT,
  evaluated_at      TIMESTAMPTZ,
  reviewed_at       TIMESTAMPTZ,
  reviewed_by       UUID,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),

  CONSTRAINT sheets_batch_roll_no_unique UNIQUE (batch_id, roll_no),
  CONSTRAINT sheets_object_key_unique    UNIQUE (object_key),
  CONSTRAINT sheets_roll_no_format       CHECK (roll_no ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$'),
  CONSTRAINT sheets_mime_type_valid
    CHECK (mime_type IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
  CONSTRAINT sheets_size_positive        CHECK (size_bytes > 0),
  CONSTRAINT sheets_status_valid CHECK (status IN
    ('UPLOADED','QUEUED','PROCESSING','EVALUATED','NEEDS_REVIEW','FAILED','APPROVED','REJECTED')),
  CONSTRAINT sheets_attempts_non_negative CHECK (attempts >= 0),
  CONSTRAINT sheets_total_in_range CHECK (total_marks IS NULL OR total_marks BETWEEN 0 AND max_marks)
);

CREATE TRIGGER sheets_set_updated_at
  BEFORE UPDATE ON sheets FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX sheets_batch_status_idx ON sheets (batch_id, status);

-- Per-question marks. The primary key makes the worker's write idempotent: a redelivered job
-- overwrites its own rows instead of duplicating them.
CREATE TABLE sheet_results (
  sheet_id      UUID         NOT NULL REFERENCES sheets (id) ON DELETE CASCADE,
  question_id   UUID         NOT NULL,
  position      INTEGER      NOT NULL,
  co_code       TEXT         NOT NULL,
  marks_awarded NUMERIC(5,1) NOT NULL,
  max_marks     NUMERIC(5,1) NOT NULL,
  feedback      TEXT         NOT NULL,
  confidence    NUMERIC(4,3) NOT NULL,
  illegible     BOOLEAN      NOT NULL DEFAULT FALSE,
  source        TEXT         NOT NULL DEFAULT 'AI',
  -- The AI's original mark, kept when faculty override it (audit and AI-accuracy analysis).
  ai_marks      NUMERIC(5,1),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),

  PRIMARY KEY (sheet_id, question_id),
  CONSTRAINT sheet_results_marks_in_range CHECK (marks_awarded BETWEEN 0 AND max_marks),
  CONSTRAINT sheet_results_half_marks     CHECK (marks_awarded * 2 = trunc(marks_awarded * 2)),
  CONSTRAINT sheet_results_confidence     CHECK (confidence BETWEEN 0 AND 1),
  CONSTRAINT sheet_results_source_valid   CHECK (source IN ('AI', 'FACULTY')),
  CONSTRAINT sheet_results_feedback_length CHECK (char_length(feedback) <= 1000)
);

CREATE TRIGGER sheet_results_set_updated_at
  BEFORE UPDATE ON sheet_results FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Append-only audit trail of faculty review actions.
CREATE TABLE review_events (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  sheet_id   UUID        NOT NULL REFERENCES sheets (id) ON DELETE CASCADE,
  action     TEXT        NOT NULL,
  actor_id   UUID        NOT NULL,
  details    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT review_events_action_valid CHECK (action IN ('OVERRIDE', 'APPROVE', 'REJECT', 'RETRY'))
);

CREATE INDEX review_events_sheet_idx ON review_events (sheet_id, created_at);

-- Transactional outbox: messages are written in the same transaction as the state change they
-- announce, then published to RabbitMQ by a relay. A broker outage delays messages; it never
-- loses them, and never leaves a sheet QUEUED with no job on the queue.
CREATE TABLE outbox (
  id           BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exchange     TEXT        NOT NULL,
  routing_key  TEXT        NOT NULL,
  message_id   TEXT        NOT NULL,
  payload      JSONB       NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  attempts     INTEGER     NOT NULL DEFAULT 0,
  last_error   TEXT
);

CREATE INDEX outbox_pending_idx ON outbox (id) WHERE published_at IS NULL;

-- Down Migration

DROP TABLE outbox;
DROP TABLE review_events;
DROP TABLE sheet_results;
DROP TABLE sheets;
DROP TABLE batches;
DROP FUNCTION set_updated_at();
