import { motionFrames } from "./motion.ts";
import type {
  CompositionClip,
  LibraryCompositionClip,
  SceneSpec,
  VisualMotion,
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

interface KineticWordLayout {
  word: string;
  sizeVw: number;
  xVw: number;
  yVh: number;
  rotation: number;
  recedeRotation: number;
  fromRotation: number;
  hero: boolean;
}

/**
 * Deterministic word placement. The last word is the hero (17–21vw); earlier
 * words are 9–15vw. Offsets are a loose cluster around centre, clamped so a
 * nowrap word stays inside the 8vw/8vh safe area for either aspect ratio.
 */
function kineticLayout(
  phrase: string,
  words: string[],
  width: number,
  height: number,
): KineticWordLayout[] {
  const pxPerVw = width / 100;
  const pxPerVh = height / 100;
  // Rough average advance of Hanken Grotesk 600 at -0.03em tracking.
  const advance = 0.56;
  return words.map((word, index) => {
    const hero = index === words.length - 1;
    // Seed from the on-screen phrase, never the clip id: the preview passes a
    // synthetic id while export uses the DB uuid, and both must lay out alike.
    const seed = `${phrase}|${word}|${index}`;
    const min = hero ? 17 : 9;
    const max = hero ? 21 : 15;
    let sizeVw = min + unit(`${seed}|size`) * (max - min);

    // Shrink an unusually long nowrap word so it cannot spill past 8vw margins.
    const maxHalfWidthPx = (50 - 8) * pxPerVw;
    const fullWidthPx = word.length * sizeVw * advance * pxPerVw;
    if (fullWidthPx / 2 > maxHalfWidthPx) {
      sizeVw = (maxHalfWidthPx * 2) / (word.length * advance * pxPerVw);
    }

    const sizePx = sizeVw * pxPerVw;
    const halfWidthPx = (word.length * sizeVw * advance * pxPerVw) / 2;
    const halfHeightPx = (sizePx * 0.95) / 2;
    const maxOffsetX = Math.max(0, maxHalfWidthPx - halfWidthPx);
    const maxOffsetY = Math.max(0, (50 - 8) * pxPerVh - halfHeightPx);
    const rawX = (unit(`${seed}|x`) * 2 - 1) * 16 * pxPerVw; // ±16vw cluster
    const rawY = (unit(`${seed}|y`) * 2 - 1) * 12 * pxPerVh; // ±12vh cluster
    const xPx = clampNumber(rawX, -maxOffsetX, maxOffsetX);
    const yPx = clampNumber(rawY, -maxOffsetY, maxOffsetY);
    const rotation = (unit(`${seed}|rotation`) * 2 - 1) * 14;
    const away =
      rotation > 0.5
        ? 1
        : rotation < -0.5
          ? -1
          : unit(`${seed}|away`) > 0.5
            ? 1
            : -1;
    const recedeRotation = rotation + away * 7;
    const fromRotation = rotation + (unit(`${seed}|from`) > 0.5 ? 10 : -10);

    return {
      word,
      sizeVw: round(sizeVw, 2),
      xVw: round(xPx / pxPerVw, 2),
      yVh: round(yPx / pxPerVh, 2),
      rotation: round(rotation, 2),
      recedeRotation: round(recedeRotation, 2),
      fromRotation: round(fromRotation, 2),
      hero,
    };
  });
}

/** Ghost backdrop size: 34vw, shrunk for long words so it stays in frame. */
function ghostSizeVw(word: string): number {
  const advance = 0.56;
  const fit = 88 / Math.max(1, word.length * advance);
  return round(Math.max(4, Math.min(34, fit)), 2);
}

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
): CopyBlock {
  const motion = clip.motion ?? sceneFallbackMotion(clip.spec);
  const frames = motionFrames(motion);
  const copy = renderCopyBlock(index, clip.spec, clip.start);
  const html = `  <div class="clip scene" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="${clipDuration(clip.duration)}" data-track-index="0">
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
  const html = `  <div class="clip scene" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="${clipDuration(clip.duration)}" data-track-index="0">
${copy.html}
  </div>`;
  return { html, tweens: copy.tweens };
}

/**
 * Kinetic typography: each word pops in at a different size, position and
 * rotation; when the next word arrives every earlier word shrinks, fades back
 * and rotates away. Fully deterministic from a hash of the clip id + word.
 */
function renderKineticClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
): CopyBlock {
  const spec = clip.spec;
  const { words, fromText } = kineticWords(spec);
  const layouts = kineticLayout(spec.title, words, width, height);
  const step = clampNumber(
    (clip.duration - 1.1) / Math.max(1, words.length),
    0.5,
    0.85,
  );
  const wordStart = (wordIndex: number) => clip.start + 0.15 + wordIndex * step;
  const accent = accentColor(spec.accent);

  const lines: string[] = [
    `    <div class="kinetic-ghost" id="clip-${index}-ghost" style="font-size: ${ghostSizeVw(layouts[0].word)}vw;">${escapeHtml(layouts[0].word)}</div>`,
    `    <div class="kinetic-bar" id="clip-${index}-bar"></div>`,
  ];

  const kicker =
    typeof spec.kicker === "string" && spec.kicker.trim()
      ? `    <div class="kicker kinetic-kicker" id="clip-${index}-kicker">${escapeHtml(spec.kicker)}</div>\n`
      : "";
  if (kicker) lines.push(kicker.trimEnd());

  const wordHtml = layouts.map(
    (layout, wordIndex) =>
      `    <div class="kinetic-word" id="clip-${index}-word-${wordIndex}" style="left: ${calcCenter(layout.xVw, "vw")}; top: ${calcCenter(layout.yVh, "vh")}; font-size: ${layout.sizeVw}vw; color: ${layout.hero ? accent : "#f7f9f3"};">${escapeHtml(layout.word)}</div>`,
  );
  lines.push(...wordHtml);

  const showSupport =
    fromText === 0 && typeof spec.text === "string" && spec.text.trim() !== "";
  const support = showSupport
    ? `    <div class="kinetic-support" id="clip-${index}-support">${escapeHtml(spec.text)}</div>`
    : "";
  if (support) lines.push(support);

  const html = `  <div class="clip scene kinetic" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="${clipDuration(clip.duration)}" data-track-index="0">
${lines.join("\n")}
  </div>`;

  const tweens: string[] = [];
  tweens.push(
    `tl.fromTo("#clip-${index}-bar", { scaleX: 0 }, { scaleX: 1, duration: ${clipDuration(clip.duration)}, ease: "none" }, ${seconds(clip.start)});`,
  );
  tweens.push(
    `tl.fromTo("#clip-${index}-ghost", { scale: 1, opacity: 0.03, xPercent: -50, yPercent: -50 }, { scale: 1.06, opacity: 0.03, duration: ${clipDuration(clip.duration)}, ease: "none", xPercent: -50, yPercent: -50 }, ${seconds(clip.start)});`,
  );
  if (kicker) {
    tweens.push(
      `tl.fromTo("#clip-${index}-kicker", { opacity: 0, y: -8 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out" }, ${seconds(clip.start + 0.1)});`,
    );
  }

  layouts.forEach((layout, wordIndex) => {
    tweens.push(
      `tl.fromTo("#clip-${index}-word-${wordIndex}", { scale: 0.15, opacity: 0, rotation: ${layout.fromRotation}, xPercent: -50, yPercent: -50 }, { scale: 1, opacity: 1, rotation: ${layout.rotation}, duration: 0.45, ease: "back.out(1.7)", xPercent: -50, yPercent: -50 }, ${seconds(wordStart(wordIndex))});`,
    );
    if (wordIndex >= 1) {
      for (let previous = 0; previous < wordIndex; previous += 1) {
        const recessed = layouts[previous];
        tweens.push(
          `tl.to("#clip-${index}-word-${previous}", { scale: 0.5, opacity: 0.4, rotation: ${recessed.recedeRotation}, duration: 0.35, ease: "power2.out", xPercent: -50, yPercent: -50 }, ${seconds(wordStart(wordIndex))});`,
        );
      }
    }
  });

  if (support) {
    const lastStart = wordStart(words.length - 1);
    tweens.push(
      `tl.fromTo("#clip-${index}-support", { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.3, ease: "power2.out" }, ${seconds(lastStart + 0.45)});`,
    );
  }

  return { html, tweens };
}

function renderMotionClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
  width: number,
  height: number,
): CopyBlock {
  if ((clip.spec.recipe ?? "kinetic") === "card") {
    return renderMotionCardClip(clip, index);
  }
  return renderKineticClip(clip, index, width, height);
}

function renderLibraryClip(
  clip: LibraryCompositionClip,
  index: number,
  resolveAsset: (url: string) => string,
  videoAudio: boolean,
): CopyBlock {
  const src = escapeAttr(resolveAsset(clip.fileUrl));
  const time = `data-start="${seconds(clip.start)}" data-duration="${clipDuration(clip.duration)}" data-track-index="0"`;
  const origin = clip.motion ? motionPosition(clip.motion) : "50% 50%";

  const media =
    clip.assetKind === "video"
      ? `<video class="clip media" id="clip-${index}" src="${src}" ${time} data-media-start="${seconds(clip.sourceStart)}"${videoAudio ? "" : " muted"} playsinline style="transform-origin: ${origin};"></video>`
      : `<img class="clip media" id="clip-${index}" src="${src}" ${time} alt="" style="transform-origin: ${origin};" />`;

  const html = `  ${media}`;
  const tweens: string[] = [];
  if (clip.motion) {
    const frames = motionFrames(clip.motion);
    tweens.push(
      `tl.fromTo("#clip-${index}", { scale: ${frames.fromScale}, xPercent: ${frames.fromX}, yPercent: ${frames.fromY} }, { scale: ${frames.toScale}, xPercent: ${frames.toX}, yPercent: ${frames.toY}, duration: ${clipDuration(clip.duration)}, ease: "none" }, ${seconds(clip.start)});`,
    );
  }
  return { html, tweens };
}

export function renderCompositionHtml(options: CompositionOptions): string {
  const width = Math.max(1, Math.round(options.width));
  const height = Math.max(1, Math.round(options.height));
  const videoAudio = options.videoAudio === true;

  const clipHtml: string[] = [];
  const tweens: string[] = [];

  options.clips.forEach((clip, index) => {
    if (clip.kind === "scene") {
      const rendered = renderSceneClip(clip, index, options.resolveAsset);
      clipHtml.push(rendered.html);
      tweens.push(...rendered.tweens);
    } else if (clip.kind === "motion") {
      const rendered = renderMotionClip(clip, index, width, height);
      clipHtml.push(rendered.html);
      tweens.push(...rendered.tweens);
    } else {
      const rendered = renderLibraryClip(
        clip,
        index,
        options.resolveAsset,
        videoAudio,
      );
      clipHtml.push(rendered.html);
      tweens.push(...rendered.tweens);
    }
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
