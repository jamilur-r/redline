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
 * Motion-clip treatment. "kinetic" is the Glass & Glow style: text enters
 * per line with blur→sharp fade and a small upward drift over slowly drifting
 * frosted blobs (default). "titleCard" is the Modern Titles style: a
 * full-screen solid card with one heavy bold title. "card" is the quiet copy
 * block. Image scenes ignore it.
 */
export type SceneRecipe = "kinetic" | "card" | "titleCard";

export interface SceneSpec {
  style: SceneStyle;
  title: string;
  kicker: string;
  text: string;
  imagePrompt?: string;
  motion: SceneMotion;
  accent: SceneAccent;
  align: SceneAlign;
  /** Motion clips only; absent means "kinetic". */
  recipe?: SceneRecipe;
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
}

/** Everything the shared composition builder consumes. */
export type CompositionClip =
  | SceneCompositionClip
  | MotionCompositionClip
  | LibraryCompositionClip;
