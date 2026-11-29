-- Up Migration

-- Shared trigger function that keeps updated_at accurate on every UPDATE.
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- The question bank. course_code and co_code are plain values until the Academic Service owns
-- courses and Course Outcomes; the formats are enforced here so they can be mapped later.
CREATE TABLE questions (
  id           UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  course_code  TEXT         NOT NULL,
  co_code      TEXT         NOT NULL,
  text         TEXT         NOT NULL,
  max_marks    NUMERIC(5,1) NOT NULL,
  bloom_level  TEXT         NOT NULL,
  difficulty   TEXT         NOT NULL,
  model_answer TEXT         NOT NULL DEFAULT '',
  -- [{ "criterion": "...", "marks": 2 }, ...]; points sum to max_marks (checked by the service).
  rubric       JSONB        NOT NULL DEFAULT '[]'::jsonb,
  -- The Identity Service user who created it. No FK: users live in another service's database.
  created_by   UUID         NOT NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),

  CONSTRAINT questions_course_code_format CHECK (course_code ~ '^[A-Z0-9][A-Z0-9_-]{1,19}$'),
  CONSTRAINT questions_co_code_format     CHECK (co_code ~ '^CO[0-9]{1,2}$'),
  CONSTRAINT questions_text_length        CHECK (char_length(btrim(text)) BETWEEN 1 AND 5000),
  CONSTRAINT questions_model_answer_length CHECK (char_length(model_answer) <= 10000),
  -- Positive, at most 100, in steps of 0.5.
  CONSTRAINT questions_max_marks_valid
    CHECK (max_marks > 0 AND max_marks <= 100 AND max_marks * 2 = trunc(max_marks * 2)),
  CONSTRAINT questions_bloom_level_valid  CHECK (bloom_level IN ('L1','L2','L3','L4','L5','L6')),
  CONSTRAINT questions_difficulty_valid   CHECK (difficulty IN ('EASY','MEDIUM','HARD')),
  CONSTRAINT questions_rubric_is_array    CHECK (jsonb_typeof(rubric) = 'array')
);

CREATE TRIGGER questions_set_updated_at
  BEFORE UPDATE ON questions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX questions_course_co_idx  ON questions (course_code, co_code);
CREATE INDEX questions_listing_idx    ON questions (created_at DESC, id DESC);
CREATE INDEX questions_created_by_idx ON questions (created_by);

CREATE TABLE papers (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  title            TEXT        NOT NULL,
  course_code      TEXT        NOT NULL,
  instructions     TEXT        NOT NULL DEFAULT '',
  duration_minutes INTEGER,
  status           TEXT        NOT NULL DEFAULT 'DRAFT',
  -- Frozen content of the paper, written once at approval (see PaperSnapshot in contracts).
  snapshot         JSONB,
  created_by       UUID        NOT NULL,
  submitted_at     TIMESTAMPTZ,
  -- The moderation decision (approve / request changes / reject) and who made it.
  decided_at       TIMESTAMPTZ,
  decided_by       UUID,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT papers_title_length       CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  CONSTRAINT papers_course_code_format CHECK (course_code ~ '^[A-Z0-9][A-Z0-9_-]{1,19}$'),
  CONSTRAINT papers_instructions_length CHECK (char_length(instructions) <= 5000),
  CONSTRAINT papers_duration_range     CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 600),
  CONSTRAINT papers_status_valid
    CHECK (status IN ('DRAFT','SUBMITTED','CHANGES_REQUESTED','APPROVED','REJECTED')),
  -- An approved paper always has its snapshot; nothing else ever does.
  CONSTRAINT papers_snapshot_iff_approved CHECK ((status = 'APPROVED') = (snapshot IS NOT NULL)),
  -- Four-eyes principle, enforced by the database too: nobody decides on their own paper.
  CONSTRAINT papers_not_self_moderated CHECK (decided_by IS NULL OR decided_by <> created_by)
);

CREATE TRIGGER papers_set_updated_at
  BEFORE UPDATE ON papers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX papers_status_idx     ON papers (status, updated_at DESC);
CREATE INDEX papers_created_by_idx ON papers (created_by);

-- Ordered membership of questions in a paper.
CREATE TABLE paper_questions (
  paper_id    UUID    NOT NULL REFERENCES papers (id) ON DELETE CASCADE,
  -- RESTRICT: a question used by any paper cannot be deleted (approved snapshots aside, it is
  -- still part of that paper's history).
  question_id UUID    NOT NULL REFERENCES questions (id) ON DELETE RESTRICT,
  position    INTEGER NOT NULL,

  PRIMARY KEY (paper_id, question_id),
  CONSTRAINT paper_questions_position_positive CHECK (position >= 1),
  CONSTRAINT paper_questions_position_unique UNIQUE (paper_id, position)
);

CREATE INDEX paper_questions_question_idx ON paper_questions (question_id);

-- Append-only audit trail of the moderation workflow.
CREATE TABLE moderation_events (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id    UUID        NOT NULL REFERENCES papers (id) ON DELETE CASCADE,
  action      TEXT        NOT NULL,
  from_status TEXT,
  to_status   TEXT        NOT NULL,
  actor_id    UUID        NOT NULL,
  comment     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT moderation_events_action_valid
    CHECK (action IN ('CREATE','SUBMIT','APPROVE','REQUEST_CHANGES','REJECT')),
  CONSTRAINT moderation_events_comment_length CHECK (comment IS NULL OR char_length(comment) <= 2000)
);

CREATE INDEX moderation_events_paper_idx ON moderation_events (paper_id, created_at);

-- Down Migration

DROP TABLE moderation_events;
DROP TABLE paper_questions;
DROP TABLE papers;
DROP TABLE questions;
DROP FUNCTION set_updated_at();
