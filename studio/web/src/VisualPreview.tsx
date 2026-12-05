import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type {
  SceneSpec,
  VisualMotion,
  VisualTransition,
} from "./api.ts";
import { motionStyle } from "./motion.ts";
import { renderSceneHtml } from "./sceneHtml.ts";

type PreviewClip = {
  id: string;
  kind: "video" | "image" | "scene" | "motion";
  fileUrl: string | null;
  thumbUrl?: string | null;
  title: string;
  duration: number;
  sceneSpec?: SceneSpec | null;
  motion?: VisualMotion | null;
  /** Resolved generated/library support image for motion scenes. */
  supportUrl?: string | null;
  /** Position among timeline visuals, so recipe palettes match the export. */
  timelineIndex?: number;
};

type PreviewPrevious = {
  clip: PreviewClip;
  sourceTime: number;
  localTime: number;
};

export interface PreviewVisual {
  clip: PreviewClip | null;
  sourceTime: number;
  localTime: number;
  playing: boolean;
  /** Set while a clip's entrance transition is still playing. */
  entry?: {
    transition: VisualTransition;
    progress: number;
    previous: PreviewPrevious | null;
  };
}

export interface VisualPreviewHandle {
  update: (visual: PreviewVisual | null) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Deterministic key for the parts of a clip that change its composition HTML.
 * A chat edit can rewrite the scene spec (recipe, icon, copy, support) without
 * changing the clip id, so the iframe must be rebuilt when this changes.
 */
function sceneSpecKey(clip: PreviewClip | null | undefined): string {
  if (!clip) return "";
  return [
    clip.kind,
    clip.sceneSpec ? JSON.stringify(clip.sceneSpec) : "",
    clip.thumbUrl ?? "",
    clip.supportUrl ?? "",
    clip.timelineIndex ?? 0,
  ].join("|");
}

function playVideo(video: HTMLVideoElement): void {
  const attempt = video.play();
  if (!attempt) return;
  attempt.catch(() => {
    video.muted = true;
    const retry = video.play();
    if (!retry) return;
    retry
      .then(() => {
        video.muted = false;
      })
      .catch(() => undefined);
  });
}

interface SceneTimeline {
  pause: () => void;
  play: () => void;
  seek: (time: number) => void;
  time: () => number;
  paused: () => boolean;
}

function sceneTimeline(frame: HTMLIFrameElement | null): SceneTimeline | null {
  if (!frame) return null;
  return (
    (frame.contentWindow as unknown as {
      __timelines?: { main?: SceneTimeline };
    } | null)?.__timelines?.main ?? null
  );
}

function easeOutQuad(t: number): number {
  return 1 - (1 - t) ** 2;
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;
}

/**
 * Match the composition's entrance tweens, but drive them from the playhead
 * progress instead of GSAP so seeking and pause stay exact.
 */
function applyTransitionStyle(
  layer: HTMLElement,
  transition: VisualTransition,
  progress: number,
): void {
  const p = clamp(progress, 0, 1);
  const direction = transition.direction ?? "right";
  layer.style.transform = "";
  layer.style.opacity = "";
  layer.style.clipPath = "";
  if (transition.type === "crossfade") {
    layer.style.opacity = String(p);
    return;
  }
  if (transition.type === "slide") {
    const shift = (1 - easeOutQuad(p)) * 100;
    if (direction === "left") layer.style.transform = `translateX(${shift}%)`;
    else if (direction === "right") {
      layer.style.transform = `translateX(${-shift}%)`;
    } else if (direction === "up") {
      layer.style.transform = `translateY(${shift}%)`;
    } else {
      layer.style.transform = `translateY(${-shift}%)`;
    }
    return;
  }
  if (transition.type === "wipe") {
    const inset = (1 - easeInOutQuad(p)) * 100;
    if (direction === "right") {
      layer.style.clipPath = `inset(0 ${inset}% 0 0)`;
    } else if (direction === "down") {
      layer.style.clipPath = `inset(0 0 ${inset}% 0)`;
    } else if (direction === "up") {
      layer.style.clipPath = `inset(${inset}% 0 0 0)`;
    } else {
      layer.style.clipPath = `inset(0 0 0 ${inset}%)`;
    }
    return;
  }
  const eased = easeOutCubic(p);
  const magnitude = (1 - eased) * 18;
  const x =
    direction === "left" ? magnitude : direction === "right" ? -magnitude : 0;
  const y =
    direction === "up" ? magnitude : direction === "down" ? -magnitude : 0;
  const scale = 1 + (1 - eased) * 0.08;
  layer.style.transform = `translate(${x}%, ${y}%) scale(${scale})`;
}

const VisualPreview = forwardRef<VisualPreviewHandle>(function VisualPreview(_, ref) {
  const [active, setActive] = useState<PreviewVisual["clip"]>(null);
  const [previous, setPrevious] = useState<PreviewPrevious | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const activeMotionRef = useRef<string>("");
  const activeSpecRef = useRef<string>("");
  const previousKeyRef = useRef<string>("none");
  const previousRef = useRef<PreviewPrevious | null>(null);
  const latestRef = useRef<PreviewVisual | null>(null);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const prevVideoRef = useRef<HTMLVideoElement | null>(null);
  const prevFrameRef = useRef<HTMLIFrameElement | null>(null);

  function applyLibraryMotion(visual: PreviewVisual | null): void {
    const clip = visual?.clip;
    if (!clip || clip.kind === "scene" || clip.kind === "motion") return;
    const element = clip.kind === "image" ? imageRef.current : videoRef.current;
    if (!element) return;
    if (!clip.motion) {
      element.style.transform = "";
      element.style.transformOrigin = "";
      return;
    }
    const progress = clip.duration > 0 ? visual.localTime / clip.duration : 0;
    const style = motionStyle(clip.motion, progress);
    element.style.transform = style.transform;
    element.style.transformOrigin = style.transformOrigin;
  }

  function applyEntryStyle(visual: PreviewVisual | null): void {
    const layer = layerRef.current;
    if (!layer) return;
    const entry = visual?.entry;
    if (!entry) {
      layer.style.transform = "";
      layer.style.opacity = "";
      layer.style.clipPath = "";
      return;
    }
    applyTransitionStyle(layer, entry.transition, entry.progress);
  }

  function applyScene(visual: PreviewVisual | null): void {
    if (
      !visual?.clip ||
      (visual.clip.kind !== "scene" && visual.clip.kind !== "motion")
    ) {
      return;
    }
    const timeline = sceneTimeline(frameRef.current);
    if (!timeline) return;
    const local = clamp(visual.sourceTime, 0, visual.clip.duration);
    if (visual.playing) {
      if (timeline.paused()) timeline.play();
      if (Math.abs(timeline.time() - local) > 0.18) timeline.seek(local);
    } else {
      timeline.pause();
      timeline.seek(local);
    }
  }

  /** Hold the outgoing clip's last frame under the incoming one. */
  function freezePrevious(target: PreviewPrevious | null): void {
    if (!target) return;
    if (target.clip.kind === "video") {
      const video = prevVideoRef.current;
      if (!video || video.readyState < 1) return;
      video.pause();
      const max =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : target.sourceTime;
      video.currentTime = clamp(target.sourceTime, 0, max);
      return;
    }
    if (target.clip.kind === "scene" || target.clip.kind === "motion") {
      const timeline = sceneTimeline(prevFrameRef.current);
      if (!timeline) return;
      timeline.pause();
      timeline.seek(clamp(target.sourceTime, 0, target.clip.duration));
    }
  }

  useImperativeHandle(
    ref,
    () => ({
      update(visual) {
        latestRef.current = visual;
        const id = visual?.clip?.id ?? null;
        const motionKey = visual?.clip?.motion ? JSON.stringify(visual.clip.motion) : "";
        const specKey = sceneSpecKey(visual?.clip);
        if (
          id !== activeIdRef.current ||
          motionKey !== activeMotionRef.current ||
          specKey !== activeSpecRef.current
        ) {
          activeIdRef.current = id;
          activeMotionRef.current = motionKey;
          activeSpecRef.current = specKey;
          setActive(visual?.clip ? { ...visual.clip } : null);
        }
        const preceding = visual?.entry?.previous ?? null;
        const previousKey = preceding
          ? `${preceding.clip.id}:${preceding.clip.kind}`
          : "none";
        if (previousKey !== previousKeyRef.current) {
          previousKeyRef.current = previousKey;
          previousRef.current = preceding;
          setPrevious(preceding);
        } else if (preceding) {
          previousRef.current = preceding;
        }
        applyEntryStyle(visual);
        if (
          visual?.clip?.kind === "scene" ||
          visual?.clip?.kind === "motion"
        ) {
          applyScene(visual);
          return;
        }
        applyLibraryMotion(visual);
        if (visual?.clip?.kind === "image") return;
        const video = videoRef.current;
        if (!video) return;
        if (!visual?.clip || visual.clip.kind !== "video") {
          if (!video.paused) video.pause();
          return;
        }
        if (video.readyState < 1) return;
        const target = clamp(
          visual.sourceTime,
          0,
          Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : visual.sourceTime,
        );
        if (visual.playing) {
          if (video.paused) {
            video.currentTime = target;
            playVideo(video);
          } else if (Math.abs(video.currentTime - target) > 0.35) {
            video.currentTime = target;
          }
        } else {
          if (!video.paused) video.pause();
          if (Math.abs(video.currentTime - target) > 0.08) {
            video.currentTime = target;
          }
        }
      },
    }),
    [],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active || active.kind !== "video") return;
    const apply = () => {
      const latest = latestRef.current;
      if (!latest || latest.clip?.kind !== "video") return;
      video.currentTime = clamp(
        latest.sourceTime,
        0,
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : latest.sourceTime,
      );
      if (latest.playing) playVideo(video);
    };
    if (video.readyState >= 1) apply();
    else video.addEventListener("loadedmetadata", apply, { once: true });
    return () => video.removeEventListener("loadedmetadata", apply);
  }, [active?.id, active?.kind]);

  useEffect(() => {
    applyLibraryMotion(latestRef.current);
    applyEntryStyle(latestRef.current);
  }, [active?.id, active?.kind]);

  useEffect(() => {
    freezePrevious(previousRef.current);
  }, [previous?.clip.id, previous?.clip.kind]);

  if (!active) return null;

  const sceneLike = active.kind === "scene" || active.kind === "motion";
  const activeHtml =
    sceneLike && active.sceneSpec
      ? renderSceneHtml(
          active.sceneSpec,
          active.duration,
          active.kind === "motion" ? "" : active.thumbUrl ?? "",
          active.motion ?? null,
          window.location.origin,
          active.supportUrl ?? undefined,
          active.timelineIndex,
        )
      : "";
  if (sceneLike && !activeHtml) return null;

  const previousScene =
    previous &&
    (previous.clip.kind === "scene" || previous.clip.kind === "motion")
      ? previous
      : null;
  const previousHtml =
    previousScene && previousScene.clip.sceneSpec
      ? renderSceneHtml(
          previousScene.clip.sceneSpec,
          previousScene.clip.duration,
          previousScene.clip.kind === "motion"
            ? ""
            : previousScene.clip.thumbUrl ?? "",
          previousScene.clip.motion ?? null,
          window.location.origin,
          previousScene.clip.supportUrl ?? undefined,
          previousScene.clip.timelineIndex,
        )
      : "";

  return (
    <>
      {previousScene && previousHtml && (
        <iframe
          key={`previous-${previousScene.clip.id}`}
          ref={prevFrameRef}
          className="preview-visual preview-scene preview-previous"
          srcDoc={previousHtml}
          title={previousScene.clip.title}
          onLoad={() => freezePrevious(previousRef.current)}
        />
      )}
      {previous && previous.clip.kind === "image" && (
        <img
          key={`previous-${previous.clip.id}`}
          className="preview-visual preview-previous"
          src={previous.clip.fileUrl ?? ""}
          alt=""
        />
      )}
      {previous && previous.clip.kind === "video" && (
        <video
          key={`previous-${previous.clip.id}`}
          ref={prevVideoRef}
          className="preview-visual preview-previous"
          src={previous.clip.fileUrl ?? ""}
          muted
          playsInline
          preload="auto"
          onLoadedMetadata={() => freezePrevious(previousRef.current)}
        />
      )}
      <div className="preview-layer" ref={layerRef}>
        {sceneLike ? (
          <iframe
            key={`${active.id}:${sceneSpecKey(active)}:${
              active.motion ? JSON.stringify(active.motion) : ""
            }`}
            ref={frameRef}
            className="preview-visual preview-scene"
            srcDoc={activeHtml}
            title={active.title}
            onLoad={() => applyScene(latestRef.current)}
          />
        ) : active.kind === "image" ? (
          <img
            key={active.id}
            ref={imageRef}
            className="preview-visual"
            src={active.fileUrl ?? ""}
            alt={active.title}
            onLoad={() => applyLibraryMotion(latestRef.current)}
          />
        ) : (
          <video
            key={active.id}
            ref={videoRef}
            className="preview-visual"
            src={active.fileUrl ?? ""}
            playsInline
            preload="auto"
          />
        )}
      </div>
    </>
  );
});

export default VisualPreview;
