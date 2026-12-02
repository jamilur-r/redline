CREATE TABLE IF NOT EXISTS takes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number integer NOT NULL,
  name text NOT NULL,
  script text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  audio_status text NOT NULL DEFAULT 'none',
  audio_path text,
  transcript jsonb,
  duration double precision,
  progress integer NOT NULL DEFAULT 0,
  message text,
  feedback text,
  notes text,
  error text,
  settings jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number)
);

CREATE INDEX IF NOT EXISTS takes_project_created_idx
  ON takes (project_id, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS takes_one_approved_idx
  ON takes (project_id) WHERE status = 'approved';

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS active_take_id uuid REFERENCES takes(id) ON DELETE SET NULL;

-- Promote the existing single-audio project into its first approved take.
INSERT INTO takes (
  project_id, number, name, script, status, audio_status, audio_path,
  transcript, duration, created_at, updated_at
)
SELECT
  p.id, 1, 'Take 1', p.script, 'approved', 'ready', p.audio_path,
  p.transcript, p.duration, p.created_at, p.updated_at
FROM projects p
WHERE p.audio_path IS NOT NULL
  AND p.audio_status = 'ready'
  AND NOT EXISTS (SELECT 1 FROM takes t WHERE t.project_id = p.id);

UPDATE projects p
SET active_take_id = t.id
FROM takes t
WHERE t.project_id = p.id
  AND t.status = 'approved'
  AND p.active_take_id IS NULL;
