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
 * Glass & Glow: drifting frosted blobs behind the copy; each title line
 * enters with a blur→sharp fade and a small upward drift, staggered per line.
 * Accent words are coloured. No rotation anywhere. Background motion is a
 * decoupled infinite loop, so only the blobs keep moving after the entrance.
 */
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

  const html = `  <div class="clip scene glass" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="${clipDuration(clip.duration)}" data-track-index="0">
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
): CopyBlock {
  const spec = clip.spec;
  const palette = [
    { background: "#0b0d0c", text: "#f7f9f3", muted: "#adb7ac" },
    { background: "#f7f9f3", text: "#0b0d0c", muted: "#5b6157" },
    { background: "#d14318", text: "#f7f9f3", muted: "rgba(247, 249, 243, 0.72)" },
  ][index % 3];

  const { words } = kineticWords(spec);
  const lines = titleLines(words);
  const kicker =
    typeof spec.kicker === "string" && spec.kicker.trim()
      ? `    <div class="card-kicker" id="clip-${index}-kicker" style="color: ${palette.muted};">${escapeHtml(spec.kicker)}</div>`
      : "";
  const title = lines
    .map(
      (line, lineIndex) =>
        `<div class="card-line" id="clip-${index}-line-${lineIndex}">${escapeHtml(line.join(" "))}</div>`,
    )
    .join("");
  const support =
    typeof spec.text === "string" && spec.text.trim() !== ""
      ? `    <div class="card-support" id="clip-${index}-support" style="color: ${palette.muted};">${escapeHtml(spec.text)}</div>`
      : "";

  const html = `  <div class="clip scene title-card" id="clip-${index}" data-start="${seconds(clip.start)}" data-duration="${clipDuration(clip.duration)}" data-track-index="0" style="background: ${palette.background};">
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

function renderMotionClip(
  clip: Extract<CompositionClip, { kind: "motion" }>,
  index: number,
): CopyBlock {
  const recipe = clip.spec.recipe ?? "kinetic";
  if (recipe === "card") return renderMotionCardClip(clip, index);
  if (recipe === "titleCard") return renderTitleCardClip(clip, index);
  return renderGlassGlowClip(clip, index);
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
      const rendered = renderMotionClip(clip, index);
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
