ALTER TABLE project_visuals
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'library'
  CHECK (kind IN ('library', 'scene'));

ALTER TABLE project_visuals
  ADD COLUMN IF NOT EXISTS scene_spec jsonb;

ALTER TABLE project_visuals
  ALTER COLUMN asset_id DROP NOT NULL;
