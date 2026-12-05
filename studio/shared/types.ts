/**
 * Shared clip + scene types used by the web preview and the server export.
 *
 * This module must stay pure TypeScript: no DOM or Node imports, so both the
 * Vite client and the Fastify server can consume it.
 */

export type SceneStyle = "collage" | "motion";
export type SceneMotion = "zoom-in" | "zoom-out" | "pan-left" | "pan-right" | "still";
export type SceneAccent = "signal" | "approve" | "ink";
export type SceneAlign = "left" | "center";
/**
 * Motion-clip treatment. "kinetic" is the Glass & Glow style: text enters per
 * line with a blur→sharp fade and a small upward drift over slowly drifting
 * frosted blobs (default). "titleCard" is the Modern Titles style: a
 * full-screen solid card with one heavy bold title. "card" is the quiet copy
 * block. The reveal/rise/highlight/underline/typewriter/count/split recipes
 * are the fuller typographic layouts. Scene captions use the
 * reveal/rise/highlight/typewriter subset; any other recipe falls back to
 * reveal there. Absent means "rise" for motion clips.
 */
export type SceneRecipe =
  | "kinetic"
  | "card"
  | "titleCard"
  | "reveal"
  | "rise"
  | "highlight"
  | "underline"
  | "typewriter"
  | "count"
  | "split";

export type SceneIcon =
  | "arrow-right"
  | "arrow-up"
  | "clock"
  | "chart"
  | "alert"
  | "check"
  | "bolt"
  | "money"
  | "phone"
  | "brain"
  | "rocket"
  | "link"
  | "target"
  | "eye";

export interface SceneSupport {
  kind: "generated" | "library";
  /** generated: file name inside MEDIA_DIR/projects/<projectId>/scenes/. */
  image?: string;
  /** library: `library_assets` id (image assets only). */
  assetId?: string;
  slot: "inset" | "backdrop";
}

export type TransitionType = "crossfade" | "slide" | "wipe" | "whip";

export interface VisualTransition {
  type: TransitionType;
  direction?: "left" | "right" | "up" | "down";
  /** 0.25-0.6s. */
  duration: number;
}

export interface SceneSpec {
  style: SceneStyle;
  title: string;
  kicker: string;
  text: string;
  imagePrompt?: string;
  motion: SceneMotion;
  accent: SceneAccent;
  align: SceneAlign;
  /** Motion clips only; absent means "rise". */
  recipe?: SceneRecipe;
  /** Optional line icon drawn above the kicker on motion clips. */
  icon?: SceneIcon;
  /** Optional supporting photo. Motion clips render it via `supportUrl`. */
  support?: SceneSupport;
  /**
   * Scene image file name inside MEDIA_DIR/projects/<projectId>/scenes/.
   * Required for `kind: "scene"` clips; absent for `kind: "motion"` clips,
   * which are the image-free fill treatment.
   */
  image?: string;
  rationale?: string;
}

export interface VisualMotion {
  type: SceneMotion;
  focusX: number;
  focusY: number;
  amount: number;
}

/** A generated scene with a required image. */
export interface SceneCompositionClip {
  id: string;
  kind: "scene";
  start: number;
  duration: number;
  /** `spec.image` is required at runtime for this kind. */
  spec: SceneSpec;
  /** Image reference (API URL for preview, absolute disk path for render). */
  imageUrl: string;
  motion: VisualMotion | null;
  /** How this clip enters (ignored on the first clip). */
  transition?: VisualTransition | null;
}

/** The free fill treatment: the scene copy over the brand background, no image. */
export interface MotionCompositionClip {
  id: string;
  kind: "motion";
  start: number;
  duration: number;
  /** `spec.image` is absent for this kind. */
  spec: SceneSpec;
  motion: VisualMotion | null;
  /** Resolved supporting image (preview URL or render path); images only. */
  supportUrl?: string | null;
  /** How this clip enters (ignored on the first clip). */
  transition?: VisualTransition | null;
}

/** A library b-roll video or image. */
export interface LibraryCompositionClip {
  id: string;
  kind: "library";
  start: number;
  duration: number;
  assetKind: "video" | "image";
  /** File reference (API URL for preview, absolute disk path for render). */
  fileUrl: string;
  sourceStart: number;
  assetDuration: number | null;
  motion: VisualMotion | null;
  /** How this clip enters (ignored on the first clip). */
  transition?: VisualTransition | null;
}

/** Everything the shared composition builder consumes. */
export type CompositionClip =
  | SceneCompositionClip
  | MotionCompositionClip
  | LibraryCompositionClip;
