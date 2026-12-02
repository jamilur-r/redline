import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { SceneSpec, VisualMotion } from "./api.ts";
import { motionStyle } from "./motion.ts";
import { renderSceneHtml } from "./sceneHtml.ts";

export interface PreviewVisual {
  clip: {
    id: string;
    kind: "video" | "image" | "scene" | "motion";
    fileUrl: string | null;
    thumbUrl?: string | null;
    title: string;
    duration: number;
    sceneSpec?: SceneSpec | null;
    motion?: VisualMotion | null;
  } | null;
  sourceTime: number;
  localTime: number;
  playing: boolean;
}

export interface VisualPreviewHandle {
  update: (visual: PreviewVisual | null) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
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

const VisualPreview = forwardRef<VisualPreviewHandle>(function VisualPreview(_, ref) {
  const [active, setActive] = useState<PreviewVisual["clip"]>(null);
  const activeIdRef = useRef<string | null>(null);
  const activeMotionRef = useRef<string>("");
  const latestRef = useRef<PreviewVisual | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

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

  function applyScene(visual: PreviewVisual | null): void {
    const frame = frameRef.current;
    if (
      !frame ||
      !visual?.clip ||
      (visual.clip.kind !== "scene" && visual.clip.kind !== "motion")
    ) {
      return;
    }
    const timeline = (frame.contentWindow as unknown as {
      __timelines?: { main?: { pause: () => void; play: () => void; seek: (t: number) => void; time: () => number; paused: () => boolean } };
    })?.__timelines?.main;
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

  useImperativeHandle(
    ref,
    () => ({
      update(visual) {
        latestRef.current = visual;
        const id = visual?.clip?.id ?? null;
        const motionKey = visual?.clip?.motion ? JSON.stringify(visual.clip.motion) : "";
        if (id !== activeIdRef.current || motionKey !== activeMotionRef.current) {
          activeIdRef.current = id;
          activeMotionRef.current = motionKey;
          setActive(visual?.clip ? { ...visual.clip } : null);
        }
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
  }, [active?.id, active?.kind]);

  if (!active) return null;
  if (active.kind === "scene" || active.kind === "motion") {
    const html = active.sceneSpec
      ? renderSceneHtml(
          active.sceneSpec,
          active.duration,
          active.kind === "motion" ? "" : active.thumbUrl ?? "",
          active.motion ?? null,
          window.location.origin,
        )
      : "";
    if (!html) return null;
    return (
      <iframe
        key={active.id}
        ref={frameRef}
        className="preview-visual preview-scene"
        srcDoc={html}
        title={active.title}
        onLoad={() => applyScene(latestRef.current)}
      />
    );
  }
  if (active.kind === "image") {
    return (
      <img
        key={active.id}
        ref={imageRef}
        className="preview-visual"
        src={active.fileUrl ?? ""}
        alt={active.title}
        onLoad={() => applyLibraryMotion(latestRef.current)}
      />
    );
  }
  return (
    <video
      key={active.id}
      ref={videoRef}
      className="preview-visual"
      src={active.fileUrl ?? ""}
      playsInline
      preload="auto"
    />
  );
});

export default VisualPreview;
