import { motionFrames } from "./motion.ts";
import { iconTweenAt, renderIcon } from "./icons.ts";
import type {
  CompositionClip,
  LibraryCompositionClip,
  SceneIcon,
  SceneSpec,
  TransitionType,
  VisualMotion,
  VisualTransition,
} from "./types.ts";

export interface CompositionOptions {
  clips: CompositionClip[];
  duration: number;
  /** 1920 or 1080. */
  width: number;
  /** 1080 or 1920. */
  height: number;
  /**
   * Maps API/scene/library references to origin URLs (preview) or
   * file:// paths (render).
   */
  resolveAsset: (url: string) => string;
  /** e.g. "http://host:5173/fonts" or "file:///app/fonts". */
  fontsUrl: string;
  /** origin/vendor/gsap.min.js or file:///app/vendor/gsap.min.js. */
  gsapUrl: string;
  /** default false (export: <video muted>); preview passes true. */
  videoAudio?: boolean;
  /**
   * Overrides the palette index used by the "titleCard" recipe. Export cycles
   * colors by clip position; the single-clip preview always shows index 0
   * (a black card), so preview passes the clip's real timeline position here.
   */
  titleCardPaletteIndex?: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function seconds(value: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  return (Math.round(safe * 1000) / 1000).toFixed(3);
}

function clipDuration(value: number): string {
  const safe = Number.isFinite(value) ? Math.max(0.001, value) : 0.001;
  return (Math.round(safe * 1000) / 1000).toFixed(3);
}

function joinUrl(base: string, file: string): string {
  return `${base.replace(/\/+$/, "")}/${file}`;
}

function accentColor(accent: unknown): string {
  if (accent === "approve") return "#4dddaa";
  if (accent === "ink") return "#f7f9f3";
  return "#d14318";
}

function isCenter(spec: SceneSpec): boolean {
  return spec.align === "center";
}

function sceneFallbackMotion(spec: SceneSpec): VisualMotion {
  return {
    type: spec.motion ?? "zoom-in",
    focusX: 0.5,
    focusY: 0.5,
    amount: 1.15,
  };
}

function motionPosition(motion: VisualMotion): string {
  const originX = Math.min(1, Math.max(0, motion.focusX)) * 100;
  const originY = Math.min(1, Math.max(0, motion.focusY)) * 100;
  return `${originX}% ${originY}%`;
}

/** FNV-1a over a short string; deterministic and stable across machines. */
function fnv1a(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Map a seed string into [0, 1]. */
function unit(seed: string): number {
  return fnv1a(seed) / 4294967295;
}

function round(value: number, places = 2): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** `calc(50% + Nvw)` / `calc(50% - Nvw)` with a sign-safe expression. */
function calcCenter(amount: number, unitSuffix: string): string {
  const magnitude = Math.abs(round(amount, 2));
  return amount < 0
    ? `calc(50% - ${magnitude}${unitSuffix})`
    : `calc(50% + ${magnitude}${unitSuffix})`;
}

/** Drop trailing punctuation (and closing quotes/brackets) from a word. */
function trimWord(word: string): string {
  return word.replace(/[\p{P}\p{S}]+$/u, "");
}

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/* ------------------------------------------------------------------ */
/* Typographic measurement                                            */
/* ------------------------------------------------------------------ */

/** Conservative average advance of Hanken Grotesk 600 at -0.035em. */
const TITLE_ADVANCE = 0.56;
/** Advance of Geist Mono (measured against the shipped woff2: exactly 0.6em). */
const MONO_ADVANCE = 0.6;
/** Word gap as a fraction of the font size. */
const SPACE_EM = 0.28;

function wordWidth(word: string, sizePx: number, advance = TITLE_ADVANCE): number {
  return word.length * sizePx * advance;
}

function lineWidth(words: string[], sizePx: number, advance = TITLE_ADVANCE): number {
  if (words.length === 0) return 0;
  let width = (words.length - 1) * SPACE_EM * sizePx;
  for (const word of words) width += wordWidth(word, sizePx, advance);
  return width;
}

/** Greedy word wrap. Returns null when a single word cannot fit. */
function wrapWords(
  words: string[],
  maxWidthPx: number,
  sizePx: number,
  advance = TITLE_ADVANCE,
): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let rowWidth = 0;
  for (const word of words) {
    const width = wordWidth(word, sizePx, advance);
    if (width > maxWidthPx + 0.5) return null;
    const next = row.length === 0 ? width : rowWidth + SPACE_EM * sizePx + width;
    if (row.length > 0 && next > maxWidthPx + 0.5) {
      rows.push(row);
      row = [word];
      rowWidth = width;
    } else {
      row.push(word);
      rowWidth = next;
    }
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

/** Split into exactly two balanced lines when possible. */
function balancedTwoLines(
  words: string[],
  sizePx: number,
  maxWidthPx: number,
): string[] | null {
  if (words.length === 0) return [];
  if (words.length === 1) {
    return wordWidth(words[0], sizePx) <= maxWidthPx + 0.5 ? [words[0]] : null;
  }
  let best: { split: number; width: number } | null = null;
  for (let split = 1; split < words.length; split += 1) {
    const first = words.slice(0, split);
    const second = words.slice(split);
    const firstWidth = lineWidth(first, sizePx);
    const secondWidth = lineWidth(second, sizePx);
    if (firstWidth > maxWidthPx + 0.5 || secondWidth > maxWidthPx + 0.5) continue;
    const width = Math.max(firstWidth, secondWidth);
    if (!best || width < best.width) best = { split, width };
  }
  if (!best) return null;
  return [words.slice(0, best.split).join(" "), words.slice(best.split).join(" ")];
}

interface FittedLines {
  lines: string[];
  size: number;
}

/**
 * Shrink the type until `words` fit in at most `maxLines` lines no wider than
 * `maxWidthPx`. Reveal/underline use the balanced two-line split; others wrap
 * greedily. A final pass guarantees a usable size even for a single long word.
 */
function fitTitleLines(
  words: string[],
  maxLines: number,
  maxWidthPx: number,
  preferredPx: number,
  minPx: number,
): FittedLines {
  if (words.length === 0) return { lines: [], size: Math.max(minPx, preferredPx) };
  const preferred = Math.max(minPx, preferredPx);
  for (let size = Math.round(preferred); size >= Math.round(minPx); size -= 4) {
    let lines: string[] | null;
    if (maxLines === 2) {
      lines = balancedTwoLines(words, size, maxWidthPx);
    } else {
      const rows = wrapWords(words, maxWidthPx, size);
      lines = rows ? rows.map((row) => row.join(" ")) : null;
    }
    if (lines && lines.length <= maxLines) return { lines, size };
  }
  const greedy = wrapWords(words, maxWidthPx, minPx);
  if (greedy) {
    return {
      lines: greedy.slice(0, maxLines).map((row) => row.join(" ")),
      size: minPx,
    };
  }
  // One word is still too wide: keep shrinking until it fits.
  const longest = Math.max(1, ...words.map((word) => word.length));
  const size = Math.max(8, Math.floor(maxWidthPx / (longest * TITLE_ADVANCE)));
  return { lines: words.slice(0, maxLines).map((word) => word), size };
}

interface FittedRows {
  rows: string[][];
  size: number;
}

/** Shrink until wrapped rows fit both the width and an optional height. */
function fitWordRows(
  words: string[],
  maxWidthPx: number,
  preferredPx: number,
  minPx: number,
  maxHeightPx?: number,
): FittedRows {
  const preferred = Math.max(minPx, preferredPx);
  for (let size = Math.round(preferred); size >= Math.round(minPx); size -= 4) {
    const rows = wrapWords(words, maxWidthPx, size);
    if (!rows) continue;
    const height =
      rows.length * size * 1.05 + Math.max(0, rows.length - 1) * size * 0.12;
    if (maxHeightPx === undefined || height <= maxHeightPx) return { rows, size };
  }
  let size = minPx;
  const longest = Math.max(1, ...words.map((word) => word.length));
  const fitSize = Math.floor(maxWidthPx / (longest * TITLE_ADVANCE));
  if (fitSize < size) size = Math.max(10, fitSize);
  const rows = wrapWords(words, maxWidthPx, size) ?? words.map((word) => [word]);
  return { rows, size };
}

function pxInVw(px: number, width: number): number {
  return round(px / (Math.max(1, width) / 100), 2);
}

/**
 * Emit a px value measured against the composition width as viewport units.
 * The builder measures in px for determinism, but the preview iframe can be
 * smaller than the composition width; vw keeps every text recipe inside the
 * stage there too.
 */
function vw(px: number, width: number): string {
  return `${round((px / Math.max(1, width)) * 100, 3)}vw`;
}

/* ------------------------------------------------------------------ */
/* Shared recipe chrome                                               */
/* ------------------------------------------------------------------ */

const SUPPORT_SLOT = "<!--support-->";
const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "of",
  "to",
  "in",
  "on",
  "for",
  "is",
  "and",
]);

interface RecipeBase {
  index: number;
  spec: SceneSpec;
  start: number;
  width: number;
  height: number;
  portrait: boolean;
  unit: number;
  marginX: number;
  marginY: number;
  contentW: number;
  contentH: number;
  accent: string;
  center: boolean;
  supportInset: boolean;
  cardBottom: number;
  iconHtml: string;
  iconTweens: string[];
  kicker: string;
  kickerHtml: string;
  kickerSize: number;
  text: string;
  textHtml: string;
  textSize: number;
  textMaxWidth: number;
  gap: number;
  accentHtml: string;
  accentTween: string;
  titleWords: string[];
  titleRaw: string;
}

function buildRecipeBase(
  spec: SceneSpec,
  index: number,
  start: number,
  width: number,
  height: number,
  supportInset: boolean,
): RecipeBase {
  const portrait = height > width;
  const unitPx = Math.min(width, height);
  const marginX = Math.round(width * 0.07);
  const marginY = Math.round(width * 0.07);
  const contentW = Math.max(1, width - marginX * 2);
  const contentH = Math.max(1, height - marginY * 2);
  const accent = accentColor(spec.accent);
  const center = isCenter(spec);
  const kickerSize = Math.round(unitPx * 0.023);
  const textSize = Math.round(unitPx * 0.03);
  const gap = Math.round(unitPx * 0.02);
  const kicker = readText(spec.kicker);
  const titleText = readText(spec.title);
  const bodyText = readText(spec.text);
  const titleRaw = titleText || bodyText || "Redline";
  const textRaw = titleText ? bodyText : "";
  const titleWords = titleRaw.split(/\s+/).filter(Boolean);
  const cardW = portrait ? width * 0.6 : width * 0.38;
  const cardBottom = supportInset ? marginY + (cardW * 9) / 16 : marginY;
  const textMaxWidth = portrait ? contentW : Math.round(contentW * 0.72);

  const iconPx = unitPx * 0.052;
  const icon = spec.icon
    ? renderIcon(spec.icon as SceneIcon, {
        id: `clip-${index}-icon`,
        sizeVw: pxInVw(iconPx, width),
        color: accent,
      })
    : null;
  const iconHtml = icon
    ? `<div class="recipe-icon-row" style="margin-bottom:${vw(gap * 0.45, width)};">${icon.html}</div>`
    : "";
  const iconTweens = icon ? [iconTweenAt(icon.tween, start + 0.12)] : [];

  const kickerHtml = kicker
    ? `<div class="recipe-kicker" id="clip-${index}-kicker" style="font-size:${vw(kickerSize, width)};">${escapeHtml(kicker)}</div>`
    : "";
  const textHtml = textRaw
    ? `<div class="recipe-text" id="clip-${index}-copy" style="font-size:${vw(textSize, width)};max-width:${vw(textMaxWidth, width)};">${escapeHtml(textRaw)}</div>`
    : "";
  const accentOrigin = center ? "50%" : "0%";
  const accentHtml = `<div class="recipe-bar" id="clip-${index}-accent" style="width:${vw(Math.round(unitPx * 0.09), width)};height:${vw(Math.max(2, Math.round(width * 0.0035)), width)};background:${accent};transform-origin:${accentOrigin} 50%;"></div>`;
  const accentTween = `tl.fromTo("#clip-${index}-accent", { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: "power3.out" }, ${seconds(start + 0.12)});`;

  return {
    index,
    spec,
    start,
    width,
    height,
    portrait,
    unit: unitPx,
    marginX,
    marginY,
    contentW,
    contentH,
    accent,
    center,
    supportInset,
    cardBottom,
    iconHtml,
    iconTweens,
    kicker,
    kickerHtml,
    kickerSize,
    text: textRaw,
    textHtml,
    textSize,
    textMaxWidth,
    gap,
    accentHtml,
    accentTween,
    titleWords,
    titleRaw,
  };
}

function stackStyle(base: RecipeBase, extra = ""): string {
  const align = base.center ? "center" : "flex-start";
  return `left:${vw(base.marginX, base.width)};right:${vw(base.marginX, base.width)};bottom:${vw(base.marginY, base.width)};align-items:${align};text-align:${base.center ? "center" : "left"};gap:${vw(base.gap, base.width)};${extra}`;
}

function kickerTween(base: RecipeBase): string[] {
  if (!base.kicker) return [];
  return [
    `tl.fromTo("#clip-${base.index}-kicker", { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, ${seconds(base.start + 0.2)});`,
  ];
}

function copyTween(base: RecipeBase, at: number): string[] {
  if (!base.text) return [];
  return [
    `tl.fromTo("#clip-${base.index}-copy", { opacity: 0, y: 22 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, ${seconds(at)});`,
  ];
}

/* ------------------------------------------------------------------ */
/* Support images                                                     */
/* ------------------------------------------------------------------ */

interface SupportRender {
  html: string;
  tweens: string[];
  inset: boolean;
}

function renderSupport(
  spec: SceneSpec,
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
  resolveAsset: (url: string) => string,
  start: number,
): SupportRender | null {
  const url = typeof clip.supportUrl === "string" ? clip.supportUrl.trim() : "";
  if (!url) return null;
  const portrait = height > width;
  const marginX = Math.round(width * 0.07);
  const marginY = Math.round(width * 0.07);
  const inset = spec.support?.slot !== "backdrop";
  const src = escapeAttr(resolveAsset(url));

  if (!inset) {
    return {
      inset: false,
      html: `<img class="recipe-support-backdrop" id="clip-${index}-support" src="${src}" alt="" /><div class="scrim support-scrim"></div>`,
      tweens: [
        `tl.fromTo("#clip-${index}-support", { opacity: 0 }, { opacity: 1, duration: 0.5, ease: "power1.out" }, ${seconds(start + 0.05)});`,
      ],
    };
  }

  const cardW = portrait ? width * 0.6 : width * 0.38;
  const cardH = (cardW * 9) / 16;
  const rotation = round((unit(`support|${spec.title}|${spec.kicker}`) * 2 - 1) * 3, 1);
  return {
    inset: true,
    html: `<img class="recipe-support-inset" id="clip-${index}-support" src="${src}" alt="" style="top:${vw(marginY, width)};right:${vw(marginX, width)};width:${vw(Math.round(cardW), width)};height:${vw(Math.round(cardH), width)};" />`,
    tweens: [
      `tl.fromTo("#clip-${index}-support", { opacity: 0, scale: 0.92, rotation: ${rotation} }, { opacity: 1, scale: 1, rotation: ${rotation}, duration: 0.45, ease: "power3.out" }, ${seconds(start + 0.05)});`,
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Scene captions                                                     */
/* ------------------------------------------------------------------ */

type CaptionRecipe = "reveal" | "rise" | "highlight" | "typewriter";

function captionRecipe(spec: SceneSpec): CaptionRecipe {
  if (
    spec.recipe === "rise" ||
    spec.recipe === "highlight" ||
    spec.recipe === "typewriter"
  ) {
    return spec.recipe;
  }
  return "reveal";
}

interface CaptionBase {
  index: number;
  spec: SceneSpec;
  start: number;
  width: number;
  height: number;
  accent: string;
  center: boolean;
  kicker: string;
  text: string;
  gap: number;
  titleSize: number;
  textSize: number;
  kickerSize: number;
  titleMax: number;
  titleWords: string[];
  titleRaw: string;
}

function buildCaptionBase(
  spec: SceneSpec,
  index: number,
  start: number,
  width: number,
  height: number,
): CaptionBase {
  const portrait = height > width;
  const unitPx = Math.min(width, height);
  const titleText = readText(spec.title);
  const bodyText = readText(spec.text);
  const titleRaw = titleText || bodyText || "Redline";
  const titleWords = titleRaw.split(/\s+/).filter(Boolean);
  const titleMax = Math.round(width * (portrait ? 0.86 : 0.78));
  return {
    index,
    spec,
    start,
    width,
    height,
    accent: accentColor(spec.accent),
    center: isCenter(spec),
    kicker: readText(spec.kicker),
    text: titleText ? bodyText : "",
    gap: Math.round(unitPx * 0.018),
    titleSize: Math.round(unitPx * 0.095),
    textSize: Math.round(unitPx * 0.028),
    kickerSize: Math.round(unitPx * 0.021),
    titleMax,
    titleWords,
    titleRaw,
  };
}

function captionChrome(base: CaptionBase): { html: string; tweens: string[] } {
  const accentOrigin = base.center ? "50%" : "0%";
  const kicker = base.kicker
    ? `      <div class="kicker" id="clip-${base.index}-kicker" style="font-size:${vw(base.kickerSize, base.width)};">${escapeHtml(base.kicker)}</div>\n`
    : "";
  const html = `<div class="accent" id="clip-${base.index}-accent" style="background:${base.accent};transform-origin:${accentOrigin};"></div>
${kicker}`;
  const tweens = [
    `tl.fromTo("#clip-${base.index}-accent", { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: "power3.out" }, ${seconds(base.start + 0.12)});`,
  ];
  if (base.kicker) {
    tweens.push(
      `tl.fromTo("#clip-${base.index}-kicker", { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, ${seconds(base.start + 0.2)});`,
    );
  }
  return { html, tweens };
}

function captionTextTween(base: CaptionBase, at: number): string[] {
  if (!base.text) return [];
  return [
    `tl.fromTo("#clip-${base.index}-copy", { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.45, ease: "power2.out" }, ${seconds(at)});`,
  ];
}

function renderSceneCaption(
  spec: SceneSpec,
  index: number,
  start: number,
  width: number,
  height: number,
): CopyBlock {
  const base = buildCaptionBase(spec, index, start, width, height);
  const recipe = captionRecipe(spec);
  const chrome = captionChrome(base);
  const tweens = [...chrome.tweens];
  let titleHtml = "";
  let copyAt = start + 0.45;

  if (base.titleWords.length > 0) {
    const titleMaxStyle = `max-width:${vw(base.titleMax, base.width)};`;
    if (recipe === "rise") {
      const fitted = fitWordRows(
        base.titleWords.slice(0, 8),
        base.titleMax,
        Math.round(base.titleSize * 0.9),
        34,
        Math.round(base.height * 0.34),
      );
      let wordIndex = 0;
      const rows = fitted.rows
        .map(
          (row) =>
            `<div class="recipe-row" style="gap:${SPACE_EM}em;justify-content:${base.center ? "center" : "flex-start"};">${row
              .map(
                (word) =>
                  `<span class="recipe-word" id="clip-${index}-cap-word-${wordIndex++}" style="font-size:${vw(fitted.size, base.width)};">${escapeHtml(word)}</span>`,
              )
              .join("")}</div>`,
        )
        .join("");
      titleHtml = `<div class="title caption-title" style="display:flex;flex-direction:column;gap:0.12em;font-size:${vw(fitted.size, base.width)};${titleMaxStyle}">${rows}</div>`;
      let at = start + 0.2;
      for (let word = 0; word < wordIndex; word += 1) {
        tweens.push(
          `tl.fromTo("#clip-${index}-cap-word-${word}", { opacity: 0, y: 26 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out" }, ${seconds(at)});`,
        );
        at += 0.06;
      }
      copyAt = at + 0.15;
    } else if (recipe === "highlight") {
      const fitted = fitTitleLines(
        base.titleWords,
        2,
        base.titleMax,
        Math.round(base.titleSize * 0.95),
        34,
      );
      let blockIndex = 0;
      const keyColor = base.accent === "#f7f9f3" ? "#0b0d0c" : "#f7f9f3";
      const lines = fitted.lines
        .map((line) => {
          const words = line.split(/\s+/).filter(Boolean);
          const content = words
            .map((word) => {
              const key = !STOP_WORDS.has(trimWord(word).toLowerCase());
              const block = key
                ? `<span class="hl-block" id="clip-${index}-cap-hl-${blockIndex++}" style="left:-0.05em;right:-0.05em;top:0.14em;bottom:0.04em;background:${base.accent};"></span>`
                : "";
              const color = key ? ` style="color:${keyColor};"` : "";
              return `<span class="hl-word">${block}<span class="hl-text"${color}>${escapeHtml(word)}</span></span>`;
            })
            .join("");
          return `<div class="caption-hl-line" style="gap:${SPACE_EM}em;justify-content:${base.center ? "center" : "flex-start"};">${content}</div>`;
        })
        .join("");
      titleHtml = `<div class="title caption-title caption-hl" id="clip-${index}-title" style="font-size:${vw(fitted.size, base.width)};${titleMaxStyle}">${lines}</div>`;
      tweens.push(
        `tl.fromTo("#clip-${index}-title", { opacity: 0 }, { opacity: 1, duration: 0.25, ease: "power1.out" }, ${seconds(start + 0.1)});`,
      );
      let at = start + 0.3;
      for (let block = 0; block < blockIndex; block += 1) {
        tweens.push(
          `tl.fromTo("#clip-${index}-cap-hl-${block}", { scaleX: 0 }, { scaleX: 1, duration: 0.26, ease: "power2.out" }, ${seconds(at)});`,
        );
        at += 0.14;
      }
      copyAt = at + 0.1;
    } else if (recipe === "typewriter") {
      const typewriter = renderTypewriterTitle({
        index,
        idPrefix: "cap-type",
        className: "caption-title caption-type",
        text: base.titleRaw,
        preferredPx: Math.round(base.titleSize * 1.05),
        width: base.width,
        safeVw: 88,
        center: base.center,
        accent: base.accent,
        start: start + 0.2,
        duration: clampNumber(base.titleRaw.length * 0.04, 0.9, 2),
      });
      titleHtml = typewriter.html;
      tweens.push(...typewriter.tweens);
      copyAt = typewriter.end + 0.15;
    } else {
      const fitted = fitTitleLines(
        base.titleWords,
        2,
        base.titleMax,
        base.titleSize,
        34,
      );
      const lines = fitted.lines
        .map(
          (line, lineIndex) =>
            `<div class="mask"><span class="mask-inner" id="clip-${index}-cap-line-${lineIndex}" style="font-size:${vw(fitted.size, base.width)};">${escapeHtml(line)}</span></div>`,
        )
        .join("");
      titleHtml = `<div class="title caption-title" style="font-size:${vw(fitted.size, base.width)};${titleMaxStyle}">${lines}</div>`;
      const at = start + 0.26;
      fitted.lines.forEach((_, lineIndex) => {
        tweens.push(
          `tl.fromTo("#clip-${index}-cap-line-${lineIndex}", { yPercent: 110 }, { yPercent: 0, duration: 0.5, ease: "power3.out" }, ${seconds(at + lineIndex * 0.12)});`,
        );
      });
      copyAt = at + fitted.lines.length * 0.12 + 0.2;
    }
  }

  tweens.push(...captionTextTween(base, copyAt));

  const textHtml = base.text
    ? `      <div class="text" id="clip-${index}-copy" style="font-size:${vw(base.textSize, base.width)};max-width:${vw(base.titleMax, base.width)};">${escapeHtml(base.text)}</div>\n`
    : "";
  const html = `<div class="scrim"></div>
    <div class="copy" style="align-items:${base.center ? "center" : "flex-start"};text-align:${base.center ? "center" : "left"};gap:${vw(base.gap, base.width)};">
${chrome.html}      ${titleHtml}
${textHtml}    </div>`;
  return { html, tweens };
}

/**
 * Typewriter layout. The title is sized so the whole phrase fits the safe
 * width as one line; a phrase that would fall under the readable floor is
 * split into two balanced lines instead, each sized to the same safe width.
 */
const TYPE_MAX_VW = 9;
const TYPE_FLOOR_VW = 2.4;
/** Absolute floor for unbreakable words; overflowing is worse than small type. */
const TYPE_MIN_VW = 1.2;
const TYPE_LINE_HEIGHT = 1.16;

interface TypewriterLayout {
  lines: string[];
  fontVw: number;
  widthsVw: number[];
  blockVw: number;
  lineHeightVw: number;
}

function typewriterFontVw(
  chars: number,
  preferredVw: number,
  safeVw: number,
): number {
  return Math.min(preferredVw, safeVw / Math.max(1, chars * MONO_ADVANCE));
}

/** Split a phrase into two lines with the most even character counts. */
function splitTwoLineText(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 2) return [text];
  let bestSplit = 1;
  let bestWidth = Number.POSITIVE_INFINITY;
  for (let split = 1; split < words.length; split += 1) {
    const first = words.slice(0, split).join(" ").length;
    const second = words.slice(split).join(" ").length;
    const width = Math.max(first, second);
    if (width < bestWidth) {
      bestWidth = width;
      bestSplit = split;
    }
  }
  return [words.slice(0, bestSplit).join(" "), words.slice(bestSplit).join(" ")];
}

function layoutTypewriter(
  raw: string,
  preferredPx: number,
  width: number,
  safeVw: number,
): TypewriterLayout {
  const text = raw.replace(/\s+/g, " ").trim() || "Redline";
  const preferredVw = Math.min(
    TYPE_MAX_VW,
    (preferredPx / Math.max(1, width)) * 100,
  );
  const oneLine = typewriterFontVw(text.length, preferredVw, safeVw);
  let lines: string[];
  let fontVw: number;
  if (oneLine >= TYPE_FLOOR_VW || !text.includes(" ")) {
    lines = [text];
    fontVw = oneLine;
  } else {
    lines = splitTwoLineText(text);
    fontVw = Math.min(
      ...lines.map((line) => typewriterFontVw(line.length, preferredVw, safeVw)),
    );
  }
  fontVw = round(Math.max(TYPE_MIN_VW, fontVw), 3);
  const widthsVw = lines.map(
    (line) => round(line.length * MONO_ADVANCE * fontVw, 3),
  );
  return {
    lines,
    fontVw,
    widthsVw,
    blockVw: Math.max(...widthsVw),
    lineHeightVw: round(fontVw * TYPE_LINE_HEIGHT, 3),
  };
}

interface TypewriterRender {
  html: string;
  tweens: string[];
  /** Absolute time the last character is revealed. */
  end: number;
}

/**
 * One shared typewriter renderer for scene captions and motion clips. Lines
 * reveal sequentially with a clip-path whose steps match the character count;
 * the caret walks across each line and jumps to the next. All geometry is in
 * vw so the preview iframe and export match at any stage size.
 */
function renderTypewriterTitle(params: {
  index: number;
  idPrefix: string;
  className: string;
  text: string;
  preferredPx: number;
  width: number;
  safeVw: number;
  center: boolean;
  accent: string;
  start: number;
  duration: number;
}): TypewriterRender {
  const layout = layoutTypewriter(
    params.text,
    params.preferredPx,
    params.width,
    params.safeVw,
  );
  const lineMargin = params.center ? "margin-left:auto;margin-right:auto;" : "";
  const lineHtml = layout.lines
    .map(
      (line, lineIndex) =>
        `<div class="type-line" id="clip-${params.index}-${params.idPrefix}-${lineIndex}" style="width:${line.length}ch;${lineMargin}">${escapeHtml(line)}</div>`,
    )
    .join("");
  const lineOffsets = layout.lines.map((_, lineIndex) =>
    params.center
      ? round((layout.blockVw - layout.widthsVw[lineIndex]) / 2, 3)
      : 0,
  );
  const caretWidthVw = round(Math.max(0.06, layout.fontVw * 0.08), 3);
  const caretHeightVw = round(layout.fontVw * 0.84, 3);
  const caretTop = (lineIndex: number) =>
    round(lineIndex * layout.lineHeightVw + layout.fontVw * 0.12, 3);
  const caretHtml = `<span class="caret" id="clip-${params.index}-caret" style="left:0;top:0;width:${caretWidthVw}vw;height:${caretHeightVw}vw;background:${params.accent};"></span>`;
  const html = `<div class="title ${params.className}" id="clip-${params.index}-title" style="position:relative;width:${layout.blockVw}vw;max-width:${params.safeVw}vw;font-family:'Geist Mono',ui-monospace,monospace;font-size:${layout.fontVw}vw;line-height:${TYPE_LINE_HEIGHT};${params.center ? "margin-left:auto;margin-right:auto;" : ""}">${lineHtml}${caretHtml}</div>`;

  const totalChars =
    layout.lines.reduce((sum, line) => sum + line.length, 0) || 1;
  const spans = layout.lines.map((line) =>
    Math.max(0.18, params.duration * (line.length / totalChars)),
  );
  const tweens: string[] = [
    `tl.set("#clip-${params.index}-caret", { x: "${lineOffsets[0]}vw", y: "${caretTop(0)}vw" }, 0);`,
  ];
  let at = params.start;
  layout.lines.forEach((line, lineIndex) => {
    const span = spans[lineIndex];
    const steps = clampNumber(line.length, 4, 80);
    if (lineIndex > 0) {
      tweens.push(
        `tl.set("#clip-${params.index}-caret", { x: "${lineOffsets[lineIndex]}vw", y: "${caretTop(lineIndex)}vw" }, ${seconds(at)});`,
      );
    }
    tweens.push(
      `tl.fromTo("#clip-${params.index}-${params.idPrefix}-${lineIndex}", { clipPath: "inset(0% 100% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", duration: ${round(span, 3)}, ease: "steps(${steps})" }, ${seconds(at)});`,
    );
    const endX = round(
      lineOffsets[lineIndex] +
        layout.widthsVw[lineIndex] +
        layout.fontVw * 0.06,
      3,
    );
    tweens.push(
      `tl.fromTo("#clip-${params.index}-caret", { x: "${lineOffsets[lineIndex]}vw" }, { x: "${endX}vw", duration: ${round(span, 3)}, ease: "steps(${steps})" }, ${seconds(at)});`,
    );
    at += span;
  });
  tweens.push(
    `tl.to("#clip-${params.index}-caret", { opacity: 0, duration: 0.5, repeat: -1, yoyo: true, ease: "steps(1)" }, ${seconds(params.start)});`,
  );
  return { html, tweens, end: at };
}

/* ------------------------------------------------------------------ */
/* Motion recipes                                                     */
/* ------------------------------------------------------------------ */

function renderRevealClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
  supportInset: boolean,
): CopyBlock {
  const base = buildRecipeBase(clip.spec, index, clip.start, width, height, supportInset);
  const fitted = fitTitleLines(
    base.titleWords,
    2,
    base.contentW,
    Math.round(base.unit * 0.16),
    40,
  );
  const lines = fitted.lines
    .map(
      (line, lineIndex) =>
        `<div class="mask"><span class="mask-inner" id="clip-${index}-line-${lineIndex}" style="font-size:${vw(fitted.size, width)};">${escapeHtml(line)}</span></div>`,
    )
    .join("");
  const title = lines
    ? `<div class="recipe-title" style="display:flex;flex-direction:column;gap:0.08em;font-size:${vw(fitted.size, width)};${base.center ? "align-items:center;" : ""}">${lines}</div>`
    : "";
  const html = `<div class="recipe-stack" style="${stackStyle(base)}">
${base.iconHtml}${base.accentHtml}
${base.kickerHtml}
${title}
${base.textHtml}
    </div>`;

  const tweens = [...base.iconTweens, base.accentTween, ...kickerTween(base)];
  const at = clip.start + 0.28;
  fitted.lines.forEach((_, lineIndex) => {
    tweens.push(
      `tl.fromTo("#clip-${index}-line-${lineIndex}", { yPercent: 110 }, { yPercent: 0, duration: 0.5, ease: "power3.out" }, ${seconds(at + lineIndex * 0.12)});`,
    );
  });
  tweens.push(
    ...copyTween(base, at + fitted.lines.length * 0.12 + 0.2),
  );
  return { html, tweens };
}

function renderRiseClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
  supportInset: boolean,
): CopyBlock {
  const base = buildRecipeBase(clip.spec, index, clip.start, width, height, supportInset);
  const words = base.titleWords.slice(0, 8);
  const count = Math.max(1, words.length);
  // ~7vw for a single word, tapering as the sentence grows; fitWordRows then
  // shrinks further when the wrapped block would not fit the safe area.
  const factors = [1, 0.92, 0.84, 0.77, 0.71, 0.66, 0.61, 0.57];
  const preferred = base.unit * 0.124 * factors[Math.min(7, count - 1)];
  const reserved =
    (base.iconHtml ? base.unit * 0.052 + base.gap * 0.6 : 0) +
    (base.kicker ? base.kickerSize * 1.4 + base.gap : 0) +
    (base.text ? base.textSize * 2.8 + base.gap : 0) +
    base.gap * 2;
  const available = base.supportInset
    ? height - base.marginY - base.cardBottom - reserved
    : base.contentH - reserved;
  const fitted = fitWordRows(words, base.contentW, preferred, 34, Math.max(60, available));
  let wordIndex = 0;
  const rows = fitted.rows
    .map(
      (row) =>
        `<div class="recipe-row" style="gap:${SPACE_EM}em;justify-content:${base.center ? "center" : "flex-start"};">${row
          .map(
            (word) =>
              `<span class="recipe-word" id="clip-${index}-rise-word-${wordIndex++}" style="font-size:${vw(fitted.size, width)};">${escapeHtml(word)}</span>`,
          )
          .join("")}</div>`,
    )
    .join("");
  const title = `<div class="recipe-title" style="display:flex;flex-direction:column;gap:0.12em;font-size:${vw(fitted.size, width)};${base.center ? "align-items:center;" : ""}">${rows}</div>`;
  const top = base.supportInset ? base.cardBottom + base.gap : base.marginY;
  const html = `<div class="recipe-stack" style="left:${vw(base.marginX, width)};right:${vw(base.marginX, width)};top:${vw(top, width)};bottom:${vw(base.marginY, width)};align-items:${base.center ? "center" : "flex-start"};text-align:${base.center ? "center" : "left"};justify-content:center;gap:${vw(base.gap, width)};">
${base.iconHtml}${base.kickerHtml}
${title}
${base.textHtml}
    </div>`;

  const tweens = [...base.iconTweens, ...kickerTween(base)];
  let at = clip.start + 0.2;
  for (let word = 0; word < wordIndex; word += 1) {
    tweens.push(
      `tl.fromTo("#clip-${index}-rise-word-${word}", { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.45, ease: "power2.out" }, ${seconds(at)});`,
    );
    at += 0.08;
  }
  tweens.push(...copyTween(base, at + 0.2));
  return { html, tweens };
}

interface HighlightWord {
  word: string;
  key: boolean;
}

function highlightWords(line: string): HighlightWord[] {
  return line
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => ({
      word,
      key: !STOP_WORDS.has(trimWord(word).toLowerCase()),
    }));
}

function renderHighlightBlocks(
  index: number,
  lines: string[],
  accent: string,
  center: boolean,
): { html: string; blockCount: number } {
  let blockIndex = 0;
  // An ink block is near-white, so the key word above it must go dark.
  const keyColor = accent === "#f7f9f3" ? "#0b0d0c" : "#f7f9f3";
  const html = lines
    .map((line) => {
      const words = highlightWords(line);
      const content = words
        .map(({ word, key }) => {
          const block = key
            ? `<span class="hl-block" id="clip-${index}-hl-${blockIndex++}" style="left:-0.05em;right:-0.05em;top:0.14em;bottom:0.04em;background:${accent};"></span>`
            : "";
          const color = key ? ` style="color:${keyColor};"` : "";
          return `<span class="hl-word">${block}<span class="hl-text"${color}>${escapeHtml(word)}</span></span>`;
        })
        .join("");
      return `<div class="hl-line" style="gap:${SPACE_EM}em;justify-content:${center ? "center" : "flex-start"};">${content}</div>`;
    })
    .join("");
  return { html, blockCount: blockIndex };
}

function renderHighlightClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
  supportInset: boolean,
): CopyBlock {
  const base = buildRecipeBase(clip.spec, index, clip.start, width, height, supportInset);
  const fitted = fitTitleLines(
    base.titleWords,
    2,
    base.contentW,
    Math.round(base.unit * 0.13),
    40,
  );
  const blocks = renderHighlightBlocks(index, fitted.lines, base.accent, base.center);
  const title = blocks.html
    ? `<div class="recipe-title hl-lines" id="clip-${index}-title" style="display:flex;flex-direction:column;gap:0.08em;font-size:${vw(fitted.size, width)};${base.center ? "align-items:center;" : ""}">${blocks.html}</div>`
    : "";
  const html = `<div class="recipe-stack" style="${stackStyle(base)}">
${base.iconHtml}${base.accentHtml}
${base.kickerHtml}
${title}
${base.textHtml}
    </div>`;

  const tweens = [...base.iconTweens, base.accentTween, ...kickerTween(base)];
  if (title) {
    tweens.push(
      `tl.fromTo("#clip-${index}-title", { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "power1.out" }, ${seconds(clip.start + 0.1)});`,
    );
  }
  let at = clip.start + 0.35;
  for (let block = 0; block < blocks.blockCount; block += 1) {
    tweens.push(
      `tl.fromTo("#clip-${index}-hl-${block}", { scaleX: 0 }, { scaleX: 1, duration: 0.28, ease: "power2.out" }, ${seconds(at)});`,
    );
    at += 0.18;
  }
  tweens.push(...copyTween(base, Math.max(at, clip.start + 0.6) + 0.15));
  return { html, tweens };
}

function renderUnderlineClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
  supportInset: boolean,
): CopyBlock {
  const base = buildRecipeBase(clip.spec, index, clip.start, width, height, supportInset);
  const fitted = fitTitleLines(
    base.titleWords,
    2,
    base.contentW,
    Math.round(base.unit * 0.15),
    40,
  );
  const lines = fitted.lines
    .map(
      (line, lineIndex) =>
        `<div class="underline-line" id="clip-${index}-line-${lineIndex}" style="font-size:${vw(fitted.size, width)};">${escapeHtml(line)}</div>`,
    )
    .join("");
  const lastLine = fitted.lines[fitted.lines.length - 1] ?? "";
  const underlineWidth = Math.min(
    base.contentW,
    Math.max(60, Math.round(lastLine.length * fitted.size * TITLE_ADVANCE)),
  );
  const underlineHeight = Math.max(8, Math.round(fitted.size * 0.16));
  const wave = underlineHeight;
  const underlinePath = `M ${round(underlineWidth * 0.015, 1)} ${round(wave * 0.7, 1)} C ${round(underlineWidth * 0.18, 1)} ${round(wave * 0.3, 1)}, ${round(underlineWidth * 0.34, 1)} ${round(wave * 0.8, 1)}, ${round(underlineWidth * 0.52, 1)} ${round(wave * 0.55, 1)} S ${round(underlineWidth * 0.82, 1)} ${round(wave * 0.7, 1)}, ${round(underlineWidth * 0.985, 1)} ${round(wave * 0.3, 1)}`;
  const underline = lastLine
    ? `<div class="underline-wrap" style="width:${vw(underlineWidth, width)};height:${vw(underlineHeight, width)};margin-top:0.05em;">
      <svg class="underline-svg" viewBox="0 0 ${underlineWidth} ${underlineHeight}" width="100%" height="100%" aria-hidden="true"><path id="clip-${index}-underline" d="${underlinePath}" pathLength="1" fill="none" stroke="${base.accent}" stroke-width="3" stroke-linecap="round" style="stroke-dasharray:1 1.2;stroke-dashoffset:1.1;" /></svg>
    </div>`
    : "";
  const title = lines
    ? `<div class="recipe-title" style="display:flex;flex-direction:column;gap:0.02em;font-size:${vw(fitted.size, width)};${base.center ? "align-items:center;" : ""}">${lines}${underline}</div>`
    : "";
  const html = `<div class="recipe-stack" style="${stackStyle(base)}">
${base.iconHtml}${base.accentHtml}
${base.kickerHtml}
${title}
${base.textHtml}
    </div>`;

  const tweens = [...base.iconTweens, base.accentTween, ...kickerTween(base)];
  const at = clip.start + 0.22;
  fitted.lines.forEach((_, lineIndex) => {
    tweens.push(
      `tl.fromTo("#clip-${index}-line-${lineIndex}", { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 0.45, ease: "power2.out" }, ${seconds(at + lineIndex * 0.1)});`,
    );
  });
  const drawAt = at + fitted.lines.length * 0.1 + 0.25;
  if (underline) {
    tweens.push(
      `tl.fromTo("#clip-${index}-underline", { strokeDashoffset: 1.1 }, { strokeDashoffset: 0, duration: 0.5, ease: "power2.inOut" }, ${seconds(drawAt)});`,
    );
  }
  tweens.push(...copyTween(base, drawAt + 0.25));
  return { html, tweens };
}

function renderTypewriterClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
  supportInset: boolean,
): CopyBlock {
  const base = buildRecipeBase(clip.spec, index, clip.start, width, height, supportInset);
  const typewriter = renderTypewriterTitle({
    index,
    idPrefix: "type",
    className: "typewriter-title",
    text: base.titleRaw,
    preferredPx: Math.round(base.unit * 0.1),
    width,
    safeVw: round((base.contentW / base.width) * 100, 2),
    center: base.center,
    accent: base.accent,
    start: clip.start + 0.2,
    duration: clampNumber(base.titleRaw.length * 0.045, 0.9, 2.2),
  });
  const html = `<div class="recipe-stack" style="${stackStyle(base)}">
${base.iconHtml}${base.accentHtml}
${base.kickerHtml}
${typewriter.html}
${base.textHtml}
    </div>`;

  const tweens = [
    ...base.iconTweens,
    base.accentTween,
    ...kickerTween(base),
    ...typewriter.tweens,
    ...copyTween(base, typewriter.end + 0.15),
  ];
  return { html, tweens };
}

interface ParsedCount {
  prefix: string;
  suffix: string;
  value: number;
  decimals: number;
  displayChars: number;
  remaining: string;
}

function parseCount(title: string): ParsedCount | null {
  const match = title.match(/([-+]?\$?\s?\d[\d,]*(?:\.\d+)?\s?%?)/);
  if (!match || match.index === undefined) return null;
  const token = match[1].trim();
  const leading = token.match(/^[^\d]*/)?.[0] ?? "";
  const trailing = token.match(/[^\d]*$/)?.[0] ?? "";
  const numeric = token
    .replace(leading, "")
    .replace(trailing, "")
    .replace(/,/g, "");
  const value = Number.parseFloat(numeric);
  if (!Number.isFinite(value)) return null;
  const decimals = numeric.includes(".") ? numeric.split(".")[1].length : 0;
  const before = title.slice(0, match.index);
  const after = title.slice(match.index + match[1].length);
  const remaining = `${before} ${after}`.replace(/\s+/g, " ").trim();
  const prefix = leading.trim();
  const suffix = trailing.trim();
  const valueText = formatCount(value, decimals);
  return {
    prefix,
    suffix,
    value,
    decimals,
    displayChars: prefix.length + valueText.length + suffix.length,
    remaining,
  };
}

function formatCount(value: number, decimals: number): string {
  const fixed = Math.abs(value).toFixed(decimals);
  const [whole, fraction] = fixed.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction ? `${grouped}.${fraction}` : grouped;
}

function countFormatterExpression(variable: string, decimals: number): string {
  if (decimals <= 0) {
    return `function(){var s=String(Math.round(${variable}.v));document.getElementById("__ID__").textContent=s.replace(/\\B(?=(\\d{3})+(?!\\d))/g,",");}`;
  }
  return `function(){var f=${variable}.v.toFixed(${decimals});var p=f.split(".");p[0]=p[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g,",");document.getElementById("__ID__").textContent=p.join(".");}`;
}

function renderCountClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
  supportInset: boolean,
): CopyBlock | null {
  const base = buildRecipeBase(clip.spec, index, clip.start, width, height, supportInset);
  const parsed = parseCount(base.titleRaw);
  if (!parsed) return null;

  const factor =
    parsed.displayChars <= 3
      ? 0.22
      : parsed.displayChars <= 5
        ? 0.2
        : parsed.displayChars <= 7
          ? 0.17
          : 0.15;
  let numberSize = Math.min(
    width * factor,
    base.contentW / Math.max(1, parsed.displayChars * 0.6),
  );
  numberSize = Math.max(base.unit * 0.1, Math.round(numberSize));
  if (parsed.displayChars * numberSize * 0.6 > base.contentW) {
    numberSize = Math.floor(base.contentW / (parsed.displayChars * 0.6));
  }
  const affixSize = Math.round(numberSize * 0.5);
  const kickerLine = parsed.remaining || base.kicker;
  const kickerHtml = kickerLine
    ? `<div class="recipe-kicker" id="clip-${index}-kicker" style="font-size:${vw(base.kickerSize, width)};">${escapeHtml(kickerLine)}</div>`
    : "";
  const numberHtml = `<div class="count-line" style="display:flex;align-items:baseline;justify-content:${base.center ? "center" : "flex-start"};line-height:0.9;font-size:${vw(numberSize, width)};">
${parsed.prefix ? `<span class="count-affix" style="font-size:${vw(affixSize, width)};">${escapeHtml(parsed.prefix)}</span>` : ""}<span class="count-num" id="clip-${index}-count" style="font-size:${vw(numberSize, width)};color:${base.accent};">${formatCount(0, parsed.decimals)}</span>${parsed.suffix ? `<span class="count-affix" style="font-size:${vw(affixSize, width)};">${escapeHtml(parsed.suffix)}</span>` : ""}
    </div>`;
  const title = `<div class="recipe-title" style="display:flex;flex-direction:column;gap:${vw(base.gap * 0.4, width)};${base.center ? "align-items:center;" : ""}">
${kickerHtml}
${numberHtml}
    </div>`;
  const html = `<div class="recipe-stack" style="${stackStyle(base)}">
${base.iconHtml}${base.accentHtml}
${title}
${base.textHtml}
    </div>`;

  const tweens = [...base.iconTweens, base.accentTween, ...kickerTween(base)];
  if (kickerLine && !base.kicker) {
    tweens.push(
      `tl.fromTo("#clip-${index}-kicker", { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, ${seconds(clip.start + 0.2)});`,
    );
  }
  const variable = `count${index}`;
  const duration = clampNumber(clip.duration * 0.7, 1.2, 2.4);
  const formatter = countFormatterExpression(variable, parsed.decimals).replace(
    "__ID__",
    `clip-${index}-count`,
  );
  tweens.push(
    `var ${variable}={v:0};tl.fromTo(${variable},{v:0},{v:${round(parsed.value, 4)},duration:${round(duration, 2)},ease:"power2.out",onUpdate:${formatter}},${seconds(clip.start + 0.25)});`,
  );
  tweens.push(...copyTween(base, clip.start + 0.25 + duration + 0.1));
  return { html, tweens };
}

const SPLIT_LINE_HEIGHT = 1.02;
const SPLIT_LINE_GAP_EM = 0.04;

/** Height of the split header (icon, kicker, REDLINE label) in px. */
function splitHeaderHeight(base: RecipeBase, maxWidthPx: number): number {
  const rows: number[] = [];
  if (base.iconHtml) rows.push(base.unit * 0.052 + base.gap * 0.45);
  if (base.kicker) {
    rows.push(
      estimateMonoLines(base.kicker, maxWidthPx, base.kickerSize) *
        base.kickerSize *
        1.3,
    );
  }
  rows.push(base.kickerSize * 0.9 * 1.2);
  const gaps = Math.max(0, rows.length - 1) * base.gap * 0.4;
  return rows.reduce((sum, row) => sum + row, 0) + gaps;
}

function estimateMonoLines(text: string, maxWidthPx: number, sizePx: number): number {
  if (!text) return 0;
  // Advance plus the 0.16em kicker tracking.
  const perLine = Math.max(
    1,
    Math.floor(maxWidthPx / Math.max(1, sizePx * (MONO_ADVANCE + 0.16))),
  );
  return Math.max(1, Math.ceil(text.length / perLine));
}

function estimateTextLines(text: string, maxWidthPx: number, sizePx: number): number {
  if (!text) return 0;
  const perLine = Math.max(1, Math.floor(maxWidthPx / Math.max(1, sizePx * 0.52)));
  return Math.max(1, Math.ceil(text.length / perLine));
}

/**
 * Shrink until the wrapped rows fit both the column width and the height
 * budget; used by the split so its title can never reach the divider or the
 * bottom of the stage.
 */
function fitLinesInBox(
  words: string[],
  maxLines: number,
  maxWidthPx: number,
  maxHeightPx: number,
  preferredPx: number,
  minPx: number,
): FittedLines {
  if (words.length === 0) {
    return { lines: [], size: Math.max(minPx, preferredPx) };
  }
  const preferred = Math.max(minPx, preferredPx);
  const heightOf = (count: number, size: number) =>
    count * size * SPLIT_LINE_HEIGHT +
    Math.max(0, count - 1) * size * SPLIT_LINE_GAP_EM;
  for (let size = Math.round(preferred); size >= Math.round(minPx); size -= 4) {
    const rows = wrapWords(words, maxWidthPx, size);
    if (!rows || rows.length > maxLines) continue;
    if (heightOf(rows.length, size) <= maxHeightPx) {
      return { lines: rows.map((row) => row.join(" ")), size };
    }
  }
  let size = minPx;
  let rows = wrapWords(words, maxWidthPx, size);
  while (
    (!rows || rows.length > maxLines || heightOf(rows.length, size) > maxHeightPx) &&
    size > 18
  ) {
    size -= 4;
    const next = wrapWords(words, maxWidthPx, size);
    if (next) rows = next;
  }
  const fallback =
    rows ?? fitTitleLines(words, maxLines, maxWidthPx, preferred, minPx).lines.map(
      (line) => line.split(/\s+/).filter(Boolean),
    );
  return {
    lines: fallback.slice(0, maxLines).map((row) => row.join(" ")),
    size,
  };
}

function renderSplitClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
  supportInset: boolean,
): CopyBlock {
  const base = buildRecipeBase(clip.spec, index, clip.start, width, height, supportInset);
  const portrait = base.portrait;
  const splitBottom = Math.max(base.marginY, Math.round(height * 0.08));
  const columnHeight = Math.max(120, height - base.marginY - splitBottom);
  // Explicit columns: the title never gets wider than 46vw in 16:9.
  const titleColumnPx = portrait ? base.contentW : Math.floor(width * 0.46);
  const headerHeight = splitHeaderHeight(base, titleColumnPx);
  let titleBudget = columnHeight - headerHeight - base.gap;
  if (portrait) {
    const dividerBlock =
      Math.max(2, Math.round(width * 0.0035)) + base.gap * 0.8 * 2;
    const textHeight =
      estimateTextLines(base.text, base.contentW, base.textSize) *
      base.textSize *
      1.35;
    titleBudget = columnHeight - headerHeight - dividerBlock - textHeight - base.gap;
  }
  const fitted = fitLinesInBox(
    base.titleWords,
    3,
    titleColumnPx,
    Math.max(80, titleBudget),
    Math.round(base.unit * 0.11),
    38,
  );
  const lines = fitted.lines
    .map(
      (line, lineIndex) =>
        `<div class="split-line" id="clip-${index}-split-line-${lineIndex}" style="font-size:${vw(fitted.size, width)};">${escapeHtml(line)}</div>`,
    )
    .join("");
  const title = `<div class="recipe-title split-title" style="display:flex;flex-direction:column;gap:${SPLIT_LINE_GAP_EM}em;max-width:${vw(titleColumnPx, width)};font-size:${vw(fitted.size, width)};${base.center ? "align-items:center;text-align:center;" : ""}">${lines}</div>`;
  const label = `<div class="split-label" id="clip-${index}-label" style="font-size:${vw(Math.round(base.kickerSize * 0.9), width)};"><span class="split-dot" style="width:${vw(Math.round(base.kickerSize * 0.42), width)};height:${vw(Math.round(base.kickerSize * 0.42), width)};background:${base.accent};"></span>REDLINE</div>`;
  const header = `<div class="split-header" style="display:flex;flex-direction:column;gap:${vw(base.gap * 0.4, width)};${portrait && supportInset ? "max-width:40vw;" : ""}">
${base.iconHtml}${base.kickerHtml}
${label}
    </div>`;
  const copyMaxPx = portrait
    ? base.contentW
    : Math.round(base.contentW * 0.36);
  const text = base.text
    ? `<div class="recipe-text split-copy" id="clip-${index}-copy" style="font-size:${vw(base.textSize, width)};max-width:${vw(copyMaxPx, width)};">${escapeHtml(base.text)}</div>`
    : "";

  const dividerPx = Math.max(2, Math.round(width * 0.0035));
  let html: string;
  let dividerTween: string;
  if (portrait) {
    html = `<div class="recipe-stack" style="left:${vw(base.marginX, width)};right:${vw(base.marginX, width)};top:${vw(base.marginY, width)};bottom:${vw(splitBottom, width)};align-items:${base.center ? "center" : "flex-start"};text-align:${base.center ? "center" : "left"};">
${header}
      <div style="flex:1;"></div>
${title}
      <div class="split-divider" id="clip-${index}-divider" style="width:${vw(Math.round(base.unit * 0.14), width)};height:${vw(dividerPx, width)};background:${base.accent};transform-origin:left center;margin:${vw(base.gap * 0.8, width)} 0;"></div>
${text}
    </div>`;
    dividerTween = `tl.fromTo("#clip-${index}-divider", { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: "power3.out" }, ${seconds(clip.start + 0.2)});`;
  } else {
    html = `<div class="recipe-stack" style="left:${vw(base.marginX, width)};right:${vw(base.marginX, width)};top:${vw(base.marginY, width)};bottom:${vw(splitBottom, width)};flex-direction:row;align-items:stretch;gap:${vw(base.gap, width)};">
      <div class="split-left" style="flex:0 0 ${vw(titleColumnPx, width)};max-width:${vw(titleColumnPx, width)};display:flex;flex-direction:column;min-width:0;">
${header}
        <div style="flex:1;"></div>
${title}
      </div>
      <div class="split-divider" id="clip-${index}-divider" style="flex:0 0 ${vw(dividerPx, width)};background:${base.accent};transform-origin:center top;align-self:stretch;"></div>
      <div class="split-right" style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;min-width:0;">
${text}
      </div>
    </div>`;
    dividerTween = `tl.fromTo("#clip-${index}-divider", { scaleY: 0 }, { scaleY: 1, duration: 0.5, ease: "power3.out" }, ${seconds(clip.start + 0.2)});`;
  }

  const tweens = [...base.iconTweens, ...kickerTween(base)];
  tweens.push(dividerTween);
  tweens.push(
    `tl.fromTo("#clip-${index}-label", { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out" }, ${seconds(clip.start + 0.24)});`,
  );
  fitted.lines.forEach((_, lineIndex) => {
    const from = lineIndex % 2 === 0 ? -12 : 12;
    tweens.push(
      `tl.fromTo("#clip-${index}-split-line-${lineIndex}", { opacity: 0, xPercent: ${from} }, { opacity: 1, xPercent: 0, duration: 0.5, ease: "power3.out" }, ${seconds(clip.start + 0.28 + lineIndex * 0.1)});`,
    );
  });
  tweens.push(...copyTween(base, clip.start + 0.28 + fitted.lines.length * 0.1 + 0.2));
  return { html, tweens };
}

/* ------------------------------------------------------------------ */
/* Existing treatments                                                */
/* ------------------------------------------------------------------ */

interface CopyBlock {
  html: string;
  tweens: string[];
}

function renderCopyBlock(index: number, spec: SceneSpec, start: number): CopyBlock {
  const align = isCenter(spec) ? "center" : "flex-start";
  const textAlign = isCenter(spec) ? "center" : "left";
  const accentOrigin = isCenter(spec) ? "50%" : "0%";
  const accent = accentColor(spec.accent);

  const kicker = typeof spec.kicker === "string" && spec.kicker ? escapeHtml(spec.kicker) : "";
  const title = typeof spec.title === "string" && spec.title ? escapeHtml(spec.title) : "";
  const copy = typeof spec.text === "string" && spec.text ? escapeHtml(spec.text) : "";

  const html = `    <div class="scrim"></div>
    <div class="copy" style="align-items: ${align}; text-align: ${textAlign};">
      <div class="accent" id="clip-${index}-accent" style="background: ${accent}; transform-origin: ${accentOrigin};"></div>
${kicker ? `      <div class="kicker" id="clip-${index}-kicker">${kicker}</div>\n` : ""}${title ? `      <div class="title" id="clip-${index}-title">${title}</div>\n` : ""}${copy ? `      <div class="text" id="clip-${index}-copy">${copy}</div>\n` : ""}    </div>`;

  const tweens = [
    `tl.fromTo("#clip-${index}-accent", { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: "power3.out" }, ${seconds(start + 0.12)});`,
  ];
  if (kicker) {
    tweens.push(
      `tl.fromTo("#clip-${index}-kicker", { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, ${seconds(start + 0.2)});`,
    );
  }
  if (title) {
    tweens.push(
      `tl.fromTo("#clip-${index}-title", { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 0.65, ease: "power3.out" }, ${seconds(start + 0.3)});`,
    );
  }
  if (copy) {
    tweens.push(
      `tl.fromTo("#clip-${index}-copy", { opacity: 0, y: 22 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, ${seconds(start + 0.5)});`,
    );
  }

  return { html, tweens };
}

function renderSceneClip(
  clip: Extract<CompositionClip, { kind: "scene" }>,
  index: number,
  resolveAsset: (url: string) => string,
  width: number,
  height: number,
): CopyBlock {
  const motion = clip.motion ?? sceneFallbackMotion(clip.spec);
  const frames = motionFrames(motion);
  const copy = renderSceneCaption(clip.spec, index, clip.start, width, height);
  const html = `  <div class="clip scene" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="__DUR_${index}__" data-track-index="0">
    <img class="scene-image" id="clip-${index}-image" src="${escapeAttr(resolveAsset(clip.imageUrl))}" alt="" style="transform-origin: ${motionPosition(motion)};" />
${copy.html}
  </div>`;

  const tweens = [
    `tl.fromTo("#clip-${index}-image", { scale: ${frames.fromScale}, xPercent: ${frames.fromX}, yPercent: ${frames.fromY} }, { scale: ${frames.toScale}, xPercent: ${frames.toX}, yPercent: ${frames.toY}, duration: ${clipDuration(clip.duration)}, ease: "none" }, ${seconds(clip.start)});`,
    ...copy.tweens,
  ];
  return { html, tweens };
}

function renderMotionCardClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
): CopyBlock {
  const copy = renderCopyBlock(index, clip.spec, clip.start);
  const html = `  <div class="clip scene" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="__DUR_${index}__" data-track-index="0">
${SUPPORT_SLOT}
${copy.html}
  </div>`;
  return { html, tweens: copy.tweens };
}


function renderMotionClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
  resolveAsset: (url: string) => string,
  titleCardPaletteIndex?: number,
): CopyBlock {
  const recipe = clip.spec.recipe ?? "kinetic";
  const support = renderSupport(clip.spec, clip, index, width, height, resolveAsset, clip.start);
  const supportInset = support?.inset === true;

  let rendered: CopyBlock;
  switch (recipe) {
    case "kinetic":
      rendered = renderGlassGlowClip(clip, index);
      break;
    case "card":
      rendered = renderMotionCardClip(clip, index);
      break;
    case "titleCard":
      rendered = renderTitleCardClip(
        clip,
        index,
        titleCardPaletteIndex ?? index,
      );
      break;
    case "reveal":
      rendered = renderRevealClip(clip, index, width, height, supportInset);
      break;
    case "highlight":
      rendered = renderHighlightClip(clip, index, width, height, supportInset);
      break;
    case "underline":
      rendered = renderUnderlineClip(clip, index, width, height, supportInset);
      break;
    case "typewriter":
      rendered = renderTypewriterClip(clip, index, width, height, supportInset);
      break;
    case "count":
      rendered = renderCountClip(clip, index, width, height, supportInset) ??
        renderRiseClip(clip, index, width, height, supportInset);
      break;
    case "split":
      rendered = renderSplitClip(clip, index, width, height, supportInset);
      break;
    default:
      rendered = renderRiseClip(clip, index, width, height, supportInset);
      break;
  }

  if (recipe !== "kinetic" && recipe !== "card" && recipe !== "titleCard") {
    rendered = {
      html: `  <div class="clip scene recipe" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="__DUR_${index}__" data-track-index="0">
${SUPPORT_SLOT}
${rendered.html}
  </div>`,
      tweens: rendered.tweens,
    };
  }

  if (support) {
    rendered = {
      html: rendered.html.replace(SUPPORT_SLOT, support.html),
      tweens: [...support.tweens, ...rendered.tweens],
    };
  } else {
    rendered = {
      html: rendered.html.replace(SUPPORT_SLOT, ""),
      tweens: rendered.tweens,
    };
  }
  return rendered;
}

function renderLibraryClip(
  clip: LibraryCompositionClip,
  index: number,
  resolveAsset: (url: string) => string,
  videoAudio: boolean,
): CopyBlock {
  const src = escapeAttr(resolveAsset(clip.fileUrl));
  const time = `data-start="${seconds(clip.start)}" data-duration="__DUR_${index}__" data-track-index="0"`;
  const origin = clip.motion ? motionPosition(clip.motion) : "50% 50%";

  const media =
    clip.assetKind === "video"
      ? `<video class="clip media" id="clip-${index}" src="${src}" ${time} data-media-start="${seconds(clip.sourceStart)}"${videoAudio ? "" : " muted"} playsinline style="transform-origin: ${origin};"></video>`
      : `<img class="clip media" id="clip-${index}" src="${src}" ${time} alt="" style="transform-origin: ${origin};" />`;

  const wrapped = index > 0 && clip.transition != null;
  const html = wrapped
    ? `  <div class="clip-enter" id="clip-${index}-enter">
${media}
  </div>`
    : `  ${media}`;
  const tweens: string[] = [];
  if (clip.motion) {
    const frames = motionFrames(clip.motion);
    tweens.push(
      `tl.fromTo("#clip-${index}", { scale: ${frames.fromScale}, xPercent: ${frames.fromX}, yPercent: ${frames.fromY} }, { scale: ${frames.toScale}, xPercent: ${frames.toX}, yPercent: ${frames.toY}, duration: ${clipDuration(clip.duration)}, ease: "none" }, ${seconds(clip.start)});`,
    );
  }
  return { html, tweens };
}

/* ------------------------------------------------------------------ */
/* Transitions                                                        */
/* ------------------------------------------------------------------ */

interface NormalizedTransition {
  type: TransitionType;
  direction: "left" | "right" | "up" | "down";
  duration: number;
}

function normalizeTransition(
  transition: VisualTransition | null | undefined,
): NormalizedTransition | null {
  if (!transition || typeof transition !== "object") return null;
  const type = transition.type;
  if (type !== "crossfade" && type !== "slide" && type !== "wipe" && type !== "whip") {
    return null;
  }
  const rawDuration =
    typeof transition.duration === "number" && Number.isFinite(transition.duration)
      ? transition.duration
      : 0.4;
  const duration = round(clampNumber(rawDuration, 0.25, 0.6), 3);
  const direction =
    transition.direction === "right" ||
    transition.direction === "up" ||
    transition.direction === "down"
      ? transition.direction
      : "left";
  return { type, direction, duration };
}

function renderEntranceTweens(
  selector: string,
  start: number,
  transition: NormalizedTransition,
): string[] {
  const at = seconds(start);
  const duration = transition.duration;
  switch (transition.type) {
    case "crossfade":
      return [
        `tl.fromTo("${selector}", { opacity: 0 }, { opacity: 1, duration: ${duration}, ease: "power1.inOut" }, ${at});`,
      ];
    case "slide": {
      const horizontal =
        transition.direction === "left" || transition.direction === "right";
      const property = horizontal ? "xPercent" : "yPercent";
      const from =
        transition.direction === "left" || transition.direction === "up"
          ? 100
          : -100;
      return [
        `tl.fromTo("${selector}", { ${property}: ${from} }, { ${property}: 0, duration: ${duration}, ease: "power2.out" }, ${at});`,
      ];
    }
    case "wipe": {
      const from =
        transition.direction === "right"
          ? "inset(0% 100% 0% 0%)"
          : transition.direction === "down"
            ? "inset(0% 0% 100% 0%)"
            : transition.direction === "up"
              ? "inset(100% 0% 0% 0%)"
              : "inset(0% 0% 0% 100%)";
      return [
        `tl.fromTo("${selector}", { clipPath: "${from}" }, { clipPath: "inset(0% 0% 0% 0%)", duration: ${duration}, ease: "power2.inOut" }, ${at});`,
      ];
    }
    case "whip": {
      const x =
        transition.direction === "left"
          ? 18
          : transition.direction === "right"
            ? -18
            : 0;
      const y =
        transition.direction === "up"
          ? 18
          : transition.direction === "down"
            ? -18
            : 0;
      return [
        `tl.fromTo("${selector}", { xPercent: ${x}, yPercent: ${y}, scale: 1.08 }, { xPercent: 0, yPercent: 0, scale: 1, duration: ${duration}, ease: "power3.out" }, ${at});`,
      ];
    }
    default:
      return [];
  }
}

/* ------------------------------------------------------------------ */
/* Composition                                                        */
/* ------------------------------------------------------------------ */

export function renderCompositionHtml(options: CompositionOptions): string {
  const width = Math.max(1, Math.round(options.width));
  const height = Math.max(1, Math.round(options.height));
  const videoAudio = options.videoAudio === true;
  const clips = options.clips;
  const extraDuration = clips.map(() => 0);
  const transitions = clips.map((clip, index) =>
    index > 0 ? normalizeTransition(clip.transition) : null,
  );
  transitions.forEach((transition, index) => {
    if (transition) extraDuration[index - 1] += transition.duration;
  });

  const clipHtml: string[] = [];
  const tweens: string[] = [];

  clips.forEach((clip, index) => {
    let rendered: CopyBlock;
    if (clip.kind === "scene") {
      rendered = renderSceneClip(clip, index, options.resolveAsset, width, height);
    } else if (clip.kind === "motion") {
      rendered = renderMotionClip(
        clip,
        index,
        width,
        height,
        options.resolveAsset,
        options.titleCardPaletteIndex,
      );
    } else {
      rendered = renderLibraryClip(
        clip,
        index,
        options.resolveAsset,
        videoAudio,
      );
    }
    const duration = clipDuration(clip.duration + extraDuration[index]);
    clipHtml.push(
      rendered.html.split(`__DUR_${index}__`).join(duration),
    );
    tweens.push(...rendered.tweens);
    if (clip.kind === "motion") {
      // Keep the paused root timeline as long as the clip so its local time
      // still maps to the playhead after every visible tween has finished.
      tweens.push(`tl.to({}, { duration: ${duration}, ease: "none" }, 0);`);
    }
  });

  clips.forEach((clip, index) => {
    const transition = transitions[index];
    if (!transition) return;
    const selector =
      clip.kind === "library" ? `#clip-${index}-enter` : `#clip-${index}`;
    tweens.push(...renderEntranceTweens(selector, clip.start, transition));
  });

  const fontsUrl = options.fontsUrl;
  const gsapUrl = options.gsapUrl;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${width}, height=${height}" />
<title>Redline composition</title>
<script src="${escapeAttr(gsapUrl)}"></script>
<style>
  @font-face { font-family: "Hanken Grotesk"; src: url("${escapeAttr(joinUrl(fontsUrl, "hanken-grotesk.woff2"))}") format("woff2"); font-weight: 100 900; }
  @font-face { font-family: "Geist Mono"; src: url("${escapeAttr(joinUrl(fontsUrl, "geist-mono.woff2"))}") format("woff2"); font-weight: 100 900; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: #0b0d0c; }
  #root { position: relative; width: 100%; height: 100%; font-family: "Hanken Grotesk", system-ui, sans-serif; color: #f7f9f3; }
  .clip { position: absolute; inset: 0; }
  .clip-enter { position: absolute; inset: 0; }
  .scene { background: #0b0d0c; overflow: hidden; }
  .scene-image { position: absolute; inset: -2%; width: 104%; height: 104%; object-fit: cover; }
  .media { width: 100%; height: 100%; object-fit: cover; }
  .scrim { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(11,13,12,0.06) 20%, rgba(11,13,12,0.35) 55%, rgba(11,13,12,0.88) 100%); }
  .copy { position: absolute; left: 0; right: 0; bottom: 0; padding: 6vw 6vw 5vw; display: flex; flex-direction: column; gap: 1.1vw; }
  .accent { width: 5vw; height: 0.35vw; }
  .kicker { font-family: "Geist Mono", ui-monospace, monospace; font-size: 1.05vw; letter-spacing: 0.16em; color: #adb7ac; text-transform: uppercase; }
  .title { font-size: 5.2vw; line-height: 1.02; font-weight: 600; letter-spacing: -0.035em; max-width: 78vw; }
  .text { font-size: 1.55vw; line-height: 1.35; color: #d9e0d7; max-width: 62vw; }
  .kinetic { background: #0b0d0c; overflow: hidden; }
  .kinetic-word { position: absolute; transform-origin: center; white-space: nowrap; font-family: "Hanken Grotesk", system-ui, sans-serif; font-weight: 600; letter-spacing: -0.03em; line-height: 0.95; opacity: 0; z-index: 2; }
  .kinetic-kicker { position: absolute; left: 6vw; top: 6vw; z-index: 4; opacity: 0; }
  .kinetic-support { position: absolute; left: 6vw; bottom: 6vw; z-index: 4; font-size: 1.6vw; line-height: 1.35; color: #d9e0d7; max-width: 62vw; opacity: 0; }
  .kinetic-ghost { position: absolute; left: 50%; top: 50%; white-space: nowrap; font-family: "Hanken Grotesk", system-ui, sans-serif; font-weight: 600; letter-spacing: -0.03em; line-height: 0.95; color: #f7f9f3; opacity: 0; z-index: 0; }
  .kinetic-bar { position: absolute; left: 6vw; bottom: 2.4vw; width: 88vw; height: 0.35vw; background: #d14318; transform-origin: left center; transform: scaleX(0); z-index: 3; }
  .glass { background: #0b0d0c; overflow: hidden; }
  .glass-blob { position: absolute; border-radius: 46% 54% 58% 42% / 52% 44% 56% 48%; z-index: 0; }
  .glass-kicker { position: absolute; left: 6vw; top: 6vw; z-index: 4; font-family: "Geist Mono", ui-monospace, monospace; font-size: 1.05vw; letter-spacing: 0.16em; color: #adb7ac; text-transform: uppercase; opacity: 0; }
  .glass-kicker.centered { left: 0; right: 0; text-align: center; }
  .glass-support.centered { left: 15vw; text-align: center; }
  .glass-body { position: absolute; left: 6vw; top: 34vh; width: 88vw; z-index: 2; display: flex; flex-direction: column; align-items: flex-start; gap: 0.6vw; }
  .glass-body.centered { align-items: center; text-align: center; }
  .glass-line { font-family: "Hanken Grotesk", system-ui, sans-serif; font-size: 6.4vw; font-weight: 700; letter-spacing: -0.03em; line-height: 1.06; color: #f7f9f3; opacity: 0; filter: blur(12px); }
  .glass-support { position: absolute; left: 6vw; bottom: 9vw; z-index: 4; font-size: 1.6vw; line-height: 1.35; color: #d9e0d7; max-width: 62vw; opacity: 0; }
  .glass-bar { position: absolute; left: 6vw; bottom: 2.4vw; width: 88vw; height: 0.35vw; background: #d14318; transform-origin: left center; transform: scaleX(0); z-index: 3; }
  .title-card { overflow: hidden; display: flex; align-items: center; justify-content: center; }
  .card-content { display: flex; flex-direction: column; align-items: center; gap: 1.6vw; text-align: center; opacity: 0; }
  .card-kicker { font-family: "Geist Mono", ui-monospace, monospace; font-size: 1.1vw; letter-spacing: 0.22em; text-transform: uppercase; }
  .card-line { font-family: "Hanken Grotesk", system-ui, sans-serif; font-size: 8.6vw; font-weight: 800; letter-spacing: -0.03em; line-height: 0.98; opacity: 0; }
  .card-support { font-size: 1.6vw; line-height: 1.35; max-width: 62vw; opacity: 0; }
  .recipe-stack { position: absolute; display: flex; flex-direction: column; z-index: 3; }
  .recipe-title { font-family: "Hanken Grotesk", system-ui, sans-serif; font-weight: 600; letter-spacing: -0.035em; color: #f7f9f3; line-height: 1.02; }
  .recipe-kicker { font-family: "Geist Mono", ui-monospace, monospace; letter-spacing: 0.16em; color: #adb7ac; text-transform: uppercase; line-height: 1.3; }
  .recipe-text { font-family: "Hanken Grotesk", system-ui, sans-serif; line-height: 1.35; color: #d9e0d7; }
  .recipe-bar { flex: none; }
  .recipe-icon-row { display: flex; }
  .scene-icon { flex: none; }
  .mask { display: block; overflow: hidden; padding-bottom: 0.09em; margin-bottom: -0.09em; }
  .mask-inner { display: block; }
  .recipe-row { display: flex; flex-wrap: nowrap; align-items: baseline; }
  .recipe-word { display: inline-block; white-space: nowrap; }
  .hl-line { display: flex; flex-wrap: nowrap; align-items: baseline; }
  .caption-hl-line { display: flex; flex-wrap: nowrap; align-items: baseline; }
  .hl-word { position: relative; display: inline-block; }
  .hl-block { position: absolute; transform-origin: left center; transform: scaleX(0); z-index: 0; }
  .hl-text { position: relative; z-index: 1; }
  .underline-line { display: block; white-space: nowrap; }
  .underline-wrap { display: block; }
  .underline-svg { display: block; overflow: visible; }
  .type-line { display: block; white-space: pre; }
  .caret { position: absolute; display: block; }
  .split-line { display: block; white-space: nowrap; }
  .split-label { display: flex; align-items: center; gap: 0.5em; font-family: "Geist Mono", ui-monospace, monospace; letter-spacing: 0.18em; color: #adb7ac; text-transform: uppercase; }
  .split-dot { display: inline-block; border-radius: 50%; }
  .count-affix { font-weight: 500; color: #f7f9f3; }
  .count-num { font-weight: 600; letter-spacing: -0.045em; font-variant-numeric: tabular-nums; line-height: 0.9; }
  .recipe-support-inset { position: absolute; object-fit: cover; border: 2px solid #f7f9f3; box-shadow: 0 18px 50px rgba(0,0,0,0.45); z-index: 2; }
  .recipe-support-backdrop { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; }
  .support-scrim { z-index: 1; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${seconds(options.duration)}" data-width="${width}" data-height="${height}">
${clipHtml.join("\n")}
</div>
<script>
  window.__timelines = window.__timelines || {};
  const tl = gsap.timeline({ paused: true });
${tweens.join("\n")}
  window.__timelines["main"] = tl;
  tl.seek(0);
</script>
</body>
</html>`;
}

interface KineticWords {
  words: string[];
  /** How many words came from `spec.text` rather than the title. */
  fromText: number;
}

function kineticWords(spec: SceneSpec): KineticWords {
  const split = (value: unknown): string[] =>
    typeof value === "string"
      ? value
          .trim()
          .split(/\s+/)
          .map((word) => trimWord(word))
          .filter(Boolean)
      : [];
  const words = split(spec.title).slice(0, 5);
  let fromText = 0;
  if (words.length < 2) {
    for (const word of split(spec.text)) {
      if (words.length >= 5) break;
      words.push(word);
      fromText += 1;
    }
  }
  if (words.length === 0) {
    const fallback =
      typeof spec.title === "string" && spec.title.trim()
        ? spec.title.trim().slice(0, 24)
        : "Redline";
    words.push(fallback);
  }
  return { words, fromText };
}

/** Split the title words into 1–2 visually balanced lines. */
function titleLines(words: string[]): string[][] {
  if (words.length <= 2) return [words];
  const splitAt = Math.ceil(words.length / 2);
  return [words.slice(0, splitAt), words.slice(splitAt)];
}

interface BlobSpec {
  /** Size in vmax units, colour rgba, blur radius px, drift distance in vmax. */
  size: number;
  x: number;
  y: number;
  background: string;
  blur: number;
  driftX: number;
  driftY: number;
  duration: number;
  delay: number;
}

/**
 * Frosted blobs for the Glass & Glow background: two soft coloured glows and
 * one translucent white glass shape. Fully deterministic from the phrase.
 */
function glassBlobs(phrase: string, accent: string): BlobSpec[] {
  const warm = accent === "#d14318" ? "226, 77, 34" : "74, 144, 226";
  return [
    {
      size: 46 + unit(`${phrase}|blob-a`) * 14,
      x: 12 + unit(`${phrase}|blob-a-x`) * 14,
      y: 8 + unit(`${phrase}|blob-a-y`) * 16,
      background: `radial-gradient(circle at 50% 50%, rgba(${warm}, 0.42), rgba(${warm}, 0) 70%)`,
      blur: 26,
      driftX: 6 + unit(`${phrase}|drift-a-x`) * 4,
      driftY: -4 - unit(`${phrase}|drift-a-y`) * 4,
      duration: 7 + unit(`${phrase}|dur-a`) * 3,
      delay: 0,
    },
    {
      size: 40 + unit(`${phrase}|blob-b`) * 12,
      x: 62 + unit(`${phrase}|blob-b-x`) * 20,
      y: 42 + unit(`${phrase}|blob-b-y`) * 22,
      background:
        "radial-gradient(circle at 50% 50%, rgba(86, 108, 232, 0.34), rgba(86, 108, 232, 0) 70%)",
      blur: 26,
      driftX: -5 - unit(`${phrase}|drift-b-x`) * 4,
      driftY: 4 + unit(`${phrase}|drift-b-y`) * 4,
      duration: 8 + unit(`${phrase}|dur-b`) * 3,
      delay: 0.4,
    },
    {
      size: 34 + unit(`${phrase}|blob-c`) * 10,
      x: 30 + unit(`${phrase}|blob-c-x`) * 24,
      y: 38 + unit(`${phrase}|blob-c-y`) * 20,
      background:
        "radial-gradient(circle at 42% 40%, rgba(255, 255, 255, 0.14), rgba(255, 255, 255, 0.05) 60%, rgba(255, 255, 255, 0) 74%)",
      blur: 14,
      driftX: 3 + unit(`${phrase}|drift-c-x`) * 3,
      driftY: -3 - unit(`${phrase}|drift-c-y`) * 3,
      duration: 9 + unit(`${phrase}|dur-c`) * 4,
      delay: 0.8,
    },
  ];
}

/** Deterministically colour 1–2 emphasis words inside the title, spread so
 * they land in different visual lines when there are two. */
function accentWordIndexes(words: string[], phrase: string): Set<number> {
  const indexes = new Set<number>();
  if (words.length < 2) {
    indexes.add(0);
    return indexes;
  }
  const half = Math.floor(words.length / 2);
  indexes.add(Math.floor(unit(`${phrase}|accent-1`) * half));
  if (words.length >= 4) {
    indexes.add(
      half + Math.floor(unit(`${phrase}|accent-2`) * (words.length - half)),
    );
  }
  return indexes;
}

function renderGlassGlowClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
): CopyBlock {
  const spec = clip.spec;
  const accent = accentColor(spec.accent);
  const { words, fromText } = kineticWords(spec);
  const phrase = typeof spec.title === "string" ? spec.title : words.join(" ");
  const lines = titleLines(words);
  const accents = accentWordIndexes(words, phrase);
  const showSupport =
    fromText === 0 && typeof spec.text === "string" && spec.text.trim() !== "";
  const centered = isCenter(spec);

  const blobs = glassBlobs(phrase, accent)
    .map(
      (blob, blobIndex) =>
        `    <div class="glass-blob" id="clip-${index}-blob-${blobIndex}" style="left: ${blob.x}%; top: ${blob.y}%; width: ${round(blob.size, 1)}vmax; height: ${round(blob.size, 1)}vmax; background: ${blob.background}; filter: blur(${blob.blur}px);"></div>`,
    )
    .join("\n");

  const kicker =
    typeof spec.kicker === "string" && spec.kicker.trim()
      ? `    <div class="glass-kicker${centered ? " centered" : ""}" id="clip-${index}-kicker">${escapeHtml(spec.kicker)}</div>`
      : "";

  const bodyHtml = lines
    .map((lineWords, lineIndex) => {
      const offset = lineIndex === 0 ? 0 : lines[0].length;
      const text = lineWords
        .map((word, i) => {
          const position = offset + i;
          return accents.has(position)
            ? `<span style="color: ${accent};">${escapeHtml(word)}</span>`
            : escapeHtml(word);
        })
        .join(" ");
      return `      <div class="glass-line" id="clip-${index}-line-${lineIndex}">${text}</div>`;
    })
    .join("\n");
  const body = `    <div class="glass-body${centered ? " centered" : ""}" id="clip-${index}-body">\n${bodyHtml}\n    </div>`;

  const support = showSupport
    ? `    <div class="glass-support${centered ? " centered" : ""}" id="clip-${index}-support">${escapeHtml(spec.text)}</div>`
    : "";
  const bar = `    <div class="glass-bar" id="clip-${index}-bar"></div>`;

  const html = `  <div class="clip scene glass" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="__DUR_${index}__" data-track-index="0">
${SUPPORT_SLOT}
${[blobs, kicker, body, support, bar].filter(Boolean).join("\n")}
  </div>`;

  const tweens: string[] = [];

  // Background: infinite yoyo drift, decoupled from the text entrance.
  glassBlobs(phrase, accent).forEach((blob, blobIndex) => {
    const delay = blob.delay > 0 ? `, delay: ${seconds(blob.delay)}` : "";
    tweens.push(
      `tl.fromTo("#clip-${index}-blob-${blobIndex}", { xPercent: -50, yPercent: -50, scale: 1 }, { xPercent: -50, yPercent: -50, scale: 1.1, x: ${round(blob.driftX, 1)}, y: ${round(blob.driftY, 1)}, duration: ${seconds(blob.duration)}, ease: "sine.inOut", repeat: -1, yoyo: true${delay} }, ${seconds(clip.start)});`,
    );
  });

  tweens.push(
    `tl.fromTo("#clip-${index}-bar", { scaleX: 0 }, { scaleX: 1, duration: ${clipDuration(clip.duration)}, ease: "none" }, ${seconds(clip.start)});`,
  );

  if (kicker) {
    tweens.push(
      `tl.fromTo("#clip-${index}-kicker", { opacity: 0, y: -10 }, { opacity: 1, y: 0, duration: 0.4, ease: "power3.out" }, ${seconds(clip.start + 0.1)});`,
    );
  }

  // Text: per line, blur 12px → sharp, opacity 0 → 1, y +22 → 0. No rotation.
  lines.forEach((_, lineIndex) => {
    const delay = lineIndex === 0 ? 0.2 : 0.2 + lineIndex * 0.14;
    tweens.push(
      `tl.fromTo("#clip-${index}-line-${lineIndex}", { opacity: 0, y: 22, filter: "blur(12px)" }, { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.9, ease: "power3.out" }, ${seconds(clip.start + delay)});`,
    );
  });

  if (support) {
    const supportStart = 0.2 + lines.length * 0.14 + 0.35;
    tweens.push(
      `tl.fromTo("#clip-${index}-support", { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, ${seconds(clip.start + supportStart)});`,
    );
  }

  return { html, tweens };
}

/**
 * Modern Titles: one full-screen solid card (black / white / red, cycling by
 * clip index) with a single heavy bold title. Entrance is a fast fade with a
 * subtle scale settle (0.96 → 1). Support copy fades in after; the exit is
 * whatever the next clip does — a hard cut. No rotation, no skew.
 */
function renderTitleCardClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  paletteIndex?: number,
): CopyBlock {
  const spec = clip.spec;
  const palette = [
    { background: "#0b0d0c", text: "#f7f9f3", muted: "#adb7ac" },
    { background: "#f7f9f3", text: "#0b0d0c", muted: "#5b6157" },
    { background: "#d14318", text: "#f7f9f3", muted: "rgba(247, 249, 243, 0.72)" },
  ][(paletteIndex ?? index) % 3];

  const { words } = kineticWords(spec);
  const lines = titleLines(words);
  const kicker =
    typeof spec.kicker === "string" && spec.kicker.trim()
      ? `    <div class="card-kicker" id="clip-${index}-kicker" style="color: ${palette.muted};">${escapeHtml(spec.kicker)}</div>`
      : "";
  const title = lines
    .map(
      (line, lineIndex) =>
        `<div class="card-line" id="clip-${index}-line-${lineIndex}" style="color: ${palette.text};">${escapeHtml(line.join(" "))}</div>`,
    )
    .join("");
  const support =
    typeof spec.text === "string" && spec.text.trim() !== ""
      ? `    <div class="card-support" id="clip-${index}-support" style="color: ${palette.muted};">${escapeHtml(spec.text)}</div>`
      : "";

  const html = `  <div class="clip scene title-card" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="__DUR_${index}__" data-track-index="0" style="background: ${palette.background};">
${SUPPORT_SLOT}
    <div class="card-content" id="clip-${index}-content">
${[kicker, title, support]
  .filter(Boolean)
  .map((line) => "      " + line)
  .join("\n")}
    </div>
  </div>`;

  const tweens: string[] = [];
  // One entrance tween for the whole card content: fade + scale settle.
  tweens.push(
    `tl.fromTo("#clip-${index}-content", { opacity: 0, scale: 0.96 }, { opacity: 1, scale: 1, duration: 0.45, ease: "power3.out" }, ${seconds(clip.start + 0.05)});`,
  );
  lines.forEach((_, lineIndex) => {
    const delay = 0.05 + lineIndex * 0.1;
    tweens.push(
      `tl.fromTo("#clip-${index}-line-${lineIndex}", { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.4, ease: "power3.out" }, ${seconds(clip.start + delay)});`,
    );
  });
  if (support) {
    tweens.push(
      `tl.fromTo("#clip-${index}-support", { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.35, ease: "power2.out" }, ${seconds(clip.start + 0.55)});`,
    );
  }

  return { html, tweens };
}


