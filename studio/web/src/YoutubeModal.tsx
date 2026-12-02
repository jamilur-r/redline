import { useEffect, useRef, useState } from "react";
import { generateYoutubeMetadata } from "./api.ts";

const TITLE_MAX = 100;
const DESCRIPTION_MAX = 5000;
const TAGS_MAX = 500;
const TAG_MAX = 30;
const HASHTAG_MAX = 15;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Could not generate metadata.";
}

async function copyText(value: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
  } catch {
    // Clipboard API can be unavailable on the plain-HTTP LAN origin.
  }
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, area.value.length);
  const copied = document.execCommand("copy");
  document.body.removeChild(area);
  if (!copied) throw new Error("Copy failed.");
}

export default function YoutubeModal({
  projectId,
  onClose,
}: {
  projectId: string;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const autoRef = useRef(false);

  async function generate(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const { metadata } = await generateYoutubeMetadata(projectId);
      setTitle(metadata.title);
      setDescription(metadata.description);
      setTagsText(metadata.tags.join(", "));
    } catch (nextError) {
      setError(errorText(nextError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (autoRef.current) return;
    autoRef.current = true;
    void generate();
  }, [projectId]);

  async function copy(field: string, value: string): Promise<void> {
    try {
      await copyText(value);
      setCopied(field);
      window.setTimeout(() => {
        setCopied((current) => (current === field ? null : current));
      }, 1800);
    } catch {
      setError("Couldn't copy. Select the text and copy it manually.");
    }
  }

  const tags = tagsText
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  const longTags = tags.filter((tag) => tag.length > TAG_MAX);
  const hashtags = description.match(/#[\p{L}\p{N}_-]+/gu) ?? [];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal youtube-modal"
        role="dialog"
        aria-modal="true"
        aria-label="YouTube metadata"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mix-head">
          <div>
            <p className="kicker mono">YouTube</p>
            <h2 className="mix-title-main">Title, description & tags</h2>
            <p className="fine mix-lede">
              Written from the script and checked against YouTube's limits.
            </p>
          </div>
          <button type="button" className="btn ghost" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="yt-toolbar">
          <span className="fine">
            Title ≤100 · Description ≤5,000 · Tags ≤500 (30 each)
          </span>
          <button
            type="button"
            className="btn secondary"
            onClick={() => void generate()}
            disabled={loading}
          >
            {loading ? "Writing metadata…" : "Regenerate"}
          </button>
        </div>

        {error && <p className="status bad">{error}</p>}

        <div className="yt-field">
          <div className="yt-label">
            <span>Title</span>
            <span className={`mono${title.length > TITLE_MAX ? " over" : ""}`}>
              {title.length}/{TITLE_MAX}
            </span>
          </div>
          <div className="yt-row">
            <input
              value={title}
              maxLength={TITLE_MAX}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={loading ? "Writing the hook…" : "Video title"}
            />
            <button
              type="button"
              className="btn ghost yt-copy"
              onClick={() => void copy("title", title)}
              disabled={!title}
            >
              {copied === "title" ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        <div className="yt-field">
          <div className="yt-label">
            <span>Description</span>
            <span
              className={`mono${description.length > DESCRIPTION_MAX ? " over" : ""}`}
            >
              {description.length.toLocaleString()}/{DESCRIPTION_MAX.toLocaleString()}
            </span>
          </div>
          <textarea
            rows={10}
            value={description}
            maxLength={DESCRIPTION_MAX}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={loading ? "Writing the description…" : "Description"}
          />
          <div className="yt-under">
            <span
              className={`fine${hashtags.length > HASHTAG_MAX ? " yt-warn" : ""}`}
            >
              {hashtags.length} hashtag{hashtags.length === 1 ? "" : "s"}
              {hashtags.length > HASHTAG_MAX
                ? ` — YouTube ignores all above ${HASHTAG_MAX}`
                : ""}
            </span>
            <button
              type="button"
              className="btn ghost yt-copy"
              onClick={() => void copy("description", description)}
              disabled={!description}
            >
              {copied === "description" ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        <div className="yt-field">
          <div className="yt-label">
            <span>Tags</span>
            <span className={`mono${tagsText.length > TAGS_MAX ? " over" : ""}`}>
              {tagsText.length}/{TAGS_MAX}
            </span>
          </div>
          <textarea
            rows={3}
            value={tagsText}
            maxLength={TAGS_MAX}
            onChange={(event) => setTagsText(event.target.value)}
            placeholder={loading ? "Writing the tags…" : "tag one, tag two"}
          />
          <div className="yt-under">
            <span className={`fine${longTags.length ? " yt-warn" : ""}`}>
              {tags.length} tag{tags.length === 1 ? "" : "s"}
              {longTags.length
                ? ` · ${longTags.length} over ${TAG_MAX} characters`
                : ""}
            </span>
            <button
              type="button"
              className="btn ghost yt-copy"
              onClick={() => void copy("tags", tagsText)}
              disabled={!tagsText}
            >
              {copied === "tags" ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        <div className="form-actions">
          <span className="fine">Add #shorts if you upload the 9:16 cut.</span>
          <button type="button" className="btn ghost" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
