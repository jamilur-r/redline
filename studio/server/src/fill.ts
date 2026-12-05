import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import { generateImage } from "./comfy.ts";
import { decryptSecret } from "./crypto.ts";
import {
  getProject,
  getSettings,
  listLibraryAssets,
  listTakes,
  type TakeRow,
} from "./db.ts";
import { completeChat } from "./providers.ts";
import {
  fallbackFillPlan,
  imagePromptFor,
  normalizeFillPlan,
  type FillBeat,
  type FillPlan,
  type FillTreatment,
  type SceneSpec,
} from "./scenes.ts";

export type { FillTreatment };

export interface FillAsset {
  id: string;
  kind: "video" | "image";
  title: string;
  duration: number;
  fileUrl: string;
  thumbUrl: string;
}

export interface FillScene {
  start: number;
  duration: number;
  treatment: FillTreatment;
  spec: SceneSpec;
  asset?: FillAsset;
}

export interface FillJobState {
  state: "running" | "ready" | "failed";
  progress: number;
  total: number;
  message: string;
  error: string | null;
  scenes: FillScene[];
}

const JOBS = new Map<string, FillJobState>();

export function getFillStatus(projectId: string): FillJobState | null {
  return JOBS.get(projectId) ?? null;
}

export function isFillRunning(projectId: string): boolean {
  return JOBS.get(projectId)?.state === "running";
}

/** The compact library catalog shared by the fill planner and the chat editor. */
export interface LibraryCatalogItem {
  id: string;
  kind: "video" | "image";
  title: string;
  description: string;
  tags: string[];
  duration: number;
}

const CATALOG_LIMIT = 40;

export async function buildLibraryCatalog(): Promise<LibraryCatalogItem[]> {
  const rows = await listLibraryAssets();
  return rows
    .filter((row) => row.kind === "video" || row.kind === "image")
    .slice(0, CATALOG_LIMIT)
    .map((row) => ({
      id: row.id,
      kind: row.kind as "video" | "image",
      title: row.title,
      description: row.description.replace(/\s+/g, " ").trim().slice(0, 120),
      tags: Array.isArray(row.tags) ? row.tags.slice(0, 8) : [],
      duration: row.duration ?? 0,
    }));
}

interface TranscriptRow {
  start: number;
  end: number;
  text: string;
}

function transcriptRows(take: TakeRow | undefined): TranscriptRow[] {
  if (!take || !Array.isArray(take.transcript)) return [];
  return (take.transcript as unknown[])
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    .map((row) => ({
      start: Number(row.start ?? 0),
      end: Number(row.end ?? 0),
      text: String(row.text ?? "").trim(),
    }))
    .filter((row) => row.text && Number.isFinite(row.start) && Number.isFinite(row.end));
}

function narrationFor(rows: TranscriptRow[], beat: FillBeat): string {
  const text = rows
    .filter((row) => row.end > beat.start && row.start < beat.end)
    .map((row) => row.text)
    .join(" ")
    .trim();
  return text || rows
    .slice()
    .sort(
      (left, right) =>
        Math.abs(left.start - beat.start) - Math.abs(right.start - beat.start),
    )
    .slice(0, 2)
    .map((row) => row.text)
    .join(" ")
    .trim();
}

function parsePlan(raw: string, fallbacks: FillPlan[]): FillPlan[] {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return fallbacks;
  try {
    const data = JSON.parse(raw.slice(start, end + 1)) as { scenes?: unknown };
    const scenes = Array.isArray(data.scenes) ? data.scenes : [];
    return fallbacks.map((fallback, index) => {
      const match =
        scenes.find(
          (scene) =>
            scene &&
            typeof scene === "object" &&
            Number((scene as Record<string, unknown>).beat) === index,
        ) ?? scenes[index];
      return normalizeFillPlan(match, fallback);
    });
  } catch {
    return fallbacks;
  }
}

/**
 * Never trust the planner: enforce the image budget and reject library plans
 * whose asset is missing or not visual. Copy fields are kept when downgrading.
 */
function enforcePlan(
  plans: FillPlan[],
  catalog: Map<string, LibraryCatalogItem>,
  budget: number,
): FillPlan[] {
  let images = 0;
  let cards = 0;
  return plans.map((plan) => {
    let next = plan;
    if (plan.treatment === "library") {
      if (!plan.assetId || !catalog.has(plan.assetId)) {
        next = { ...plan, treatment: "motion" as const, assetId: null };
      }
    } else if (plan.treatment === "image") {
      if (images >= budget || !plan.imagePrompt.trim()) {
        next = { ...plan, treatment: "motion" as const, assetId: null };
      } else {
        images += 1;
      }
    }
    // At most one quiet card per fill; everything else motion is kinetic.
    if (next.treatment === "motion" && next.recipe === "card") {
      if (cards >= 1) return { ...next, recipe: "kinetic" as const };
      cards += 1;
    }
    return next;
  });
}

async function planScenes(
  projectName: string,
  script: string,
  beats: FillBeat[],
  narrations: string[],
  instruction: string | null,
  catalog: LibraryCatalogItem[],
): Promise<FillPlan[]> {
  const fallbacks = beats.map((_, index) =>
    fallbackFillPlan(narrations[index] ?? script.slice(0, 400), projectName, index),
  );
  const catalogById = new Map(catalog.map((item) => [item.id, item]));
  const budget = config.FILL_IMAGE_BUDGET;
  try {
    const settings = await getSettings();
    if (!settings) return fallbacks;
    const apiKey = decryptSecret(settings.api_key_encrypted);
    const system = [
      "You are the visual editor for Redline Studio, a comedic editorial YouTube channel.",
      "You decide, per beat, how to cover the narration with one of three treatments:",
      '- "library": use a listed library video/image ONLY when it clearly matches the narration subject. Return its id as assetId.',
      "  Never reuse the same asset more than twice and never in consecutive beats.",
      '- "motion": the default. Glass & Glow typography: the phrase fades in per line with a blur-to-sharp reveal and a small upward drift over slowly drifting frosted blobs; one or two words carry the accent colour. Never rotated. Use it for emphasis, abstract claims, punchlines, lists, or when nothing matches. Free, no image generation.',
      '- "image": use ONLY for a concrete visual subject with no matching library asset AND within the image budget. Include imagePrompt.',
      `At most ${budget} generated image${budget === 1 ? "" : "s"} in this fill. Be strict: prefer motion and library.`,
      "Every generated image is a child's bad Photoshop collage. The joke is how childish, messy and low-effort the cut-out and paste job looks.",
      "Never plan polished, cinematic, photorealistic, premium or professional imagery.",
      "imagePrompt: describe the photos cut out with dull scissors, torn edges, tape on crumpled construction paper, crayon scribbles, wobbly arrows, a bad red circle, stick figures and obvious mistakes. Never request text, letters, logos or watermarks in the image.",
      "- title: 2–5 punchy words, sentence case; the phrase the text treatments animate, never a full sentence. Motion beats need at least 2 words.",
      "- kicker: at most 3 words, uppercase context (for example a year or a label).",
      "- text: optional childish supporting line, at most 12 words; may be empty.",
      '- motion: "zoom-in", "zoom-out", "pan-left", "pan-right" or "still".',
      '- accent: "signal", "approve" or "ink".',
      '- align: "left" or "center".',
      '- recipe: "kinetic" (Glass & Glow) for the default treatment. Use "titleCard" for one or two big statement beats per fill: a full-screen solid card (black, white or red) with one heavy bold title. Use "card" ONLY for a deliberately quiet, plain title beat, and at most once per fill.',
      'Return ONLY JSON: {"scenes":[{"beat":0,"treatment":"library"|"image"|"motion","assetId":"...","title":"...","kicker":"...","text":"...","imagePrompt":"...","motion":"zoom-in","accent":"signal","align":"left","recipe":"kinetic"|"titleCard"|"card"}]}',
      "One entry per beat, in order. Omit assetId unless treatment is library; omit imagePrompt unless treatment is image. Do not invent facts beyond the narration.",
    ].join("\n");
    const catalogText = catalog.length
      ? `Library catalog (${catalog.length} assets):\n${JSON.stringify(catalog)}`
      : "Library catalog (0 assets): empty — no library assets are available, so never choose the library treatment.";
    const beatText = beats
      .map(
        (beat, index) =>
          `Beat ${index}: ${beat.start.toFixed(1)}–${beat.end.toFixed(
            1,
          )}s. Narration: ${narrations[index] || "(no words in this beat)"}`,
      )
      .join("\n");
    const user = [
      `Project: ${projectName}`,
      `Script:\n${script.slice(0, 6000)}`,
      catalogText,
      `Beats:\n${beatText}`,
      instruction ? `Extra direction from the user: ${instruction}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const raw = await completeChat({
      provider: settings.provider,
      baseUrl: settings.base_url ?? undefined,
      model: settings.model,
      apiKey,
      system,
      user,
      maxTokens: 4000,
    });
    return enforcePlan(parsePlan(raw, fallbacks), catalogById, budget);
  } catch {
    return fallbacks;
  }
}

function seedFor(projectId: string, index: number, text: string): number {
  let hash = 2166136261;
  const source = `${projectId}:${index}:${text}`;
  for (let position = 0; position < source.length; position += 1) {
    hash ^= source.charCodeAt(position);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 2_147_483_647;
}

/** Deterministic image name from the full prompt, so repeats are reused. */
export function imageNameFor(prompt: string): string {
  return `${createHash("sha256").update(prompt).digest("hex")}.png`;
}

export function findExistingImage(scenesDir: string, name: string): string | null {
  const stem = name.replace(/\.[a-z]+$/i, "");
  for (const extension of ["png", "jpg"]) {
    const candidate = `${stem}.${extension}`;
    if (existsSync(path.join(scenesDir, candidate))) return candidate;
  }
  return null;
}

function sceneSpecFor(plan: FillPlan, image?: string): SceneSpec {
  const spec: SceneSpec = {
    style: plan.treatment === "image" ? "collage" : "motion",
    title: plan.title,
    kicker: plan.kicker,
    text: plan.text,
    motion: plan.motion,
    accent: plan.accent,
    align: plan.align,
  };
  if (plan.treatment === "image") {
    if (image) spec.image = image;
    if (plan.imagePrompt) spec.imagePrompt = plan.imagePrompt;
  } else {
    spec.recipe = plan.recipe ?? "kinetic";
  }
  return spec;
}

async function runFill(
  projectId: string,
  beats: FillBeat[],
  instruction: string | null,
): Promise<void> {
  const job = JOBS.get(projectId);
  if (!job) return;
  try {
    const project = await getProject(projectId);
    if (!project) throw new Error("Video not found.");
    const takes = await listTakes(projectId);
    const approved = takes.find(
      (take) => take.status === "approved" && take.audio_status === "ready",
    );
    if (!approved) throw new Error("Approve a take before filling the visuals.");
    const rows = transcriptRows(approved);
    const narrations = beats.map((beat) => narrationFor(rows, beat));

    job.message = "Planning the filler scenes";
    job.progress = 2;
    const catalog = await buildLibraryCatalog();
    const plans = await planScenes(
      project.name,
      project.script,
      beats,
      narrations,
      instruction,
      catalog,
    );
    const catalogById = new Map(catalog.map((item) => [item.id, item]));

    const scenesDir = path.join(config.MEDIA_DIR, "projects", projectId, "scenes");
    const imageTotal = plans.filter((plan) => plan.treatment === "image").length;
    let imageIndex = 0;
    const scenes: FillScene[] = [];
    for (let index = 0; index < beats.length; index += 1) {
      const beat = beats[index];
      const plan = plans[index];
      job.progress = 5 + Math.round((90 * index) / beats.length);

      let image: string | undefined;
      if (plan.treatment === "image") {
        imageIndex += 1;
        job.message = `Generating image ${imageIndex} of ${imageTotal}`;
        try {
          const prompt = imagePromptFor(plan);
          const name = imageNameFor(prompt);
          image =
            findExistingImage(scenesDir, name) ??
            (await generateImage(
              prompt,
              seedFor(projectId, index, plan.title),
              scenesDir,
              name,
            ));
        } catch {
          // A failed render only downgrades this beat; the fill keeps going.
          plan.treatment = "motion";
          plan.imagePrompt = "";
        }
      } else {
        job.message = `Placing scene ${index + 1} of ${beats.length}`;
      }

      const scene: FillScene = {
        start: beat.start,
        duration: Math.round((beat.end - beat.start) * 1000) / 1000,
        treatment: plan.treatment,
        spec: sceneSpecFor(plan, image),
      };
      if (plan.treatment === "library" && plan.assetId) {
        const asset = catalogById.get(plan.assetId);
        if (asset) {
          scene.asset = {
            id: asset.id,
            kind: asset.kind,
            title: asset.title,
            duration: asset.duration,
            fileUrl: `/api/library/${asset.id}/file`,
            thumbUrl: `/api/library/${asset.id}/thumb`,
          };
        } else {
          scene.treatment = "motion";
          scene.spec = sceneSpecFor({ ...plan, treatment: "motion" });
        }
      }
      scenes.push(scene);
    }

    job.scenes = scenes;
    job.state = "ready";
    job.progress = 100;
    job.message = `${scenes.length} filler scenes ready`;
  } catch (error) {
    job.state = "failed";
    job.error = error instanceof Error ? error.message : "The visual fill failed.";
    job.message = "Visual fill failed";
  }
}

export function startFill(
  projectId: string,
  beats: FillBeat[],
  instruction: string | null = null,
): FillJobState {
  const job: FillJobState = {
    state: "running",
    progress: 1,
    total: beats.length,
    message: "Starting the visual fill",
    error: null,
    scenes: [],
  };
  JOBS.set(projectId, job);
  void runFill(projectId, beats, instruction);
  return job;
}
