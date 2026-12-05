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
  imageCaptionRecipe,
  imagePromptFor,
  normalizeFillPlan,
  normalizeTransition,
  type FillBeat,
  type FillPlan,
  type FillTreatment,
  type SceneSpec,
  type TransitionType,
  type VisualTransition,
} from "./scenes.ts";

export type { FillTreatment };

/** How a fill covers beats: generated images, text only, or both. */
export type FillMode = "images" | "text" | "text-images";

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
  /** A library image placed as a motion beat's inset or backdrop. */
  support?: FillAsset;
  /** The transition into this beat; absent on the first scene. */
  transition?: VisualTransition;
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

const MODE_TREATMENTS: Record<FillMode, readonly FillTreatment[]> = {
  images: ["library", "image"],
  text: ["motion"],
  "text-images": ["library", "image", "motion"],
};

function toMotion(plan: FillPlan): FillPlan {
  return {
    ...plan,
    treatment: "motion",
    assetId: null,
    imagePrompt: "",
    recipe: "rise",
    support: undefined,
  };
}

/**
 * Images mode stays image-led: a beat that lost its library asset or arrived
 * as motion becomes an image when it has a prompt, otherwise motion+rise.
 */
function toImage(plan: FillPlan): FillPlan {
  return { ...plan, treatment: "image", assetId: null, support: undefined };
}

/**
 * Never trust the planner: downgrade treatments a mode does not allow, reject
 * missing assets and empty image prompts, drop invalid support and keep the
 * transition sequence varied. Copy fields are kept when downgrading.
 */
function enforcePlan(
  plans: FillPlan[],
  catalog: Map<string, LibraryCatalogItem>,
  mode: FillMode,
): FillPlan[] {
  const allowed = MODE_TREATMENTS[mode];
  let cards = 0;
  let previous: TransitionType | null = null;
  return plans.map((plan, index) => {
    let next: FillPlan = { ...plan, recipe: plan.recipe ?? "rise" };

    if (!allowed.includes(next.treatment)) {
      next =
        mode === "images" && next.imagePrompt.trim()
          ? toImage(next)
          : toMotion(next);
    }

    if (next.treatment === "library") {
      const asset = next.assetId ? catalog.get(next.assetId) : undefined;
      if (!asset) {
        next =
          mode === "images" && next.imagePrompt.trim()
            ? toImage(next)
            : toMotion(next);
      } else {
        next = { ...next, imagePrompt: "", support: undefined };
      }
    }

    if (next.treatment === "image") {
      next = next.imagePrompt.trim()
        ? { ...next, assetId: null, support: undefined }
        : toMotion(next);
    }

    if (next.treatment === "motion") {
      if (mode === "text-images" && next.support) {
        if (next.support.kind === "library") {
          const asset = next.support.assetId
            ? catalog.get(next.support.assetId)
            : undefined;
          if (!asset || asset.kind !== "image") {
            next = { ...next, support: undefined };
          }
        } else if (!next.imagePrompt.trim()) {
          next = { ...next, support: undefined };
        }
      } else {
        next = { ...next, support: undefined };
      }
      if (!next.support) next = { ...next, imagePrompt: "" };
      // At most one quiet card per fill; everything else motion is not card.
      if (next.recipe === "card") {
        if (cards >= 1) next = { ...next, recipe: "rise" };
        else cards += 1;
      }
    }

    // Beat 0 never transitions. Later beats default to a crossfade; any
    // repeated type becomes a crossfade so two neighbours never share one.
    if (index === 0) {
      next = { ...next, transition: undefined };
    } else {
      const provided = next.transition
        ? normalizeTransition(next.transition)
        : null;
      let transition: VisualTransition = provided ?? {
        type: "crossfade",
        duration: 0.4,
      };
      if (previous && transition.type === previous) {
        transition = { type: "crossfade", duration: transition.duration };
      }
      next = { ...next, transition };
      previous = transition.type;
    }
    return next;
  });
}

const RECIPE_GUIDE =
  '- recipe: how the scene animates. One of "reveal" (words uncover in place), "rise" (lines rise into place), "highlight" (a marker sweeps behind the key phrase), "underline" (a hand-drawn underline sweeps in), "typewriter" (characters appear like typing), "count" (a number counts up), "split" (the frame splits into two panes), "kinetic" (the Glass & Glow default: lines fade in blur-to-sharp with a small upward drift over slowly drifting frosted blobs, accent-coloured key words, never rotated), "titleCard" (a full-screen solid card in black, white or red with one heavy bold title — Modern Titles; use for one or two big statement beats per fill), "card" (a quiet plain title card, at most once per fill). Pick by narration content: numbers or stats → "count"; tech, lists or comparisons → "typewriter" or "split"; big hook or thesis statements → "kinetic" or "titleCard"; quiet statements → "card"; otherwise "rise", "reveal", "highlight" or "underline".';

const ICON_GUIDE =
  '- icon: optional small pictogram, one of "arrow-right","arrow-up","clock","chart","alert","check","bolt","money","phone","brain","rocket","link","target","eye". Omit it when nothing fits.';

const TRANSITION_GUIDE =
  '- transition: the edit into this beat. Omit it on beat 0. On every later beat return {"type":"crossfade"|"slide"|"wipe"|"whip","direction":"left"|"right"|"up"|"down","duration":0.25-0.6}. "direction" applies to slide, wipe and whip (default "right") and is ignored for crossfade. Vary the type across the fill and never use the same type twice in a row.';

const MOTION_COPY_GUIDE = [
  "- title: 2–5 punchy words, sentence case; the phrase the treatment animates, never a full sentence. Motion beats need at least 2 words.",
  "- kicker: at most 3 words, uppercase context (for example a year or a label).",
  "- text: optional childish supporting line, at most 12 words; may be empty.",
  '- motion: "zoom-in", "zoom-out", "pan-left", "pan-right" or "still".',
  '- accent: "signal", "approve" or "ink".',
  '- align: "left" or "center".',
];

function modeSection(mode: FillMode): string[] {
  if (mode === "images") {
    return [
      "This fill is image-led. Every beat MUST use exactly one of two treatments:",
      '- "library": use a catalog asset only when it clearly matches the narration. Return its id as assetId. Never reuse the same asset more than twice or in consecutive beats.',
      '- "image": generate a collage image of the narration subject. Include a concrete imagePrompt.',
      'Never use the "motion" treatment.',
      'On image beats, "recipe" animates the caption over the image: default "reveal"; "rise", "highlight" and "typewriter" are also allowed.',
      ICON_GUIDE,
    ];
  }
  if (mode === "text") {
    return [
      'This fill is text only. Every beat MUST use the "motion" treatment: animated typography over the brand background.',
      "Never return assetId or imagePrompt, and never plan library assets or generated images.",
      "Motion beats MUST include recipe.",
      RECIPE_GUIDE,
      ICON_GUIDE,
    ];
  }
  return [
    "This fill mixes typography, library b-roll and generated images. Each beat uses one treatment:",
    '- "motion": animated typography over the brand background. The default; include recipe.',
    '- "library": use a catalog asset only when it clearly matches the narration. Return its id as assetId. Never reuse the same asset more than twice or in consecutive beats.',
    '- "image": a generated collage image cover. Include a concrete imagePrompt.',
    "Motion beats may also carry support: a small visual that accompanies the typography.",
    '- support: {"kind":"generated"|"library","assetId":"..." (library only),"slot":"inset"|"backdrop"}. Prefer "generated" support for a concrete subject that has no library match (still fill imagePrompt); use "library" support when a catalog image fits. "inset" places a small corner visual; "backdrop" places it full-bleed behind the type.',
    RECIPE_GUIDE,
    ICON_GUIDE,
  ];
}

function planPrompt(mode: FillMode): string {
  const treatment =
    mode === "images"
      ? '"library"|"image"'
      : mode === "text"
        ? '"motion"'
        : '"library"|"image"|"motion"';
  return [
    "You are the visual editor for Redline Studio, a comedic editorial YouTube channel.",
    ...modeSection(mode),
    ...MOTION_COPY_GUIDE,
    "Generated images are made locally with ComfyUI: they are free and unlimited, so plan as many as the beats need (one image per beat at most).",
    "Every generated image is a child's bad Photoshop collage. The joke is how childish, messy and low-effort the cut-out and paste job looks.",
    "Never plan polished, cinematic, photorealistic, premium or professional imagery.",
    "imagePrompt: describe the photos cut out with dull scissors, torn edges, tape on crumpled construction paper, crayon scribbles, wobbly arrows, a bad red circle, stick figures and obvious mistakes. Never request text, letters, logos or watermarks in the image.",
    TRANSITION_GUIDE,
    `Return ONLY JSON: {"scenes":[{"beat":0,"treatment":${treatment},"assetId":"...","title":"...","kicker":"...","text":"...","imagePrompt":"...","motion":"zoom-in","accent":"signal","align":"left","recipe":"rise","icon":"bolt","support":{"kind":"generated","slot":"inset"},"transition":{"type":"slide","direction":"right","duration":0.4}}]}`,
    "One entry per beat, in order. Omit assetId unless the treatment is library; omit imagePrompt unless you plan a generated image; omit support unless a motion beat needs one; omit transition on beat 0. Do not invent facts beyond the narration.",
  ].join("\n");
}

async function planScenes(
  projectName: string,
  script: string,
  beats: FillBeat[],
  narrations: string[],
  instruction: string | null,
  catalog: LibraryCatalogItem[],
  mode: FillMode,
): Promise<FillPlan[]> {
  const fallbacks = beats.map((_, index) =>
    fallbackFillPlan(
      narrations[index] ?? script.slice(0, 400),
      projectName,
      index,
      mode,
    ),
  );
  const catalogById = new Map(catalog.map((item) => [item.id, item]));
  try {
    const settings = await getSettings();
    if (!settings) return fallbacks;
    const apiKey = decryptSecret(settings.api_key_encrypted);
    const system = planPrompt(mode);
    const catalogText =
      mode === "text"
        ? "Library catalog: unused in this text-only fill — never choose the library treatment."
        : catalog.length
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
      maxTokens: 6000,
    });
    return enforcePlan(parsePlan(raw, fallbacks), catalogById, mode);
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

function fillAssetFor(item: LibraryCatalogItem): FillAsset {
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    duration: item.duration,
    fileUrl: `/api/library/${item.id}/file`,
    thumbUrl: `/api/library/${item.id}/thumb`,
  };
}

function needsGeneratedImage(plan: FillPlan): boolean {
  return (
    plan.treatment === "image" ||
    (plan.treatment === "motion" && plan.support?.kind === "generated")
  );
}

function sceneSpecFor(plan: FillPlan, image?: string): SceneSpec {
  const isImage = plan.treatment === "image";
  const spec: SceneSpec = {
    style: isImage ? "collage" : "motion",
    title: plan.title,
    kicker: plan.kicker,
    text: plan.text,
    motion: plan.motion,
    accent: plan.accent,
    align: plan.align,
    recipe: isImage
      ? imageCaptionRecipe(plan.recipe)
      : plan.recipe ?? "rise",
  };
  if (isImage) {
    if (image) spec.image = image;
    if (plan.imagePrompt) spec.imagePrompt = plan.imagePrompt;
  }
  if (plan.icon) spec.icon = plan.icon;
  if (plan.support) spec.support = { ...plan.support };
  return spec;
}

async function runFill(
  projectId: string,
  beats: FillBeat[],
  instruction: string | null,
  mode: FillMode,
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
      mode,
    );
    const catalogById = new Map(catalog.map((item) => [item.id, item]));

    const scenesDir = path.join(config.MEDIA_DIR, "projects", projectId, "scenes");
    const imageTotal = plans.filter(needsGeneratedImage).length;
    let imageIndex = 0;
    const scenes: FillScene[] = [];
    for (let index = 0; index < beats.length; index += 1) {
      const beat = beats[index];
      const plan = plans[index];
      job.progress = 5 + Math.round((90 * index) / beats.length);

      let image: string | undefined;
      if (needsGeneratedImage(plan)) {
        imageIndex += 1;
        job.message = `Generating image ${imageIndex} of ${imageTotal}`;
        try {
          const prompt = imagePromptFor(plan);
          const name = imageNameFor(prompt);
          const generated =
            findExistingImage(scenesDir, name) ??
            (await generateImage(
              prompt,
              seedFor(projectId, index, plan.title),
              scenesDir,
              name,
            ));
          if (plan.treatment === "image") image = generated;
          else if (plan.support) {
            plan.support = { ...plan.support, image: generated };
          }
        } catch {
          // A failed main image downgrades the beat; a failed support only
          // drops the support. The fill keeps going either way.
          if (plan.treatment === "image") {
            plan.treatment = "motion";
            plan.recipe = "rise";
            plan.imagePrompt = "";
            plan.support = undefined;
          } else {
            plan.support = undefined;
          }
        }
      } else {
        job.message = `Placing scene ${index + 1} of ${beats.length}`;
      }

      let supportAsset: FillAsset | undefined;
      if (plan.treatment === "motion" && plan.support?.kind === "library") {
        const item = plan.support.assetId
          ? catalogById.get(plan.support.assetId)
          : undefined;
        if (item && item.kind === "image") {
          supportAsset = fillAssetFor(item);
        } else {
          plan.support = undefined;
        }
      }

      const scene: FillScene = {
        start: beat.start,
        duration: Math.round((beat.end - beat.start) * 1000) / 1000,
        treatment: plan.treatment,
        spec: sceneSpecFor(plan, image),
      };
      if (supportAsset) scene.support = supportAsset;
      if (plan.transition) scene.transition = plan.transition;

      if (plan.treatment === "library" && plan.assetId) {
        const asset = catalogById.get(plan.assetId);
        if (asset) {
          scene.asset = fillAssetFor(asset);
        } else {
          scene.treatment = "motion";
          scene.spec = sceneSpecFor({
            ...plan,
            treatment: "motion",
            recipe: "rise",
            support: undefined,
          });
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
  mode: FillMode = "text-images",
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
  void runFill(projectId, beats, instruction, mode);
  return job;
}
