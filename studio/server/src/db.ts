import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { config } from "./config.ts";

const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
export { pool };

export interface SettingsRow {
  id: number;
  provider: string;
  base_url: string | null;
  model: string;
  api_key_encrypted: string;
  updated_at: Date;
}

export interface VoiceRow {
  id: string;
  name: string;
  status: string;
  model_path: string | null;
  profile_dir: string | null;
  ref_path: string | null;
  prompt_text: string | null;
  samples: string[] | null;
  error: string | null;
  approved_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ProjectRow {
  id: string;
  name: string;
  script: string;
  audio_path: string | null;
  audio_status: string;
  audio_error: string | null;
  transcript: unknown;
  duration: number | null;
  active_take_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ChatRow {
  id: string;
  project_id: string;
  role: string;
  content: string;
  tool_calls: unknown | null;
  created_at: Date;
}

export interface TakeRow {  id: string;
  project_id: string;
  number: number;
  name: string;
  script: string;
  status: "draft" | "approved";
  audio_status: string;
  audio_path: string | null;
  transcript: unknown;
  duration: number | null;
  timeline: unknown | null;
  progress: number;
  message: string | null;
  feedback: string | null;
  notes: string | null;
  error: string | null;
  settings: unknown;
  created_at: Date;
  updated_at: Date;
}

export interface LibraryRow {
  id: string;
  title: string;
  description: string;
  kind: "video" | "image" | "audio";
  role: "none" | "background" | "ambient";
  mime: string;
  dir: string;
  original_name: string;
  thumb_name: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  bytes: string;
  sha256: string;
  tags: string[];
  created_at: Date;
  updated_at: Date;
}

export interface ProjectMusicRow {
  project_id: string;
  role: "background" | "ambient";
  library_id: string | null;
  title: string;
  path: string;
  mime: string;
  level_db: number;
  created_at: Date;
  updated_at: Date;
}

export interface ProjectVisualRow {
  id: string;
  project_id: string;
  asset_id: string | null;
  start: number;
  duration: number;
  source_start: number;
  kind: "library" | "scene" | "motion";
  scene_spec: unknown | null;
  motion: unknown | null;
  transition: unknown | null;
  created_at: Date;
  updated_at: Date;
  asset_kind: "video" | "image" | null;
  title: string;
  asset_description: string | null;
  asset_duration: number | null;
  thumb_name: string | null;
  asset_updated_at: Date | null;
}

const here = path.dirname(fileURLToPath(import.meta.url));

export async function migrate(): Promise<void> {
  const dbDir = path.join(here, "../../db");
  const files = (await readdir(dbDir)).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files) {
    await pool.query(await readFile(path.join(dbDir, file), "utf8"));
  }
}

export async function getSettings(): Promise<SettingsRow | null> {
  const result = await pool.query<SettingsRow>("SELECT * FROM settings WHERE id = 1");
  return result.rows[0] ?? null;
}

export async function saveSettings(input: {
  provider: string;
  baseUrl: string;
  model: string;
  apiKeyEncrypted: string;
}): Promise<SettingsRow> {
  const result = await pool.query<SettingsRow>(
    `INSERT INTO settings (id, provider, base_url, model, api_key_encrypted, updated_at)
     VALUES (1, $1, $2, $3, $4, now())
     ON CONFLICT (id) DO UPDATE SET
       provider = EXCLUDED.provider,
       base_url = EXCLUDED.base_url,
       model = EXCLUDED.model,
       api_key_encrypted = EXCLUDED.api_key_encrypted,
       updated_at = now()
     RETURNING *`,
    [input.provider, input.baseUrl, input.model, input.apiKeyEncrypted],
  );
  return result.rows[0];
}

export async function getActiveVoice(): Promise<VoiceRow | null> {
  const result = await pool.query<VoiceRow>(
    `SELECT * FROM voice_profiles
     WHERE status = 'approved'
     ORDER BY approved_at DESC NULLS LAST, created_at DESC
     LIMIT 1`,
  );
  return result.rows[0] ?? null;
}

export async function createVoiceProfile(id: string, profileDir: string): Promise<VoiceRow> {
  const result = await pool.query<VoiceRow>(
    `INSERT INTO voice_profiles (id, status, profile_dir)
     VALUES ($1, 'preparing', $2)
     RETURNING *`,
    [id, profileDir],
  );
  return result.rows[0];
}

export async function getLatestVoice(): Promise<VoiceRow | null> {
  const result = await pool.query<VoiceRow>(
    "SELECT * FROM voice_profiles WHERE status <> 'archived' ORDER BY created_at DESC LIMIT 1",
  );
  return result.rows[0] ?? null;
}

export async function getVoice(id: string): Promise<VoiceRow | null> {
  const result = await pool.query<VoiceRow>("SELECT * FROM voice_profiles WHERE id = $1", [id]);
  return result.rows[0] ?? null;
}

export async function markVoicePreparing(id: string): Promise<void> {
  await pool.query(
    `UPDATE voice_profiles
     SET status = 'preparing', error = NULL, updated_at = now()
     WHERE id = $1 AND status <> 'approved'`,
    [id],
  );
}

export async function markVoiceReady(
  id: string,
  input: { refPath: string; promptText: string; samples: string[] },
): Promise<void> {
  await pool.query(
    `UPDATE voice_profiles
     SET status = 'ready', ref_path = $2, prompt_text = $3, samples = $4,
         error = NULL, updated_at = now()
     WHERE id = $1 AND status <> 'approved'`,
    [id, input.refPath, input.promptText, JSON.stringify(input.samples)],
  );
}

export async function markVoiceFailed(id: string, error: string): Promise<void> {
  await pool.query(
    `UPDATE voice_profiles
     SET status = 'failed', error = $2, updated_at = now()
     WHERE id = $1 AND status <> 'approved'`,
    [id, error],
  );
}

export async function approveVoice(id: string): Promise<VoiceRow | null> {
  await pool.query(
    "UPDATE voice_profiles SET status = 'archived', updated_at = now() WHERE status = 'approved' AND id <> $1",
    [id],
  );
  const result = await pool.query<VoiceRow>(
    `UPDATE voice_profiles
     SET status = 'approved', approved_at = now(), error = NULL, updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [id],
  );
  return result.rows[0] ?? null;
}

export async function listProjects(): Promise<ProjectRow[]> {
  const result = await pool.query<ProjectRow>(
    "SELECT * FROM projects ORDER BY created_at DESC",
  );
  return result.rows;
}

export async function createProject(name: string): Promise<ProjectRow> {
  const result = await pool.query<ProjectRow>(
    "INSERT INTO projects (name) VALUES ($1) RETURNING *",
    [name],
  );
  return result.rows[0];
}

export async function getProject(id: string): Promise<ProjectRow | null> {
  const result = await pool.query<ProjectRow>("SELECT * FROM projects WHERE id = $1", [id]);
  return result.rows[0] ?? null;
}

export async function updateProjectScript(id: string, script: string): Promise<void> {
  await pool.query(
    "UPDATE projects SET script = $2, updated_at = now() WHERE id = $1",
    [id, script],
  );
}

export async function setProjectAudio(
  id: string,
  input: {
    status: string;
    audioPath?: string | null;
    transcript?: unknown;
    duration?: number | null;
    error?: string | null;
  },
): Promise<void> {
  await pool.query(
    `UPDATE projects
     SET audio_status = $2,
         audio_path = COALESCE($3, audio_path),
         transcript = COALESCE($4, transcript),
         duration = COALESCE($5, duration),
         audio_error = $6,
         updated_at = now()
     WHERE id = $1`,
    [
      id,
      input.status,
      input.audioPath ?? null,
      input.transcript === undefined ? null : JSON.stringify(input.transcript),
      input.duration ?? null,
      input.error ?? null,
    ],
  );
}

export async function getChatMessages(projectId: string): Promise<ChatRow[]> {
  const result = await pool.query<ChatRow>(
    "SELECT * FROM chat_messages WHERE project_id = $1 ORDER BY created_at ASC",
    [projectId],
  );
  return result.rows;
}

export async function addChatMessage(
  projectId: string,
  role: string,
  content: string,
  toolCalls?: unknown,
): Promise<ChatRow> {
  const result = await pool.query<ChatRow>(
    `INSERT INTO chat_messages (project_id, role, content, tool_calls)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [
      projectId,
      role,
      content,
      toolCalls === undefined ? null : JSON.stringify(toolCalls),
    ],
  );
  return result.rows[0];
}

export async function listLibraryAssets(input: {
  q?: string;
  tag?: string;
  role?: string;
} = {}): Promise<LibraryRow[]> {
  const q = input.q?.trim() ?? "";
  const tag = input.tag?.trim() ?? "";
  const role = input.role?.trim() ?? "";
  const result = await pool.query<LibraryRow>(
    `SELECT * FROM library_assets
     WHERE (
       $1 = ''
       OR title ILIKE '%' || $1 || '%'
       OR description ILIKE '%' || $1 || '%'
       OR array_to_string(tags, ' ') ILIKE '%' || $1 || '%'
     )
       AND ($2 = '' OR tags @> ARRAY[$2]::text[])
       AND ($3 = '' OR role = $3)
     ORDER BY created_at DESC
     LIMIT 200`,
    [q, tag, role],
  );
  return result.rows;
}

export async function listLibraryTags(): Promise<string[]> {
  const result = await pool.query<{ tag: string }>(
    "SELECT DISTINCT unnest(tags) AS tag FROM library_assets ORDER BY tag",
  );
  return result.rows.map((row) => row.tag);
}

export async function getLibraryAsset(id: string): Promise<LibraryRow | null> {
  const result = await pool.query<LibraryRow>(
    "SELECT * FROM library_assets WHERE id = $1",
    [id],
  );
  return result.rows[0] ?? null;
}

export async function findLibraryBySha(sha256: string): Promise<LibraryRow | null> {
  const result = await pool.query<LibraryRow>(
    "SELECT * FROM library_assets WHERE sha256 = $1 LIMIT 1",
    [sha256],
  );
  return result.rows[0] ?? null;
}

export async function createLibraryAsset(input: {
  id: string;
  title: string;
  description: string;
  kind: "video" | "image" | "audio";
  role: "none" | "background" | "ambient";
  mime: string;
  dir: string;
  originalName: string;
  thumbName: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  bytes: number;
  sha256: string;
  tags: string[];
}): Promise<LibraryRow> {
  const result = await pool.query<LibraryRow>(
    `INSERT INTO library_assets
       (id, title, description, kind, role, mime, dir, original_name, thumb_name, duration,
        width, height, bytes, sha256, tags)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING *`,
    [
      input.id,
      input.title,
      input.description,
      input.kind,
      input.role,
      input.mime,
      input.dir,
      input.originalName,
      input.thumbName,
      input.duration,
      input.width,
      input.height,
      input.bytes,
      input.sha256,
      input.tags,
    ],
  );
  return result.rows[0];
}

export async function updateLibraryAsset(
  id: string,
  input: {
    title?: string;
    description?: string;
    tags?: string[];
    role?: "none" | "background" | "ambient";
  },
): Promise<LibraryRow | null> {
  const result = await pool.query<LibraryRow>(
    `UPDATE library_assets
     SET title = COALESCE($2, title),
         tags = COALESCE($3, tags),
         description = COALESCE($4, description),
         role = COALESCE($5, role),
         updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      input.title ?? null,
      input.tags ?? null,
      input.description ?? null,
      input.role ?? null,
    ],
  );
  return result.rows[0] ?? null;
}

export async function deleteLibraryAsset(id: string): Promise<LibraryRow | null> {
  const result = await pool.query<LibraryRow>(
    "DELETE FROM library_assets WHERE id = $1 RETURNING *",
    [id],
  );
  return result.rows[0] ?? null;
}

export async function listProjectMusic(projectId: string): Promise<ProjectMusicRow[]> {
  const result = await pool.query<ProjectMusicRow>(
    "SELECT * FROM project_music WHERE project_id = $1 ORDER BY role",
    [projectId],
  );
  return result.rows;
}

export async function upsertProjectMusic(input: {
  projectId: string;
  role: "background" | "ambient";
  libraryId: string | null;
  title: string;
  path: string;
  mime: string;
  levelDb: number;
}): Promise<ProjectMusicRow> {
  const result = await pool.query<ProjectMusicRow>(
    `INSERT INTO project_music
       (project_id, role, library_id, title, path, mime, level_db)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (project_id, role) DO UPDATE
       SET library_id = EXCLUDED.library_id,
           title = EXCLUDED.title,
           path = EXCLUDED.path,
           mime = EXCLUDED.mime,
           level_db = EXCLUDED.level_db,
           updated_at = now()
     RETURNING *`,
    [
      input.projectId,
      input.role,
      input.libraryId,
      input.title,
      input.path,
      input.mime,
      input.levelDb,
    ],
  );
  return result.rows[0];
}

export async function deleteProjectMusic(
  projectId: string,
  role?: "background" | "ambient",
): Promise<void> {
  if (role) {
    await pool.query("DELETE FROM project_music WHERE project_id = $1 AND role = $2", [
      projectId,
      role,
    ]);
    return;
  }
  await pool.query("DELETE FROM project_music WHERE project_id = $1", [projectId]);
}

export async function listProjectVisuals(
  projectId: string,
): Promise<ProjectVisualRow[]> {
  const result = await pool.query<ProjectVisualRow>(
    `SELECT v.*, a.kind AS asset_kind,
            COALESCE(a.title, v.scene_spec->>'title', 'Scene') AS title,
            a.description AS asset_description,
            a.duration AS asset_duration, a.thumb_name,
            a.updated_at AS asset_updated_at
     FROM project_visuals v
     LEFT JOIN library_assets a ON a.id = v.asset_id
     WHERE v.project_id = $1
     ORDER BY v.start ASC`,
    [projectId],
  );
  return result.rows;
}

export async function setProjectVisuals(
  projectId: string,
  clips: Array<{
    id: string;
    assetId: string | null;
    kind: "library" | "scene" | "motion";
    sceneSpec: unknown | null;
    motion: unknown | null;
    transition: unknown | null;
    start: number;
    duration: number;
    sourceStart: number;
  }>,
): Promise<ProjectVisualRow[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM project_visuals WHERE project_id = $1", [
      projectId,
    ]);
    for (const clip of clips) {
      await client.query(
        `INSERT INTO project_visuals
           (id, project_id, asset_id, kind, scene_spec, motion, transition, start, duration, source_start)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          clip.id,
          projectId,
          clip.assetId,
          clip.kind,
          clip.sceneSpec === null ? null : JSON.stringify(clip.sceneSpec),
          clip.motion === null ? null : JSON.stringify(clip.motion),
          clip.transition === null ? null : JSON.stringify(clip.transition),
          clip.start,
          clip.duration,
          clip.sourceStart,
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return listProjectVisuals(projectId);
}

export async function listTakes(projectId: string): Promise<TakeRow[]> {
  const result = await pool.query<TakeRow>(
    "SELECT * FROM takes WHERE project_id = $1 ORDER BY number ASC",
    [projectId],
  );
  return result.rows;
}

export async function getTakeForProject(
  id: string,
  projectId: string,
): Promise<TakeRow | null> {
  const result = await pool.query<TakeRow>(
    "SELECT * FROM takes WHERE id = $1 AND project_id = $2",
    [id, projectId],
  );
  return result.rows[0] ?? null;
}

export async function nextTakeNumber(projectId: string): Promise<number> {
  const result = await pool.query<{ next: string }>(
    "SELECT COALESCE(MAX(number), 0) + 1 AS next FROM takes WHERE project_id = $1",
    [projectId],
  );
  return Number(result.rows[0]?.next ?? 1);
}

export async function createTake(input: {
  id: string;
  projectId: string;
  number: number;
  name: string;
  script: string;
  feedback?: string | null;
  notes?: string | null;
  settings?: unknown;
}): Promise<TakeRow> {
  const result = await pool.query<TakeRow>(
    `INSERT INTO takes
       (id, project_id, number, name, script, feedback, notes, settings,
        status, audio_status, progress, message)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'draft', 'generating', 2, 'Preparing the voice')
     RETURNING *`,
    [
      input.id,
      input.projectId,
      input.number,
      input.name,
      input.script,
      input.feedback ?? null,
      input.notes ?? null,
      input.settings === undefined ? null : JSON.stringify(input.settings),
    ],
  );
  return result.rows[0];
}

export async function updateTakeProgress(
  id: string,
  progress: number,
  message: string | null,
): Promise<void> {
  await pool.query(
    `UPDATE takes
     SET audio_status = 'generating', progress = $2, message = $3, updated_at = now()
     WHERE id = $1`,
    [id, progress, message],
  );
}

export async function markTakeReady(
  id: string,
  input: {
    audioPath: string;
    transcript: unknown;
    duration: number | null;
    notes?: string | null;
  },
): Promise<void> {
  await pool.query(
    `UPDATE takes
     SET audio_status = 'ready',
         audio_path = $2,
         transcript = $3,
         duration = $4,
         progress = 100,
         message = 'Take ready',
         notes = COALESCE($5, notes),
         error = NULL,
         updated_at = now()
     WHERE id = $1`,
    [
      id,
      input.audioPath,
      input.transcript === undefined || input.transcript === null
        ? null
        : JSON.stringify(input.transcript),
      input.duration,
      input.notes ?? null,
    ],
  );
}

export async function markTakeFailed(id: string, error: string): Promise<void> {
  await pool.query(
    `UPDATE takes
     SET audio_status = 'failed', progress = 0, message = 'Generation failed',
         error = $2, updated_at = now()
     WHERE id = $1`,
    [id, error],
  );
}

export async function setTakeTimeline(
  id: string,
  timeline: unknown,
): Promise<TakeRow | null> {
  const result = await pool.query<TakeRow>(
    `UPDATE takes
     SET timeline = $2, updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [id, timeline],
  );
  return result.rows[0] ?? null;
}

export async function updateTakeMeta(
  id: string,
  input: { name?: string; notes?: string | null },
): Promise<TakeRow | null> {
  const result = await pool.query<TakeRow>(
    `UPDATE takes
     SET name = COALESCE($2, name),
         notes = COALESCE($3, notes),
         updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [id, input.name ?? null, input.notes ?? null],
  );
  return result.rows[0] ?? null;
}

export async function deleteTake(id: string): Promise<TakeRow | null> {
  const result = await pool.query<TakeRow>(
    "DELETE FROM takes WHERE id = $1 RETURNING *",
    [id],
  );
  return result.rows[0] ?? null;
}

export async function approveTake(
  projectId: string,
  takeId: string,
): Promise<{ take: TakeRow; project: ProjectRow } | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query<TakeRow>(
      "SELECT * FROM takes WHERE id = $1 AND project_id = $2 FOR UPDATE",
      [takeId, projectId],
    );
    const take = found.rows[0];
    if (!take || take.audio_status !== "ready") {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query(
      `UPDATE takes SET status = 'draft', updated_at = now()
       WHERE project_id = $1 AND status = 'approved' AND id <> $2`,
      [projectId, takeId],
    );
    const approved = await client.query<TakeRow>(
      `UPDATE takes SET status = 'approved', updated_at = now()
       WHERE id = $1 RETURNING *`,
      [takeId],
    );
    const updated = await client.query<ProjectRow>(
      `UPDATE projects
       SET active_take_id = $2,
           audio_path = $3,
           transcript = $4,
           duration = $5,
           audio_status = 'ready',
           audio_error = NULL,
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [
        projectId,
        takeId,
        take.audio_path,
        take.transcript === null ? null : JSON.stringify(take.transcript),
        take.duration,
      ],
    );
    await client.query("COMMIT");
    return { take: approved.rows[0], project: updated.rows[0] };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
