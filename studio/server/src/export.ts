import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, link, mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderCompositionHtml } from "../../shared/composition.ts";
import type {
  CompositionClip,
  SceneIcon,
  SceneMotion,
  SceneRecipe,
  SceneSpec,
  SceneSupport,
} from "../../shared/types.ts";
import { config } from "./config.ts";
import {
  getLibraryAsset,
  getProject,
  listProjectMusic,
  listProjectVisuals,
  listTakes,
  type ProjectMusicRow,
  type ProjectVisualRow,
  type TakeRow,
} from "./db.ts";
import {
  normalizeMotion,
  normalizeTransition,
  SCENE_ICONS,
  SCENE_RECIPES,
  SCENE_IMAGE_NAME,
} from "./scenes.ts";

export type ExportAspect = "16:9" | "9:16";

export interface ExportJobState {
  state: "running" | "ready" | "failed";
  progress: number;
  message: string;
  error: string | null;
  aspect: ExportAspect;
  fileName: string | null;
  url: string | null;
  duration: number | null;
}

const JOBS = new Map<string, ExportJobState>();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const HF_BIN = path.resolve(HERE, "..", "node_modules", ".bin", "hyperframes");
const FONT_FILES = ["hanken-grotesk.woff2", "geist-mono.woff2"];
const RENDER_TIMEOUT_MS = 30 * 60 * 1000;
const BASE_ARGS = ["-y", "-nostdin", "-hide_banner", "-loglevel", "error"];
const SCENE_MOTIONS: SceneMotion[] = [
  "zoom-in",
  "zoom-out",
  "pan-left",
  "pan-right",
  "still",
];

interface TimelineClip {
  start: number;
  sourceStart: number;
  sourceEnd: number;
}

export function getExportStatus(projectId: string): ExportJobState | null {
  return JOBS.get(projectId) ?? null;
}

export function isExportRunning(projectId: string): boolean {
  return JOBS.get(projectId)?.state === "running";
}

export function startExport(
  projectId: string,
  aspect: ExportAspect,
): ExportJobState {
  const job: ExportJobState = {
    state: "running",
    progress: 1,
    message: "Preparing the export",
    error: null,
    aspect,
    fileName: `${randomUUID()}.mp4`,
    url: null,
    duration: null,
  };
  JOBS.set(projectId, job);
  void runExport(projectId, aspect, job);
  return job;
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const process = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    process.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 40_000) stderr = stderr.slice(-40_000);
    });
    process.on("error", reject);
    process.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-1800)}`));
    });
  });
}

function hasAudio(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "a",
        "-show_entries",
        "stream=index",
        "-of",
        "csv=p=0",
        file,
      ],
      (error, stdout) => resolve(!error && stdout.trim().length > 0),
    );
  });
}

function takeClips(take: TakeRow): TimelineClip[] {
  const raw = take.timeline as { clips?: unknown } | null;
  if (raw && Array.isArray(raw.clips)) {
    return (raw.clips as unknown[])
      .filter(
        (row): row is Record<string, unknown> =>
          Boolean(row) && typeof row === "object",
      )
      .map((row) => ({
        start: Number(row.start ?? 0),
        sourceStart: Number(row.sourceStart ?? 0),
        sourceEnd: Number(row.sourceEnd ?? 0),
      }))
      .filter(
        (clip) =>
          Number.isFinite(clip.start) &&
          Number.isFinite(clip.sourceStart) &&
          Number.isFinite(clip.sourceEnd) &&
          clip.sourceEnd > clip.sourceStart,
      );
  }
  if (take.duration) {
    return [{ start: 0, sourceStart: 0, sourceEnd: take.duration }];
  }
  return [];
}

interface BrollAudio {
  file: string;
  start: number;
  sourceStart: number;
  duration: number;
}

async function collectBrollAudio(
  visuals: ProjectVisualRow[],
): Promise<BrollAudio[]> {
  const result: BrollAudio[] = [];
  for (const visual of visuals) {
    if (visual.kind !== "library" || !visual.asset_id) continue;
    const asset = await getLibraryAsset(visual.asset_id);
    if (!asset || asset.kind !== "video") continue;
    const file = path.join(config.MEDIA_DIR, asset.dir, asset.original_name);
    if (!(await hasAudio(file))) continue;
    result.push({
      file,
      start: visual.start,
      sourceStart: Math.max(0, visual.source_start),
      duration: Math.max(0.1, visual.duration),
    });
  }
  return result;
}

async function buildAudio(
  takeFile: string,
  clips: TimelineClip[],
  duration: number,
  music: ProjectMusicRow[],
  brolls: BrollAudio[],
  out: string,
): Promise<void> {
  const args = [...BASE_ARGS, "-i", takeFile];
  let nextInput = 1;
  const musicIndexes: number[] = [];
  for (const row of music) {
    args.push("-stream_loop", "-1", "-i", path.join(config.MEDIA_DIR, row.path));
    musicIndexes.push(nextInput);
    nextInput += 1;
  }
  const brollIndexes: number[] = [];
  for (const broll of brolls) {
    args.push(
      "-ss",
      broll.sourceStart.toFixed(3),
      "-t",
      broll.duration.toFixed(3),
      "-i",
      broll.file,
    );
    brollIndexes.push(nextInput);
    nextInput += 1;
  }

  const filters: string[] = [];
  const voiceLabels: string[] = [];
  clips.forEach((clip, index) => {
    filters.push(
      `[0:a]atrim=start=${clip.sourceStart}:end=${clip.sourceEnd},asetpts=PTS-STARTPTS,adelay=${Math.round(clip.start * 1000)}:all=1[v${index}]`,
    );
    voiceLabels.push(`[v${index}]`);
  });
  if (voiceLabels.length === 1) {
    filters.push(
      `${voiceLabels[0]}apad=whole_dur=${duration.toFixed(3)},aformat=channel_layouts=stereo[voice]`,
    );
  } else {
    filters.push(
      `${voiceLabels.join("")}amix=inputs=${voiceLabels.length}:normalize=0:duration=longest,apad=whole_dur=${duration.toFixed(3)},aformat=channel_layouts=stereo[voice]`,
    );
  }

  if (music.length) {
    const splitCount = 1 + music.length;
    filters.push(
      `[voice]asplit=${splitCount}[voiceMix]${music
        .map((_, index) => `[voiceSC${index}]`)
        .join("")}`,
    );
  } else {
    filters.push("[voice]anull[voiceMix]");
  }

  const mixLabels: string[] = ["[voiceMix]"];
  music.forEach((row, index) => {
    const input = musicIndexes[index];
    const gain = Math.pow(10, row.level_db / 20);
    filters.push(
      `[${input}:a]atrim=duration=${duration.toFixed(3)},volume=${gain.toFixed(4)},aformat=channel_layouts=stereo[music${index}]`,
    );
    filters.push(
      `[music${index}][voiceSC${index}]sidechaincompress=threshold=0.03:ratio=4:attack=20:release=300[musicDuck${index}]`,
    );
    mixLabels.push(`[musicDuck${index}]`);
  });

  brolls.forEach((broll, index) => {
    const input = brollIndexes[index];
    filters.push(
      `[${input}:a]atrim=duration=${broll.duration.toFixed(3)},asetpts=PTS-STARTPTS,adelay=${Math.round(broll.start * 1000)}:all=1,volume=1,aformat=channel_layouts=stereo[broll${index}]`,
    );
    mixLabels.push(`[broll${index}]`);
  });

  filters.push(
    `${mixLabels.join("")}amix=inputs=${mixLabels.length}:normalize=0:duration=longest,alimiter=limit=0.95,aformat=sample_rates=48000:channel_layouts=stereo[aout]`,
  );

  args.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[aout]",
    "-t",
    duration.toFixed(3),
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-ac",
    "2",
    out,
  );
  await runFfmpeg(args);
}

function sceneMotionOf(raw: unknown): SceneMotion {
  return typeof raw === "string" && (SCENE_MOTIONS as string[]).includes(raw)
    ? (raw as SceneMotion)
    : "zoom-in";
}

function sceneRecipeOf(raw: unknown): SceneRecipe | undefined {
  return typeof raw === "string" &&
    (SCENE_RECIPES as readonly string[]).includes(raw)
    ? (raw as SceneRecipe)
    : undefined;
}

function sceneIconOf(raw: unknown): SceneIcon | undefined {
  return typeof raw === "string" &&
    (SCENE_ICONS as readonly string[]).includes(raw)
    ? (raw as SceneIcon)
    : undefined;
}

function sceneSupportOf(raw: unknown): SceneSupport | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const kind =
    value.kind === "generated" || value.kind === "library" ? value.kind : null;
  const slot =
    value.slot === "inset" || value.slot === "backdrop" ? value.slot : null;
  if (!kind || !slot) return undefined;
  return {
    kind,
    slot,
    ...(typeof value.image === "string" ? { image: value.image } : {}),
    ...(typeof value.assetId === "string" ? { assetId: value.assetId } : {}),
  };
}

function sceneSpecOf(row: ProjectVisualRow): SceneSpec {
  const raw = (row.scene_spec ?? {}) as Record<string, unknown>;
  return {
    style: raw.style === "motion" ? "motion" : "collage",
    title: typeof raw.title === "string" ? raw.title : "",
    kicker: typeof raw.kicker === "string" ? raw.kicker : "",
    text: typeof raw.text === "string" ? raw.text : "",
    imagePrompt:
      typeof raw.imagePrompt === "string" ? raw.imagePrompt : undefined,
    motion: sceneMotionOf(raw.motion),
    accent:
      raw.accent === "approve" || raw.accent === "ink" ? raw.accent : "signal",
    align: raw.align === "center" ? "center" : "left",
    image: typeof raw.image === "string" ? raw.image : undefined,
    recipe: sceneRecipeOf(raw.recipe),
    icon: sceneIconOf(raw.icon),
    support: sceneSupportOf(raw.support),
  };
}

/** Resolve a motion clip's support image to an absolute disk path. */
async function supportFileOf(
  row: ProjectVisualRow,
  support: SceneSupport | undefined,
): Promise<string | null> {
  if (!support) return null;
  if (support.kind === "generated") {
    if (!support.image || !SCENE_IMAGE_NAME.test(support.image)) {
      throw new Error("A motion support image name is invalid.");
    }
    const file = path.join(
      config.MEDIA_DIR,
      "projects",
      row.project_id,
      "scenes",
      support.image,
    );
    const info = await stat(file).catch(() => null);
    if (!info) throw new Error(`Support image missing: ${support.image}`);
    return file;
  }
  if (!support.assetId) throw new Error("A motion support asset is missing.");
  const asset = await getLibraryAsset(support.assetId);
  if (!asset || asset.kind !== "image") {
    throw new Error("A motion support asset is not an image.");
  }
  const file = path.join(config.MEDIA_DIR, asset.dir, asset.original_name);
  const info = await stat(file).catch(() => null);
  if (!info) throw new Error("The library support image is missing.");
  return file;
}

/** Map the stored visual rows to the shared composition clip union. */
async function buildCompositionClips(
  visuals: ProjectVisualRow[],
): Promise<CompositionClip[]> {
  const clips: CompositionClip[] = [];
  for (const row of visuals) {
    const duration = Math.max(0.1, row.duration);
    const motion = normalizeMotion(row.motion);
    const transition = normalizeTransition(row.transition);
    if (row.kind === "scene") {
      const spec = sceneSpecOf(row);
      if (!spec.image) throw new Error("A generated scene has no image.");
      if (!SCENE_IMAGE_NAME.test(spec.image)) {
        throw new Error("A generated scene image name is invalid.");
      }
      const imageFile = path.join(
        config.MEDIA_DIR,
        "projects",
        row.project_id,
        "scenes",
        spec.image,
      );
      const info = await stat(imageFile).catch(() => null);
      if (!info) throw new Error(`Scene image missing: ${spec.image}`);
      clips.push({
        id: row.id,
        kind: "scene",
        start: row.start,
        duration,
        spec,
        imageUrl: imageFile,
        motion,
        transition,
      });
    } else if (row.kind === "motion") {
      const spec = { ...sceneSpecOf(row), style: "motion" as const, image: undefined };
      const supportUrl = await supportFileOf(row, spec.support);
      clips.push({
        id: row.id,
        kind: "motion",
        start: row.start,
        duration,
        spec,
        motion,
        supportUrl,
        transition,
      });
    } else {
      if (!row.asset_id) throw new Error("A library visual has no asset.");
      const asset = await getLibraryAsset(row.asset_id);
      if (!asset) throw new Error("A library visual asset was deleted.");
      if (asset.kind !== "video" && asset.kind !== "image") {
        throw new Error("A library visual is not video or image.");
      }
      const file = path.join(config.MEDIA_DIR, asset.dir, asset.original_name);
      clips.push({
        id: row.id,
        kind: "library",
        start: row.start,
        duration,
        assetKind: asset.kind,
        fileUrl: file,
        sourceStart: Math.max(0, row.source_start),
        assetDuration: asset.duration,
        motion,
        transition,
      });
    }
  }
  return clips;
}

async function pickExistingFile(
  candidates: Array<string | undefined>,
): Promise<string> {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return candidate;
  }
  throw new Error("The HyperFrames runtime files are missing.");
}

async function pickExistingDir(
  candidates: Array<string | undefined>,
): Promise<string> {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const info = await stat(candidate).catch(() => null);
    if (info?.isDirectory()) return candidate;
  }
  throw new Error("The font files are missing.");
}

async function stageRuntimeAssets(
  hfDir: string,
): Promise<{ fontsUrl: string; gsapUrl: string }> {
  const fontsFrom = await pickExistingDir([
    process.env.HYPERFRAMES_FONTS_DIR,
    path.resolve(HERE, "../../fonts"),
    path.resolve(HERE, "../../web/public/fonts"),
    path.resolve(process.cwd(), "../web/public/fonts"),
  ]);
  const gsapFrom = await pickExistingFile([
    process.env.HYPERFRAMES_GSAP_FILE,
    path.resolve(HERE, "../../vendor/gsap.min.js"),
    path.resolve(HERE, "../../web/public/vendor/gsap.min.js"),
    path.resolve(process.cwd(), "../web/public/vendor/gsap.min.js"),
  ]);

  const fontsDir = path.join(hfDir, "fonts");
  const vendorDir = path.join(hfDir, "vendor");
  await mkdir(fontsDir, { recursive: true });
  await mkdir(vendorDir, { recursive: true });
  for (const file of FONT_FILES) {
    await copyFile(path.join(fontsFrom, file), path.join(fontsDir, file));
  }
  await copyFile(gsapFrom, path.join(vendorDir, "gsap.min.js"));

  return { fontsUrl: "fonts", gsapUrl: "vendor/gsap.min.js" };
}

/**
 * Stage media inside the render project and reference it relatively.
 * HyperFrames refuses file:// media from its composition origin, so the
 * export project must be self-contained; hardlinks avoid copying large files.
 */
async function stageCompositionAssets(
  hfDir: string,
  clips: CompositionClip[],
): Promise<(url: string) => string> {
  const assetsDir = path.join(hfDir, "assets");
  await mkdir(assetsDir, { recursive: true });
  const staged = new Map<string, string>();
  const register = async (source: string): Promise<string> => {
    const existing = staged.get(source);
    if (existing) return existing;
    const extension = path.extname(source).toLowerCase();
    const name = `asset-${staged.size}${extension}`;
    const destination = path.join(assetsDir, name);
    try {
      await link(source, destination);
    } catch {
      await copyFile(source, destination);
    }
    const relative = `assets/${name}`;
    staged.set(source, relative);
    return relative;
  };
  for (const clip of clips) {
    if (clip.kind === "scene") await register(clip.imageUrl);
    else if (clip.kind === "library") await register(clip.fileUrl);
    else if (clip.supportUrl) await register(clip.supportUrl);
  }
  return (url) => staged.get(url) ?? url;
}

function parseRenderProgress(text: string): number | null {
  let fraction: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    const frames = line.match(/(\d+)\s*\/\s*(\d+)/);
    if (frames) {
      const total = Number(frames[2]);
      if (total > 0) fraction = Math.min(1, Number(frames[1]) / total);
      continue;
    }
    const percent = line.match(/(\d{1,3})\s*%/);
    if (percent) {
      const value = Number(percent[1]);
      if (Number.isFinite(value)) {
        fraction = Math.min(1, Math.max(0, value / 100));
      }
    }
  }
  return fraction;
}

function runHyperframes(hfDir: string, job: ExportJobState): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      "render",
      "-c",
      "index.html",
      "-o",
      "video.mp4",
      "--strict",
      "--quiet",
    ];
    if (process.env.HYPERFRAMES_GPU === "1") args.push("--gpu");
    const child = spawn(HF_BIN, args, {
      cwd: hfDir,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("The HyperFrames render timed out after 30 minutes."));
    }, RENDER_TIMEOUT_MS);

    const ingest = (chunk: Buffer) => {
      const text = chunk.toString();
      job.message = "Rendering frames";
      const fraction = parseRenderProgress(text);
      if (fraction !== null) {
        job.progress = Math.min(75, Math.max(5, 5 + Math.round(70 * fraction)));
      }
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-40_000);
      ingest(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-40_000);
      ingest(chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve();
        return;
      }
      const tail = (stderr || stdout).split("\n").slice(-25).join("\n");
      reject(new Error(`hyperframes exited ${code}: ${tail}`));
    });
  });
}

async function runExport(
  projectId: string,
  aspect: ExportAspect,
  job: ExportJobState,
): Promise<void> {
  let workDir = "";
  try {
    const project = await getProject(projectId);
    if (!project) throw new Error("Video not found.");
    const takes = await listTakes(projectId);
    const take = takes.find(
      (item) => item.status === "approved" && item.audio_status === "ready",
    );
    if (!take?.audio_path) throw new Error("Approve a take before exporting.");
    const clips = takeClips(take);
    if (!clips.length) throw new Error("The take has no audio timeline.");
    const visuals = (await listProjectVisuals(projectId)).sort(
      (left, right) => left.start - right.start,
    );
    const music = await listProjectMusic(projectId);
    const takeEnd = clips.reduce(
      (end, clip) =>
        Math.max(end, clip.start + (clip.sourceEnd - clip.sourceStart)),
      0,
    );
    const visualEnd = visuals.reduce(
      (end, visual) => Math.max(end, visual.start + visual.duration),
      0,
    );
    const duration = Math.max(takeEnd, visualEnd, 0.5);
    const width = aspect === "16:9" ? 1920 : 1080;
    const height = aspect === "16:9" ? 1080 : 1920;
    job.duration = Math.round(duration * 1000) / 1000;

    const exportsDir = path.join(
      config.MEDIA_DIR,
      "projects",
      projectId,
      "exports",
    );
    await mkdir(exportsDir, { recursive: true });
    workDir = path.join(exportsDir, `work-${randomUUID()}`);
    const hfDir = path.join(workDir, "hf");
    await mkdir(hfDir, { recursive: true });

    job.message = "Building the composition";
    job.progress = 3;
    const compositionClips = await buildCompositionClips(visuals);
    const resolveAsset = await stageCompositionAssets(hfDir, compositionClips);
    const runtime = await stageRuntimeAssets(hfDir);
    const html = renderCompositionHtml({
      clips: compositionClips,
      duration,
      width,
      height,
      resolveAsset,
      fontsUrl: runtime.fontsUrl,
      gsapUrl: runtime.gsapUrl,
      videoAudio: false,
    });
    await writeFile(path.join(hfDir, "index.html"), html, "utf8");
    await writeFile(
      path.join(hfDir, "meta.json"),
      `${JSON.stringify({ id: projectId, name: project.name }, null, 2)}\n`,
      "utf8",
    );

    job.message = "Rendering frames";
    job.progress = 5;
    await runHyperframes(hfDir, job);
    const videoPath = path.join(hfDir, "video.mp4");
    const videoInfo = await stat(videoPath).catch(() => null);
    if (!videoInfo?.isFile()) {
      throw new Error("HyperFrames reported success but video.mp4 is missing.");
    }
    job.progress = 75;

    job.message = "Mixing the voice, music and b-roll";
    job.progress = 78;
    const takeFile = path.join(config.MEDIA_DIR, take.audio_path);
    const brolls = await collectBrollAudio(visuals);
    const audioPath = path.join(workDir, "mix.m4a");
    await buildAudio(takeFile, clips, duration, music, brolls, audioPath);
    job.progress = 90;

    job.message = "Finishing the MP4";
    job.progress = 92;
    const finalPath = path.join(exportsDir, job.fileName ?? `${randomUUID()}.mp4`);
    await runFfmpeg([
      ...BASE_ARGS,
      "-i",
      videoPath,
      "-i",
      audioPath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      duration.toFixed(3),
      "-movflags",
      "+faststart",
      finalPath,
    ]);

    job.state = "ready";
    job.progress = 100;
    job.message = "Export ready";
    job.url = `/api/projects/${projectId}/exports/${job.fileName}`;
    await rm(workDir, { recursive: true, force: true });
    workDir = "";
  } catch (error) {
    job.state = "failed";
    job.message = "Export failed";
    job.error = error instanceof Error ? error.message : "The export failed.";
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
