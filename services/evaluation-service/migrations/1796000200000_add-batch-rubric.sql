-- Up Migration

-- Rubric-first grading: each batch carries the marking rubric its sheets are graded against.
--
-- `rubric` holds only the batch's own criteria, as [{questionId, source: AI|FACULTY, criteria:
-- [{criterion, marks}]}]. Questions not listed fall back to the rubric frozen in paper_snapshot
-- (written by the paper's author and approved in moderation), or to the model answer alone.
-- Existing batches get '[]' and READY, so they keep grading exactly as before.
ALTER TABLE batches
  ADD COLUMN rubric              JSONB       NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN rubric_status       TEXT        NOT NULL DEFAULT 'READY',
  ADD COLUMN rubric_error        TEXT,
  -- The generation request currently in force: a worker only saves a result for this job, so a
  -- superseded request (regenerated, or edited by faculty meanwhile) is dropped harmlessly.
  ADD COLUMN rubric_job_id       UUID,
  -- Generation attempts, including ones lost to a worker crash (cannot loop forever).
  ADD COLUMN rubric_attempts     INTEGER     NOT NULL DEFAULT 0,
  ADD COLUMN rubric_generated_by TEXT,
  ADD COLUMN rubric_updated_at   TIMESTAMPTZ,
  ADD CONSTRAINT batches_rubric_status_valid
    CHECK (rubric_status IN ('GENERATING', 'READY', 'FAILED')),
  ADD CONSTRAINT batches_rubric_is_array CHECK (jsonb_typeof(rubric) = 'array'),
  ADD CONSTRAINT batches_rubric_job_when_generating
    CHECK (rubric_status <> 'GENERATING' OR rubric_job_id IS NOT NULL),
  ADD CONSTRAINT batches_rubric_attempts_non_negative CHECK (rubric_attempts >= 0);

-- Down Migration

ALTER TABLE batches
  DROP CONSTRAINT batches_rubric_attempts_non_negative,
  DROP CONSTRAINT batches_rubric_job_when_generating,
  DROP CONSTRAINT batches_rubric_is_array,
  DROP CONSTRAINT batches_rubric_status_valid,
  DROP COLUMN rubric_updated_at,
  DROP COLUMN rubric_generated_by,
  DROP COLUMN rubric_attempts,
  DROP COLUMN rubric_job_id,
  DROP COLUMN rubric_error,
  DROP COLUMN rubric_status,
  DROP COLUMN rubric;
