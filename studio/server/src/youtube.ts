import { decryptSecret } from "./crypto.ts";
import {
  getSettings,
  type ProjectRow,
  type ProjectVisualRow,
  type TakeRow,
} from "./db.ts";
import { completeChat } from "./providers.ts";

export const YOUTUBE_LIMITS = {
  title: 100,
  description: 5000,
  tags: 500,
  tag: 30,
  hashtags: 15,
} as const;

export interface YoutubeMetadata {
  title: string;
  description: string;
  tags: string[];
}

interface RawYoutubeMetadata {
  title?: unknown;
  description?: unknown;
  tags?: unknown;
}

function clock(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

function transcriptOf(take: TakeRow): string {
  const rows = Array.isArray(take.transcript) ? take.transcript : [];
  return rows
    .map((row) => {
      if (row && typeof row === "object" && "text" in row) {
        const text = (row as { text?: unknown }).text;
        return typeof text === "string" ? text : "";
      }
      return "";
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function sceneCards(visuals: ProjectVisualRow[]): string {
  return visuals
    .filter((visual) => visual.kind === "scene" && visual.scene_spec)
    .map((visual) => {
      const spec = visual.scene_spec as {
        kicker?: unknown;
        title?: unknown;
        text?: unknown;
      };
      const title = String(spec.title ?? visual.title ?? "").trim();
      return `${clock(visual.start)} | ${String(spec.kicker ?? "").trim()} | ${title} | ${String(
        spec.text ?? "",
      ).trim()}`;
    })
    .join("\n");
}

function parseRaw(raw: string): RawYoutubeMetadata {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("The model didn't return usable metadata. Try again.");
  }
  return JSON.parse(cleaned.slice(start, end + 1)) as RawYoutubeMetadata;
}

function cleanText(value: unknown, collapse: boolean): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/[<>]/g, "");
  return (collapse ? text.replace(/\s+/g, " ") : text).trim();
}

function normalize(
  raw: RawYoutubeMetadata,
  projectName: string,
): YoutubeMetadata {
  const title =
    cleanText(raw.title, true).slice(0, YOUTUBE_LIMITS.title) ||
    cleanText(projectName, true).slice(0, YOUTUBE_LIMITS.title) ||
    "Untitled video";
  const description = cleanText(raw.description, false).slice(
    0,
    YOUTUBE_LIMITS.description,
  );
  const rawTags = Array.isArray(raw.tags) ? raw.tags : [];
  const tags: string[] = [];
  let total = 0;
  for (const item of rawTags) {
    if (typeof item !== "string") continue;
    const tag = item
      .replace(/[<>,]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .slice(0, YOUTUBE_LIMITS.tag);
    if (!tag || tags.includes(tag)) continue;
    const next = tags.length ? total + 2 + tag.length : tag.length;
    if (next > YOUTUBE_LIMITS.tags) break;
    tags.push(tag);
    total = next;
  }
  return { title, description, tags };
}

export async function generateYoutubeMetadata(
  project: ProjectRow,
  take: TakeRow,
  visuals: ProjectVisualRow[],
): Promise<YoutubeMetadata> {
  const settings = await getSettings();
  if (!settings) throw new Error("Connect a model in Settings first.");
  const apiKey = decryptSecret(settings.api_key_encrypted);
  const transcript = transcriptOf(take) || project.script;
  const scenes = sceneCards(visuals);
  const duration = Math.round(take.duration ?? 0);

  const system = [
    "You write YouTube metadata for a short, comedic history video.",
    "The narration is deadpan, sarcastic and self-aware. Match that voice; don't write generic SEO copy.",
    "Return ONLY a JSON object: {\"title\":\"...\",\"description\":\"...\",\"tags\":[\"...\"]}.",
    "title: 100 characters max, one line, no < or >; front-load the hook and the searchable subject.",
    "description: 5,000 characters max. The first 1-2 lines are a scroll-stopping hook. Then 2-3 short paragraphs summarizing only what the transcript says, in the same voice. End with one subscribe line and 3-5 hashtags. No < or >.",
    "tags: 10-20 lowercase search terms as an array, each 30 characters max, no hashtags, no duplicates; the comma-joined total must be under 500 characters.",
    "Use only facts from the transcript in the description. Do not invent names, numbers or events.",
  ].join("\n");
  const user = `VIDEO: ${project.name} — ${duration} seconds\n\nTRANSCRIPT:\n${transcript}\n\nSCENE CARDS:\n${scenes}\n\nWrite the metadata.`;

  const raw = await completeChat({
    provider: settings.provider,
    baseUrl: settings.base_url ?? undefined,
    model: settings.model,
    apiKey,
    system,
    user,
  });
  return normalize(parseRaw(raw), project.name);
}
