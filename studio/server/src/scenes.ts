import type {
  SceneAccent,
  SceneAlign,
  SceneIcon,
  SceneMotion,
  SceneRecipe,
  SceneSpec,
  SceneStyle,
  SceneSupport,
  TransitionType,
  VisualMotion,
  VisualTransition,
} from "../../shared/types.ts";

export type {
  SceneAccent,
  SceneAlign,
  SceneIcon,
  SceneMotion,
  SceneRecipe,
  SceneSpec,
  SceneStyle,
  SceneSupport,
  TransitionType,
  VisualMotion,
  VisualTransition,
};

/** Every animation recipe the planner and the chat editor may use. */
export const SCENE_RECIPES: readonly SceneRecipe[] = [
  "kinetic",
  "card",
  "titleCard",
  "reveal",
  "rise",
  "highlight",
  "underline",
  "typewriter",
  "count",
  "split",
];

/** Recipes a generated or library image caption may animate with. */
export const IMAGE_RECIPES: readonly SceneRecipe[] = [
  "reveal",
  "rise",
  "highlight",
  "typewriter",
];

/** Optional pictograms the planner may attach to a scene. */
export const SCENE_ICONS: readonly SceneIcon[] = [
  "arrow-right",
  "arrow-up",
  "clock",
  "chart",
  "alert",
  "check",
  "bolt",
  "money",
  "phone",
  "brain",
  "rocket",
  "link",
  "target",
  "eye",
];

/** Edit transitions between two visual clips. */
export const TRANSITION_TYPES: readonly TransitionType[] = [
  "crossfade",
  "slide",
  "wipe",
  "whip",
];

export const TRANSITION_DIRECTIONS: readonly NonNullable<
  VisualTransition["direction"]
>[] = ["left", "right", "up", "down"];

export const SUPPORT_KINDS: readonly SceneSupport["kind"][] = [
  "generated",
  "library",
];

export const SUPPORT_SLOTS: readonly SceneSupport["slot"][] = [
  "inset",
  "backdrop",
];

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

/** The fill flow's visual mode; mirrors fill.ts `FillMode` without a cycle. */
export type FillModeName = "images" | "text" | "text-images";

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
  /** Animation recipe; motion defaults to "rise", image captions to "reveal". */
  recipe?: SceneRecipe;
  icon?: SceneIcon;
  /** Motion-only companion visual (text-images mode). */
  support?: SceneSupport;
  /** Edit transition into this beat; absent on the first beat. */
  transition?: VisualTransition;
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

function transitionDuration(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return 0.4;
  return Math.round(Math.min(0.6, Math.max(0.25, value)) * 100) / 100;
}

/**
 * Validate a planner transition. Invalid types return null; duration is
 * clamped to 0.25–0.6s (default 0.4) and slide/wipe/whip get a direction
 * (default "right"). Crossfades carry no direction.
 */
export function normalizeTransition(raw: unknown): VisualTransition | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!TRANSITION_TYPES.includes(value.type as TransitionType)) return null;
  const type = value.type as TransitionType;
  const transition: VisualTransition = {
    type,
    duration: transitionDuration(value.duration),
  };
  if (type !== "crossfade") {
    transition.direction = pick(
      value.direction,
      TRANSITION_DIRECTIONS,
      "right",
    );
  }
  return transition;
}

function normalizeSupport(raw: unknown): SceneSupport | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  if (!SUPPORT_KINDS.includes(value.kind as SceneSupport["kind"])) {
    return undefined;
  }
  if (!SUPPORT_SLOTS.includes(value.slot as SceneSupport["slot"])) {
    return undefined;
  }
  const support: SceneSupport = {
    kind: value.kind as SceneSupport["kind"],
    slot: value.slot as SceneSupport["slot"],
  };
  const assetId = clipped(value.assetId, 80);
  if (assetId) support.assetId = assetId;
  const image = clipped(value.image, 200);
  if (image) support.image = image;
  return support;
}

function normalizeIcon(raw: unknown): SceneIcon | undefined {
  return SCENE_ICONS.includes(raw as SceneIcon)
    ? (raw as SceneIcon)
    : undefined;
}

/** Caption-safe recipe for image-led beats; unsupported recipes degrade. */
export function imageCaptionRecipe(
  recipe: SceneRecipe | undefined,
): SceneRecipe {
  return recipe && IMAGE_RECIPES.includes(recipe) ? recipe : "reveal";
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
    recipe: pick(value.recipe, SCENE_RECIPES, fallback.recipe ?? "rise"),
    icon: normalizeIcon(value.icon),
    support: normalizeSupport(value.support),
    transition: normalizeTransition(value.transition) ?? undefined,
  };
}

/**
 * Safe no-GPU fallback: plain motion typography with the "rise" recipe in
 * every mode. The fill stays usable when no provider or catalog is available.
 */
export function fallbackFillPlan(
  narration: string,
  projectName: string,
  index: number,
  _mode: FillModeName,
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
    recipe: "rise",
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
    style: "motion",
    title: titleWords || projectName.slice(0, 48),
    kicker: "REDLINE",
    text: "",
    imagePrompt: subject,
    motion: index % 2 === 0 ? "zoom-in" : "pan-left",
    accent: "signal",
    align: "left",
    recipe: "rise",
  };
}
