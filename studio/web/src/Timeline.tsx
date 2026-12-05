import {
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  getFillStatus,
  normalizeProjectVisual,
  saveProjectVisuals,
  saveTimeline,
  startFill,
  visualAssetKind,
  type FillBeat,
  type FillJob,
  type FillMode,
  type VisualMotion,
  type FillScene,
  type LibraryAsset,
  type ProjectMusic,
  type ProjectVisual,
  type SceneSpec,
  type SceneSupport,
  type Take,
  type TakeTimeline,
  type TimelineClip,
  type VisualClipInput,
  type VisualPatch,
} from "./api.ts";
import BrollTray from "./BrollTray.tsx";
import type { PreviewVisual } from "./VisualPreview.tsx";
import { newUuid } from "./ids.ts";
import { motionLabel } from "./motion.ts";

export interface TimeRange {
  start: number;
  end: number;
}

const RULER_HEIGHT = 26;
const VISUAL_LANE_HEIGHT = 72;
const TRACK_HEIGHT = 92;
const MIN_CLIP = 0.05;
const EDGE_GRAB = 8;
const PEAK_BINS = 8192;
const MUSIC_LANE_HEIGHT = 46;
const MUSIC_LANE_GAP = 4;
const DUCK_DB = -8;
const MUSIC_FADE_SECONDS = 1.5;
const LOOP_FADE_SECONDS = 0.03;
const DEFAULT_IMAGE_SECONDS = 5;

const bufferCache = new Map<string, AudioBuffer>();
const peaksCache = new Map<string, Float32Array>();
const bedCache = new Map<string, { buffer: AudioBuffer; peaks: Float32Array }>();
const thumbCache = new Map<string, HTMLImageElement>();
let sharedContext: AudioContext | null = null;

function ensureContext(): AudioContext {
  if (!sharedContext) sharedContext = new AudioContext();
  return sharedContext;
}

async function decodeAudio(bytes: ArrayBuffer): Promise<AudioBuffer> {
  const offline = new OfflineAudioContext(1, 1, 44100);
  return offline.decodeAudioData(bytes);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function formatClock(value: number, precise = false): string {
  const safe = Math.max(0, value);
  const minutes = Math.floor(safe / 60);
  const seconds = safe - minutes * 60;
  if (precise) return `${minutes}:${seconds.toFixed(1).padStart(4, "0")}`;
  return `${minutes}:${String(Math.floor(seconds)).padStart(2, "0")}`;
}

function clipLength(clip: TimelineClip): number {
  return clip.sourceEnd - clip.sourceStart;
}

function clipEnd(clip: TimelineClip): number {
  return clip.start + clipLength(clip);
}

function computePeaks(buffer: AudioBuffer): Float32Array {
  const data = buffer.getChannelData(0);
  const bins = Math.min(PEAK_BINS, Math.max(1, data.length));
  const peaks = new Float32Array(bins * 2);
  const step = data.length / bins;
  for (let bin = 0; bin < bins; bin += 1) {
    const start = Math.floor(bin * step);
    const end = Math.min(data.length, Math.max(start + 1, Math.floor((bin + 1) * step)));
    let low = 0;
    let high = 0;
    for (let index = start; index < end; index += 1) {
      const value = data[index];
      if (value < low) low = value;
      if (value > high) high = value;
    }
    peaks[bin * 2] = low;
    peaks[bin * 2 + 1] = high;
  }
  return peaks;
}

function roundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

function tickStep(pps: number): number {
  const steps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  return steps.find((step) => step * pps >= 64) ?? 600;
}

function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  const sorted = intervals
    .filter(([start, end]) => end > start)
    .sort((left, right) => left[0] - right[0]);
  const merged: Array<[number, number]> = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval[0] <= last[1] + 0.001) {
      last[1] = Math.max(last[1], interval[1]);
    } else {
      merged.push([interval[0], interval[1]]);
    }
  }
  return merged;
}

interface DragState {
  mode: "seek" | "move" | "trim-left" | "trim-right" | "select";
  pointerId: number;
  startX: number;
  anchorTime: number;
  clipId?: string;
  original: TimelineClip[];
  moved: boolean;
}

interface VisualDragState {
  mode: "seek" | "move" | "trim-left" | "trim-right";
  pointerId: number;
  startX: number;
  anchorTime: number;
  clipId?: string;
  original: ProjectVisual[];
  originalClip?: ProjectVisual;
  moved: boolean;
}

interface EditSnapshot {
  clips: TimelineClip[];
  visuals: ProjectVisual[];
}

type VisualAsset = Pick<
  LibraryAsset,
  "id" | "kind" | "title" | "duration" | "fileUrl" | "thumbUrl"
>;

export default function Timeline({
  projectId,
  take,
  music,
  visuals: initialVisuals,
  selection,
  onSelectionChange,
  pausedByPreview,
  canMix,
  onMixAudio,
  playSignal,
  onPreviewVisual,
  onVisualsSaved,
  onVisualSelect,
  visualEdit,
  onPlaybackStart,
  onSaved,
  onError,
}: {
  projectId: string;
  take: Take;
  music: ProjectMusic[];
  visuals: ProjectVisual[];
  selection: TimeRange | null;
  onSelectionChange: (range: TimeRange | null) => void;
  pausedByPreview: boolean;
  canMix: boolean;
  onMixAudio: () => void;
  playSignal: number;
  onPreviewVisual: (visual: PreviewVisual | null) => void;
  onVisualsSaved: (visuals: ProjectVisual[]) => void;
  onVisualSelect?: (visualId: string | null) => void;
  visualEdit?: {
    nonce: number;
    visualId: string;
    patch: VisualPatch;
    note?: string;
  } | null;
  onPlaybackStart?: () => void;
  onSaved: (take: Take) => void;
  onError: (message: string) => void;
}) {
  const [clips, setClips] = useState<TimelineClip[]>([]);
  const [visuals, setVisuals] = useState<ProjectVisual[]>([]);
  const [selectedVisualId, setSelectedVisualId] = useState<string | null>(null);
  const [dropPreview, setDropPreview] = useState<{
    start: number;
    duration: number;
    title: string;
  } | null>(null);
  const [trayOpen, setTrayOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [fill, setFill] = useState<FillJob | null>(null);
  const [fillModeOpen, setFillModeOpen] = useState(false);
  const [fillStarting, setFillStarting] = useState(false);
  const [thumbsVersion, setThumbsVersion] = useState(0);
  const [buffer, setBuffer] = useState<AudioBuffer | null>(null);
  const [peaks, setPeaks] = useState<Float32Array | null>(null);
  const [beds, setBeds] = useState<
    Array<{ role: "background" | "ambient"; buffer: AudioBuffer; peaks: Float32Array }>
  >([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [musicError, setMusicError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const rulerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const visualCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const trackCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const musicCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const visualDragRef = useRef<VisualDragState | null>(null);
  const clipsRef = useRef<TimelineClip[]>([]);
  const visualsRef = useRef<ProjectVisual[]>([]);
  const selectedRef = useRef<string | null>(null);
  const selectedVisualRef = useRef<string | null>(null);
  const dragAssetRef = useRef<VisualAsset | null>(null);
  const playheadValueRef = useRef(0);
  const playingRef = useRef(false);
  const ppsRef = useRef(1);
  const timelineEndRef = useRef(0);
  const sourceDurationRef = useRef(0);
  const historyRef = useRef<EditSnapshot[]>([]);
  const redoRef = useRef<EditSnapshot[]>([]);
  const sourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const clockRef = useRef<{ contextTime: number; position: number } | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastReadoutRef = useRef(0);
  const initializedRef = useRef<string | null>(null);
  const visualsDirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveRef = useRef<{ takeId: string; clips: TimelineClip[] } | null>(null);
  const visualSaveTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const fillPollRef = useRef<number | null>(null);
  const visualEditNonceRef = useRef<number>(-1);
  const pendingVisualSaveRef = useRef<{
    projectId: string;
    clips: VisualClipInput[];
  } | null>(null);
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  const wheelHandlerRef = useRef<(event: WheelEvent) => void>(() => undefined);

  const sourceDuration = buffer
    ? Math.min(buffer.duration, take.duration && take.duration > 0 ? take.duration : buffer.duration)
    : take.duration ?? 0;
  const baseDuration = Math.max(sourceDuration, 20);
  const fitPps = viewportWidth > 0 ? viewportWidth / baseDuration : 0;
  const pps = fitPps * zoom;
  const clipsEnd = clips.reduce((end, clip) => Math.max(end, clipEnd(clip)), 0);
  const visualsEnd = visuals.reduce(
    (end, clip) => Math.max(end, clip.start + clip.duration),
    0,
  );
  const timelineEnd = Math.max(clipsEnd, visualsEnd);
  const timelineDuration = Math.max(baseDuration + 20, timelineEnd + 10, 20);
  const contentWidth = Math.max(viewportWidth, timelineDuration * pps);
  const ready = Boolean(buffer && peaks);
  const musicLaneHeight =
    music.length > 0
      ? music.length * MUSIC_LANE_HEIGHT + Math.max(0, music.length - 1) * MUSIC_LANE_GAP
      : 0;
  const musicKey = music.map((row) => `${row.role}:${row.audioUrl}`).join("|");

  clipsRef.current = clips;
  visualsRef.current = visuals;
  selectedRef.current = selectedId;
  selectedVisualRef.current = selectedVisualId;
  playheadValueRef.current = playhead;
  playingRef.current = playing;
  ppsRef.current = pps;
  timelineEndRef.current = timelineEnd;
  sourceDurationRef.current = sourceDuration;

  function selectVisual(id: string | null): void {
    setSelectedVisualId(id);
    onVisualSelect?.(id);
  }

  function supportUrlFor(clip: ProjectVisual): string | null {
    const support = clip.sceneSpec?.support;
    if (!support) return null;
    if (support.kind === "generated" && support.image) {
      return `/api/projects/${projectId}/scenes/image/${support.image}`;
    }
    if (support.kind === "library" && support.assetId) {
      return `/api/library/${support.assetId}/file`;
    }
    return null;
  }

  function previewClipOf(clip: ProjectVisual): NonNullable<PreviewVisual["clip"]> {
    const sceneLike = clip.kind === "scene" || clip.kind === "motion";
    const previewKind: NonNullable<PreviewVisual["clip"]>["kind"] =
      clip.kind === "scene" || clip.kind === "motion"
        ? clip.kind
        : visualAssetKind(clip) === "image"
          ? "image"
          : "video";
    return {
      id: clip.id,
      kind: previewKind,
      fileUrl: clip.fileUrl,
      thumbUrl: clip.thumbUrl,
      title: clip.title,
      duration: clip.duration,
      sceneSpec: sceneLike ? clip.sceneSpec ?? null : null,
      motion: clip.motion ?? null,
      supportUrl: supportUrlFor(clip),
      timelineIndex: visualsRef.current
        .slice()
        .sort((a, b) => a.start - b.start)
        .findIndex((item) => item.id === clip.id),
    };
  }

  /** The nearest visual that has already ended before `clip` starts. */
  function precedingVisual(clip: ProjectVisual): ProjectVisual | null {
    let best: ProjectVisual | null = null;
    for (const item of visualsRef.current) {
      if (item.id === clip.id) continue;
      if (item.start + item.duration > clip.start + 0.001) continue;
      if (!best || item.start + item.duration > best.start + best.duration) {
        best = item;
      }
    }
    return best;
  }

  function activeVisualAt(time: number): PreviewVisual | null {
    const clip = visualsRef.current.find(
      (item) => time >= item.start - 1e-4 && time < item.start + item.duration - 1e-4,
    );
    if (!clip) return null;
    const localTime = Math.max(0, time - clip.start);
    const preview = previewClipOf(clip);
    const transition = clip.transition ?? null;
    let entry: PreviewVisual["entry"];
    if (transition && localTime < transition.duration) {
      const preceding = precedingVisual(clip);
      let previous: NonNullable<PreviewVisual["entry"]>["previous"] = null;
      if (preceding) {
        const previousClip = previewClipOf(preceding);
        previous = {
          clip: previousClip,
          sourceTime:
            previousClip.kind === "video"
              ? preceding.sourceStart + preceding.duration
              : preceding.duration,
          localTime: preceding.duration,
        };
      }
      entry = {
        transition,
        progress: clamp(localTime / Math.max(0.001, transition.duration), 0, 1),
        previous,
      };
    }
    return {
      clip: preview,
      sourceTime:
        preview.kind === "video" ? clip.sourceStart + localTime : localTime,
      localTime,
      playing: playingRef.current,
      entry,
    };
  }

  function syncPreview(): void {
    onPreviewVisual(activeVisualAt(playheadValueRef.current));
  }

  function snapshot(): EditSnapshot {
    return {
      clips: clipsRef.current.map((clip) => ({ ...clip })),
      visuals: visualsRef.current.map((clip) => ({ ...clip })),
    };
  }

  function movePlayhead(value: number): void {
    playheadValueRef.current = value;
    setPlayhead(value);
    if (playheadRef.current) {
      playheadRef.current.style.transform = `translateX(${value * ppsRef.current}px)`;
    }
    onPreviewVisual(activeVisualAt(value));
  }

  function currentPosition(): number {
    const clock = clockRef.current;
    if (!clock) return playheadValueRef.current;
    const now = ensureContext().currentTime;
    return clamp(clock.position + Math.max(0, now - clock.contextTime), 0, timelineEndRef.current);
  }

  function stopSources(): void {
    for (const source of sourcesRef.current) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // already stopped
      }
      try {
        source.disconnect();
      } catch {
        // already disconnected
      }
    }
    sourcesRef.current = [];
  }

  function cancelFrame(): void {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }

  function finishPlayback(position: number): void {
    cancelFrame();
    stopSources();
    clockRef.current = null;
    playingRef.current = false;
    setPlaying(false);
    movePlayhead(position);
  }

  function tick(): void {
    const clock = clockRef.current;
    if (!clock) return;
    const position = currentPosition();
    if (position >= timelineEndRef.current - 0.001) {
      finishPlayback(timelineEndRef.current);
      return;
    }
    movePlayhead(position);
    if (typeof performance !== "undefined" && performance.now() - lastReadoutRef.current > 100) {
      lastReadoutRef.current = performance.now();
      setPlayhead(position);
    }
    rafRef.current = requestAnimationFrame(tick);
  }

  function scheduleBed(
    context: AudioContext,
    bed: { role: "background" | "ambient"; buffer: AudioBuffer },
    levelDb: number,
    start: number,
    end: number,
    firstAt: number,
    speech: Array<[number, number]>,
  ): void {
    const cycle = bed.buffer.duration;
    if (!(cycle > 0.05)) return;
    const base = 10 ** (levelDb / 20);
    const ducked = base * 10 ** (DUCK_DB / 20);
    const span = end - start;

    const roleGain = context.createGain();
    roleGain.connect(context.destination);
    const fadeGain = context.createGain();
    fadeGain.connect(roleGain);

    const fade = Math.min(MUSIC_FADE_SECONDS, span / 2);
    if (start <= 0.001) {
      fadeGain.gain.setValueAtTime(0, firstAt);
      fadeGain.gain.linearRampToValueAtTime(1, firstAt + fade);
    } else {
      fadeGain.gain.setValueAtTime(1, firstAt);
    }
    fadeGain.gain.setValueAtTime(1, firstAt + Math.max(0, span - fade));
    fadeGain.gain.linearRampToValueAtTime(0, firstAt + span);

    const inside = speech.some(([a, b]) => start >= a && start < b);
    roleGain.gain.setValueAtTime(inside ? ducked : base, firstAt);
    const events: Array<{ time: number; value: number }> = [];
    for (const [a, b] of speech) {
      const from = Math.max(a, start);
      const to = Math.min(b, end);
      if (to <= from) continue;
      if (from > start + 0.02) {
        events.push({ time: firstAt + (from - start), value: ducked });
      }
      if (to < end - 0.02) {
        events.push({ time: firstAt + (to - start), value: base });
      }
    }
    events.sort((left, right) => left.time - right.time);
    let lastTime = firstAt;
    for (const event of events) {
      const time = Math.max(event.time, lastTime + 0.08);
      roleGain.gain.linearRampToValueAtTime(event.value, time);
      lastTime = time;
    }

    let position = start;
    let at = firstAt;
    let firstSegment = true;
    while (position < end - 0.001) {
      const offset = position % cycle;
      const duration = Math.min(cycle - offset, end - position);
      if (duration <= 0.01) break;
      const source = context.createBufferSource();
      source.buffer = bed.buffer;
      const segmentGain = context.createGain();
      source.connect(segmentGain);
      segmentGain.connect(fadeGain);
      const fadeIn = firstSegment
        ? 0
        : Math.min(LOOP_FADE_SECONDS, duration / 2);
      const fadeOut =
        position + duration < end - 0.001
          ? Math.min(LOOP_FADE_SECONDS, duration / 2)
          : 0;
      segmentGain.gain.setValueAtTime(fadeIn > 0 ? 0 : 1, at);
      if (fadeIn > 0) {
        segmentGain.gain.linearRampToValueAtTime(1, at + fadeIn);
      }
      if (fadeOut > 0) {
        segmentGain.gain.setValueAtTime(1, at + duration - fadeOut);
        segmentGain.gain.linearRampToValueAtTime(0, at + duration);
      }
      source.start(at, offset, duration);
      sourcesRef.current.push(source);
      position += duration;
      at += duration;
      firstSegment = false;
    }
  }

  function startPlayback(from: number): void {
    const audio = buffer;
    if (!audio) return;
    const order = [...clipsRef.current].sort((left, right) => left.start - right.start);
    const end = timelineEndRef.current;
    if (end <= 0) return;
    const start = from >= end - 0.001 ? 0 : clamp(from, 0, end);
    onPlaybackStart?.();
    const context = ensureContext();
    void context.resume();
    stopSources();
    cancelFrame();

    const firstAt = context.currentTime + 0.04;
    for (const clip of order) {
      const endTime = clipEnd(clip);
      if (endTime <= start) continue;
      const playFrom = Math.max(start, clip.start);
      const offset = clip.sourceStart + (playFrom - clip.start);
      const duration = endTime - playFrom;
      if (duration <= 0.005) continue;
      const source = context.createBufferSource();
      source.buffer = audio;
      const gain = context.createGain();
      const when = firstAt + (playFrom - start);
      const fade = Math.min(0.005, duration / 4);
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(1, when + fade);
      gain.gain.setValueAtTime(1, when + duration - fade);
      gain.gain.linearRampToValueAtTime(0, when + duration);
      source.connect(gain);
      gain.connect(context.destination);
      source.start(when, offset, duration);
      sourcesRef.current.push(source);
    }

    const levels = new Map(music.map((row) => [row.role, row.levelDb]));
    const speech = mergeIntervals(
      order.map((clip) => [clip.start, clipEnd(clip)] as [number, number]),
    );
    for (const bed of beds) {
      const levelDb = levels.get(bed.role);
      if (levelDb === undefined) continue;
      scheduleBed(context, bed, levelDb, start, end, firstAt, speech);
    }

    clockRef.current = { contextTime: firstAt, position: start };
    playingRef.current = true;
    setPlaying(true);
    movePlayhead(start);
    rafRef.current = requestAnimationFrame(tick);
  }

  function pausePlayback(): void {
    const position = currentPosition();
    finishPlayback(position);
  }

  function seekTo(value: number, resume: boolean): void {
    const target = clamp(value, 0, timelineEndRef.current);
    movePlayhead(target);
    if (resume) {
      startPlayback(target);
    } else if (clockRef.current) {
      cancelFrame();
      stopSources();
      clockRef.current = null;
      playingRef.current = false;
      setPlaying(false);
    }
  }

  function togglePlay(): void {
    if (!buffer) return;
    if (playingRef.current) pausePlayback();
    else startPlayback(playheadValueRef.current);
  }

  function queueSave(next: TimelineClip[]): void {
    pendingSaveRef.current = { takeId: take.id, clips: next.map((clip) => ({ ...clip })) };
    setSaveState("saving");
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(flushSave, 500);
  }

  function flushSave(): void {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    const timeline: TakeTimeline = { version: 1, clips: pending.clips };
    void saveTimeline(projectId, pending.takeId, timeline)
      .then((saved) => {
        setSaveState("saved");
        onSaved(saved);
      })
      .catch((error) => {
        setSaveState("idle");
        onError(error instanceof Error ? error.message : "Could not save the timeline edit.");
      });
  }

  const flushRef = useRef(flushSave);
  flushRef.current = flushSave;

  function toVisualInput(clip: ProjectVisual): VisualClipInput {
    const sceneLike = clip.kind === "scene" || clip.kind === "motion";
    return {
      id: clip.id,
      kind: clip.kind,
      assetId: sceneLike ? null : clip.assetId,
      start: clip.start,
      duration: clip.duration,
      sourceStart: sceneLike ? 0 : clip.sourceStart,
      motion: clip.motion ?? null,
      transition: clip.transition ?? null,
      ...(clip.sceneSpec ? { sceneSpec: clip.sceneSpec } : {}),
    };
  }

  function queueVisualSave(next: ProjectVisual[]): void {
    pendingVisualSaveRef.current = {
      projectId,
      clips: next.map(toVisualInput),
    };
    if (visualSaveTimerRef.current !== null) {
      window.clearTimeout(visualSaveTimerRef.current);
    }
    visualSaveTimerRef.current = window.setTimeout(flushVisualSave, 500);
  }

  function flushVisualSave(): void {
    if (visualSaveTimerRef.current !== null) {
      window.clearTimeout(visualSaveTimerRef.current);
      visualSaveTimerRef.current = null;
    }
    const pending = pendingVisualSaveRef.current;
    if (!pending) return;
    pendingVisualSaveRef.current = null;
    void saveProjectVisuals(pending.projectId, pending.clips)
      .then(({ visuals: saved }) => {
        onVisualsSaved(saved);
      })
      .catch((error) => {
        onError(
          error instanceof Error ? error.message : "Could not save the visual edit.",
        );
      });
  }

  const flushVisualRef = useRef(flushVisualSave);
  flushVisualRef.current = flushVisualSave;

  function applySnapshot(next: EditSnapshot): void {
    clipsRef.current = next.clips;
    setClips(next.clips);
    visualsRef.current = next.visuals;
    setVisuals(next.visuals);
    visualsDirtyRef.current = true;
    queueSave(next.clips);
    queueVisualSave(next.visuals);
    syncPreview();
  }

  function commit(next: TimelineClip[]): void {
    if (playingRef.current) pausePlayback();
    historyRef.current.push(snapshot());
    if (historyRef.current.length > 50) historyRef.current.shift();
    redoRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
    clipsRef.current = next;
    setClips(next);
    queueSave(next);
    syncPreview();
  }

  function commitVisuals(next: ProjectVisual[]): void {
    if (playingRef.current) pausePlayback();
    historyRef.current.push(snapshot());
    if (historyRef.current.length > 50) historyRef.current.shift();
    redoRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
    visualsRef.current = next;
    visualsDirtyRef.current = true;
    setVisuals(next);
    queueVisualSave(next);
    syncPreview();
  }

  function undo(): void {
    const previous = historyRef.current.pop();
    if (!previous) return;
    if (playingRef.current) pausePlayback();
    redoRef.current.push(snapshot());
    setCanUndo(historyRef.current.length > 0);
    setCanRedo(true);
    applySnapshot(previous);
    if (selectedRef.current && !previous.clips.some((clip) => clip.id === selectedRef.current)) {
      setSelectedId(null);
    }
    if (
      selectedVisualRef.current &&
      !previous.visuals.some((clip) => clip.id === selectedVisualRef.current)
    ) {
      selectVisual(null);
    }
  }

  function redo(): void {
    const next = redoRef.current.pop();
    if (!next) return;
    if (playingRef.current) pausePlayback();
    historyRef.current.push(snapshot());
    setCanUndo(true);
    setCanRedo(redoRef.current.length > 0);
    applySnapshot(next);
  }

  function splitAtPlayhead(): void {
    const position = playheadValueRef.current;
    const clip = clipsRef.current.find(
      (item) =>
        position > item.start + MIN_CLIP + 0.001 &&
        position < clipEnd(item) - MIN_CLIP - 0.001,
    );
    if (!clip) return;
    const offset = position - clip.start;
    const left: TimelineClip = { ...clip, sourceEnd: clip.sourceStart + offset };
    const right: TimelineClip = {
      id: newUuid(),
      sourceStart: clip.sourceStart + offset,
      sourceEnd: clip.sourceEnd,
      start: position,
    };
    const next = clipsRef.current
      .map((item) => (item.id === clip.id ? left : item))
      .concat(right)
      .sort((a, b) => a.start - b.start);
    commit(next);
    setSelectedId(right.id);
  }

  function deleteSelected(): void {
    const id = selectedRef.current;
    if (!id) return;
    commit(clipsRef.current.filter((clip) => clip.id !== id));
    setSelectedId(null);
  }

  function deleteVisual(): void {
    const id = selectedVisualRef.current;
    if (!id) return;
    commitVisuals(visualsRef.current.filter((clip) => clip.id !== id));
    selectVisual(null);
  }

  function computeFillBeats(): FillBeat[] {
    const end = timelineEndRef.current;
    if (end <= 0.5) return [];
    const sorted = [...visualsRef.current].sort((left, right) => left.start - right.start);
    const gaps: Array<[number, number]> = [];
    let cursor = 0;
    for (const clip of sorted) {
      if (clip.start > cursor + 0.5) {
        gaps.push([cursor, Math.min(clip.start, end)]);
      }
      cursor = Math.max(cursor, clip.start + clip.duration);
    }
    if (cursor < end - 0.5) gaps.push([cursor, end]);

    const beats: FillBeat[] = [];
    for (const [from, to] of gaps) {
      const total = to - from;
      if (total <= 0.5) continue;
      const count = Math.max(1, Math.ceil(total / 10));
      const length = total / count;
      for (let index = 0; index < count; index += 1) {
        const start = from + index * length;
        const end = index === count - 1 ? to : start + length;
        beats.push({
          start: Math.round(start * 1000) / 1000,
          end: Math.round(end * 1000) / 1000,
        });
      }
    }
    return beats;
  }

  function applyFillScenes(scenes: FillScene[]): void {
    if (!scenes.length) return;
    const created: ProjectVisual[] = scenes.map((scene): ProjectVisual => {
      const treatment = scene.treatment ?? "image";
      const motion: VisualMotion = {
        type: scene.spec.motion,
        focusX: 0.5,
        focusY: 0.5,
        amount: 1.15,
      };
      const transition = scene.transition ?? null;
      if (treatment === "library" && scene.asset) {
        const asset = scene.asset;
        const duration =
          asset.kind === "video"
            ? Math.max(
                0.1,
                Math.min(
                  scene.duration,
                  asset.duration > 0 ? asset.duration : scene.duration,
                ),
              )
            : scene.duration;
        return {
          id: newUuid(),
          assetId: asset.id,
          kind: "library",
          assetKind: asset.kind,
          title: asset.title,
          start: scene.start,
          duration,
          sourceStart: 0,
          assetDuration: asset.duration,
          fileUrl: asset.fileUrl,
          thumbUrl: asset.thumbUrl,
          sceneSpec: scene.spec,
          motion,
          transition,
        };
      }
      const image = scene.spec.image;
      const isMotion = treatment === "motion" || !image;
      // Library support images arrive as a sibling asset; generated support is
      // already baked into the scene spec by the server.
      let spec: SceneSpec = scene.spec;
      if (isMotion && scene.support) {
        const support: SceneSupport = {
          kind: "library",
          assetId: scene.support.id,
          slot: scene.spec.support?.slot ?? "inset",
        };
        spec = { ...scene.spec, support };
      }
      return {
        id: newUuid(),
        assetId: null,
        kind: isMotion ? "motion" : "scene",
        assetKind: null,
        title: spec.title,
        start: scene.start,
        duration: scene.duration,
        sourceStart: 0,
        assetDuration: null,
        fileUrl: null,
        thumbUrl:
          !isMotion && image
            ? `/api/projects/${projectId}/scenes/image/${image}`
            : null,
        sceneSpec: spec,
        motion,
        transition,
      };
    });
    const next = [...visualsRef.current, ...created].sort(
      (left, right) => left.start - right.start,
    );
    commitVisuals(next);
    selectVisual(created[0].id);
    setSelectedId(null);
    movePlayhead(created[0].start);
    setNotice(`Generated ${created.length} filler scenes`);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 5000);
  }

  function applyVisualPatch(clip: ProjectVisual, patch: VisualPatch): ProjectVisual {
    const next: ProjectVisual = { ...clip };
    // An asset always means a library clip, even if the agent omitted `kind`.
    const kind = patch.kind ?? (patch.asset ? "library" : clip.kind);
    next.kind = kind;

    if (patch.sceneSpec) next.sceneSpec = patch.sceneSpec;
    if (patch.asset) {
      next.assetId = patch.assetId ?? next.assetId;
      next.assetKind = patch.asset.kind;
      next.fileUrl = patch.asset.fileUrl;
      next.thumbUrl = patch.asset.thumbUrl;
      next.assetDuration = patch.asset.duration ?? null;
      next.sourceStart = 0;
      if (patch.asset.kind === "video" && patch.asset.duration > 0) {
        next.duration = Math.max(MIN_CLIP, Math.min(next.duration, patch.asset.duration));
      }
      if (patch.asset.title) next.title = patch.asset.title;
    } else if (patch.assetId !== undefined) {
      next.assetId = patch.assetId ?? null;
    }

    if (kind === "scene") {
      next.assetId = null;
      next.assetKind = null;
      next.fileUrl = null;
      next.assetDuration = null;
      next.sourceStart = 0;
      if (patch.sceneSpec?.title) next.title = patch.sceneSpec.title;
      const image = next.sceneSpec?.image;
      next.thumbUrl = image
        ? `/api/projects/${projectId}/scenes/image/${image}`
        : null;
    } else if (kind === "motion") {
      next.assetId = null;
      next.assetKind = null;
      next.fileUrl = null;
      next.thumbUrl = null;
      next.assetDuration = null;
      next.sourceStart = 0;
      if (patch.sceneSpec?.title) next.title = patch.sceneSpec.title;
    }

    if (patch.motion) next.motion = patch.motion;
    if (patch.transition) next.transition = { ...patch.transition };
    return next;
  }

  useEffect(() => {
    if (!visualEdit || visualEdit.nonce === visualEditNonceRef.current) return;
    visualEditNonceRef.current = visualEdit.nonce;
    const target = visualsRef.current.find((clip) => clip.id === visualEdit.visualId);
    if (!target) return;
    const updated = applyVisualPatch(target, visualEdit.patch);
    commitVisuals(
      visualsRef.current.map((clip) =>
        clip.id === target.id ? updated : clip,
      ),
    );
    selectVisual(target.id);
    setSelectedId(null);
    const position = playheadValueRef.current;
    if (position < target.start || position >= target.start + target.duration) {
      movePlayhead(target.start + Math.min(0.3, target.duration / 2));
    }
    const motion = visualEdit.patch.motion;
    setNotice(
      visualEdit.note ??
        (motion ? `Framing: ${motionLabel(motion)}` : "Visual updated"),
    );
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 4000);
  }, [visualEdit?.nonce]);

  function pollFill(): void {
    if (fillPollRef.current !== null) window.clearTimeout(fillPollRef.current);
    fillPollRef.current = window.setTimeout(() => {
      void (async () => {
        try {
          const { job } = await getFillStatus(projectId);
          if (!job) {
            setFill(null);
            return;
          }
          setFill(job);
          if (job.state === "running") {
            pollFill();
            return;
          }
          if (job.state === "ready") {
            applyFillScenes(job.scenes);
          } else {
            onError(job.error ?? "The visual fill failed.");
          }
          setFill(null);
        } catch (error) {
          onError(error instanceof Error ? error.message : "The visual fill failed.");
          setFill(null);
        }
      })();
    }, 2000);
  }

  async function chooseFillMode(mode: FillMode): Promise<void> {
    setFillModeOpen(false);
    if (fill?.state === "running" || fillStarting) return;
    if (!ready) return;
    if (!canMix) {
      setNotice("Approve a take before filling the visuals.");
      return;
    }
    const beats = computeFillBeats();
    if (!beats.length) {
      setNotice("The visual track is already filled.");
      return;
    }
    if (beats.length > 24) {
      setNotice("Too many empty beats for one fill; fill a section first.");
      return;
    }
    setFillStarting(true);
    try {
      const result = await startFill(projectId, beats, mode);
      setFill(result.job);
      pollFill();
    } catch (error) {
      onError(error instanceof Error ? error.message : "The visual fill failed.");
    } finally {
      setFillStarting(false);
    }
  }

  function changeZoom(nextZoom: number, anchor?: number): void {
    const clamped = clamp(nextZoom, 1, 8);
    if (Math.abs(clamped - zoom) < 0.001) return;
    const anchorTime = anchor ?? playheadValueRef.current;
    const scroll = scrollRef.current;
    const nextPps = (viewportWidth / baseDuration) * clamped;
    setZoom(clamped);
    requestAnimationFrame(() => {
      if (!scroll) return;
      scroll.scrollLeft = Math.max(0, anchorTime * nextPps - scroll.clientWidth / 2);
    });
  }

  function timeAt(event: { clientX: number }, element: HTMLElement): number {
    const rect = element.getBoundingClientRect();
    return clamp((event.clientX - rect.left) / ppsRef.current, 0, timelineDuration);
  }

  function neighbors(original: TimelineClip[], clipId: string) {
    const others = original
      .filter((clip) => clip.id !== clipId)
      .sort((left, right) => left.start - right.start);
    const target = original.find((clip) => clip.id === clipId);
    const targetStart = target?.start ?? 0;
    let previousEnd = 0;
    let nextStart = Number.POSITIVE_INFINITY;
    for (const clip of others) {
      if (clip.start < targetStart) previousEnd = Math.max(previousEnd, clipEnd(clip));
      else if (clip.start > targetStart) nextStart = Math.min(nextStart, clip.start);
    }
    return { previousEnd, nextStart };
  }

  function beginTrackDrag(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (!ready) return;
    selectVisual(null);
    const canvas = event.currentTarget;
    const time = timeAt(event, canvas);
    const rect = canvas.getBoundingClientRect();
    const pointerX = event.clientX - rect.left;
    const clip = clipsRef.current.find(
      (item) => time >= item.start && time <= clipEnd(item),
    );
    canvas.setPointerCapture(event.pointerId);

    if (!clip) {
      if (playingRef.current) pausePlayback();
      setSelectedId(null);
      dragRef.current = {
        mode: "seek",
        pointerId: event.pointerId,
        startX: event.clientX,
        anchorTime: time,
        original: clipsRef.current,
        moved: false,
      };
      seekTo(time, false);
      return;
    }

    const x0 = clip.start * ppsRef.current;
    const x1 = clipEnd(clip) * ppsRef.current;
    let mode: DragState["mode"] = "move";
    if (Math.abs(pointerX - x0) <= EDGE_GRAB) mode = "trim-left";
    else if (Math.abs(pointerX - x1) <= EDGE_GRAB) mode = "trim-right";

    setSelectedId(clip.id);
    if (playingRef.current) pausePlayback();
    movePlayhead(time);
    dragRef.current = {
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      anchorTime: time,
      clipId: clip.id,
      original: clipsRef.current.map((item) => ({ ...item })),
      moved: false,
    };
  }

  function moveTrackDrag(event: ReactPointerEvent<HTMLCanvasElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = (event.clientX - drag.startX) / ppsRef.current;

    if (drag.mode === "seek") {
      seekTo(drag.anchorTime + delta, false);
      return;
    }
    if (!drag.clipId) return;
    const originalClip = drag.original.find((clip) => clip.id === drag.clipId);
    if (!originalClip) return;
    if (Math.abs(delta) > 0.005) drag.moved = true;
    const { previousEnd, nextStart } = neighbors(drag.original, drag.clipId);

    let updated: TimelineClip = { ...originalClip };
    if (drag.mode === "move") {
      const minStart = Math.max(0, previousEnd);
      const maxStart = nextStart === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : nextStart - clipLength(originalClip);
      const start = clamp(originalClip.start + delta, minStart, Math.max(minStart, maxStart));
      updated = { ...originalClip, start };
    } else if (drag.mode === "trim-left") {
      const minDelta = Math.max(-originalClip.sourceStart, previousEnd - originalClip.start);
      const maxDelta = clipLength(originalClip) - MIN_CLIP;
      const shift = clamp(delta, minDelta, maxDelta);
      updated = {
        ...originalClip,
        start: originalClip.start + shift,
        sourceStart: originalClip.sourceStart + shift,
      };
    } else {
      const maxBySource = Math.max(MIN_CLIP, sourceDurationRef.current - originalClip.sourceStart);
      const maxByNeighbor = nextStart === Number.POSITIVE_INFINITY
        ? maxBySource
        : Math.max(MIN_CLIP, nextStart - originalClip.start);
      const length = clamp(clipLength(originalClip) + delta, MIN_CLIP, Math.min(maxBySource, maxByNeighbor));
      updated = { ...originalClip, sourceEnd: originalClip.sourceStart + length };
    }

    const next = drag.original
      .map((clip) => (clip.id === drag.clipId ? updated : clip))
      .sort((left, right) => left.start - right.start);
    clipsRef.current = next;
    setClips(next);
  }

  function endTrackDrag(event: ReactPointerEvent<HTMLCanvasElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // capture already released
    }
    if (drag.mode === "seek" || !drag.moved) return;
    historyRef.current.push({
      clips: drag.original,
      visuals: visualsRef.current.map((clip) => ({ ...clip })),
    });
    if (historyRef.current.length > 50) historyRef.current.shift();
    redoRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
    queueSave(clipsRef.current);
  }

  function beginVisualDrag(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (!ready) return;
    const canvas = event.currentTarget;
    const time = timeAt(event, canvas);
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const clip = visualsRef.current.find(
      (item) => time >= item.start && time <= item.start + item.duration,
    );
    canvas.setPointerCapture(event.pointerId);
    if (playingRef.current) pausePlayback();
    if (!clip) {
      selectVisual(null);
      movePlayhead(time);
      visualDragRef.current = {
        mode: "seek",
        pointerId: event.pointerId,
        startX: event.clientX,
        anchorTime: time,
        original: visualsRef.current.map((item) => ({ ...item })),
        moved: false,
      };
      return;
    }
    const x0 = clip.start * ppsRef.current;
    const x1 = (clip.start + clip.duration) * ppsRef.current;
    let mode: VisualDragState["mode"] = "move";
    if (Math.abs(x - x0) <= EDGE_GRAB) mode = "trim-left";
    else if (Math.abs(x - x1) <= EDGE_GRAB) mode = "trim-right";
    selectVisual(clip.id);
    setSelectedId(null);
    movePlayhead(time);
    visualDragRef.current = {
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      anchorTime: time,
      clipId: clip.id,
      original: visualsRef.current.map((item) => ({ ...item })),
      originalClip: { ...clip },
      moved: false,
    };
  }

  function moveVisualDrag(event: ReactPointerEvent<HTMLCanvasElement>): void {
    const drag = visualDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = (event.clientX - drag.startX) / ppsRef.current;
    if (drag.mode === "seek") {
      seekTo(drag.anchorTime + delta, false);
      return;
    }
    const original = drag.originalClip;
    if (!original || !drag.clipId) return;
    if (Math.abs(delta) > 0.005) drag.moved = true;
    const others = drag.original.filter((item) => item.id !== drag.clipId);
    const previousEnd = others
      .filter((item) => item.start < original.start)
      .reduce((end, item) => Math.max(end, item.start + item.duration), 0);
    const nextStart = others
      .filter((item) => item.start > original.start)
      .reduce((start, item) => Math.min(start, item.start), Number.POSITIVE_INFINITY);

    let updated: ProjectVisual = { ...original };
    const isVideo =
      original.kind === "library" && visualAssetKind(original) === "video";
    if (drag.mode === "move") {
      const minStart = previousEnd;
      const maxStart =
        nextStart === Number.POSITIVE_INFINITY
          ? Number.POSITIVE_INFINITY
          : nextStart - original.duration;
      updated = {
        ...original,
        start: clamp(original.start + delta, minStart, Math.max(minStart, maxStart)),
      };
    } else if (drag.mode === "trim-left") {
      const minDelta = Math.max(
        -original.start,
        previousEnd - original.start,
        isVideo ? -original.sourceStart : Number.NEGATIVE_INFINITY,
      );
      const maxDelta = original.duration - MIN_CLIP;
      const shift = clamp(delta, minDelta, maxDelta);
      updated = {
        ...original,
        start: original.start + shift,
        duration: original.duration - shift,
        sourceStart: isVideo ? original.sourceStart + shift : original.sourceStart,
      };
    } else {
      const maxBySource =
        isVideo && original.assetDuration != null
          ? Math.max(MIN_CLIP, original.assetDuration - original.sourceStart)
          : Number.POSITIVE_INFINITY;
      const maxByNext =
        nextStart === Number.POSITIVE_INFINITY
          ? Number.POSITIVE_INFINITY
          : Math.max(MIN_CLIP, nextStart - original.start);
      updated = {
        ...original,
        duration: clamp(
          original.duration + delta,
          MIN_CLIP,
          Math.min(maxBySource, maxByNext),
        ),
      };
    }

    const next = drag.original
      .map((item) => (item.id === drag.clipId ? updated : item))
      .sort((left, right) => left.start - right.start);
    visualsRef.current = next;
    visualsDirtyRef.current = true;
    setVisuals(next);
    syncPreview();
  }

  function endVisualDrag(event: ReactPointerEvent<HTMLCanvasElement>): void {
    const drag = visualDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    visualDragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // capture already released
    }
    if (drag.mode === "seek" || !drag.moved) return;
    historyRef.current.push({
      clips: clipsRef.current.map((clip) => ({ ...clip })),
      visuals: drag.original,
    });
    if (historyRef.current.length > 50) historyRef.current.shift();
    redoRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
    queueVisualSave(visualsRef.current);
    syncPreview();
  }

  function dropRange(asset: VisualAsset, pointerTime: number) {
    const natural =
      asset.kind === "image"
        ? DEFAULT_IMAGE_SECONDS
        : Math.max(
            0.5,
            asset.duration && asset.duration > 0
              ? asset.duration
              : DEFAULT_IMAGE_SECONDS,
          );
    if (selection && selection.end - selection.start >= 0.1) {
      const selected = selection.end - selection.start;
      return {
        start: selection.start,
        duration: asset.kind === "image" ? selected : Math.min(selected, natural),
      };
    }
    return { start: Math.max(0, pointerTime), duration: natural };
  }

  function pushVisuals(
    existing: ProjectVisual[],
    inserted: ProjectVisual,
    at: number,
    length: number,
  ): ProjectVisual[] {
    const result: ProjectVisual[] = [];
    for (const clip of existing) {
      const end = clip.start + clip.duration;
      if (end <= at + 1e-6) {
        result.push({ ...clip });
        continue;
      }
      if (clip.start >= at - 1e-6) {
        result.push({ ...clip, start: clip.start + length });
        continue;
      }
      const leftDuration = at - clip.start;
      const rightDuration = end - at;
      if (leftDuration >= 0.1) {
        result.push({ ...clip, duration: leftDuration });
      }
      if (rightDuration >= 0.1) {
        result.push({
          ...clip,
          id: newUuid(),
          start: at + length,
          duration: rightDuration,
          sourceStart:
            clip.kind === "library" && visualAssetKind(clip) === "video"
              ? clip.sourceStart + leftDuration
              : 0,
        });
      }
    }
    result.push(inserted);
    return result.sort((left, right) => left.start - right.start);
  }

  function dropTimeFrom(event: ReactDragEvent<HTMLElement>): number {
    const rect = event.currentTarget.getBoundingClientRect();
    return clamp(
      (event.clientX - rect.left) / ppsRef.current,
      0,
      timelineDuration,
    );
  }

  function assetFromTransfer(dataTransfer: DataTransfer): VisualAsset | null {
    try {
      const raw = dataTransfer.getData("application/x-redline-asset");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<VisualAsset>;
      if (
        !parsed.id ||
        (parsed.kind !== "video" && parsed.kind !== "image") ||
        !parsed.fileUrl
      ) {
        return null;
      }
      return {
        id: parsed.id,
        kind: parsed.kind,
        title: String(parsed.title ?? "B-roll"),
        duration: typeof parsed.duration === "number" ? parsed.duration : null,
        fileUrl: parsed.fileUrl,
        thumbUrl: parsed.thumbUrl ?? null,
      };
    } catch {
      return null;
    }
  }

  function placeAsset(asset: VisualAsset, pointerTime: number): void {
    const range = dropRange(asset, pointerTime);
    const clip: ProjectVisual = {
      id: newUuid(),
      assetId: asset.id,
      kind: "library",
      assetKind: asset.kind === "image" ? "image" : "video",
      title: asset.title,
      start: range.start,
      duration: range.duration,
      sourceStart: 0,
      assetDuration: asset.duration ?? null,
      fileUrl: asset.fileUrl,
      thumbUrl: asset.thumbUrl,
      motion: null,
      transition: null,
    };
    commitVisuals(
      pushVisuals(visualsRef.current, clip, range.start, range.duration),
    );
    selectVisual(clip.id);
    setSelectedId(null);
    movePlayhead(range.start);
    setNotice(`B-roll placed at ${formatClock(range.start)}`);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 4000);
  }

  function onTimelineDragOver(event: ReactDragEvent<HTMLDivElement>): void {
    const types = Array.from(event.dataTransfer.types);
    if (
      !dragAssetRef.current &&
      !types.includes("application/x-redline-asset")
    ) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const asset = dragAssetRef.current;
    const time = dropTimeFrom(event);
    if (asset) {
      const range = dropRange(asset, time);
      setDropPreview({ ...range, title: asset.title });
    } else {
      setDropPreview({
        start: time,
        duration: DEFAULT_IMAGE_SECONDS,
        title: "B-roll",
      });
    }
  }

  function onTimelineDragLeave(event: ReactDragEvent<HTMLDivElement>): void {
    if (
      event.relatedTarget &&
      event.currentTarget.contains(event.relatedTarget as Node)
    ) {
      return;
    }
    setDropPreview(null);
  }

  function onTimelineDrop(event: ReactDragEvent<HTMLDivElement>): void {
    event.preventDefault();
    const asset =
      dragAssetRef.current ?? assetFromTransfer(event.dataTransfer);
    dragAssetRef.current = null;
    setDropPreview(null);
    if (!asset) return;
    placeAsset(asset, dropTimeFrom(event));
  }

  function seekMusic(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (!ready) return;
    if (playingRef.current) pausePlayback();
    seekTo(timeAt(event, event.currentTarget), false);
  }

  function beginRulerDrag(event: ReactPointerEvent<HTMLCanvasElement>): void {
    if (!ready) return;
    const canvas = event.currentTarget;
    const time = timeAt(event, canvas);
    canvas.setPointerCapture(event.pointerId);
    if (playingRef.current) pausePlayback();
    if (event.shiftKey) {
      dragRef.current = {
        mode: "select",
        pointerId: event.pointerId,
        startX: event.clientX,
        anchorTime: time,
        original: clipsRef.current,
        moved: false,
      };
      setSelectedId(null);
      onSelectionChange({ start: time, end: time });
      return;
    }
    dragRef.current = {
      mode: "seek",
      pointerId: event.pointerId,
      startX: event.clientX,
      anchorTime: time,
      original: clipsRef.current,
      moved: false,
    };
    seekTo(time, false);
  }

  function moveRulerDrag(event: ReactPointerEvent<HTMLCanvasElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const time = timeAt(event, event.currentTarget);
    if (drag.mode === "select") {
      onSelectionChange({
        start: Math.min(drag.anchorTime, time),
        end: Math.max(drag.anchorTime, time),
      });
    } else {
      seekTo(time, false);
    }
  }

  function endRulerDrag(event: ReactPointerEvent<HTMLCanvasElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // capture already released
    }
    if (drag.mode === "select" && selection && selection.end - selection.start < 0.05) {
      onSelectionChange(null);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setBuffer(null);
    setPeaks(null);
    setLoadError(null);
    setClips([]);
    clipsRef.current = [];
    setSelectedId(null);
    movePlayhead(0);
    finishPlayback(0);

    if (!take.audioUrl) {
      setLoadError("This take has no audio yet.");
      return;
    }

    const cachedBuffer = bufferCache.get(take.id);
    if (cachedBuffer) {
      const cachedPeaks = peaksCache.get(take.id) ?? computePeaks(cachedBuffer);
      peaksCache.set(take.id, cachedPeaks);
      setBuffer(cachedBuffer);
      setPeaks(cachedPeaks);
      return;
    }

    void (async () => {
      try {
        const response = await fetch(take.audioUrl as string);
        if (!response.ok) throw new Error("Could not load the voiceover audio.");
        const bytes = await response.arrayBuffer();
        const decoded = await decodeAudio(bytes);
        if (cancelled) return;
        bufferCache.set(take.id, decoded);
        const computed = computePeaks(decoded);
        peaksCache.set(take.id, computed);
        setBuffer(decoded);
        setPeaks(computed);
      } catch (error) {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : "Could not load the voiceover audio.");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [take.id, take.audioUrl]);

  useEffect(() => {
    if (!ready || initializedRef.current === take.id) return;
    initializedRef.current = take.id;
    const duration = sourceDurationRef.current;
    const stored = take.timeline?.clips;
    const initial = Array.isArray(stored)
      ? stored.map((clip) => ({ ...clip }))
      : [{ id: "clip-1", sourceStart: 0, sourceEnd: duration, start: 0 }];
    clipsRef.current = initial;
    setClips(initial);
    historyRef.current = [];
    redoRef.current = [];
    setCanUndo(false);
    setCanRedo(false);
  }, [ready, take.id, take.timeline]);

  useEffect(() => {
    if (visualsDirtyRef.current) return;
    const initial = initialVisuals.map((clip) =>
      normalizeProjectVisual({ ...clip }),
    );
    visualsRef.current = initial;
    setVisuals(initial);
  }, [initialVisuals]);

  useEffect(() => {
    let cancelled = false;
    for (const clip of visuals) {
      if (!clip.thumbUrl || thumbCache.has(clip.thumbUrl)) continue;
      const image = new Image();
      image.onload = () => {
        if (!cancelled) setThumbsVersion((version) => version + 1);
      };
      image.src = clip.thumbUrl;
      thumbCache.set(clip.thumbUrl, image);
    }
    return () => {
      cancelled = true;
    };
  }, [visuals]);

  useEffect(() => {
    syncPreview();
  }, [visuals]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewportWidth(element.clientWidth));
    observer.observe(element);
    setViewportWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (pausedByPreview && playingRef.current) pausePlayback();
  }, [pausedByPreview]);

  useEffect(() => {
    return () => {
      if (fillPollRef.current !== null) {
        window.clearTimeout(fillPollRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setMusicError(null);
    if (!music.length) {
      setBeds([]);
      return;
    }
    void (async () => {
      const loaded: Array<{
        role: "background" | "ambient";
        buffer: AudioBuffer;
        peaks: Float32Array;
      }> = [];
      for (const row of music) {
        const cached = bedCache.get(row.audioUrl);
        if (cached) {
          loaded.push({ role: row.role, ...cached });
          continue;
        }
        const response = await fetch(row.audioUrl);
        if (!response.ok) throw new Error("Could not load the music bed.");
        const decoded = await decodeAudio(await response.arrayBuffer());
        const entry = { buffer: decoded, peaks: computePeaks(decoded) };
        bedCache.set(row.audioUrl, entry);
        loaded.push({ role: row.role, ...entry });
      }
      if (!cancelled) setBeds(loaded);
    })().catch((error) => {
      if (!cancelled) {
        setMusicError(
          error instanceof Error ? error.message : "Could not load the music bed.",
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [musicKey]);

  useEffect(() => {
    if (playSignal <= 0) return;
    onPlaybackStart?.();
    startPlayback(0);
  }, [playSignal]);

  useEffect(() => {
    if (playheadValueRef.current > timelineEnd) {
      movePlayhead(timelineEnd);
    }
  }, [timelineEnd]);

  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const content = contentRef.current;
      const anchor = content
        ? (event.clientX - content.getBoundingClientRect().left) / ppsRef.current
        : playheadValueRef.current;
      changeZoom(zoom * (event.deltaY < 0 ? 1.2 : 1 / 1.2), anchor);
    };
    wheelHandlerRef.current = onWheel;
    const element = scrollRef.current;
    if (!element) return;
    const listener = (event: WheelEvent) => wheelHandlerRef.current(event);
    element.addEventListener("wheel", listener, { passive: false });
    return () => element.removeEventListener("wheel", listener);
  }, [zoom]);

  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (event.key === "Escape" && fillModeOpen) {
      event.preventDefault();
      setFillModeOpen(false);
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target &&
      target.closest(
        "input, textarea, select, button, a, [contenteditable='true'], [role='button']",
      )
    ) {
      return;
    }
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if (modifier) return;
    switch (event.key) {
      case " ":
        event.preventDefault();
        togglePlay();
        break;
      case "s":
      case "S":
        event.preventDefault();
        splitAtPlayhead();
        break;
      case "Delete":
      case "Backspace":
        event.preventDefault();
        if (selectedVisualRef.current) deleteVisual();
        else deleteSelected();
        break;
      case "ArrowLeft":
        event.preventDefault();
        seekTo(playheadValueRef.current - (event.shiftKey ? 1 : 0.1), playingRef.current);
        break;
      case "ArrowRight":
        event.preventDefault();
        seekTo(playheadValueRef.current + (event.shiftKey ? 1 : 0.1), playingRef.current);
        break;
      case "Home":
        event.preventDefault();
        seekTo(0, playingRef.current);
        break;
      case "End":
        event.preventDefault();
        seekTo(timelineEndRef.current, playingRef.current);
        break;
      case "Escape":
        onSelectionChange(null);
        setSelectedId(null);
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible" && playingRef.current) {
        const position = currentPosition();
        movePlayhead(position);
        if (rafRef.current === null) rafRef.current = requestAnimationFrame(tick);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    const onBeforeUnload = () => flushSave();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      flushRef.current();
      flushVisualRef.current();
    };
  }, []);

  useEffect(() => {
    const ruler = rulerCanvasRef.current;
    const track = trackCanvasRef.current;
    if (!ruler || !track || viewportWidth <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, contentWidth);

    const prepare = (canvas: HTMLCanvasElement, height: number) => {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      return context;
    };

    const rulerContext = prepare(ruler, RULER_HEIGHT);
    const trackContext = prepare(track, TRACK_HEIGHT);
    const visualCanvas = visualCanvasRef.current;
    const visualContext = visualCanvas
      ? prepare(visualCanvas, VISUAL_LANE_HEIGHT)
      : null;
    const musicCanvas = musicCanvasRef.current;
    const musicContext =
      musicCanvas && musicLaneHeight > 0
        ? prepare(musicCanvas, musicLaneHeight)
        : null;
    if (!rulerContext || !trackContext) return;

    rulerContext.clearRect(0, 0, width, RULER_HEIGHT);
    rulerContext.fillStyle = "#111513";
    rulerContext.fillRect(0, 0, width, RULER_HEIGHT);
    rulerContext.strokeStyle = "#2a312b";
    rulerContext.lineWidth = 1;
    rulerContext.beginPath();
    rulerContext.moveTo(0, RULER_HEIGHT - 0.5);
    rulerContext.lineTo(width, RULER_HEIGHT - 0.5);
    rulerContext.stroke();

    const step = tickStep(pps);
    rulerContext.font = '10px "Geist Mono", ui-monospace, monospace';
    rulerContext.textBaseline = "top";
    for (let index = 0; index * step <= timelineDuration + 0.001; index += 1) {
      const time = index * step;
      const x = Math.round(time * pps) + 0.5;
      rulerContext.strokeStyle = "#3a433b";
      rulerContext.beginPath();
      rulerContext.moveTo(x, RULER_HEIGHT - 7);
      rulerContext.lineTo(x, RULER_HEIGHT - 1);
      rulerContext.stroke();
      rulerContext.fillStyle = "#8b978c";
      rulerContext.fillText(formatClock(time, step < 1), x + 4, 5);
    }

    if (visualContext) {
      visualContext.clearRect(0, 0, width, VISUAL_LANE_HEIGHT);
      visualContext.fillStyle = "#0d1310";
      visualContext.fillRect(0, 0, width, VISUAL_LANE_HEIGHT);
      const laneTop = 4;
      const laneHeight = VISUAL_LANE_HEIGHT - 8;
      visualContext.fillStyle = "#121a15";
      visualContext.fillRect(0, laneTop, width, laneHeight);

      for (const clip of visuals) {
        const x0 = clip.start * pps;
        const x1 = (clip.start + clip.duration) * pps;
        const clipWidth = Math.max(1, x1 - x0);
        const selected = clip.id === selectedVisualId;
        roundRect(
          visualContext,
          x0 + 0.5,
          laneTop + 0.5,
          Math.max(1, clipWidth - 1),
          laneHeight - 1,
          8,
        );
        visualContext.fillStyle = "#1b241e";
        visualContext.fill();

        const image = clip.thumbUrl ? thumbCache.get(clip.thumbUrl) : null;
        if (image && image.complete && image.naturalWidth > 0) {
          visualContext.save();
          roundRect(
            visualContext,
            x0 + 0.5,
            laneTop + 0.5,
            Math.max(1, clipWidth - 1),
            laneHeight - 1,
            8,
          );
          visualContext.clip();
          const scale = Math.max(
            clipWidth / image.naturalWidth,
            laneHeight / image.naturalHeight,
          );
          const drawWidth = image.naturalWidth * scale;
          const drawHeight = image.naturalHeight * scale;
          visualContext.drawImage(
            image,
            x0 + (clipWidth - drawWidth) / 2,
            laneTop + (laneHeight - drawHeight) / 2,
            drawWidth,
            drawHeight,
          );
          const gradient = visualContext.createLinearGradient(
            0,
            laneTop + laneHeight - 22,
            0,
            laneTop + laneHeight,
          );
          gradient.addColorStop(0, "rgba(8, 11, 9, 0)");
          gradient.addColorStop(1, "rgba(8, 11, 9, 0.86)");
          visualContext.fillStyle = gradient;
          visualContext.fillRect(
            x0,
            laneTop + laneHeight - 22,
            clipWidth,
            22,
          );
          visualContext.restore();
        }

        visualContext.save();
        roundRect(
          visualContext,
          x0 + 0.5,
          laneTop + 0.5,
          Math.max(1, clipWidth - 1),
          laneHeight - 1,
          8,
        );
        visualContext.clip();
        visualContext.font = '10px "Geist Mono", ui-monospace, monospace';
        visualContext.textBaseline = "bottom";
        visualContext.fillStyle = "#e6ece4";
        visualContext.fillText(
          clip.title,
          x0 + 8,
          laneTop + laneHeight - 6,
          Math.max(20, clipWidth - 16),
        );
        visualContext.restore();

        if (clip.kind === "motion" && clipWidth > 52) {
          visualContext.save();
          visualContext.font = '10px "Geist Mono", ui-monospace, monospace';
          visualContext.textBaseline = "top";
          visualContext.textAlign = "right";
          visualContext.fillStyle = "#8b978c";
          visualContext.fillText("MOTION", x1 - 8, laneTop + 7);
          visualContext.restore();
        }

        roundRect(
          visualContext,
          x0 + 0.5,
          laneTop + 0.5,
          Math.max(1, clipWidth - 1),
          laneHeight - 1,
          8,
        );
        visualContext.strokeStyle = selected ? "#d14318" : "#343d35";
        visualContext.lineWidth = selected ? 1.5 : 1;
        visualContext.stroke();

        if (selected) {
          visualContext.fillStyle = "#d14318";
          visualContext.fillRect(x0 + 3, laneTop + laneHeight / 2 - 10, 2, 20);
          visualContext.fillRect(x1 - 5, laneTop + laneHeight / 2 - 10, 2, 20);
        }
      }

      // A small diamond marks each boundary that enters with a transition.
      for (const clip of visuals) {
        if (!clip.transition) continue;
        const chipX = clamp(clip.start * pps, 6, Math.max(6, width - 6));
        const chipY = laneTop + 8;
        visualContext.beginPath();
        visualContext.moveTo(chipX, chipY - 5);
        visualContext.lineTo(chipX + 5, chipY);
        visualContext.lineTo(chipX, chipY + 5);
        visualContext.lineTo(chipX - 5, chipY);
        visualContext.closePath();
        visualContext.fillStyle = "rgba(209, 67, 24, 0.9)";
        visualContext.fill();
      }

      if (dropPreview) {
        const x0 = dropPreview.start * pps;
        const x1 = (dropPreview.start + dropPreview.duration) * pps;
        visualContext.fillStyle = "rgba(209, 67, 24, 0.22)";
        visualContext.fillRect(
          x0,
          laneTop,
          Math.max(1, x1 - x0),
          laneHeight,
        );
        visualContext.strokeStyle = "rgba(255, 122, 82, 0.9)";
        visualContext.lineWidth = 1.5;
        visualContext.setLineDash([6, 4]);
        visualContext.strokeRect(
          x0 + 0.5,
          laneTop + 0.5,
          Math.max(1, x1 - x0 - 1),
          laneHeight - 1,
        );
        visualContext.setLineDash([]);
        visualContext.font = '10px "Geist Mono", ui-monospace, monospace';
        visualContext.textBaseline = "bottom";
        visualContext.fillStyle = "#ffd9cc";
        visualContext.fillText(
          dropPreview.title,
          x0 + 8,
          laneTop + laneHeight - 6,
          Math.max(20, x1 - x0 - 16),
        );
      }

      if (!visuals.length && !dropPreview) {
        visualContext.font = '10px "Geist Mono", ui-monospace, monospace';
        visualContext.textBaseline = "middle";
        visualContext.fillStyle = "#7c887e";
        visualContext.fillText(
          "Drag B-roll or images here",
          12,
          laneTop + laneHeight / 2,
        );
      }
    }

    trackContext.clearRect(0, 0, width, TRACK_HEIGHT);
    trackContext.fillStyle = "#0e1210";
    trackContext.fillRect(0, 0, width, TRACK_HEIGHT);
    trackContext.fillStyle = "#141a16";
    trackContext.fillRect(0, 6, width, TRACK_HEIGHT - 12);

    const top = 6;
    const height = TRACK_HEIGHT - 12;
    const middle = top + height / 2;
    const half = (height - 12) / 2;

    for (const clip of clips) {
      const x0 = clip.start * pps;
      const x1 = clipEnd(clip) * pps;
      const clipWidth = Math.max(1, x1 - x0);
      const selected = clip.id === selectedId;

      roundRect(trackContext, x0 + 0.5, top + 0.5, Math.max(1, clipWidth - 1), height - 1, 10);
      trackContext.fillStyle = selected ? "#27221c" : "#1c231e";
      trackContext.fill();

      if (peaks && sourceDuration > 0 && clipWidth > 2) {
        trackContext.save();
        roundRect(trackContext, x0 + 0.5, top + 0.5, Math.max(1, clipWidth - 1), height - 1, 10);
        trackContext.clip();
        trackContext.fillStyle = selected ? "#8a6a52" : "#5f6e63";
        const binCount = peaks.length / 2;
        const columns = Math.max(1, Math.min(Math.ceil(clipWidth), 12000));
        const columnWidth = clipWidth / columns;
        const span = clipLength(clip);
        for (let column = 0; column < columns; column += 1) {
          const startTime = clip.sourceStart + (column / columns) * span;
          const endTime = clip.sourceStart + ((column + 1) / columns) * span;
          const firstBin = clamp(
            Math.floor((startTime / sourceDuration) * binCount),
            0,
            binCount - 1,
          );
          const lastBin = clamp(
            Math.ceil((endTime / sourceDuration) * binCount),
            firstBin + 1,
            binCount,
          );
          let low = 0;
          let high = 0;
          for (let bin = firstBin; bin < lastBin; bin += 1) {
            if (peaks[bin * 2] < low) low = peaks[bin * 2];
            if (peaks[bin * 2 + 1] > high) high = peaks[bin * 2 + 1];
          }
          const x = x0 + (column / columns) * clipWidth;
          const yTop = middle - high * half;
          const yBottom = middle - low * half;
          trackContext.fillRect(x, yTop, Math.max(1, columnWidth), Math.max(1, yBottom - yTop));
        }
        trackContext.restore();
      }

      roundRect(trackContext, x0 + 0.5, top + 0.5, Math.max(1, clipWidth - 1), height - 1, 10);
      trackContext.strokeStyle = selected ? "#d14318" : "#343d35";
      trackContext.lineWidth = selected ? 1.5 : 1;
      trackContext.stroke();

      if (selected) {
        trackContext.fillStyle = "#d14318";
        trackContext.fillRect(x0 + 3, middle - 10, 2, 20);
        trackContext.fillRect(x1 - 5, middle - 10, 2, 20);
      }
    }

    if (selection && selection.end > selection.start) {
      const startX = selection.start * pps;
      const endX = selection.end * pps;
      trackContext.fillStyle = "rgba(209, 67, 24, 0.16)";
      trackContext.fillRect(startX, 0, Math.max(1, endX - startX), TRACK_HEIGHT);
      trackContext.fillStyle = "rgba(209, 67, 24, 0.6)";
      trackContext.fillRect(startX, 0, 1, TRACK_HEIGHT);
      trackContext.fillRect(endX - 1, 0, 1, TRACK_HEIGHT);
    }

    if (musicContext && music.length > 0) {
      musicContext.clearRect(0, 0, width, musicLaneHeight);
      const spanWidth = Math.max(1, timelineEnd * pps);
      music.forEach((row, index) => {
        const laneTop = index * (MUSIC_LANE_HEIGHT + MUSIC_LANE_GAP);
        const laneHeight = MUSIC_LANE_HEIGHT;
        const bed = beds.find((item) => item.role === row.role);

        roundRect(
          musicContext,
          0.5,
          laneTop + 0.5,
          Math.max(1, spanWidth - 1),
          laneHeight - 1,
          10,
        );
        musicContext.fillStyle =
          row.role === "background" ? "#121d17" : "#121a1d";
        musicContext.fill();

        if (bed && bed.buffer.duration > 0.05 && timelineEnd > 0.01) {
          musicContext.save();
          roundRect(
            musicContext,
            0.5,
            laneTop + 0.5,
            Math.max(1, spanWidth - 1),
            laneHeight - 1,
            10,
          );
          musicContext.clip();
          musicContext.fillStyle =
            row.role === "background" ? "#42604d" : "#425b62";
          const cycle = bed.buffer.duration;
          const binCount = bed.peaks.length / 2;
          const columns = Math.max(1, Math.min(Math.ceil(spanWidth), 12000));
          const columnWidth = spanWidth / columns;
          const middle = laneTop + laneHeight / 2;
          const half = (laneHeight - 16) / 2;
          for (let column = 0; column < columns; column += 1) {
            const sourceTime = ((column / columns) * timelineEnd) % cycle;
            const bin = clamp(
              Math.floor((sourceTime / cycle) * binCount),
              0,
              binCount - 1,
            );
            const low = bed.peaks[bin * 2];
            const high = bed.peaks[bin * 2 + 1];
            const x = (column / columns) * spanWidth;
            const yTop = middle - high * half;
            const yBottom = middle - low * half;
            musicContext.fillRect(
              x,
              yTop,
              Math.max(1, columnWidth),
              Math.max(1, yBottom - yTop),
            );
          }
          musicContext.restore();
        }

        roundRect(
          musicContext,
          0.5,
          laneTop + 0.5,
          Math.max(1, spanWidth - 1),
          laneHeight - 1,
          10,
        );
        musicContext.strokeStyle = "#2b3831";
        musicContext.lineWidth = 1;
        musicContext.stroke();

        musicContext.save();
        musicContext.font = '10px "Geist Mono", ui-monospace, monospace';
        musicContext.textBaseline = "top";
        musicContext.fillStyle = "#a9b5a9";
        musicContext.fillText(
          `${row.role === "background" ? "BACKGROUND" : "AMBIENT"} · ${
            row.title
          } · ${Math.round(row.levelDb)} dB`,
          8,
          laneTop + 5,
          Math.max(20, spanWidth - 16),
        );
        musicContext.restore();
      });
    }
  }, [
    clips,
    peaks,
    pps,
    contentWidth,
    timelineDuration,
    selection,
    selectedId,
    sourceDuration,
    viewportWidth,
    music,
    beds,
    timelineEnd,
    musicLaneHeight,
    visuals,
    selectedVisualId,
    dropPreview,
    thumbsVersion,
  ]);

  useEffect(() => {
    if (playheadRef.current) {
      playheadRef.current.style.transform = `translateX(${playhead * pps}px)`;
    }
  }, [playhead, pps]);

  return (
    <div className="timeline">
      <BrollTray
        open={trayOpen}
        onClose={() => setTrayOpen(false)}
        onDragStart={(asset) => {
          dragAssetRef.current = asset;
        }}
        onDragEnd={() => {
          dragAssetRef.current = null;
          setDropPreview(null);
        }}
        onPlace={(asset) => placeAsset(asset, playheadValueRef.current)}
      />
      <div className="tl-toolbar">
        <button
          type="button"
          className="btn secondary tl-play"
          onClick={togglePlay}
          disabled={!ready || timelineEnd <= 0}
        >
          {playing ? "Pause" : "Play"}
        </button>
        <span className="mono tl-clock">
          {formatClock(playhead)} <span className="muted">/ {formatClock(timelineEnd)}</span>
        </span>
        {selection && (
          <span className="mono selection-chip">
            {formatClock(selection.start)}–{formatClock(selection.end)}
          </span>
        )}
        <span className="tl-spacer" />
        <button
          type="button"
          className="btn ghost tl-action"
          onClick={splitAtPlayhead}
          disabled={!ready}
          title="Split the clip at the playhead (S)"
        >
          Split
        </button>
        <button
          type="button"
          className="btn ghost tl-action"
          onClick={() => {
            if (selectedVisualRef.current) deleteVisual();
            else deleteSelected();
          }}
          disabled={!selectedId && !selectedVisualId}
          title="Remove the selected clip (Delete)"
        >
          Delete
        </button>
        <button
          type="button"
          className="btn ghost tl-action"
          onClick={undo}
          disabled={!canUndo}
          title="Undo (Ctrl/Cmd+Z)"
        >
          Undo
        </button>
        <button
          type="button"
          className="btn ghost tl-action"
          onClick={redo}
          disabled={!canRedo}
          title="Redo (Shift+Ctrl/Cmd+Z)"
        >
          Redo
        </button>
        <button
          type="button"
          className="btn ghost tl-action"
          onClick={onMixAudio}
          disabled={!canMix}
          title={
            canMix
              ? "Choose background and ambient music"
              : "Approve a take before mixing music"
          }
        >
          Mix audio
        </button>
        <button
          type="button"
          className="btn ghost tl-action"
          onClick={() => setTrayOpen((open) => !open)}
          aria-expanded={trayOpen}
          title="Show video and image B-roll from the library"
        >
          B-roll
        </button>
        <button
          type="button"
          className="btn ghost tl-action"
          onClick={() => setFillModeOpen(true)}
          disabled={!ready || !canMix || fill?.state === "running" || fillStarting}
          title={
            canMix
              ? "Fill every empty visual beat with images, text, or both"
              : "Approve a take first"
          }
        >
          {fill?.state === "running"
            ? "Filling…"
            : fillStarting
              ? "Starting…"
              : "Auto-fill"}
        </button>
        <span className="tl-zoom">
          <button
            type="button"
            className="tl-zoom-btn mono"
            onClick={() => changeZoom(zoom / 1.5)}
            disabled={zoom <= 1}
            title="Zoom out"
          >
            −
          </button>
          <span className="mono muted">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="tl-zoom-btn mono"
            onClick={() => changeZoom(zoom * 1.5)}
            disabled={zoom >= 8}
            title="Zoom in"
          >
            +
          </button>
        </span>
      </div>

      <div className="tl-scroll" ref={scrollRef}>
        <div
          className="tl-content"
          ref={contentRef}
          style={{ width: `${Math.max(1, contentWidth)}px` }}
          onDragOver={onTimelineDragOver}
          onDragLeave={onTimelineDragLeave}
          onDrop={onTimelineDrop}
        >
          <canvas
            ref={rulerCanvasRef}
            className="tl-ruler"
            onPointerDown={beginRulerDrag}
            onPointerMove={moveRulerDrag}
            onPointerUp={endRulerDrag}
            onPointerCancel={endRulerDrag}
          />
          <canvas
            ref={visualCanvasRef}
            className="tl-visual"
            onPointerDown={beginVisualDrag}
            onPointerMove={moveVisualDrag}
            onPointerUp={endVisualDrag}
            onPointerCancel={endVisualDrag}
          />
          <canvas
            ref={trackCanvasRef}
            className="tl-track"
            onPointerDown={beginTrackDrag}
            onPointerMove={moveTrackDrag}
            onPointerUp={endTrackDrag}
            onPointerCancel={endTrackDrag}
          />
          {music.length > 0 && (
            <canvas
              ref={musicCanvasRef}
              className="tl-music"
              onPointerDown={seekMusic}
            />
          )}
          <div className="tl-playhead" ref={playheadRef} aria-hidden="true">
            <span />
          </div>
        </div>
      </div>

      <div className="tl-hint fine">
        {notice ? (
          <span className="tl-notice">{notice}</span>
        ) : fill ? (
          <span className="tl-notice">
            {fill.message} · {fill.progress}% — this can take a few minutes while
            ComfyUI renders.
          </span>
        ) : (
          loadError ??
          musicError ??
          (ready
            ? clips.length === 0
              ? "No clips left. Undo to bring the voice back, or split a take differently."
              : "Drag the clip to move it · drag an edge to trim · B-roll tray drops videos/images · Auto-fill generates filler scenes · Space plays · S splits · Del removes · Shift-drag the ruler to select a range."
            : "Loading the voiceover…")
        )}
        {saveState === "saving" && <span className="tl-save muted"> · Saving…</span>}
        {saveState === "saved" && <span className="tl-save muted"> · Saved</span>}
      </div>

      {fillModeOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setFillModeOpen(false)}
        >
          <div
            className="modal fill-mode-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="fill-mode-title"
            onClick={(event) => event.stopPropagation()}
          >
            <p className="kicker mono">Auto-fill</p>
            <h2 className="fill-mode-title" id="fill-mode-title">
              Fill the empty beats
            </h2>
            <p className="fine fill-mode-lede">
              Choose how the gaps between your clips get covered.
            </p>
            <div className="fill-mode-options">
              <button
                type="button"
                className="fill-mode-option"
                onClick={() => void chooseFillMode("images")}
              >
                <span className="fill-mode-name">Images only</span>
                <span className="fine">
                  Library B-roll and generated images.
                </span>
              </button>
              <button
                type="button"
                className="fill-mode-option"
                onClick={() => void chooseFillMode("text")}
              >
                <span className="fill-mode-name">Text only</span>
                <span className="fine">
                  Animated typography over the brand background.
                </span>
              </button>
              <button
                type="button"
                className="fill-mode-option"
                onClick={() => void chooseFillMode("text-images")}
              >
                <span className="fill-mode-name">Text + images</span>
                <span className="fine">
                  Typography mixed with B-roll and generated images.
                </span>
              </button>
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="btn ghost"
                onClick={() => setFillModeOpen(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
