import type {
  SceneAccent,
  SceneAlign,
  SceneMotion,
  SceneRecipe,
  SceneSpec,
  SceneStyle,
  VisualMotion,
} from "../../shared/types.ts";

export type {
  SceneAccent,
  SceneAlign,
  SceneMotion,
  SceneRecipe,
  SceneSpec,
  SceneStyle,
  VisualMotion,
};

const RECIPES: readonly SceneRecipe[] = ["kinetic", "card", "titleCard"];

/** A generated scene image file name: sha256 hex or UUID, PNG or JPEG. */
export const SCENE_IMAGE_NAME =
  /^(?:[a-f0-9]{64}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.(png|jpg)$/i;

/**
 * Server-side planning shape: a scene spec without the generated image and
 * with the image prompt required.
 */
export type ScenePlan = Omit<SceneSpec, "image"> & { imagePrompt: string };

/** How one fill beat is covered. */
export type FillTreatment = "library" | "image" | "motion";

/**
 * A planner beat. Copy fields are always present so a treatment can be
 * downgraded (image -> motion, library -> motion) without losing the wording.
 */
export interface FillPlan {
  treatment: FillTreatment;
  assetId: string | null;
  title: string;
  kicker: string;
  text: string;
  imagePrompt: string;
  motion: SceneMotion;
  accent: SceneAccent;
  align: SceneAlign;
  /** Motion treatment; defaults to "kinetic". Image plans ignore it. */
  recipe?: SceneRecipe;
}

export function normalizeMotion(raw: unknown): VisualMotion | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const type = pick(
    value.type,
    ["zoom-in", "zoom-out", "pan-left", "pan-right", "still"] as const,
    "zoom-in",
  );
  const focusX = Number(value.focusX);
  const focusY = Number(value.focusY);
  const amount = Number(value.amount);
  return {
    type,
    focusX: Number.isFinite(focusX) ? Math.min(1, Math.max(0, focusX)) : 0.5,
    focusY: Number.isFinite(focusY) ? Math.min(1, Math.max(0, focusY)) : 0.5,
    amount: Number.isFinite(amount) ? Math.min(2, Math.max(1, amount)) : 1.2,
  };
}

export interface FillBeat {
  start: number;
  end: number;
}

const COLLAGE_SUFFIX =
  "Intentionally childish Photoshop collage made by an 8-year-old. Photos are cut out with dull scissors, torn and taped crookedly onto crumpled construction paper, with visible tape, crayon scribbles, wobbly hand-drawn arrows, a badly drawn red circle, stick figures, uneven scale, low-resolution printouts, obvious mistakes, no polish, no text, no watermark.";

export function imagePromptFor(plan: { imagePrompt: string }): string {
  const subject = plan.imagePrompt.trim().replace(/[.\s]+$/, "");
  return `${subject}. ${COLLAGE_SUFFIX}`;
}

function clipped(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function pick<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

export function normalizeFillPlan(raw: unknown, fallback: FillPlan): FillPlan {
  if (!raw || typeof raw !== "object") return fallback;
  const value = raw as Record<string, unknown>;
  const treatment = pick(
    value.treatment,
    ["library", "image", "motion"] as const,
    fallback.treatment,
  );
  const assetId =
    typeof value.assetId === "string" && value.assetId.trim()
      ? value.assetId.trim()
      : null;
  return {
    treatment,
    assetId,
    title: clipped(value.title, 80) || fallback.title,
    kicker: clipped(value.kicker, 48).toUpperCase() || fallback.kicker,
    text: clipped(value.text, 140),
    imagePrompt: clipped(value.imagePrompt, 900),
    motion: pick(
      value.motion,
      ["zoom-in", "zoom-out", "pan-left", "pan-right", "still"] as const,
      fallback.motion,
    ),
    accent: pick(
      value.accent,
      ["signal", "approve", "ink"] as const,
      fallback.accent,
    ),
    align: pick(value.align, ["left", "center"] as const, fallback.align),
    recipe: pick(value.recipe, RECIPES, "kinetic"),
  };
}

export function fallbackFillPlan(
  narration: string,
  projectName: string,
  index: number,
): FillPlan {
  const scene = fallbackScenePlan(narration, projectName, index);
  return {
    treatment: "motion",
    assetId: null,
    title: scene.title,
    kicker: scene.kicker,
    text: scene.text,
    imagePrompt: "",
    motion: scene.motion,
    accent: scene.accent,
    align: scene.align,
    recipe: "kinetic",
  };
}

export function fallbackScenePlan(
  narration: string,
  projectName: string,
  index: number,
): ScenePlan {
  const words = narration
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  const titleWords = words.slice(0, 4).join(" ");
  const subject =
    narration.trim().slice(0, 400) ||
    `${projectName} — the absurd subject of this section`;
  return {
    style: "collage",
    title: titleWords || projectName.slice(0, 48),
    kicker: "REDLINE",
    text: "",
    imagePrompt: subject,
    motion: index % 2 === 0 ? "zoom-in" : "pan-left",
    accent: "signal",
    align: "left",
    recipe: "kinetic",
  };
}
