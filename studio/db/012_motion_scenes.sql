ALTER TABLE project_visuals
  DROP CONSTRAINT IF EXISTS project_visuals_kind_check;

ALTER TABLE project_visuals
  ADD CONSTRAINT project_visuals_kind_check
  CHECK (kind IN ('library', 'scene', 'motion'));
