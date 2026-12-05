import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "./config.ts";
import { decryptSecret, encryptSecret } from "./crypto.ts";
import { getExportStatus, isExportRunning, startExport } from "./export.ts";
import {
  buildLibraryCatalog,
  getFillStatus,
  isFillRunning,
  startFill,
} from "./fill.ts";
import { generateYoutubeMetadata } from "./youtube.ts";
import {
  planVisualEdit,
  type FramingClip,
  type VisualEditPatch,
} from "./framing.ts";
import { completeChat, PROVIDERS, resolveProvider, testProviderConnection } from "./providers.ts";
import {
  normalizeMotion,
  normalizeTransition,
  SCENE_ICONS,
  SCENE_RECIPES,
  SCENE_IMAGE_NAME,
  SUPPORT_KINDS,
  SUPPORT_SLOTS,
  TRANSITION_DIRECTIONS,
  TRANSITION_TYPES,
  type SceneSpec,
} from "./scenes.ts";
import {
  addChatMessage,
  approveTake,
  approveVoice,
  createLibraryAsset,
  createProject,
  createTake,
  createVoiceProfile,
  deleteLibraryAsset,
  deleteProjectMusic,
  deleteTake,
  findLibraryBySha,
  getActiveVoice,
  getChatMessages,
  getLatestVoice,
  getLibraryAsset,
  getProject,
  getSettings,
  getTakeForProject,
  getVoice,
  listLibraryAssets,
  listLibraryTags,
  listProjectMusic,
  listProjectVisuals,
  listProjects,
  listTakes,
  markTakeFailed,
  markTakeReady,
  markVoiceFailed,
  markVoicePreparing,
  markVoiceReady,
  migrate,
  nextTakeNumber,
  saveSettings,
  setProjectAudio,
  setProjectVisuals,
  setTakeTimeline,
  updateLibraryAsset,
  updateProjectScript,
  updateTakeMeta,
  updateTakeProgress,
  upsertProjectMusic,
  type ChatRow,
  type LibraryRow,
  type ProjectMusicRow,
  type ProjectRow,
  type ProjectVisualRow,
  type SettingsRow,
  type TakeRow,
  type VoiceRow,
} from "./db.ts";
import { sanitizeScript, tagNote } from "./script.ts";

const app = Fastify({ logger: { level: "info" }, bodyLimit: 1_000_000 });
await app.register(multipart, {
  limits: { fileSize: 1_200_000_000, files: 8, fields: 8 },
});

function maskKey(encrypted: string | null): string {
  if (!encrypted) return "";
  try {
    const value = decryptSecret(encrypted);
    return `••••${value.slice(-4)}`;
  } catch {
    return "••••";
  }
}

function providerApi(row: SettingsRow) {
  return {
    provider: row.provider,
    baseUrl: row.base_url ?? "",
    model: row.model,
    keyMasked: maskKey(row.api_key_encrypted),
    hasKey: Boolean(row.api_key_encrypted),
  };
}

function voiceApi(row: VoiceRow | null) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    approvedAt: row.approved_at?.toISOString() ?? null,
  };
}

function profileApi(row: VoiceRow | null) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    samples: row.samples ?? [],
    error: row.error,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

interface VoiceJob {
  state?: string;
  stage?: string;
  progress?: number;
  message?: string;
  error?: string | null;
  samples?: string[];
  promptText?: string;
}

function voiceDir(id: string): string {
  return path.join(config.MEDIA_DIR, "voices", id);
}

async function readJob(id: string): Promise<VoiceJob | null> {
  try {
    return JSON.parse(await readFile(path.join(voiceDir(id), "status.json"), "utf8")) as VoiceJob;
  } catch {
    return null;
  }
}

async function syncProfile(
  row: VoiceRow | null,
): Promise<{ profile: VoiceRow | null; job: VoiceJob | null }> {
  if (!row) return { profile: null, job: null };
  if (row.status === "approved") return { profile: row, job: null };

  const job = await readJob(row.id);
  if (!job) return { profile: row, job: null };

  if (job.state === "ready" && row.status !== "ready" && existsSync(path.join(voiceDir(row.id), "ref.wav"))) {
    await markVoiceReady(row.id, {
      refPath: `/data/voices/${row.id}/ref.wav`,
      promptText: job.promptText ?? "",
      samples: job.samples ?? [],
    });
    return { profile: await getVoice(row.id), job };
  }

  if (job.state === "failed" && row.status !== "failed") {
    await markVoiceFailed(row.id, job.error ?? "Voice preparation failed.");
    return { profile: await getVoice(row.id), job };
  }

  return { profile: row, job };
}

function takeApi(row: TakeRow) {
  return {
    id: row.id,
    projectId: row.project_id,
    number: row.number,
    name: row.name,
    script: row.script,
    status: row.status,
    audioStatus: row.audio_status,
    audioPath: row.audio_path ?? undefined,
    audioUrl: row.audio_path
      ? `/api/projects/${row.project_id}/takes/${row.id}/audio`
      : null,
    transcript: row.transcript ?? null,
    duration: row.duration ?? undefined,
    timeline: row.timeline ?? null,
    progress: row.progress,
    message: row.message,
    feedback: row.feedback,
    notes: row.notes,
    error: row.error,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function chatApi(row: ChatRow) {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    toolCalls: row.tool_calls ?? null,
    createdAt: row.created_at.toISOString(),
  };
}

function projectApi(row: ProjectRow, takes: TakeRow[] = []) {
  const hasTakes = takes.length > 0;
  const approved = takes.find(
    (take) => take.status === "approved" && take.audio_status === "ready",
  );
  const latestReady = [...takes]
    .reverse()
    .find((take) => take.audio_status === "ready");
  const display = approved ?? latestReady ?? takes[takes.length - 1];
  const generating = takes.find((take) => take.audio_status === "generating");
  const latest = takes[takes.length - 1];

  return {
    id: row.id,
    name: row.name,
    script: row.script,
    audioPath: hasTakes ? approved?.audio_path ?? undefined : row.audio_path ?? undefined,
    audioUrl: hasTakes
      ? approved?.audio_path
        ? `/api/projects/${row.id}/audio`
        : null
      : row.audio_path
        ? `/api/projects/${row.id}/audio`
        : null,
    audioStatus: hasTakes
      ? generating
        ? "generating"
        : approved
          ? "ready"
          : latest?.audio_status ?? "none"
      : row.audio_status,
    audioError: hasTakes
      ? generating
        ? null
        : latest?.error ?? null
      : row.audio_error,
    transcript: hasTakes
      ? approved?.transcript ?? display?.transcript ?? null
      : row.transcript ?? null,
    duration: hasTakes
      ? approved?.duration ?? display?.duration ?? undefined
      : row.duration ?? undefined,
    activeTakeId: row.active_take_id,
    displayTakeId: hasTakes ? display?.id ?? null : row.active_take_id,
    takes: takes.map(takeApi),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function takeDirPath(projectId: string, takeId: string): string {
  return path.join(config.MEDIA_DIR, "projects", projectId, "takes", takeId);
}

async function syncProjectTakes(projectId: string): Promise<TakeRow[]> {
  const takes = await listTakes(projectId);
  for (const take of takes) {
    if (take.audio_status !== "generating") continue;
    const dir = takeDirPath(projectId, take.id);
    let status: {
      state?: string;
      progress?: number;
      message?: string;
      error?: string;
      duration?: number;
      note?: string;
      removedTags?: string[];
    } | null = null;
    try {
      status = JSON.parse(
        await readFile(path.join(dir, "narrate-status.json"), "utf8"),
      );
    } catch {
      continue;
    }

    if (status?.state === "running") {
      const progress = Number(status.progress ?? take.progress);
      const message = status.message ?? take.message;
      if (progress !== take.progress || message !== take.message) {
        await updateTakeProgress(take.id, progress, message ?? null);
      }
    } else if (status?.state === "ready") {
      let transcript: unknown = null;
      try {
        transcript = JSON.parse(
          await readFile(path.join(dir, "transcript.json"), "utf8"),
        );
      } catch {
        transcript = null;
      }
      const voiceNote = status.note ?? tagNote(status.removedTags ?? []);
      const notes =
        [take.notes, voiceNote].filter(Boolean).join(" · ") || null;
      await markTakeReady(take.id, {
        audioPath: `projects/${projectId}/takes/${take.id}/audio.wav`,
        transcript,
        duration: typeof status.duration === "number" ? status.duration : null,
        notes,
      });
    } else if (status?.state === "failed") {
      await markTakeFailed(take.id, status.error ?? "The voiceover failed.");
    }
  }
  return listTakes(projectId);
}

async function syncProjectAudio(row: ProjectRow): Promise<ProjectRow> {
  const projectMedia = path.join(config.MEDIA_DIR, "projects", row.id);
  let status: {
    state?: string;
    duration?: number;
    error?: string | null;
  } | null = null;
  try {
    status = JSON.parse(await readFile(path.join(projectMedia, "narrate-status.json"), "utf8"));
  } catch {
    return row;
  }

  if (status?.state === "running" && row.audio_status !== "generating") {
    await setProjectAudio(row.id, { status: "generating" });
    return (await getProject(row.id)) ?? row;
  }
  if (status?.state === "ready" && (row.audio_status !== "ready" || row.duration !== (status.duration ?? null))) {
    let transcript: unknown = null;
    try {
      transcript = JSON.parse(await readFile(path.join(projectMedia, "transcript.json"), "utf8"));
    } catch {
      transcript = null;
    }
    await setProjectAudio(row.id, {
      status: "ready",
      audioPath: `projects/${row.id}/audio.wav`,
      transcript,
      duration: status.duration ?? null,
    });
    return (await getProject(row.id)) ?? row;
  }
  if (status?.state === "failed" && row.audio_status !== "failed") {
    await setProjectAudio(row.id, {
      status: "failed",
      error: status.error ?? "The voiceover failed.",
    });
    return (await getProject(row.id)) ?? row;
  }
  return row;
}

class HttpError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function preparedScript(raw: string): { script: string; notes: string | null } {
  const { script, removed } = sanitizeScript(raw);
  return { script, notes: tagNote(removed) };
}

async function startTake(
  project: ProjectRow,
  input: { script: string; feedback?: string | null; notes?: string | null },
): Promise<TakeRow> {
  const running = (await listTakes(project.id)).find(
    (take) => take.audio_status === "generating",
  );
  if (running) {
    throw new HttpError("A generation is already running. Use /cancel to stop it.", 409);
  }

  const voice = await getActiveVoice();
  if (!voice) {
    throw new HttpError("Create your voice before making a video.", 409);
  }

  const takeId = randomUUID();
  const number = await nextTakeNumber(project.id);
  const take = await createTake({
    id: takeId,
    projectId: project.id,
    number,
    name: `Take ${number}`,
    script: input.script,
    feedback: input.feedback ?? null,
    notes: input.notes ?? null,
    settings: { engine: "qwen" },
  });

  try {
    const response = await fetch(`${config.VOICE_URL}/narrate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        profileId: voice.id,
        projectId: project.id,
        takeId,
        text: input.script,
      }),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 400);
      throw new Error(detail || `Voice service returned ${response.status}.`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Voice service is unavailable.";
    await markTakeFailed(take.id, message);
    throw new HttpError(`The voice service is unavailable. ${message}`, 503);
  }

  return (await getTakeForProject(take.id, project.id)) ?? take;
}

function parseAgentResponse(
  raw: string,
): { action: "revise" | "refuse"; script?: string; notes?: string } | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const data = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    if (data.action !== "revise" && data.action !== "refuse") return null;
    return {
      action: data.action,
      script: typeof data.script === "string" ? data.script : undefined,
      notes: typeof data.notes === "string" ? data.notes : undefined,
    };
  } catch {
    return null;
  }
}

async function refineScript(
  project: ProjectRow,
  feedback: string,
): Promise<
  | { action: "revise"; script: string; notes: string | null }
  | { action: "refuse"; message: string }
> {
  const settings = await getSettings();
  if (!settings) {
    throw new HttpError("Connect a model in Settings first.", 409);
  }
  const apiKey = decryptSecret(settings.api_key_encrypted);
  const system = [
    "You edit narration scripts for a text-to-speech engine.",
    "Supported inline tags: [pause:1.2s] or [pause] (0.1-10s), [slow] and [fast] at the start of a sentence.",
    "Emotion tags such as [laugh], [happy], [excited], [sad], [angry] are NOT supported.",
    "If the feedback asks only for vocal emotion that wording, punctuation or pace cannot deliver, return action \"refuse\" with a short explanation in notes.",
    "If the feedback also asks for script or pace changes, return action \"revise\", apply those changes, and mention the skipped emotion request in notes.",
    "Return ONLY JSON: {\"action\":\"revise\"|\"refuse\",\"script\":\"the complete revised script\",\"notes\":\"short explanation\"}.",
    "Make the smallest change; preserve all other wording and supported tags.",
  ].join("\n");
  const user = `Current script:\n${project.script}\n\nFeedback:\n${feedback}`;

  let raw: string;
  try {
    raw = await completeChat({
      provider: settings.provider,
      baseUrl: settings.base_url ?? undefined,
      model: settings.model,
      apiKey,
      system,
      user,
    });
  } catch (error) {
    throw new HttpError(
      error instanceof Error ? error.message : "The model request failed.",
      502,
    );
  }

  const parsed = parseAgentResponse(raw);
  if (!parsed) {
    throw new HttpError(
      "The model returned an unusable response. Try rephrasing the feedback.",
      502,
    );
  }
  if (parsed.action === "refuse") {
    return {
      action: "refuse",
      message:
        parsed.notes?.trim() ||
        "That change needs vocal emotion, which isn't supported yet. Try a script or pace change.",
    };
  }
  if (!parsed.script?.trim()) {
    throw new HttpError("The model returned an empty script.", 502);
  }

  const prepared = preparedScript(parsed.script);
  const notes =
    [parsed.notes?.trim(), prepared.notes].filter(Boolean).join(" · ") || null;
  return { action: "revise", script: prepared.script, notes };
}

async function takeByNumber(projectId: string, number: number): Promise<TakeRow | null> {
  const takes = await listTakes(projectId);
  return takes.find((take) => take.number === number) ?? null;
}

async function cancelGeneration(
  projectId: string,
): Promise<{ cancelled: TakeRow; project: ProjectRow }> {
  const takes = await syncProjectTakes(projectId);
  const take = takes.find((item) => item.audio_status === "generating");
  if (!take) {
    throw new HttpError("Nothing is generating.", 409);
  }

  let state = "running";
  try {
    const response = await fetch(`${config.VOICE_URL}/narrate/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(75_000),
      body: JSON.stringify({ projectId, takeId: take.id }),
    });
    if (response.ok) {
      const data = (await response.json()) as { state?: string };
      state = data.state ?? state;
    }
  } catch {
    // The voice service may be unreachable; only proceed if it reports stopped.
  }
  if (state === "running") {
    throw new HttpError("The voice is still stopping. Try /cancel again.", 409);
  }

  await deleteTake(take.id);
  await rm(takeDirPath(projectId, take.id), { recursive: true, force: true });
  const project = await getProject(projectId);
  if (!project) throw new HttpError("Video not found.", 404);
  return { cancelled: take, project };
}

function takeCard(take: TakeRow) {
  return {
    type: "take",
    takeId: take.id,
    number: take.number,
    name: take.name,
    status: take.status,
    audioStatus: take.audio_status,
    audioUrl: take.audio_path
      ? `/api/projects/${take.project_id}/takes/${take.id}/audio`
      : null,
  };
}

function formatSeconds(value: number): string {
  const seconds = Math.max(0, Math.floor(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function takesText(takes: TakeRow[]): string {
  if (!takes.length) return "No takes yet.";
  return takes
    .map((take) => {
      const state =
        take.audio_status === "generating"
          ? `generating ${take.progress}%`
          : take.audio_status === "failed"
            ? "failed"
            : take.duration
              ? formatSeconds(take.duration)
              : take.audio_status;
      return `${take.number}. ${take.name} — ${take.status} · ${state}${
        take.notes ? ` · ${take.notes}` : ""
      }`;
    })
    .join("\n");
}

const HELP_TEXT = [
  "Commands:",
  "/update-script <full script> — replace the script and make a draft take.",
  "/regen-voice <feedback> — revise script/pace and make a draft take.",
  "For visuals, use the Auto-fill button under the timeline, or select a clip and ask to zoom, reframe, rewrite its copy, swap in library b-roll, or regenerate a scene image.",
  "/takes — list takes and their status.",
  "/preview <n> — play take n without changing the approved take.",
  "/approve <n> — make take n the active audio.",
  "/rename <n> <name> — rename a take.",
  "/delete <n> — delete a draft take.",
  "/cancel — stop the running generation.",
  "/mix-audio — choose background and ambient music.",
  "",
  "Tags: [pause:1.2s], [pause] (0.5s), [slow], [fast] at the start of a sentence.",
  "Emotion tags such as [laugh] or [happy] are not supported yet and are removed.",
].join("\n");

function commandFrom(content: string): { name: string; args: string } | null {
  const trimmed = content.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = /^\/([a-zA-Z][\w-]*)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return { name: "", args: "" };
  return { name: match[1].toLowerCase(), args: (match[2] ?? "").trim() };
}

async function onboardingPayload() {
  const [settings, voice] = await Promise.all([getSettings(), getActiveVoice()]);
  return {
    providers: PROVIDERS.map(({ id, name, baseUrl, defaultModel }) => ({
      id,
      name,
      baseUrl,
      defaultModel,
    })),
    provider: settings ? providerApi(settings) : null,
    voice: voiceApi(voice),
    providerReady: Boolean(settings),
    voiceReady: Boolean(voice),
  };
}

app.get("/api/health", async () => ({ ok: true }));

app.get("/api/onboarding", async () => onboardingPayload());

app.get("/api/settings/provider", async () => {
  const settings = await getSettings();
  return { provider: settings ? providerApi(settings) : null };
});

const providerInput = z.object({
  provider: z.string().min(1),
  apiKey: z.string().min(1).optional(),
  model: z.string().min(1),
  baseUrl: z.string().min(1).optional(),
});

app.post("/api/settings/provider", async (request, reply) => {
  const body = providerInput.safeParse(request.body);
  if (!body.success) {
    return reply.code(400).send({
      error: "Check the provider fields.",
      details: body.error.issues.map(
        (issue) => `${issue.path.join(".")}: ${issue.message}`,
      ),
    });
  }

  try {
    const resolved = resolveProvider(body.data);
    const existing = await getSettings();
    const apiKey =
      body.data.apiKey ??
      (existing && existing.provider === resolved.def.id
        ? decryptSecret(existing.api_key_encrypted)
        : "");
    if (!apiKey) {
      return reply.code(400).send({ error: "Enter an API key for this provider." });
    }

    await saveSettings({
      provider: resolved.def.id,
      baseUrl: resolved.baseUrl,
      model: resolved.model,
      apiKeyEncrypted: encryptSecret(apiKey),
    });

    return await onboardingPayload();
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Could not save the provider.",
    });
  }
});

app.post("/api/settings/provider/test", async (request, reply) => {
  const body = providerInput.safeParse(request.body);
  if (!body.success) {
    return reply.code(400).send({
      error: "Check the provider fields.",
      details: body.error.issues.map(
        (issue) => `${issue.path.join(".")}: ${issue.message}`,
      ),
    });
  }

  try {
    const resolved = resolveProvider(body.data);
    const existing = await getSettings();
    const apiKey =
      body.data.apiKey ??
      (existing && existing.provider === resolved.def.id
        ? decryptSecret(existing.api_key_encrypted)
        : "");
    if (!apiKey) {
      return reply.code(400).send({ error: "Enter an API key to test." });
    }

    const result = await testProviderConnection({
      provider: resolved.def.id,
      baseUrl: resolved.baseUrl,
      model: resolved.model,
      apiKey,
    });
    return result;
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Could not test the provider.",
    });
  }
});

function safeSourceName(filename: string): string {
  const base = path.basename(filename).replace(/[^\w.\- ]+/g, "_").trim();
  return (base || "source").slice(-120);
}

function collectUrls(raw: string): { urls: string[]; rejected: string[] } {
  const urls: string[] = [];
  const rejected: string[] = [];
  for (const entry of raw.split(/\s+/).filter(Boolean)) {
    try {
      const url = new URL(entry);
      const host = url.hostname.toLowerCase();
      const youtube =
        host === "youtu.be" ||
        host === "youtube.com" ||
        host.endsWith(".youtube.com") ||
        host === "youtube-nocookie.com" ||
        host.endsWith(".youtube-nocookie.com");
      if ((url.protocol === "http:" || url.protocol === "https:") && youtube) {
        if (urls.length < 10) urls.push(entry);
      } else {
        rejected.push(entry);
      }
    } catch {
      rejected.push(entry);
    }
  }
  return { urls, rejected };
}

function runExec(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { maxBuffer: 20 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout));
    });
  });
}

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
};

function mediaMime(declared: string, file: string): string {
  if (/^(video|image|audio)\//.test(declared) && declared !== "image/svg+xml") return declared;
  return MIME_BY_EXT[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

function normalizeTags(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(",");
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of parts) {
    const tag = part.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 32);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 12) break;
  }
  return tags;
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", resolve)
      .on("error", reject);
  });
  return hash.digest("hex");
}

interface ProbeResult {
  kind: "video" | "image" | "audio";
  mime: string;
  duration: number | null;
  width: number | null;
  height: number | null;
}

async function probeMedia(file: string, declared: string): Promise<ProbeResult> {
  const mime = mediaMime(declared, file);
  if (mime === "image/svg+xml") throw new Error("Unsupported media type.");

  let data: any;
  try {
    data = JSON.parse(await runExec("ffprobe", [
      "-v", "error", "-print_format", "json", "-show_format", "-show_streams", file,
    ]));
  } catch {
    throw new Error("The file is not a readable video, image or audio file.");
  }

  const streams: any[] = Array.isArray(data.streams) ? data.streams : [];
  const videoStream = streams.find(
    (stream) => stream.codec_type === "video" && stream.disposition?.attached_pic !== 1,
  );
  const audioStream = streams.find((stream) => stream.codec_type === "audio");
  const formatName = String(data.format?.format_name ?? "");
  const still =
    /(^|,)image2(,|$)/.test(formatName) ||
    Boolean(videoStream && !audioStream && !data.format?.duration);

  const hinted = mime.split("/")[0];
  let kind: ProbeResult["kind"];
  if (hinted === "image" || hinted === "audio") kind = hinted;
  else if (videoStream && !still) kind = "video";
  else if (videoStream && still) kind = "image";
  else if (audioStream) kind = "audio";
  else throw new Error("The file is not a readable video, image or audio file.");

  const duration = Number(data.format?.duration);
  return {
    kind,
    mime: mime.startsWith(`${kind}/`) ? mime : `${kind}/octet-stream`,
    duration:
      kind !== "image" && Number.isFinite(duration) && duration > 0 ? duration : null,
    width: videoStream?.width ?? null,
    height: videoStream?.height ?? null,
  };
}

async function makeThumb(file: string, kind: ProbeResult["kind"], dir: string): Promise<string> {
  const scale = "scale=640:-2";
  if (kind === "audio") {
    const name = "thumb.png";
    await runExec("ffmpeg", [
      "-y", "-i", file,
      "-filter_complex", "showwavespic=s=640x360:colors=0xD14318",
      "-frames:v", "1", path.join(dir, name),
    ]);
    return name;
  }

  const name = "thumb.jpg";
  const out = path.join(dir, name);
  try {
    await runExec("ffmpeg", kind === "image"
      ? ["-y", "-i", file, "-frames:v", "1", "-vf", scale, out]
      : ["-y", "-ss", "1", "-i", file, "-frames:v", "1", "-vf", scale, out]);
  } catch {
    if (kind === "image") throw new Error("Could not read the image.");
    await runExec("ffmpeg", ["-y", "-i", file, "-frames:v", "1", "-vf", scale, out]);
  }
  return name;
}

function libraryApi(row: LibraryRow) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    kind: row.kind,
    role: row.role,
    mime: row.mime,
    duration: row.duration,
    width: row.width,
    height: row.height,
    bytes: Number(row.bytes),
    tags: row.tags,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    thumbUrl: row.thumb_name ? `/api/library/${row.id}/thumb` : null,
    fileUrl: `/api/library/${row.id}/file`,
  };
}

type LibraryRole = "none" | "background" | "ambient";
const LIBRARY_ROLES: LibraryRole[] = ["none", "background", "ambient"];

function normalizeLibraryRole(value: unknown): LibraryRole {
  const role = String(value ?? "").trim().toLowerCase();
  return (LIBRARY_ROLES as string[]).includes(role) ? (role as LibraryRole) : "none";
}

function projectMusicApi(row: ProjectMusicRow) {
  return {
    role: row.role,
    libraryId: row.library_id,
    title: row.title,
    levelDb: row.level_db,
    audioUrl: `/api/projects/${row.project_id}/music/${row.role}/audio`,
  };
}

function projectVisualApi(row: ProjectVisualRow) {
  const isScene = row.kind === "scene";
  const isMotion = row.kind === "motion";
  const spec = row.scene_spec as { image?: unknown } | null;
  const image =
    isScene && spec && typeof spec.image === "string" ? spec.image : null;
  return {
    id: row.id,
    assetId: row.asset_id,
    kind: isMotion ? "motion" : isScene ? "scene" : row.asset_kind ?? "video",
    title: row.title,
    start: row.start,
    duration: row.duration,
    sourceStart: row.source_start,
    assetDuration: isScene || isMotion ? null : row.asset_duration,
    fileUrl:
      !isScene && !isMotion && row.asset_id
        ? `/api/library/${row.asset_id}/file`
        : null,
    thumbUrl: isScene
      ? image
        ? `/api/projects/${row.project_id}/scenes/image/${image}`
        : null
      : !isMotion && row.thumb_name && row.asset_id
        ? `/api/library/${row.asset_id}/thumb`
        : null,
    sceneSpec: isScene || isMotion ? row.scene_spec : null,
    motion: row.motion ?? null,
    transition: normalizeTransition(row.transition),
  };
}

function framingClip(row: ProjectVisualRow): FramingClip {
  const spec =
    (row.kind === "scene" || row.kind === "motion") &&
    row.scene_spec &&
    typeof row.scene_spec === "object"
      ? (row.scene_spec as Record<string, unknown>)
      : null;
  const description = spec
    ? [spec.imagePrompt, spec.text, spec.kicker]
        .filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
        .join(" · ")
        .slice(0, 600)
    : (row.asset_description ?? "").slice(0, 600);
  return {
    kind: row.kind === "scene" ? "scene" : row.kind === "motion" ? "motion" : "library",
    title: row.title,
    description,
    duration: row.duration,
    sceneSpec: spec ? (row.scene_spec as SceneSpec) : null,
    motion: normalizeMotion(row.motion),
  };
}

async function framingTarget(
  projectId: string,
  visualId: string | undefined,
  selection: { start: number; end: number } | undefined,
): Promise<ProjectVisualRow | undefined> {
  const rows = await listProjectVisuals(projectId);
  if (visualId) return rows.find((row) => row.id === visualId);
  if (!selection) return undefined;
  const from = Math.min(selection.start, selection.end);
  const to = Math.max(selection.start, selection.end);
  const middle = (from + to) / 2;
  return (
    rows.find((row) => middle >= row.start && middle < row.start + row.duration) ??
    rows.find((row) => row.start < to && row.start + row.duration > from)
  );
}

async function sceneImageExists(
  projectId: string,
  name: string | undefined,
): Promise<boolean> {
  if (!name || !SCENE_IMAGE_NAME.test(name)) return false;
  const info = await stat(
    path.join(config.MEDIA_DIR, "projects", projectId, "scenes", name),
  ).catch(() => null);
  return Boolean(info);
}

/**
 * Validate a scene support image: generated images must exist on disk,
 * library supports must reference an image asset.
 */
async function supportError(
  projectId: string,
  support: { kind: "generated" | "library"; image?: string; assetId?: string },
): Promise<string | null> {
  if (support.kind === "library") {
    if (!support.assetId) return "The library support image is missing.";
    const asset = await getLibraryAsset(support.assetId);
    if (!asset || asset.kind !== "image") {
      return "That library support file is not an image.";
    }
    return null;
  }
  if (!(await sceneImageExists(projectId, support.image))) {
    return "The generated support image is missing.";
  }
  return null;
}

/** The planner patch plus the transition the planner may add. */
type VisualEditInput = VisualEditPatch & { transition?: unknown };

/**
 * Re-validate a planner patch before it reaches the client: assets must still
 * exist and be visual, a scene may only carry a real generated image, and the
 * scene recipe/icon/support and transition must be valid.
 */
async function sanitizeVisualPatch(
  patch: VisualEditInput | null,
  target: ProjectVisualRow,
  projectId: string,
): Promise<VisualEditInput | null> {
  if (!patch) return null;
  const next: VisualEditInput = {};
  if (patch.motion) {
    const motion = normalizeMotion(patch.motion);
    if (motion) next.motion = motion;
  }

  if (patch.transition !== undefined) {
    const transition = normalizeTransition(patch.transition);
    if (!transition) return null;
    next.transition = transition;
  }

  const parsedSpec = patch.sceneSpec
    ? sceneSpecSchema.safeParse(patch.sceneSpec)
    : null;
  if (parsedSpec && !parsedSpec.success) return null;
  const spec = parsedSpec?.success ? parsedSpec.data : null;
  if (spec?.support) {
    if (await supportError(projectId, spec.support)) return null;
  }

  if (patch.kind === "library") {
    if (!patch.assetId) return null;
    const asset = await getLibraryAsset(patch.assetId);
    if (!asset || (asset.kind !== "video" && asset.kind !== "image")) return null;
    next.kind = "library";
    next.assetId = asset.id;
    next.asset = {
      kind: asset.kind,
      title: asset.title,
      duration: asset.duration ?? 0,
      fileUrl: `/api/library/${asset.id}/file`,
      thumbUrl: `/api/library/${asset.id}/thumb`,
    };
    return next;
  }

  if (patch.kind === "scene") {
    if (
      target.kind !== "scene" ||
      !spec ||
      !(await sceneImageExists(projectId, spec.image))
    ) {
      return null;
    }
    next.kind = "scene";
    next.sceneSpec = spec;
    return next;
  }

  if (patch.kind === "motion") {
    next.kind = "motion";
    next.assetId = null;
    if (spec) {
      next.sceneSpec = { ...spec, style: "motion", image: undefined };
    }
    return next;
  }

  if (spec) {
    if (target.kind === "scene") {
      if (!(await sceneImageExists(projectId, spec.image))) return null;
      next.sceneSpec = spec;
    } else {
      next.sceneSpec = { ...spec, style: "motion", image: undefined };
    }
  }

  return next.motion || next.sceneSpec || next.transition !== undefined
    ? next
    : null;
}

function projectMusicDir(projectId: string): string {
  return path.join(config.MEDIA_DIR, "projects", projectId, "music");
}

function projectMusicRelPath(projectId: string, role: string, ext: string): string {
  return path.posix.join(
    "projects",
    projectId,
    "music",
    `${role}-${randomUUID()}${ext}`,
  );
}

async function removeProjectMusicFile(projectId: string, rel: string): Promise<void> {
  const prefix = `${path.posix.join("projects", projectId, "music")}/`;
  if (!rel.startsWith(prefix)) return;
  await rm(path.join(config.MEDIA_DIR, rel), { force: true });
}

function musicBedSummary(rows: ProjectMusicRow[]): string {
  if (!rows.length) return "Music bed removed.";
  return `Music bed set — ${rows
    .map(
      (row) =>
        `${row.role === "background" ? "Background" : "Ambient"}: ${row.title} (${Math.round(
          row.level_db,
        )} dB)`,
    )
    .join(" · ")}.`;
}

async function sendMedia(
  request: FastifyRequest,
  reply: FastifyReply,
  row: LibraryRow,
  which: "thumb" | "file",
) {
  const name = which === "thumb" ? row.thumb_name : row.original_name;
  if (!name) return reply.code(404).send({ error: "Not found." });

  const file = path.join(config.MEDIA_DIR, row.dir, name);
  const info = await stat(file).catch(() => null);
  if (!info) return reply.code(404).send({ error: "The file is missing." });

  const mime = which === "thumb" ? mediaMime("", name) : row.mime;
  reply.header("accept-ranges", "bytes").type(mime);
  if (which === "thumb") {
    reply.header("cache-control", "public, max-age=31536000, immutable");
  }

  const range = request.headers.range;
  if (!range) {
    reply.header("content-length", String(info.size));
    return reply.send(createReadStream(file));
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match) {
    reply.code(416).header("content-range", `bytes */${info.size}`);
    return reply.send();
  }

  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2] || 0);
    start = Math.max(0, info.size - suffix);
    end = info.size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= info.size) {
    reply.code(416).header("content-range", `bytes */${info.size}`);
    return reply.send();
  }

  reply.code(206)
    .header("content-range", `bytes ${start}-${end}/${info.size}`)
    .header("content-length", String(end - start + 1));
  return reply.send(createReadStream(file, { start, end }));
}

app.get("/api/voice", async () => {
  const active = await getActiveVoice();
  const latest = active ?? (await getLatestVoice());
  const { profile, job } = await syncProfile(latest);
  return { voice: voiceApi(active), profile: profileApi(profile), job: active ? null : job };
});

app.post("/api/voice/prepare", async (request, reply) => {
  const active = await getActiveVoice();
  if (active) {
    return reply.code(409).send({ error: "A voice is already approved." });
  }

  const latest = await getLatestVoice();
  if (latest) {
    const running = await readJob(latest.id);
    if (running?.state === "running") {
      return reply.code(409).send({ error: "A voice is already being prepared." });
    }
  }

  const id = randomUUID();
  const sourcesDir = path.join(voiceDir(id), "sources");
  await mkdir(sourcesDir, { recursive: true });
  await createVoiceProfile(id, voiceDir(id));

  const urls: string[] = [];
  const rejected: string[] = [];
  const savedNames: string[] = [];

  try {
    for await (const part of request.parts()) {
      if (part.type === "field" && part.fieldname === "urls") {
        const parsed = collectUrls(String(part.value));
        urls.push(...parsed.urls);
        rejected.push(...parsed.rejected);
        continue;
      }
      if (part.type === "file") {
        if (!part.filename) {
          part.file.resume();
          continue;
        }
        const name = `${savedNames.length + 1}-${safeSourceName(part.filename)}`;
        await pipeline(part.file, createWriteStream(path.join(sourcesDir, name)));
        savedNames.push(name);
      }
    }
  } catch {
    await markVoiceFailed(id, "The uploaded files could not be read.");
    return reply.code(400).send({ error: "The uploaded files could not be read." });
  }

  if (urls.length === 0 && savedNames.length === 0) {
    await markVoiceFailed(id, "No sources were provided.");
    return reply.code(400).send({
      error: rejected.length
        ? "Only YouTube links are supported. Paste links from youtube.com or youtu.be."
        : "Add at least one YouTube link or audio file.",
    });
  }

  try {
    const response = await fetch(`${config.VOICE_URL}/prepare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        profileId: id,
        urls,
        files: savedNames.map(
          (name) => `${config.VOICE_DATA_PREFIX}/voices/${id}/sources/${name}`,
        ),
      }),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 400);
      throw new Error(detail || `Voice service returned ${response.status}.`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Voice service is unavailable.";
    await markVoiceFailed(id, message);
    return reply.code(503).send({ error: `The voice service is unavailable. ${message}` });
  }

  return reply.code(202).send({ profile: profileApi(await getVoice(id)) });
});

app.get("/api/voice/samples/:profileId/:name", async (request, reply) => {
  const { profileId, name } = request.params as { profileId: string; name: string };
  if (!/^[0-9a-f-]{36}$/i.test(profileId) || !/^sample-\d+\.wav$/.test(name)) {
    return reply.code(400).send({ error: "Invalid sample." });
  }
  try {
    const audio = await readFile(path.join(voiceDir(profileId), "samples", name));
    return reply.type("audio/wav").send(audio);
  } catch {
    return reply.code(404).send({ error: "Sample not found." });
  }
});

app.post("/api/voice/regenerate", async (request, reply) => {
  const body = z.object({ profileId: z.string().uuid() }).safeParse(request.body);
  if (!body.success) return reply.code(400).send({ error: "Check the voice." });

  const row = await getVoice(body.data.profileId);
  if (!row) return reply.code(404).send({ error: "Voice not found." });
  if (row.status === "approved") {
    return reply.code(409).send({ error: "This voice is already approved." });
  }

  const running = await readJob(row.id);
  if (running?.state === "running") {
    return reply.code(409).send({ error: "The voice is already being prepared." });
  }
  if (!existsSync(path.join(voiceDir(row.id), "work", "vocals.wav"))) {
    return reply.code(409).send({
      error: "The cleaned source audio is missing. Add your sources again.",
    });
  }

  await markVoicePreparing(row.id);
  try {
    const response = await fetch(`${config.VOICE_URL}/prepare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profileId: row.id, urls: [], files: [], reuse: true }),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 400);
      throw new Error(detail || `Voice service returned ${response.status}.`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Voice service is unavailable.";
    await markVoiceFailed(row.id, message);
    return reply.code(503).send({ error: `The voice service is unavailable. ${message}` });
  }

  return reply.code(202).send({ profile: profileApi(await getVoice(row.id)) });
});

app.post("/api/voice/approve", async (request, reply) => {
  const body = z.object({ profileId: z.string().uuid() }).safeParse(request.body);
  if (!body.success) return reply.code(400).send({ error: "Check the voice." });

  const row = await getVoice(body.data.profileId);
  if (!row) return reply.code(404).send({ error: "Voice not found." });
  if (row.status === "approved") return onboardingPayload();

  const job = await readJob(row.id);
  if (row.status !== "ready" && job?.state !== "ready") {
    return reply.code(409).send({ error: "The voice is still being prepared." });
  }
  if (!existsSync(path.join(voiceDir(row.id), "ref.wav"))) {
    return reply.code(409).send({ error: "The voice has no reference audio yet." });
  }

  await markVoiceReady(row.id, {
    refPath: `/data/voices/${row.id}/ref.wav`,
    promptText: job?.promptText ?? row.prompt_text ?? "",
    samples: job?.samples ?? row.samples ?? [],
  });
  const approved = await approveVoice(row.id);
  if (!approved) return reply.code(500).send({ error: "Could not approve the voice." });
  return onboardingPayload();
});

async function voiceGate(reply: FastifyReply): Promise<boolean> {
  const voice = await getActiveVoice();
  if (!voice) {
    reply.code(409).send({
      error: "Create your voice before making a video.",
      code: "voice_required",
    });
    return false;
  }
  return true;
}

app.get("/api/projects", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  return (await listProjects()).map((row) => projectApi(row));
});

app.post("/api/projects", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const body = z
    .object({ name: z.string().trim().min(1, "Give the video a name.").max(120) })
    .safeParse(request.body);
  if (!body.success) {
    return reply.code(400).send({
      error: body.error.issues[0]?.message ?? "Check the video name.",
    });
  }
  const project = await createProject(body.data.name);
  return reply.code(201).send(projectApi(project));
});

app.get("/api/projects/:id", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });
  await syncProjectAudio(project);
  const takes = await syncProjectTakes(id);
  const payload = projectApi((await getProject(id)) ?? project, takes);
  const music = (await listProjectMusic(id)).map(projectMusicApi);
  const visuals = (await listProjectVisuals(id)).map(projectVisualApi);
  return { ...payload, music, visuals };
});

app.post("/api/projects/:id/audio", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });

  const body = z
    .object({ script: z.string().trim().min(1, "Paste your script.").max(20_000) })
    .safeParse(request.body);
  if (!body.success) {
    return reply.code(400).send({
      error: body.error.issues[0]?.message ?? "Check the script.",
    });
  }

  const voice = await getActiveVoice();
  if (!voice) {
    return reply.code(409).send({
      error: "Create your voice before making a video.",
      code: "voice_required",
    });
  }

  await updateProjectScript(id, body.data.script);
  await addChatMessage(id, "user", body.data.script);
  await setProjectAudio(id, { status: "generating", error: null });

  try {
    const response = await fetch(`${config.VOICE_URL}/narrate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profileId: voice.id, projectId: id, text: body.data.script }),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 400);
      throw new Error(detail || `Voice service returned ${response.status}.`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Voice service is unavailable.";
    await setProjectAudio(id, { status: "failed", error: message });
    return reply.code(503).send({ error: `The voice service is unavailable. ${message}` });
  }

  return reply.code(202).send(projectApi((await getProject(id)) ?? project));
});

app.get("/api/projects/:id/audio", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project?.audio_path) return reply.code(404).send({ error: "No voiceover yet." });
  try {
    const audio = await readFile(path.join(config.MEDIA_DIR, project.audio_path));
    return reply.type("audio/wav").send(audio);
  } catch {
    return reply.code(404).send({ error: "The voiceover file is missing." });
  }
});

const takeIdSchema = z.string().uuid();

app.patch("/api/projects/:id/script", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });
  const body = z
    .object({ script: z.string().max(20_000) })
    .safeParse(request.body ?? {});
  if (!body.success) {
    return reply.code(400).send({ error: "The script is too long." });
  }
  await updateProjectScript(id, body.data.script);
  return { ok: true };
});

app.post("/api/projects/:id/takes", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });

  const body = z
    .object({ script: z.string().max(20_000).optional() })
    .safeParse(request.body ?? {});
  if (!body.success) {
    return reply.code(400).send({ error: "The script is too long." });
  }

  const raw = (body.data.script ?? project.script).trim();
  if (!raw) {
    return reply.code(400).send({ error: "Paste your script first." });
  }
  if (body.data.script !== undefined) {
    await updateProjectScript(id, body.data.script);
  }

  const prepared = preparedScript(raw);
  try {
    const take = await startTake(project, {
      script: prepared.script,
      notes: prepared.notes,
    });
    const takes = await syncProjectTakes(id);
    return reply.code(202).send({
      project: projectApi((await getProject(id)) ?? project, takes),
      take: takeApi(take),
    });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 400;
    return reply.code(status).send({
      error: error instanceof Error ? error.message : "Could not start the take.",
    });
  }
});

app.get("/api/projects/:id/takes/:takeId/audio", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id, takeId } = request.params as { id: string; takeId: string };
  if (!takeIdSchema.safeParse(takeId).success) {
    return reply.code(404).send({ error: "Take not found." });
  }
  const take = await getTakeForProject(takeId, id);
  if (!take?.audio_path) {
    return reply.code(404).send({ error: "This take has no audio yet." });
  }
  try {
    const audio = await readFile(path.join(config.MEDIA_DIR, take.audio_path));
    return reply.type("audio/wav").send(audio);
  } catch {
    return reply.code(404).send({ error: "The take audio is missing." });
  }
});

app.post("/api/projects/:id/takes/:takeId/approve", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id, takeId } = request.params as { id: string; takeId: string };
  if (!takeIdSchema.safeParse(takeId).success) {
    return reply.code(404).send({ error: "Take not found." });
  }
  await syncProjectTakes(id);
  const result = await approveTake(id, takeId);
  if (!result) {
    return reply.code(409).send({ error: "That take is not ready yet." });
  }
  const takes = await listTakes(id);
  return {
    project: projectApi(result.project, takes),
    take: takeApi(result.take),
  };
});

app.patch("/api/projects/:id/takes/:takeId", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id, takeId } = request.params as { id: string; takeId: string };
  if (!takeIdSchema.safeParse(takeId).success) {
    return reply.code(404).send({ error: "Take not found." });
  }
  const body = z
    .object({ name: z.string().trim().min(1, "Name the take.").max(80) })
    .safeParse(request.body ?? {});
  if (!body.success) {
    return reply.code(400).send({
      error: body.error.issues[0]?.message ?? "Check the take name.",
    });
  }
  const take = await getTakeForProject(takeId, id);
  if (!take) return reply.code(404).send({ error: "Take not found." });
  const updated = await updateTakeMeta(takeId, { name: body.data.name });
  return takeApi(updated ?? take);
});

const timelineSchema = z
  .object({
    version: z.literal(1).optional().default(1),
    clips: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(64),
          sourceStart: z.number().finite().min(0),
          sourceEnd: z.number().finite(),
          start: z.number().finite().min(0),
        }),
      )
      .max(500),
  })
  .strict();

app.put("/api/projects/:id/takes/:takeId/timeline", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id, takeId } = request.params as { id: string; takeId: string };
  if (!takeIdSchema.safeParse(takeId).success) {
    return reply.code(404).send({ error: "Take not found." });
  }
  const body = timelineSchema.safeParse(request.body ?? {});
  if (!body.success) {
    return reply.code(400).send({ error: "That timeline edit is not valid." });
  }
  const take = await getTakeForProject(takeId, id);
  if (!take) return reply.code(404).send({ error: "Take not found." });
  if (take.audio_status !== "ready" || !take.duration) {
    return reply.code(409).send({ error: "This take has no audio to edit yet." });
  }

  const clips = [...body.data.clips].sort((left, right) => left.start - right.start);
  const ids = new Set<string>();
  let previousEnd = 0;
  for (const clip of clips) {
    const length = clip.sourceEnd - clip.sourceStart;
    if (length < 0.05) {
      return reply.code(400).send({ error: "A clip is shorter than 0.05s." });
    }
    if (clip.sourceEnd > take.duration + 0.05) {
      return reply.code(400).send({ error: "A clip runs past the end of the audio." });
    }
    if (ids.has(clip.id)) {
      return reply.code(400).send({ error: "A clip id is repeated." });
    }
    ids.add(clip.id);
    if (clip.start < previousEnd - 1e-3) {
      return reply.code(400).send({ error: "Clips overlap." });
    }
    previousEnd = Math.max(previousEnd, clip.start + length);
  }

  const updated = await setTakeTimeline(take.id, { version: 1, clips });
  return takeApi(updated ?? take);
});

const musicSelectionSchema = z.object({
  libraryId: z.string().uuid(),
  levelDb: z.number().min(-40).max(-6),
});

const musicBodySchema = z
  .object({
    background: musicSelectionSchema.nullable(),
    ambient: musicSelectionSchema.nullable(),
  })
  .strict();

const MUSIC_ROLES = ["background", "ambient"] as const;

app.put("/api/projects/:id/music", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });

  const body = musicBodySchema.safeParse(request.body ?? {});
  if (!body.success) {
    return reply.code(400).send({ error: "Check the music selection." });
  }

  const takes = await syncProjectTakes(id);
  const approved = takes.find(
    (take) => take.status === "approved" && take.audio_status === "ready",
  );
  if (!approved) {
    return reply.code(409).send({ error: "Approve a take before mixing music." });
  }

  const assets = new Map<"background" | "ambient", LibraryRow>();
  for (const role of MUSIC_ROLES) {
    const selection = body.data[role];
    if (!selection) continue;
    const asset = await getLibraryAsset(selection.libraryId);
    if (!asset || asset.kind !== "audio") {
      return reply.code(400).send({ error: "That library file is not audio." });
    }
    if (asset.role !== role) {
      return reply
        .code(400)
        .send({ error: "That library file is not labeled for this music role." });
    }
    assets.set(role, asset);
  }

  const existing = await listProjectMusic(id);
  try {
    for (const role of MUSIC_ROLES) {
      const selection = body.data[role];
      const current = existing.find((row) => row.role === role);
      if (!selection) {
        if (current) {
          await deleteProjectMusic(id, role);
          await removeProjectMusicFile(id, current.path);
        }
        continue;
      }
      const asset = assets.get(role);
      if (!asset) continue;
      const ext = path.extname(asset.original_name).toLowerCase().slice(0, 12) || ".audio";
      const rel = projectMusicRelPath(id, role, ext);
      const target = path.join(config.MEDIA_DIR, rel);
      await mkdir(projectMusicDir(id), { recursive: true });
      await copyFile(
        path.join(config.MEDIA_DIR, asset.dir, asset.original_name),
        target,
      );
      await upsertProjectMusic({
        projectId: id,
        role,
        libraryId: asset.id,
        title: asset.title,
        path: rel,
        mime: asset.mime,
        levelDb: selection.levelDb,
      });
      if (current && current.path !== rel) {
        await removeProjectMusicFile(id, current.path);
      }
    }
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Could not apply the music.",
    });
  }

  const rows = await listProjectMusic(id);
  const message = await addChatMessage(
    id,
    "assistant",
    musicBedSummary(rows),
    { type: "mix-result", music: rows.map(projectMusicApi) },
  );
  return { music: rows.map(projectMusicApi), message: chatApi(message) };
});

app.delete("/api/projects/:id/music", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });

  const rows = await listProjectMusic(id);
  await deleteProjectMusic(id);
  for (const row of rows) await removeProjectMusicFile(id, row.path);

  const message = await addChatMessage(id, "assistant", "Music bed removed.", {
    type: "mix-result",
    music: [],
  });
  return { music: [], message: chatApi(message) };
});

app.get("/api/projects/:id/music/:role/audio", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id, role } = request.params as { id: string; role: string };
  if (role !== "background" && role !== "ambient") {
    return reply.code(404).send({ error: "Music track not found." });
  }
  const row = (await listProjectMusic(id)).find((item) => item.role === role);
  if (!row) return reply.code(404).send({ error: "Music track not found." });
  try {
    const audio = await readFile(path.join(config.MEDIA_DIR, row.path));
    return reply.type(row.mime).send(audio);
  } catch {
    return reply.code(404).send({ error: "The music file is missing." });
  }
});

const motionSchema = z.object({
  type: z.enum(["zoom-in", "zoom-out", "pan-left", "pan-right", "still"]),
  focusX: z.number().finite().min(0).max(1),
  focusY: z.number().finite().min(0).max(1),
  amount: z.number().finite().min(1).max(2),
});

/** Build a zod enum from the shared read-only value lists in scenes.ts. */
function enumOf<T extends string>(values: readonly T[]) {
  return z.enum(values as readonly [T, ...T[]]);
}

const sceneSupportSchema = z
  .object({
    kind: enumOf(SUPPORT_KINDS),
    image: z.string().regex(SCENE_IMAGE_NAME).optional(),
    assetId: z.string().uuid().optional(),
    slot: enumOf(SUPPORT_SLOTS),
  })
  .superRefine((support, ctx) => {
    if (support.kind === "generated" && !support.image) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A generated support needs an image.",
      });
    }
    if (support.kind === "library" && !support.assetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A library support needs an asset.",
      });
    }
  });

const sceneSpecSchema = z.object({
  style: z.enum(["collage", "motion"]),
  title: z.string().trim().min(1).max(80),
  kicker: z.string().trim().max(48).default(""),
  text: z.string().trim().max(140).default(""),
  image: z.string().regex(SCENE_IMAGE_NAME).optional(),
  imagePrompt: z.string().max(900).optional(),
  motion: z.enum(["zoom-in", "zoom-out", "pan-left", "pan-right", "still"]),
  accent: z.enum(["signal", "approve", "ink"]),
  align: z.enum(["left", "center"]),
  recipe: enumOf(SCENE_RECIPES).optional(),
  icon: enumOf(SCENE_ICONS).optional(),
  support: sceneSupportSchema.optional(),
  rationale: z.string().max(400).optional(),
});

export const transitionSchema = z.object({
  type: enumOf(TRANSITION_TYPES),
  direction: enumOf(TRANSITION_DIRECTIONS).optional(),
  duration: z.number().finite().min(0.25).max(0.6),
});

const visualClipSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["library", "scene", "motion"]).default("library"),
  assetId: z.string().uuid().nullable().optional(),
  start: z.number().finite().min(0),
  duration: z.number().finite().min(0.1),
  sourceStart: z.number().finite().min(0).default(0),
  sceneSpec: sceneSpecSchema.nullable().optional(),
  motion: motionSchema.nullable().optional(),
  transition: transitionSchema.nullable().optional(),
});

const visualsBodySchema = z
  .object({ clips: z.array(visualClipSchema).max(200) })
  .strict();

app.put("/api/projects/:id/visuals", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });

  const body = visualsBodySchema.safeParse(request.body ?? {});
  if (!body.success) {
    return reply.code(400).send({ error: "Check the visual clips." });
  }

  const clips = [...body.data.clips].sort((left, right) => left.start - right.start);
  const ids = new Set<string>();
  const assets = new Map<string, LibraryRow>();
  let previousEnd = 0;
  for (const clip of clips) {
    if (ids.has(clip.id)) {
      return reply.code(400).send({ error: "A clip id is repeated." });
    }
    ids.add(clip.id);

    if (clip.kind === "scene") {
      if (!clip.sceneSpec) {
        return reply.code(400).send({ error: "A scene clip is missing its scene." });
      }
      if (!clip.sceneSpec.image) {
        return reply.code(400).send({ error: "The generated scene image is missing." });
      }
      const image = path.join(
        config.MEDIA_DIR,
        "projects",
        id,
        "scenes",
        clip.sceneSpec.image,
      );
      const info = await stat(image).catch(() => null);
      if (!info) {
        return reply.code(400).send({ error: "The generated scene image is missing." });
      }
      if (clip.sceneSpec.support) {
        const issue = await supportError(id, clip.sceneSpec.support);
        if (issue) return reply.code(400).send({ error: issue });
      }
    } else if (clip.kind === "motion") {
      // Motion scenes are image-free; asset_id is ignored for this kind.
      if (clip.sceneSpec?.support) {
        const issue = await supportError(id, clip.sceneSpec.support);
        if (issue) return reply.code(400).send({ error: issue });
      }
    } else {
      if (!clip.assetId) {
        return reply.code(400).send({ error: "A library clip is missing its file." });
      }
      let asset = assets.get(clip.assetId);
      if (!asset) {
        const found = await getLibraryAsset(clip.assetId);
        if (found) {
          asset = found;
          assets.set(clip.assetId, found);
        }
      }
      if (!asset || (asset.kind !== "video" && asset.kind !== "image")) {
        return reply.code(400).send({ error: "That library file is not video or image." });
      }
      if (asset.kind === "image" && clip.sourceStart > 0.001) {
        return reply.code(400).send({ error: "An image clip cannot start mid-source." });
      }
      if (
        asset.kind === "video" &&
        asset.duration != null &&
        clip.sourceStart + clip.duration > asset.duration + 0.05
      ) {
        return reply.code(400).send({ error: "A clip runs past the video's end." });
      }
    }

    if (clip.start < previousEnd - 1e-3) {
      return reply.code(400).send({ error: "Visual clips overlap." });
    }
    previousEnd = Math.max(previousEnd, clip.start + clip.duration);
  }

  const visuals = (
    await setProjectVisuals(
      id,
      clips.map((clip) => ({
        id: clip.id,
        assetId: clip.kind === "library" ? clip.assetId ?? null : null,
        kind: clip.kind,
        sceneSpec:
          clip.kind === "library"
            ? null
            : clip.kind === "motion" && clip.sceneSpec
              ? { ...clip.sceneSpec, style: "motion" as const, image: undefined }
              : clip.sceneSpec ?? null,
        motion: normalizeMotion(clip.motion ?? null),
        transition: normalizeTransition(clip.transition ?? null),
        start: clip.start,
        duration: clip.duration,
        sourceStart: clip.kind === "library" ? clip.sourceStart : 0,
      })),
    )
  ).map(projectVisualApi);
  return { visuals };
});

const PROJECTS_ROOT = path.resolve(config.MEDIA_DIR, "projects");

/** Resolve a path under MEDIA_DIR/projects, or null if it would escape it. */
function projectMediaPath(...segments: string[]): string | null {
  const resolved = path.resolve(PROJECTS_ROOT, ...segments);
  if (
    resolved === PROJECTS_ROOT ||
    !resolved.startsWith(`${PROJECTS_ROOT}${path.sep}`)
  ) {
    return null;
  }
  return resolved;
}

app.get("/api/projects/:id/scenes/image/:name", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id, name } = request.params as { id: string; name: string };
  if (!z.string().uuid().safeParse(id).success) {
    return reply.code(404).send({ error: "Scene image not found." });
  }
  if (!SCENE_IMAGE_NAME.test(name)) {
    return reply.code(404).send({ error: "Scene image not found." });
  }
  const file = projectMediaPath(id, "scenes", name);
  if (!file) return reply.code(404).send({ error: "Scene image not found." });
  const info = await stat(file).catch(() => null);
  if (!info) return reply.code(404).send({ error: "Scene image not found." });
  reply
    .header("cache-control", "public, max-age=31536000, immutable")
    .type(name.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg");
  return reply.send(createReadStream(file));
});

const fillBeatSchema = z.object({
  start: z.number().finite().min(0),
  end: z.number().finite().min(0.5),
});

const fillBodySchema = z
  .object({
    beats: z.array(fillBeatSchema).min(1).max(24),
    instruction: z.string().trim().max(500).optional(),
    mode: z.enum(["images", "text", "text-images"]),
  })
  .strict();

app.post("/api/projects/:id/fill", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });

  const body = fillBodySchema.safeParse(request.body ?? {});
  if (!body.success) {
    return reply.code(400).send({ error: "Check the fill beats." });
  }
  const beats = [...body.data.beats].sort((left, right) => left.start - right.start);
  let previousEnd = 0;
  for (const beat of beats) {
    if (beat.end <= beat.start + 0.1) {
      return reply.code(400).send({ error: "A fill beat is too short." });
    }
    if (beat.end > 650) {
      return reply.code(400).send({ error: "A fill beat is beyond the video." });
    }
    if (beat.start < previousEnd - 1e-3) {
      return reply.code(400).send({ error: "Fill beats overlap." });
    }
    previousEnd = beat.end;
  }

  const takes = await listTakes(id);
  const approved = takes.find(
    (take) => take.status === "approved" && take.audio_status === "ready",
  );
  if (!approved) {
    return reply.code(409).send({ error: "Approve a take before filling the visuals." });
  }
  if (isFillRunning(id)) {
    return reply.code(409).send({ error: "A visual fill is already running." });
  }

  const job = startFill(id, beats, body.data.instruction ?? null, body.data.mode);
  return reply.code(202).send({ ok: true, job });
});

app.get("/api/projects/:id/fill/status", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  return { job: getFillStatus(id) };
});

const exportBodySchema = z
  .object({ aspect: z.enum(["16:9", "9:16"]) })
  .strict();

app.post("/api/projects/:id/export", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });

  const body = exportBodySchema.safeParse(request.body ?? {});
  if (!body.success) {
    return reply.code(400).send({ error: "Choose 16:9 or 9:16." });
  }
  if (isExportRunning(id)) {
    return reply.code(409).send({ error: "An export is already running." });
  }
  const takes = await listTakes(id);
  const approved = takes.find(
    (take) => take.status === "approved" && take.audio_status === "ready",
  );
  if (!approved) {
    return reply.code(409).send({ error: "Approve a take before exporting." });
  }

  const job = startExport(id, body.data.aspect);
  return reply.code(202).send({ ok: true, job });
});

app.get("/api/projects/:id/export/status", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  return { job: getExportStatus(id) };
});

app.post("/api/projects/:id/youtube-metadata", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });
  const takes = await listTakes(id);
  const approved = takes.find(
    (take) => take.status === "approved" && take.audio_status === "ready",
  );
  if (!approved) {
    return reply
      .code(409)
      .send({ error: "Approve a take before generating metadata." });
  }
  const visuals = await listProjectVisuals(id);
  try {
    const metadata = await generateYoutubeMetadata(project, approved, visuals);
    return { metadata };
  } catch (error) {
    return reply.code(502).send({
      error:
        error instanceof Error ? error.message : "The model request failed.",
    });
  }
});

app.get("/api/projects/:id/exports/:file", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id, file } = request.params as { id: string; file: string };
  if (!z.string().uuid().safeParse(id).success) {
    return reply.code(404).send({ error: "Export not found." });
  }
  if (!/^[a-f0-9-]{36}\.mp4$/i.test(file)) {
    return reply.code(404).send({ error: "Export not found." });
  }
  const full = projectMediaPath(id, "exports", file);
  if (!full) return reply.code(404).send({ error: "Export not found." });
  const info = await stat(full).catch(() => null);
  if (!info) return reply.code(404).send({ error: "Export not found." });
  reply
    .header("content-disposition", `attachment; filename="${file}"`)
    .type("video/mp4");
  return reply.send(createReadStream(full));
});

app.delete("/api/projects/:id/takes/:takeId", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id, takeId } = request.params as { id: string; takeId: string };
  if (!takeIdSchema.safeParse(takeId).success) {
    return reply.code(404).send({ error: "Take not found." });
  }
  const take = await getTakeForProject(takeId, id);
  if (!take) return reply.code(404).send({ error: "Take not found." });
  if (take.status === "approved") {
    return reply.code(409).send({ error: "Approve another take before deleting this one." });
  }
  if (take.audio_status === "generating") {
    return reply.code(409).send({ error: "Cancel the generation before deleting this take." });
  }
  await deleteTake(take.id);
  await rm(takeDirPath(id, take.id), { recursive: true, force: true });
  return reply.code(204).send();
});

app.post("/api/projects/:id/cancel", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  try {
    const result = await cancelGeneration(id);
    return {
      project: projectApi(result.project, await listTakes(id)),
      cancelled: takeApi(result.cancelled),
    };
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 400;
    return reply.code(status).send({
      error: error instanceof Error ? error.message : "Could not cancel the generation.",
    });
  }
});

app.get("/api/projects/:id/chat", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  return (await getChatMessages(id)).map(chatApi);
});

app.post("/api/projects/:id/chat", async (request, reply) => {
  if (!(await voiceGate(reply))) return;
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (!project) return reply.code(404).send({ error: "Video not found." });

  const body = z
    .object({
      content: z.string().trim().min(1, "Write a message.").max(20_000),
      visualId: z.string().uuid().optional(),
      selection: z
        .object({ start: z.number().finite().min(0), end: z.number().finite().min(0) })
        .optional(),
    })
    .safeParse(request.body);
  if (!body.success) {
    return reply.code(400).send({
      error: body.error.issues[0]?.message ?? "Check the message.",
    });
  }

  const messages: ChatRow[] = [await addChatMessage(id, "user", body.data.content)];
  const addSystem = async (content: string, toolCalls?: unknown) => {
    messages.push(await addChatMessage(id, "assistant", content, toolCalls));
  };

  const command = commandFrom(body.data.content);
  if (!command) {
    try {
      const target = await framingTarget(id, body.data.visualId, body.data.selection);
      if (target) {
        const result = await planVisualEdit(
          body.data.content,
          framingClip(target),
          {
            catalog: await buildLibraryCatalog(),
            scenesDir: path.join(config.MEDIA_DIR, "projects", id, "scenes"),
          },
        );
        const patch = await sanitizeVisualPatch(result.patch, target, id);
        if (patch) {
          await addSystem(result.note, {
            type: "visual-edit",
            visualId: target.id,
            patch,
            note: result.note,
          });
        } else if (result.note) {
          await addSystem(result.note);
        }
      }
    } catch {
      await addSystem("I couldn't edit that clip. Try again.");
    }
    return reply.code(201).send({
      messages: messages.map(chatApi),
      project: projectApi((await getProject(id)) ?? project, await syncProjectTakes(id)),
    });
  }

  let takes = await syncProjectTakes(id);
  const generating = takes.some((take) => take.audio_status === "generating");
  const safeWhileGenerating = new Set([
    "cancel",
    "takes",
    "help",
    "preview",
    "mix-audio",
  ]);
  if (generating && !safeWhileGenerating.has(command.name)) {
    await addSystem(
      "Generation in progress — use /cancel to stop before running another command.",
    );
    return reply.code(201).send({
      messages: messages.map(chatApi),
      project: projectApi((await getProject(id)) ?? project, takes),
    });
  }

  try {
    switch (command.name) {
      case "help": {
        await addSystem(HELP_TEXT);
        break;
      }
      case "mix-audio": {
        const approved = takes.find(
          (take) => take.status === "approved" && take.audio_status === "ready",
        );
        if (!approved) {
          await addSystem("Approve a take before mixing music.");
          break;
        }
        const music = (await listProjectMusic(id)).map(projectMusicApi);
        await addSystem("Choose background and ambient music for this video.", {
          type: "mix-open",
          music,
        });
        break;
      }
      case "takes": {
        takes = await syncProjectTakes(id);
        await addSystem(takesText(takes));
        break;
      }
      case "update-script": {
        if (!command.args) {
          await addSystem("Paste the full script after /update-script.");
          break;
        }
        await updateProjectScript(id, command.args);
        const prepared = preparedScript(command.args);
        const take = await startTake(project, {
          script: prepared.script,
          notes: prepared.notes,
        });
        await addSystem(`Draft take ${take.number} is generating.`, takeCard(take));
        break;
      }
      case "regen-voice": {
        if (!command.args) {
          await addSystem(
            "Add feedback after /regen-voice. Use the Generate button for a plain new take.",
          );
          break;
        }
        const refined = await refineScript(project, command.args);
        if (refined.action === "refuse") {
          await addSystem(refined.message);
          break;
        }
        await updateProjectScript(id, refined.script);
        const take = await startTake(project, {
          script: refined.script,
          feedback: command.args,
          notes: refined.notes,
        });
        await addSystem(
          `Draft take ${take.number} is generating from your feedback.`,
          takeCard(take),
        );
        break;
      }
      case "regen-video": {
        await addSystem(
          "Use the Auto-fill button under the timeline to generate filler scenes, or select a visual clip and ask for a zoom or pan.",
        );
        break;
      }
      case "preview": {
        const number = Number(command.args);
        if (!Number.isInteger(number) || number < 1) {
          await addSystem("Use /preview <take number>, for example /preview 2.");
          break;
        }
        takes = await syncProjectTakes(id);
        const take = takes.find((item) => item.number === number);
        if (!take?.audio_path) {
          await addSystem(`Take ${number} has no audio yet.`);
          break;
        }
        await addSystem(`Previewing take ${number}.`, {
          type: "preview",
          takeId: take.id,
          number,
          audioUrl: `/api/projects/${id}/takes/${take.id}/audio`,
        });
        break;
      }
      case "approve": {
        const number = Number(command.args);
        if (!Number.isInteger(number) || number < 1) {
          await addSystem("Use /approve <take number>, for example /approve 2.");
          break;
        }
        takes = await syncProjectTakes(id);
        const take = takes.find((item) => item.number === number);
        if (!take) {
          await addSystem(`Take ${number} doesn't exist.`);
          break;
        }
        if (take.audio_status !== "ready") {
          await addSystem(`Take ${number} isn't ready yet.`);
          break;
        }
        const approved = await approveTake(id, take.id);
        if (!approved) {
          await addSystem(`Take ${number} could not be approved.`);
          break;
        }
        await addSystem(`Take ${number} is now active.`, {
          type: "approved",
          takeId: take.id,
          number,
        });
        break;
      }
      case "rename": {
        const match = /^(\d+)\s+([\s\S]+)$/.exec(command.args);
        if (!match) {
          await addSystem("Use /rename <take number> <name>.");
          break;
        }
        const number = Number(match[1]);
        const name = match[2].trim().slice(0, 80);
        const take = await takeByNumber(id, number);
        if (!take) {
          await addSystem(`Take ${number} doesn't exist.`);
          break;
        }
        const updated = await updateTakeMeta(take.id, { name });
        await addSystem(`Take ${number} renamed to “${updated?.name ?? name}”.`);
        break;
      }
      case "delete": {
        const number = Number(command.args);
        if (!Number.isInteger(number) || number < 1) {
          await addSystem("Use /delete <take number>.");
          break;
        }
        takes = await syncProjectTakes(id);
        const take = takes.find((item) => item.number === number);
        if (!take) {
          await addSystem(`Take ${number} doesn't exist.`);
          break;
        }
        if (take.status === "approved") {
          await addSystem("Approve another take before deleting this one.");
          break;
        }
        if (take.audio_status === "generating") {
          await addSystem("Cancel the generation before deleting this take.");
          break;
        }
        await deleteTake(take.id);
        await rm(takeDirPath(id, take.id), { recursive: true, force: true });
        await addSystem(`Take ${number} deleted.`);
        break;
      }
      case "cancel": {
        const result = await cancelGeneration(id);
        await addSystem(`Cancelled take ${result.cancelled.number}.`);
        break;
      }
      default:
        await addSystem(`Unknown command /${command.name}. Try /help.`);
    }
  } catch (error) {
    await addSystem(error instanceof Error ? error.message : "The command failed.");
  }

  const finalProject = (await getProject(id)) ?? project;
  const finalTakes = await syncProjectTakes(id);
  return reply.code(201).send({
    messages: messages.map(chatApi),
    project: projectApi(finalProject, finalTakes),
  });
});

const libraryId = z.string().uuid();

app.get("/api/library", async (request, reply) => {
  const query = z
    .object({
      q: z.string().max(120).optional(),
      tag: z.string().max(32).optional(),
      role: z.enum(["none", "background", "ambient"]).optional(),
    })
    .safeParse(request.query);
  if (!query.success) {
    return reply.code(400).send({ error: "Check the library filters." });
  }
  const assets = await listLibraryAssets(query.data);
  return {
    assets: assets.map(libraryApi),
    tags: await listLibraryTags(),
    total: assets.length,
  };
});

app.post("/api/library", async (request, reply) => {
  const id = randomUUID();
  const dirRel = path.posix.join("library", id);
  const dirAbs = path.join(config.MEDIA_DIR, dirRel);
  await mkdir(dirAbs, { recursive: true });

  let title = "";
  let description = "";
  let tagsRaw: unknown = "";
  let roleRaw = "";
  let saved: { path: string; name: string; mimetype: string; fallbackTitle: string } | null = null;

  try {
    for await (const part of request.parts()) {
      if (part.type === "field") {
        if (part.fieldname === "title") title = String(part.value);
        if (part.fieldname === "description") description = String(part.value);
        if (part.fieldname === "tags") tagsRaw = String(part.value);
        if (part.fieldname === "role") roleRaw = String(part.value);
        continue;
      }
      if (!part.filename || saved) {
        part.file.resume();
        continue;
      }
      const clean = safeSourceName(part.filename);
      const ext = path.extname(clean).toLowerCase().slice(0, 12);
      const name = `source${ext}`;
      const target = path.join(dirAbs, name);
      await pipeline(part.file, createWriteStream(target));
      if (part.file.truncated) throw new Error("Files must be under 1 GB.");
      saved = {
        path: target,
        name,
        mimetype: part.mimetype,
        fallbackTitle: path.parse(clean).name.slice(0, 160) || "Untitled",
      };
    }
  } catch (error) {
    await rm(dirAbs, { recursive: true, force: true });
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "The upload could not be read.",
    });
  }

  if (!saved) {
    await rm(dirAbs, { recursive: true, force: true });
    return reply.code(400).send({ error: "Add a video, image or audio file." });
  }

  try {
    const info = await stat(saved.path);
    if (info.size === 0) throw new Error("The file is empty.");
    if (info.size > 1_000_000_000) throw new Error("Files must be under 1 GB.");

    const probe = await probeMedia(saved.path, saved.mimetype);
    const sha256 = await hashFile(saved.path);
    const existing = await findLibraryBySha(sha256);
    if (existing) {
      await rm(dirAbs, { recursive: true, force: true });
      return reply.code(200).send({ asset: libraryApi(existing), duplicate: true });
    }

    const thumbName = await makeThumb(saved.path, probe.kind, dirAbs).catch(() => null);
    const row = await createLibraryAsset({
      id,
      title: (title.trim() || saved.fallbackTitle).slice(0, 160),
      description: description.trim().slice(0, 2000),
      kind: probe.kind,
      role: probe.kind === "audio" ? normalizeLibraryRole(roleRaw) : "none",
      mime: probe.mime,
      dir: dirRel,
      originalName: saved.name,
      thumbName,
      duration: probe.duration,
      width: probe.width,
      height: probe.height,
      bytes: info.size,
      sha256,
      tags: normalizeTags(tagsRaw),
    });
    return reply.code(201).send({ asset: libraryApi(row) });
  } catch (error) {
    await rm(dirAbs, { recursive: true, force: true });
    const message = error instanceof Error ? error.message : "The upload failed.";
    const status = message.includes("Unsupported")
      ? 415
      : message.includes("1 GB") || message.includes("empty")
        ? 413
        : 400;
    return reply.code(status).send({ error: message });
  }
});

app.patch("/api/library/:id", async (request, reply) => {
  const { id } = request.params as { id: string };
  if (!libraryId.safeParse(id).success) {
    return reply.code(404).send({ error: "Not found." });
  }
  const body = z
    .object({
      title: z.string().trim().min(1).max(160).optional(),
      description: z.string().max(2000).optional(),
      tags: z.union([z.array(z.string()), z.string()]).optional(),
      role: z.enum(["none", "background", "ambient"]).optional(),
    })
    .safeParse(request.body);
  if (!body.success) {
    return reply.code(400).send({
      error: body.error.issues[0]?.message ?? "Check the asset.",
    });
  }
  const current = await getLibraryAsset(id);
  if (!current) return reply.code(404).send({ error: "Not found." });
  const row = await updateLibraryAsset(id, {
    title: body.data.title,
    description:
      body.data.description === undefined ? undefined : body.data.description.trim(),
    tags: body.data.tags === undefined ? undefined : normalizeTags(body.data.tags),
    role: current.kind === "audio" ? body.data.role : undefined,
  });
  if (!row) return reply.code(404).send({ error: "Not found." });
  return libraryApi(row);
});

app.delete("/api/library/:id", async (request, reply) => {
  const { id } = request.params as { id: string };
  if (!libraryId.safeParse(id).success) {
    return reply.code(404).send({ error: "Not found." });
  }
  const row = await deleteLibraryAsset(id);
  if (!row) return reply.code(404).send({ error: "Not found." });
  await rm(path.join(config.MEDIA_DIR, row.dir), { recursive: true, force: true });
  return reply.code(204).send();
});

app.get("/api/library/:id/thumb", async (request, reply) => {
  const { id } = request.params as { id: string };
  if (!libraryId.safeParse(id).success) {
    return reply.code(404).send({ error: "Not found." });
  }
  const row = await getLibraryAsset(id);
  if (!row?.thumb_name) return reply.code(404).send({ error: "Not found." });
  return sendMedia(request, reply, row, "thumb");
});

app.get("/api/library/:id/file", async (request, reply) => {
  const { id } = request.params as { id: string };
  if (!libraryId.safeParse(id).success) {
    return reply.code(404).send({ error: "Not found." });
  }
  const row = await getLibraryAsset(id);
  if (!row) return reply.code(404).send({ error: "Not found." });
  return sendMedia(request, reply, row, "file");
});

await migrate();
await app.listen({ host: config.HOST, port: config.PORT });
app.log.info(`Redline API listening on ${config.HOST}:${config.PORT}`);
