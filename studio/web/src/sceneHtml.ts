import { renderCompositionHtml } from "../../shared/composition.ts";
import type { SceneSpec, VisualMotion } from "../../shared/types.ts";

/**
 * Preview-mode HTML for one visual clip. Renders through the shared
 * composition builder so the iframe preview and the server export stay
 * pixel-identical.
 *
 * An empty `imageUrl` means the clip is the image-free "motion" treatment.
 */
export function renderSceneHtml(
  spec: SceneSpec,
  duration: number,
  imageUrl: string,
  clipMotion: VisualMotion | null,
  origin: string,
  supportUrl?: string,
  /** Real timeline position of the clip, so "titleCard" preview matches export. */
  paletteIndex?: number,
): string {
  const resolveAsset = (url: string) =>
    url.startsWith("http") ? url : `${origin}${url}`;
  const hasImage = typeof imageUrl === "string" && imageUrl.length > 0;

  return renderCompositionHtml({
    clips: [
      hasImage
        ? {
            id: "clip-1",
            kind: "scene" as const,
            start: 0,
            duration,
            spec,
            imageUrl,
            motion: clipMotion,
          }
        : {
            id: "clip-1",
            kind: "motion" as const,
            start: 0,
            duration,
            spec,
            motion: clipMotion,
            supportUrl: supportUrl ?? null,
          },
    ],
    duration,
    width: 1920,
    height: 1080,
    titleCardPaletteIndex: paletteIndex,
    resolveAsset,
    fontsUrl: `${origin}/fonts`,
    gsapUrl: `${origin}/vendor/gsap.min.js`,
    videoAudio: true,
  });
}
