import { useEffect, useRef, useState } from "react";
import {
  clearProjectMusic,
  listLibrary,
  saveProjectMusic,
  type ChatMessage,
  type LibraryAsset,
  type ProjectMusic,
} from "./api.ts";

const BACKGROUND_DEFAULT = -24;
const AMBIENT_DEFAULT = -30;

function clock(value: number | null): string {
  if (!value || value <= 0) return "0:00";
  const seconds = Math.floor(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Could not apply the music.";
}

export default function MixAudioModal({
  projectId,
  music,
  onClose,
  onApplied,
  onError,
}: {
  projectId: string;
  music: ProjectMusic[];
  onClose: () => void;
  onApplied: (music: ProjectMusic[], message: ChatMessage) => void;
  onError: (message: string) => void;
}) {
  const currentBackground = music.find((row) => row.role === "background");
  const currentAmbient = music.find((row) => row.role === "ambient");
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [backgroundId, setBackgroundId] = useState<string | null>(
    currentBackground?.libraryId ?? null,
  );
  const [ambientId, setAmbientId] = useState<string | null>(
    currentAmbient?.libraryId ?? null,
  );
  const [backgroundLevel, setBackgroundLevel] = useState(
    currentBackground?.levelDb ?? BACKGROUND_DEFAULT,
  );
  const [ambientLevel, setAmbientLevel] = useState(
    currentAmbient?.levelDb ?? AMBIENT_DEFAULT,
  );
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hasExisting = music.length > 0;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [background, ambient] = await Promise.all([
          listLibrary("", "", "background"),
          listLibrary("", "", "ambient"),
        ]);
        if (cancelled) return;
        setAssets(
          [...background.assets, ...ambient.assets].filter(
            (asset) => asset.kind === "audio" && asset.role !== "none",
          ),
        );
      } catch (caught) {
        if (!cancelled) setError(errorText(caught));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (loading) return;
    setBackgroundId((id) =>
      id && !assets.some((asset) => asset.id === id && asset.role === "background")
        ? null
        : id,
    );
    setAmbientId((id) =>
      id && !assets.some((asset) => asset.id === id && asset.role === "ambient")
        ? null
        : id,
    );
  }, [loading, assets]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  function togglePreview(asset: LibraryAsset) {
    const audio = audioRef.current;
    if (!audio) return;
    if (previewId === asset.id && !audio.paused) {
      audio.pause();
      setPreviewId(null);
      return;
    }
    audio.pause();
    audio.src = asset.fileUrl;
    audio.currentTime = 0;
    void audio
      .play()
      .then(() => setPreviewId(asset.id))
      .catch((caught) => setError(errorText(caught)));
  }

  async function apply() {
    if (busy) return;
    if (!backgroundId && !ambientId) {
      setError("Pick at least one track, or use Remove mix.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await saveProjectMusic(projectId, {
        background: backgroundId
          ? { libraryId: backgroundId, levelDb: backgroundLevel }
          : null,
        ambient: ambientId
          ? { libraryId: ambientId, levelDb: ambientLevel }
          : null,
      });
      audioRef.current?.pause();
      onApplied(result.music, result.message);
    } catch (caught) {
      setError(errorText(caught));
      setBusy(false);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await clearProjectMusic(projectId);
      audioRef.current?.pause();
      onApplied(result.music, result.message);
    } catch (caught) {
      const message = errorText(caught);
      setError(message);
      onError(message);
      setBusy(false);
    }
  }

  function roleAssets(role: "background" | "ambient"): LibraryAsset[] {
    return assets.filter((asset) => asset.role === role);
  }

  function roleSection(role: "background" | "ambient") {
    const selectedId = role === "background" ? backgroundId : ambientId;
    const level = role === "background" ? backgroundLevel : ambientLevel;
    const setSelected = role === "background" ? setBackgroundId : setAmbientId;
    const setLevel = role === "background" ? setBackgroundLevel : setAmbientLevel;
    const options = roleAssets(role);
    const label = role === "background" ? "Background music" : "Ambient music";
    return (
      <section className="mix-section">
        <div className="mix-section-head">
          <div>
            <p className="kicker mono">{label}</p>
            <p className="fine">
              {selectedId
                ? "One track plays under the whole voice."
                : "None selected."}
            </p>
          </div>
          {selectedId && (
            <button
              type="button"
              className="btn ghost mix-clear"
              onClick={() => setSelected(null)}
              disabled={busy}
            >
              Clear
            </button>
          )}
        </div>

        <div className="mix-list">
          <button
            type="button"
            className={`mix-row none${selectedId === null ? " on" : ""}`}
            onClick={() => setSelected(null)}
            disabled={busy}
          >
            <span className="mix-title">None</span>
            <span className="mix-check">{selectedId === null ? "✓" : ""}</span>
          </button>
          {options.map((asset) => {
            const selected = selectedId === asset.id;
            const previewing = previewId === asset.id;
            return (
              <div className={`mix-row${selected ? " on" : ""}`} key={asset.id}>
                <button
                  type="button"
                  className="mix-play"
                  onClick={() => togglePreview(asset)}
                  aria-label={previewing ? "Pause preview" : "Play preview"}
                  disabled={busy}
                >
                  {previewing ? "❚❚" : "▶"}
                </button>
                <button
                  type="button"
                  className="mix-pick"
                  onClick={() => setSelected(asset.id)}
                  aria-pressed={selected}
                  disabled={busy}
                >
                  <span className="mix-title">{asset.title}</span>
                  <span className="mono muted">{clock(asset.duration)}</span>
                </button>
                <span className="mix-check">{selected ? "✓" : ""}</span>
              </div>
            );
          })}
          {!loading && options.length === 0 && (
            <p className="fine mix-empty">
              No {label.toLowerCase()} in the library yet. Label an audio file in
              the library, then reopen this.
            </p>
          )}
          {loading && <p className="fine mix-empty">Loading tracks…</p>}
        </div>

        <label className="mix-level">
          <span className="mono muted">Level</span>
          <input
            type="range"
            min={-40}
            max={-6}
            step={1}
            value={level}
            onChange={(event) => setLevel(Number(event.target.value))}
            disabled={!selectedId || busy}
          />
          <span className="mono">{level} dB</span>
        </label>
      </section>
    );
  }

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="modal mix-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Mix audio"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mix-head">
          <div>
            <p className="kicker mono">Mix audio</p>
            <h2 className="mix-title-main">Music under the voice</h2>
            <p className="fine mix-lede">
              Background and ambient stay as separate tracks and play together
              with the voice. The actual mix is rendered at export. Both sit
              under the voice and duck further while it speaks.
            </p>
          </div>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              if (!busy) onClose();
            }}
            disabled={busy}
          >
            Close
          </button>
        </div>

        <div className="mix-grid">
          {roleSection("background")}
          {roleSection("ambient")}
        </div>

        {error && <p className="status bad">{error}</p>}

        <div className="form-actions mix-actions">
          {hasExisting && (
            <button
              className="btn ghost"
              type="button"
              onClick={remove}
              disabled={busy}
            >
              {busy ? "Working…" : "Remove mix"}
            </button>
          )}
          <button
            className="btn secondary"
            type="button"
            onClick={() => {
              if (!busy) onClose();
            }}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            className="btn primary"
            type="button"
            onClick={apply}
            disabled={busy || (!backgroundId && !ambientId)}
          >
            {busy ? "Mixing…" : "Mix them"}
          </button>
        </div>

        <audio ref={audioRef} hidden onEnded={() => setPreviewId(null)} />
      </div>
    </div>
  );
}
