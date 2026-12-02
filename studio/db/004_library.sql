CREATE TABLE IF NOT EXISTS library_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('video', 'image', 'audio')),
  mime text NOT NULL,
  dir text NOT NULL,
  original_name text NOT NULL,
  thumb_name text,
  duration double precision,
  width integer,
  height integer,
  bytes bigint NOT NULL,
  sha256 text NOT NULL,
  tags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS library_assets_created_idx
  ON library_assets (created_at DESC);

CREATE INDEX IF NOT EXISTS library_assets_sha_idx
  ON library_assets (sha256);

CREATE INDEX IF NOT EXISTS library_assets_tags_idx
  ON library_assets USING gin (tags);
