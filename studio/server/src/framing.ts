import { generateImage } from "./comfy.ts";
import { decryptSecret } from "./crypto.ts";
import { getSettings } from "./db.ts";
import {
  findExistingImage,
  imageNameFor,
  type LibraryCatalogItem,
} from "./fill.ts";
import { completeChat } from "./providers.ts";
import {
  imageCaptionRecipe,
  imagePromptFor,
  normalizeMotion,
  normalizeTransition,
  SCENE_ICONS,
  SCENE_RECIPES,
  type SceneIcon,
  type SceneMotion,
  type SceneRecipe,
  type SceneSpec,
  type TransitionType,
  type VisualMotion,
  type VisualTransition,
} from "./scenes.ts";

export interface FramingClip {
  kind: "library" | "motion" | "scene";
  title: string;
  description: string;
  duration: number;
  sceneSpec: SceneSpec | null;
  motion: VisualMotion | null;
}

export interface VisualEditAsset {
  kind: "video" | "image";
  title: string;
  duration: number;
  fileUrl: string;
  thumbUrl: string;
}

/** The patch the client applies to the selected clip. */
export interface VisualEditPatch {
  motion?: VisualMotion;
  kind?: "library" | "motion" | "scene";
  assetId?: string | null;
  asset?: VisualEditAsset;
  sceneSpec?: SceneSpec;
  /** The edit transition into this clip. */
  transition?: VisualTransition;
}

export interface VisualEditResult {
  patch: VisualEditPatch | null;
  note: string;
}

const MOTIONS: SceneMotion[] = [
  "zoom-in",
  "zoom-out",
  "pan-left",
  "pan-right",
  "still",
];

function clipped(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function isRecipe(value: unknown): value is SceneRecipe {
  return typeof value === "string" && SCENE_RECIPES.includes(value as SceneRecipe);
}

function isIcon(value: unknown): value is SceneIcon {
  return typeof value === "string" && SCENE_ICONS.includes(value as SceneIcon);
}

/** The user explicitly wants the quiet copy block instead of animated type. */
function wantsCard(message: string): boolean {
  return /\b(?:plain|simple|quiet|minimal|card)\b|\bno (?:animation|animated|kinetic|motion|movement)\b/i.test(
    message,
  );
}

/** The user explicitly asks for the bold full-screen title-card style. */
function wantsTitleCard(message: string): boolean {
  return /\b(?:title ?card|bold title|full[- ]screen title|solid card|modern title)\b|\bbold\b/i.test(
    message,
  );
}

/** "drop the image" / "remove the photo" strips the companion visual. */
function wantsSupportRemoved(message: string): boolean {
  return /\b(?:drop|remove|delete|ditch|lose|hide|kill)\s+(?:the\s+|that\s+|this\s+)?(?:image|photo|picture|support|inset|backdrop)\b|\bno\s+(?:image|photo|picture|support|inset|backdrop)\b|\bwithout\s+(?:the\s+|any\s+)?(?:image|photo|picture|support)\b/i.test(
    message,
  );
}


function wantsIconRemoved(message: string): boolean {
  return /\b(?:no|without|remove|drop|delete|hide|kill)\s+(?:the\s+|that\s+|this\s+)?(?:icon|pictogram|symbol)\b/i.test(
    message,
  );
}

function keywordTransition(message: string): VisualTransition | null {
  const text = message.toLowerCase();
  let type: TransitionType | null = null;
  if (/\bwhip\b/.test(text)) type = "whip";
  else if (/\bwipe\b/.test(text)) type = "wipe";
  else if (/\bcross-?fade\b|\bdissolve\b/.test(text)) type = "crossfade";
  if (!type) return null;
  let direction: NonNullable<VisualTransition["direction"]> = "right";
  if (type !== "crossfade") {
    if (/\bleft\b/.test(text)) direction = "left";
    else if (/\bright\b/.test(text)) direction = "right";
    else if (/\bup\b/.test(text)) direction = "up";
    else if (/\bdown\b/.test(text)) direction = "down";
  }
  return normalizeTransition({ type, direction, duration: 0.4 });
}

function keywordRecipe(message: string): SceneRecipe | null {
  const text = message.toLowerCase();
  // Check "title card" before plain "card" so the full-screen Modern Titles
  // style wins when the user names it explicitly.
  if (/\btitle ?card\b|\bbold title\b|\bmodern title\b/.test(text))
    return "titleCard";
  if (/\bcard\b|\bplain\b/.test(text)) return "card";
  if (/\bunderline\b/.test(text)) return "underline";
  if (/\btypewriter\b|\btype it\b|\btyping\b/.test(text)) return "typewriter";
  if (/\bcount(?:er|ing| up)?\b/.test(text)) return "count";
  if (/\bsplit(?: screen)?\b/.test(text)) return "split";
  if (/\bhighlight\b/.test(text)) return "highlight";
  if (/\bkinetic\b/.test(text)) return "kinetic";
  if (/\brise\b|\bslide up\b|\bfloat in\b/.test(text)) return "rise";
  return null;
}

function keywordPlan(message: string, clip: FramingClip): VisualEditResult | null {
  const text = message.toLowerCase();
  let type: SceneMotion | null = null;
  if (/\b(?:zoom|push|punch|move|get) ?in\b|\bcloser\b|\btighten\b/.test(text)) {
    type = "zoom-in";
  } else if (/\bzoom ?out\b|\bwider\b|\bpull (?:back|out)\b|\breveal\b/.test(text)) {
    type = "zoom-out";
  } else if (/\bpan left\b|\bslide left\b|\bmove left\b/.test(text)) {
    type = "pan-left";
  } else if (/\bpan right\b|\bslide right\b|\bmove right\b/.test(text)) {
    type = "pan-right";
  } else if (/\bstill\b|\bstatic\b|\bstop moving\b|\bno (?:motion|movement)\b/.test(text)) {
    type = "still";
  }
  if (type) {
    let focusX = 0.5;
    let focusY = 0.5;
    if (/\bleft\b/.test(text)) focusX = 0.32;
    else if (/\bright\b/.test(text)) focusX = 0.68;
    if (/\btop\b/.test(text)) focusY = 0.3;
    else if (/\bbottom\b/.test(text)) focusY = 0.7;

    const amount = /\bmore\b|\bstrong|\bdramatic\b|\bclose\b/.test(text)
      ? 1.4
      : /\bsubtle\b|\bslight\b|\blittle\b/.test(text)
        ? 1.08
        : 1.2;

    const motion = normalizeMotion({ type, focusX, focusY, amount });
    if (motion) return { patch: { motion }, note: "Framing updated." };
  }

  const transition = keywordTransition(message);
  if (transition) {
    return { patch: { transition }, note: "Transition updated." };
  }

  if (clip.kind !== "library") {
    const recipe = keywordRecipe(message);
    if (recipe) {
      const spec = baseSpec(clip);
      spec.recipe =
        spec.style === "collage" ? imageCaptionRecipe(recipe) : recipe;
      return { patch: { sceneSpec: spec }, note: "Animation updated." };
    }
  }

  return null;
}

function parseJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const data = JSON.parse(raw.slice(start, end + 1));
    return data && typeof data === "object"
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseMotion(data: Record<string, unknown>): VisualMotion | null {
  const raw =
    data.motion && typeof data.motion === "object"
      ? (data.motion as Record<string, unknown>)
      : {
          type: data.type,
          focusX: data.focusX,
          focusY: data.focusY,
          amount: data.amount,
        };
  if (!MOTIONS.includes(raw.type as SceneMotion)) return null;
  return normalizeMotion(raw);
}

function baseSpec(clip: FramingClip): SceneSpec {
  if (clip.sceneSpec) return { ...clip.sceneSpec };
  return {
    style: "motion",
    title: clip.title.slice(0, 80) || "Scene",
    kicker: "",
    text: "",
    motion: clip.motion?.type ?? "zoom-in",
    accent: "signal",
    align: "left",
    recipe: "rise",
  };
}

function applyCopy(spec: SceneSpec, raw: unknown): SceneSpec {
  if (!raw || typeof raw !== "object") return { ...spec };
  const value = raw as Record<string, unknown>;
  const next: SceneSpec = { ...spec };
  const title = clipped(value.title, 80);
  if (title) next.title = title;
  if (typeof value.kicker === "string") {
    next.kicker = clipped(value.kicker, 48).toUpperCase();
  }
  if (typeof value.text === "string") next.text = clipped(value.text, 140);
  if (
    value.accent === "signal" ||
    value.accent === "approve" ||
    value.accent === "ink"
  ) {
    next.accent = value.accent;
  }
  if (value.align === "left" || value.align === "center") {
    next.align = value.align;
  }
  if (MOTIONS.includes(value.motion as SceneMotion)) {
    next.motion = value.motion as SceneMotion;
  }
  if (isRecipe(value.recipe)) {
    next.recipe =
      next.style === "collage"
        ? imageCaptionRecipe(value.recipe)
        : value.recipe;
  }
  if (isIcon(value.icon)) next.icon = value.icon;
  return next;
}

function withoutImage(spec: SceneSpec): SceneSpec {
  return { ...spec, style: "motion", image: undefined };
}

function withoutSupport(spec: SceneSpec): SceneSpec {
  if (!spec.support) return { ...spec };
  const next: SceneSpec = { ...spec };
  delete next.support;
  return next;
}

function assetFor(item: LibraryCatalogItem): VisualEditAsset {
  return {
    kind: item.kind,
    title: item.title,
    duration: item.duration,
    fileUrl: `/api/library/${item.id}/file`,
    thumbUrl: `/api/library/${item.id}/thumb`,
  };
}

function pickLibraryAsset(
  assetId: unknown,
  message: string,
  catalog: LibraryCatalogItem[],
): LibraryCatalogItem | null {
  if (typeof assetId === "string") {
    const byId = catalog.find((item) => item.id === assetId);
    if (byId) return byId;
  }
  const text = message.toLowerCase();
  const named = catalog
    .filter(
      (item) => item.title.trim().length > 2 && text.includes(item.title.toLowerCase()),
    )
    .sort((left, right) => right.title.length - left.title.length);
  return named[0] ?? null;
}

/** Accept an object, a type string or flat type/direction/duration fields. */
function transitionInput(data: Record<string, unknown>): unknown {
  if (isRecord(data.transition)) return data.transition;
  if (typeof data.transition === "string") {
    return {
      type: data.transition,
      direction: data.direction,
      duration: data.duration,
    };
  }
  if (typeof data.type === "string") {
    return { type: data.type, direction: data.direction, duration: data.duration };
  }
  return null;
}

async function patchFor(
  data: Record<string, unknown>,
  message: string,
  clip: FramingClip,
  options: { catalog: LibraryCatalogItem[]; scenesDir: string },
): Promise<VisualEditResult> {
  const action = typeof data.action === "string" ? data.action : "note";
  const note = clipped(data.note, 200);

  if (action === "motion") {
    const motion = parseMotion(data);
    if (!motion) return { patch: null, note: note || "Tell me how to reframe it." };
    return { patch: { motion }, note: note || "Framing updated." };
  }

  if (action === "copy") {
    if (clip.kind === "library") {
      return {
        patch: null,
        note:
          note ||
          "Library clips have no on-screen copy. Ask me to switch it to a motion scene first.",
      };
    }
    let spec = applyCopy(baseSpec(clip), data.copy ?? data.sceneSpec);
    if (wantsSupportRemoved(message)) spec = withoutSupport(spec);
    return { patch: { sceneSpec: spec }, note: note || "Copy updated." };
  }

  if (action === "recipe") {
    if (clip.kind === "library") {
      return {
        patch: null,
        note:
          note ||
          "Library clips have no animation style. Ask me to switch it to a motion scene first.",
      };
    }
    const copySource = data.copy ?? data.sceneSpec;
    const requested =
      data.recipe ?? (isRecord(copySource) ? copySource.recipe : undefined);
    const recipe = isRecipe(requested) ? requested : keywordRecipe(message);
    if (!recipe) {
      return {
        patch: null,
        note:
          note ||
          'Pick an animation: reveal, rise, highlight, underline, typewriter, count, split, kinetic or card.',
      };
    }
    const spec = applyCopy(baseSpec(clip), data.copy ?? data.sceneSpec);
    spec.recipe =
      spec.style === "collage" ? imageCaptionRecipe(recipe) : recipe;
    const icon = data.icon ?? (isRecord(copySource) ? copySource.icon : undefined);
    if (isIcon(icon)) spec.icon = icon;
    else if (wantsIconRemoved(message)) delete spec.icon;
    return { patch: { sceneSpec: spec }, note: note || "Animation updated." };
  }

  if (action === "transition") {
    const transition =
      normalizeTransition(transitionInput(data)) ?? keywordTransition(message);
    if (!transition) {
      return {
        patch: null,
        note: note || "Pick a transition: crossfade, slide, wipe or whip.",
      };
    }
    return { patch: { transition }, note: note || "Transition updated." };
  }

  if (action === "treatment") {
    if (data.treatment === "motion") {
      let spec = withoutImage(
        applyCopy(baseSpec(clip), data.copy ?? data.sceneSpec),
      );
      if (wantsSupportRemoved(message)) spec = withoutSupport(spec);
      // Treatment -> motion is Glass & Glow by default; an explicit bold
      // title-card request switches to Modern Titles, a plain-card one to the
      // quiet copy block.
      spec.recipe = wantsTitleCard(message)
        ? "titleCard"
        : wantsCard(message)
          ? "card"
          : "kinetic";
      return {
        patch: { kind: "motion", sceneSpec: spec },
        note: note || "Switched to a motion scene.",
      };
    }
    if (data.treatment === "library") {
      const item = pickLibraryAsset(data.assetId, message, options.catalog);
      if (!item) {
        return {
          patch: null,
          note: note || "I couldn't match that to a library asset.",
        };
      }
      return {
        patch: { kind: "library", assetId: item.id, asset: assetFor(item) },
        note: note || `Switched to library clip ${item.title}.`,
      };
    }
    return { patch: null, note: note || "Choose motion or library." };
  }

  if (action === "regenerate") {
    if (clip.kind !== "scene") {
      return {
        patch: null,
        note: note || "Only generated scene clips can be regenerated.",
      };
    }
    if (
      !/regenerat|redraw|replace (?:the )?image|new image|different image|redo (?:the )?image/i.test(
        message,
      )
    ) {
      return {
        patch: null,
        note: note || 'Say "regenerate the image" to replace it.',
      };
    }
    const subject =
      clipped(data.imagePrompt, 900) ||
      (clip.sceneSpec?.imagePrompt ?? "").trim() ||
      clip.description.trim();
    if (!subject) {
      return {
        patch: null,
        note: note || "I need a description of the replacement image.",
      };
    }
    try {
      const prompt = imagePromptFor({ imagePrompt: subject });
      const name = imageNameFor(prompt);
      const seed = parseInt(name.slice(0, 8), 16) % 2_147_483_647;
      const image =
        findExistingImage(options.scenesDir, name) ??
        (await generateImage(prompt, seed, options.scenesDir, name));
      const spec: SceneSpec = {
        ...baseSpec(clip),
        style: "collage",
        imagePrompt: subject,
        image,
      };
      return {
        patch: { kind: "scene", sceneSpec: spec },
        note: note || "Regenerated the image.",
      };
    } catch {
      return {
        patch: null,
        note: "I couldn't regenerate that image. Try again.",
      };
    }
  }

  return {
    patch: null,
    note:
      note ||
      "Ask me to zoom, reframe, rewrite the copy, change the animation or transition, switch to a motion scene or library b-roll, or regenerate a scene image.",
  };
}

export async function planVisualEdit(
  message: string,
  clip: FramingClip,
  options: { catalog: LibraryCatalogItem[]; scenesDir: string },
): Promise<VisualEditResult> {
  const settings = await getSettings();
  if (settings) {
    try {
      const system = [
        "You edit ONE selected visual clip in a video editor. You can change its framing, its on-screen copy, its animation recipe, its icon, its transition, or how the beat is covered.",
        "Actions you may pick:",
        '- "motion": change framing. Return motion: {"type":"zoom-in"|"zoom-out"|"pan-left"|"pan-right"|"still","focusX":0..1,"focusY":0..1,"amount":1..2}.',
        '- "copy": rewrite the on-screen copy of a scene or motion clip. Return copy: {"title":"≤4 words","kicker":"≤3 UPPERCASE words","text":"≤12 words","accent":"signal"|"approve"|"ink","align":"left"|"center"}. Never use copy on a library clip.',
        '- "recipe": change the animation recipe, and optionally the icon and copy. Return recipe and optional icon/copy. Motion clips accept reveal, rise, highlight, underline, typewriter, count, split, kinetic, card or titleCard. Image/scene captions only use reveal, rise, highlight or typewriter; other values fall back to reveal.',
        '- "transition": change the edit transition into this clip. Return transition: {"type":"crossfade"|"slide"|"wipe"|"whip","direction":"left"|"right"|"up"|"down","duration":0.25-0.6}. Direction applies to slide, wipe and whip.',
        '- "treatment": switch how the beat is covered. treatment "motion" turns it into a text/motion scene keeping the copy but dropping the image. treatment "library" uses a catalog asset when the user names one; return assetId from the catalog.',
        '- "regenerate": only for scene clips and only when the user explicitly asks to regenerate or replace the image. Optionally return imagePrompt describing the replacement.',
        '- "note": advice only, no patch.',
        "When the user asks to drop or remove the image or photo, use \"copy\" with the copy unchanged: the companion image support is removed automatically.",
        "Icon options: arrow-right, arrow-up, clock, chart, alert, check, bolt, money, phone, brain, rocket, link, target, eye.",
        "Never choose kind \"scene\": a scene is only produced by regeneration.",
        "Generated images follow the Redline collage style: childish bad Photoshop, cut-out photos, torn edges, tape, crayon scribbles, wobbly arrows, no text or logos.",
        options.catalog.length
          ? `Library catalog (${options.catalog.length} assets):\n${JSON.stringify(options.catalog)}`
          : "Library catalog (0 assets): empty — never choose a library treatment.",
        'Reply ONLY with JSON: {"action":"motion"|"copy"|"recipe"|"transition"|"treatment"|"regenerate"|"note","motion":{...},"copy":{...},"recipe":"rise","icon":"bolt","transition":{"type":"wipe","direction":"right","duration":0.4},"treatment":"motion"|"library","assetId":"...","imagePrompt":"...","note":"short sentence"}',
        "- focusX/focusY keep that point centred (0,0 top-left, 1,1 bottom-right). amount 1.1 is subtle, 1.3 strong, 2 is the maximum.",
      ].join("\n");
      const spec = clip.sceneSpec
        ? JSON.stringify(clip.sceneSpec).slice(0, 1200)
        : "(none)";
      const user = [
        `Clip: ${clip.title} (${clip.kind}, ${clip.duration.toFixed(1)}s)`,
        `Description: ${clip.description || "(none)"}`,
        `Current sceneSpec: ${spec}`,
        `Current motion: ${clip.motion ? JSON.stringify(clip.motion) : "(none)"}`,
        `Message: ${message.slice(0, 800)}`,
      ].join("\n");
      const raw = await completeChat({
        provider: settings.provider,
        baseUrl: settings.base_url ?? undefined,
        model: settings.model,
        apiKey: decryptSecret(settings.api_key_encrypted),
        system,
        user,
        maxTokens: 700,
      });
      const data = parseJson(raw);
      if (data) return await patchFor(data, message, clip, options);
    } catch {
      // fall through to the keyword plan
    }
  }

  const fallback = keywordPlan(message, clip);
  if (fallback) return fallback;
  return {
    patch: null,
    note: "Select a visual clip and ask me to zoom, reframe, rewrite the copy, change the animation or transition, switch to a motion scene or library b-roll, or regenerate a scene image.",
  };
}
