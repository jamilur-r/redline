/**
 * Deterministic line icons used by motion recipes.
 *
 * Icons are plain inline SVG: 24x24 viewBox, 1.8 stroke, round caps, no
 * external assets. Each path is normalized with pathLength="1" so the draw-in
 * tween is a stable stroke-dashoffset animation.
 *
 * The returned tween is a template: the caller replaces `ICON_START_TOKEN`
 * with the absolute timeline time (seconds) at which the icon should draw.
 */

import type { SceneIcon } from "./types.ts";

export interface IconOptions {
  id: string;
  /** Width/height in vw units. */
  sizeVw: number;
  color: string;
}

export interface RenderedIcon {
  html: string;
  tween: string;
}

export const ICON_START_TOKEN = "__ICON_START__";

/** 1-3 simple strokes per icon, drawn in a 24x24 box. */
const ICON_PATHS: Record<SceneIcon, string[]> = {
  "arrow-right": ["M4 12h15", "M13 6l6 6-6 6"],
  "arrow-up": ["M12 20V5", "M6 11l6-6 6 6"],
  clock: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 7.4V12l3.2 2.1"],
  chart: ["M4 20h16", "M7.5 20v-6M12 20V9M16.5 20V4"],
  alert: ["M12 3.5 21 20H3z", "M12 9.5v4.6", "M12 17.2h.01"],
  check: ["M4 12.5 9 18 20 6"],
  bolt: ["M13 2 4.5 13.5H11L10 22l8.5-11.5H12z"],
  money: [
    "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z",
    "M12 7.4v9.2",
    "M14.7 9.6c-.5-.8-1.5-1.3-2.7-1.3-1.5 0-2.6.7-2.6 1.8 0 2.4 5.3 1.3 5.3 3.7 0 1.1-1.1 1.8-2.7 1.8-1.2 0-2.2-.5-2.7-1.3",
  ],
  phone: [
    "M5 3.5h3.2l1.6 4.2-2.2 1.6a12.5 12.5 0 0 0 6.1 6.1l1.6-2.2 4.2 1.6V18a2.5 2.5 0 0 1-2.5 2.5A15 15 0 0 1 2.5 5.5 2.5 2.5 0 0 1 5 3.5z",
  ],
  brain: [
    "M9.7 4.2A3 3 0 0 0 4.8 7.4 3 3 0 0 0 4 13a3 3 0 0 0 2.6 4.7A3 3 0 0 0 12 19",
    "M14.3 4.2a3 3 0 0 1 4.9 3.2A3 3 0 0 1 20 13a3 3 0 0 1-2.6 4.7A3 3 0 0 1 12 19",
    "M12 5v14",
  ],
  rocket: [
    "M12 2.8c3 1.9 4.8 5 4.8 8.9L13.4 15h-2.8L7.2 11.7c0-3.9 1.8-7 4.8-8.9z",
    "M9.4 15.1 7 20.5l4.2-1.2M14.6 15.1 17 20.5l-4.2-1.2",
    "M12 9.2v.01",
  ],
  link: [
    "M10 14a4.2 4.2 0 0 0 5.9.3l3-3a4.2 4.2 0 0 0-5.9-5.9l-1.6 1.6",
    "M14 10a4.2 4.2 0 0 0-5.9-.3l-3 3a4.2 4.2 0 0 0 5.9 5.9l1.6-1.6",
  ],
  target: [
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
    "M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z",
    "M12 11.5h.01",
  ],
  eye: [
    "M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z",
    "M12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z",
  ],
};

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

export function renderIcon(name: SceneIcon, opts: IconOptions): RenderedIcon {
  const paths = ICON_PATHS[name] ?? ICON_PATHS.target;
  const id = escapeAttr(opts.id);
  const size = round(Math.max(0.5, opts.sizeVw), 2);
  const color = escapeAttr(opts.color);
  const pathHtml = paths
    .map((d) => `<path pathLength="1" d="${d}" />`)
    .join("");
  const html = `<span class="scene-icon" id="${id}" style="display:inline-block;width:${size}vw;height:${size}vw;line-height:0;color:${color};"><svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${pathHtml}</svg></span>`;
  const tween = `tl.fromTo("#${id} path", { strokeDasharray: 1, strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 0.55, ease: "power2.out", stagger: 0.08 }, ${ICON_START_TOKEN});`;
  return { html, tween };
}

/** Replace the icon tween's start placeholder with an absolute time. */
export function iconTweenAt(tween: string, start: number): string {
  const safe = Number.isFinite(start) ? Math.max(0, start) : 0;
  return tween
    .split(ICON_START_TOKEN)
    .join((Math.round(safe * 1000) / 1000).toFixed(3));
}
