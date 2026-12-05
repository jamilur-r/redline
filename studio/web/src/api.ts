import type {
  SceneSpec,
  VisualMotion,
  VisualTransition,
} from "../../shared/types.ts";

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

export interface ProviderDef {
  id: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
}

export interface CurrentProvider {
  provider: string;
  baseUrl: string;
  model: string;
  keyMasked: string;
  hasKey: boolean;
}

export interface VoiceProfile {
  id: string;
  name: string;
  status: string;
  approvedAt: string | null;
  samples?: string[];
  error?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface VoiceJob {
  state?: string;
  stage?: string;
  progress?: number;
  message?: string;
  error?: string | null;
  samples?: string[];
}

export interface VoiceState {
  voice: VoiceProfile | null;
  profile: VoiceProfile | null;
  job: VoiceJob | null;
}

export interface Onboarding {
  providers: ProviderDef[];
  provider: CurrentProvider | null;
  voice: VoiceProfile | null;
  providerReady: boolean;
  voiceReady: boolean;
}

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptRow {
  start: number;
  end: number;
  text: string;
  words: TranscriptWord[];
}

export interface TimelineClip {
  id: string;
  sourceStart: number;
  sourceEnd: number;
  start: number;
}

export interface TakeTimeline {
  version: 1;
  clips: TimelineClip[];
}

export interface Take {
  id: string;
  projectId: string;
  number: number;
  name: string;
  script: string;
  status: "draft" | "approved";
  audioStatus: string;
  audioPath?: string;
  audioUrl: string | null;
  transcript?: TranscriptRow[] | null;
  duration?: number;
  timeline?: TakeTimeline | null;
  progress: number;
  message: string | null;
  feedback: string | null;
  notes: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectMusic {
  role: "background" | "ambient";
  libraryId: string | null;
  title: string;
  levelDb: number;
  audioUrl: string;
}

export type {
  SceneAccent,
  SceneAlign,
  SceneIcon,
  SceneMotion,
  SceneRecipe,
  SceneSpec,
  SceneStyle,
  SceneSupport,
  TransitionType,
  VisualMotion,
  VisualTransition,
} from "../../shared/types.ts";

export type ProjectVisualKind = "library" | "scene" | "motion";

export interface ProjectVisual {
  id: string;
  assetId: string | null;
  kind: ProjectVisualKind;
  /** Library clips only: whether the file is a video or a still image. */
  assetKind?: "video" | "image" | null;
  title: string;
  start: number;
  duration: number;
  sourceStart: number;
  assetDuration: number | null;
  fileUrl: string | null;
  thumbUrl: string | null;
  sceneSpec?: SceneSpec | null;
  motion: VisualMotion | null;
  /** How this clip enters (null on the first clip). */
  transition: VisualTransition | null;
}

/**
 * The visual API used to expose library clips as `kind: "video" | "image"`.
 * Normalize any legacy payload to the library/scene/motion model.
 */
export function normalizeProjectVisual(input: ProjectVisual): ProjectVisual {
  const legacyKind = input.kind as string;
  if (legacyKind === "video" || legacyKind === "image") {
    return {
      ...input,
      kind: "library",
      assetKind: input.assetKind ?? legacyKind,
    };
  }
  return input;
}

/** Best-effort video/image distinction for a library visual. */
export function visualAssetKind(clip: ProjectVisual): "video" | "image" {
  if (clip.assetKind === "video" || clip.assetKind === "image") {
    return clip.assetKind;
  }
  const legacyKind = clip.kind as string;
  if (legacyKind === "video" || legacyKind === "image") return legacyKind;
  const url = (clip.fileUrl ?? "").toLowerCase();
  if (/\.(mp4|webm|mov|m4v|mkv|ogv)(\?|$)/.test(url)) return "video";
  if (/\.(png|jpe?g|gif|webp|avif|bmp)(\?|$)/.test(url)) return "image";
  return clip.assetDuration != null ? "video" : "image";
}

export interface Project {
  id: string;
  name: string;
  script: string;
  music?: ProjectMusic[];
  visuals?: ProjectVisual[];
  audioPath?: string;
  audioUrl?: string | null;
  audioStatus?: string;
  audioError?: string | null;
  transcript?: TranscriptRow[] | null;
  duration?: number;
  activeTakeId?: string | null;
  displayTakeId?: string | null;
  takes?: Take[];
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  role: string;
  content: string;
  toolCalls?: unknown;
  createdAt: string;
}

export interface ChatTurn {
  messages: ChatMessage[];
  project?: Project;
}

export interface ProviderInput {
  provider: string;
  apiKey?: string;
  model: string;
  baseUrl?: string;
}

async function parse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as
      | { error?: unknown; details?: unknown }
      | null;
    const message =
      typeof body?.error === "string" ? body.error : response.statusText || "Request failed.";
    throw new ApiError(message, response.status, body);
  }
  return (await response.json()) as T;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return parse<T>(await fetch(path, { ...init, headers }));
}

export const getOnboarding = () => request<Onboarding>("/api/onboarding");

export const saveProvider = (input: ProviderInput) =>
  request<Onboarding>("/api/settings/provider", {
    method: "POST",
    body: JSON.stringify(input),
  });

export const testProvider = (input: ProviderInput) =>
  request<{ ok: boolean; message: string }>("/api/settings/provider/test", {
    method: "POST",
    body: JSON.stringify(input),
  });

export const getVoice = () => request<VoiceState>("/api/voice");

export async function prepareVoice(
  urls: string,
  files: File[],
): Promise<{ profile: VoiceProfile }> {
  const form = new FormData();
  form.append("urls", urls);
  for (const file of files) form.append("files", file);
  return parse<{ profile: VoiceProfile }>(
    await fetch("/api/voice/prepare", { method: "POST", body: form }),
  );
}

export const regenerateVoice = (profileId: string) =>
  request<{ profile: VoiceProfile }>("/api/voice/regenerate", {
    method: "POST",
    body: JSON.stringify({ profileId }),
  });

export const approveVoice = (profileId: string) =>
  request<Onboarding>("/api/voice/approve", {
    method: "POST",
    body: JSON.stringify({ profileId }),
  });

export const listProjects = () => request<Project[]>("/api/projects");

export const createProject = (name: string) =>
  request<Project>("/api/projects", {
    method: "POST",
    body: JSON.stringify({ name }),
  });

export const getProject = (id: string) => request<Project>(`/api/projects/${id}`);

export interface MusicSelection {
  libraryId: string;
  levelDb: number;
}

export const saveProjectMusic = (
  id: string,
  input: {
    background: MusicSelection | null;
    ambient: MusicSelection | null;
  },
) =>
  request<{ music: ProjectMusic[]; message: ChatMessage }>(
    `/api/projects/${id}/music`,
    { method: "PUT", body: JSON.stringify(input) },
  );

export const clearProjectMusic = (id: string) =>
  request<{ music: ProjectMusic[]; message: ChatMessage }>(
    `/api/projects/${id}/music`,
    { method: "DELETE" },
  );

export interface VisualClipInput {
  id: string;
  kind?: ProjectVisualKind;
  assetId?: string | null;
  start: number;
  duration: number;
  sourceStart: number;
  sceneSpec?: SceneSpec | null;
  motion?: VisualMotion | null;
  transition?: VisualTransition | null;
}

export const saveProjectVisuals = (id: string, clips: VisualClipInput[]) =>
  request<{ visuals: ProjectVisual[] }>(`/api/projects/${id}/visuals`, {
    method: "PUT",
    body: JSON.stringify({ clips }),
  });

export interface FillBeat {
  start: number;
  end: number;
}

export type FillTreatment = "library" | "image" | "motion";

/** How a fill covers the empty beats: images, motion type, or both. */
export type FillMode = "images" | "text" | "text-images";

export interface FillAsset {
  id: string;
  kind: "video" | "image";
  title: string;
  duration: number;
  fileUrl: string;
  thumbUrl: string;
}

export interface FillScene {
  start: number;
  duration: number;
  /** Absent in legacy responses; treated as "image". */
  treatment?: FillTreatment;
  spec: SceneSpec;
  asset?: FillAsset;
  /** A library image placed as a motion beat's inset or backdrop. */
  support?: FillAsset;
  /** The transition into this beat; absent on the first scene. */
  transition?: VisualTransition;
}

/** The `asset` payload inside a chat visual-edit tool call. */
export type VisualEditAsset = Omit<FillAsset, "id">;

export interface VisualPatch {
  motion?: VisualMotion;
  kind?: ProjectVisualKind;
  assetId?: string | null;
  asset?: VisualEditAsset;
  sceneSpec?: SceneSpec;
  transition?: VisualTransition;
}

export interface FillJob {
  state: "running" | "ready" | "failed";
  progress: number;
  total: number;
  message: string;
  error: string | null;
  scenes: FillScene[];
}

export const startFill = (id: string, beats: FillBeat[], mode: FillMode) =>
  request<{ ok: boolean; job: FillJob }>(`/api/projects/${id}/fill`, {
    method: "POST",
    body: JSON.stringify({ beats, mode }),
  });

export const getFillStatus = (id: string) =>
  request<{ job: FillJob | null }>(`/api/projects/${id}/fill/status`);

export type ExportAspect = "16:9" | "9:16";

export interface ExportJob {
  state: "running" | "ready" | "failed";
  progress: number;
  message: string;
  error: string | null;
  aspect: ExportAspect;
  fileName: string | null;
  url: string | null;
  duration: number | null;
}

export const startExport = (id: string, aspect: ExportAspect) =>
  request<{ ok: boolean; job: ExportJob }>(`/api/projects/${id}/export`, {
    method: "POST",
    body: JSON.stringify({ aspect }),
  });

export const getExportStatus = (id: string) =>
  request<{ job: ExportJob | null }>(`/api/projects/${id}/export/status`);

export interface YoutubeMetadata {
  title: string;
  description: string;
  tags: string[];
}

export const generateYoutubeMetadata = (id: string) =>
  request<{ metadata: YoutubeMetadata }>(
    `/api/projects/${id}/youtube-metadata`,
    { method: "POST" },
  );

export const saveScript = (id: string, script: string) =>
  request<{ ok: boolean }>(`/api/projects/${id}/script`, {
    method: "PATCH",
    body: JSON.stringify({ script }),
  });

export const createTake = (id: string, script?: string) =>
  request<{ project: Project; take: Take }>(`/api/projects/${id}/takes`, {
    method: "POST",
    body: JSON.stringify(script === undefined ? {} : { script }),
  });

export const approveTake = (id: string, takeId: string) =>
  request<{ project: Project; take: Take }>(
    `/api/projects/${id}/takes/${takeId}/approve`,
    { method: "POST" },
  );

export const saveTimeline = (
  id: string,
  takeId: string,
  timeline: TakeTimeline,
) =>
  request<Take>(`/api/projects/${id}/takes/${takeId}/timeline`, {
    method: "PUT",
    body: JSON.stringify(timeline),
  });

export const renameTake = (id: string, takeId: string, name: string) =>
  request<Take>(`/api/projects/${id}/takes/${takeId}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });

export async function deleteTake(id: string, takeId: string): Promise<void> {
  const response = await fetch(`/api/projects/${id}/takes/${takeId}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as
      | { error?: string }
      | null;
    throw new ApiError(
      body?.error ?? response.statusText ?? "Could not delete the take.",
      response.status,
      body,
    );
  }
}

export const cancelGeneration = (id: string) =>
  request<{ project: Project; cancelled: Take }>(`/api/projects/${id}/cancel`, {
    method: "POST",
  });

export const getChat = (id: string) =>
  request<ChatMessage[]>(`/api/projects/${id}/chat`);

export const sendChat = (
  id: string,
  content: string,
  context: {
    visualId?: string | null;
    selection?: { start: number; end: number } | null;
  } = {},
) =>
  request<ChatTurn>(`/api/projects/${id}/chat`, {
    method: "POST",
    body: JSON.stringify({
      content,
      visualId: context.visualId ?? undefined,
      selection: context.selection ?? undefined,
    }),
  });

export type LibraryKind = "video" | "image" | "audio";
export type LibraryRole = "none" | "background" | "ambient";

export interface LibraryAsset {
  id: string;
  title: string;
  description: string;
  kind: LibraryKind;
  role: LibraryRole;
  mime: string;
  duration: number | null;
  width: number | null;
  height: number | null;
  bytes: number;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  thumbUrl: string | null;
  fileUrl: string;
}

export interface LibraryList {
  assets: LibraryAsset[];
  tags: string[];
  total: number;
}

export function listLibrary(
  q = "",
  tag = "",
  role: LibraryRole | "" = "",
): Promise<LibraryList> {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (tag) params.set("tag", tag);
  if (role) params.set("role", role);
  const query = params.toString();
  return request<LibraryList>(`/api/library${query ? `?${query}` : ""}`);
}

export function uploadLibraryAsset(
  file: File,
  role: LibraryRole = "none",
  onProgress?: (percent: number) => void,
): Promise<{ asset: LibraryAsset; duplicate?: boolean }> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);
    form.append("role", role);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/library");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress?.(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body as { asset: LibraryAsset; duplicate?: boolean });
      } else {
        const message =
          (body as { error?: string } | null)?.error ??
          xhr.statusText ??
          "Upload failed.";
        reject(new ApiError(message, xhr.status, body));
      }
    };
    xhr.onerror = () => reject(new ApiError("Upload failed.", 0));
    xhr.send(form);
  });
}

export const updateLibraryAsset = (
  id: string,
  input: {
    title?: string;
    description?: string;
    tags?: string[];
    role?: LibraryRole;
  },
) =>
  request<LibraryAsset>(`/api/library/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });

export async function deleteLibraryAsset(id: string): Promise<void> {
  const response = await fetch(`/api/library/${id}`, { method: "DELETE" });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as
      | { error?: string }
      | null;
    throw new ApiError(
      body?.error ?? response.statusText ?? "Could not delete.",
      response.status,
      body,
    );
  }
}
