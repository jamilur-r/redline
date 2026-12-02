import { useEffect, useRef, useState } from "react";
import {
  getExportStatus,
  startExport,
  type ExportAspect,
  type ExportJob,
} from "./api.ts";

function clock(value: number | null | undefined): string {
  if (!value || value <= 0) return "0:00";
  const seconds = Math.floor(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "The export failed.";
}

export default function ExportModal({
  projectId,
  duration,
  onClose,
  onError,
}: {
  projectId: string;
  duration: number;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const [aspect, setAspect] = useState<ExportAspect>("16:9");
  const [job, setJob] = useState<ExportJob | null>(null);
  const [starting, setStarting] = useState(false);
  const pollRef = useRef<number | null>(null);

  function schedule(): void {
    if (pollRef.current !== null) window.clearTimeout(pollRef.current);
    pollRef.current = window.setTimeout(() => {
      void refresh();
    }, 2000);
  }

  async function refresh(): Promise<void> {
    try {
      const { job: next } = await getExportStatus(projectId);
      if (!next) {
        setJob(null);
        return;
      }
      setJob(next);
      if (next.state === "running") schedule();
    } catch (error) {
      onError(errorText(error));
    }
  }

  useEffect(() => {
    let cancelled = false;
    void getExportStatus(projectId)
      .then(({ job: next }) => {
        if (cancelled || !next) return;
        setJob(next);
        if (next.state === "running") schedule();
      })
      .catch((error) => {
        if (!cancelled) onError(errorText(error));
      });
    return () => {
      cancelled = true;
      if (pollRef.current !== null) window.clearTimeout(pollRef.current);
    };
  }, [projectId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && job?.state !== "running" && !starting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [job?.state, starting, onClose]);

  async function start(): Promise<void> {
    if (starting || job?.state === "running") return;
    setStarting(true);
    try {
      const result = await startExport(projectId, aspect);
      setJob(result.job);
      schedule();
    } catch (error) {
      onError(errorText(error));
    } finally {
      setStarting(false);
    }
  }

  const running = job?.state === "running" || starting;
  const currentDuration = job?.duration ?? duration;

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!running) onClose();
      }}
    >
      <div
        className="modal export-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Export video"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mix-head">
          <div>
            <p className="kicker mono">Export</p>
            <h2 className="mix-title-main">Render the video</h2>
            <p className="fine mix-lede">
              Voice, music beds and every visual render into one H.264 MP4.
            </p>
          </div>
          <button
            type="button"
            className="btn ghost"
            onClick={onClose}
            disabled={running}
          >
            Close
          </button>
        </div>

        <div className="export-aspects">
          {(["16:9", "9:16"] as const).map((value) => (
            <button
              type="button"
              key={value}
              className={`export-aspect${aspect === value ? " on" : ""}`}
              onClick={() => setAspect(value)}
              disabled={running}
            >
              <span className={`export-frame ${value === "9:16" ? "tall" : ""}`} />
              <span className="export-aspect-copy">
                <strong>{value}</strong>
                <span className="fine">
                  {value === "16:9" ? "Landscape · 1920×1080" : "Vertical · 1080×1920"}
                </span>
              </span>
            </button>
          ))}
        </div>

        <p className="fine">
          About {clock(currentDuration)} · H.264 MP4 · 30 fps
        </p>

        {job?.state === "running" ? (
          <div className="export-progress">
            <div className="gen-bar">
              <span
                style={{ width: `${Math.max(0, Math.min(100, job.progress))}%` }}
              />
            </div>
            <span className="fine">
              {job.message} · {job.progress}%
            </span>
          </div>
        ) : job?.state === "ready" && job.url ? (
          <div className="export-ready">
            <span className="status ok">
              {job.aspect} MP4 ready · {clock(job.duration)}
            </span>
            <a className="btn primary" href={job.url} download>
              Download MP4
            </a>
          </div>
        ) : job?.state === "failed" ? (
          <p className="status bad">{job.error ?? "The export failed."}</p>
        ) : null}

        <div className="form-actions export-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={onClose}
            disabled={running}
          >
            Close
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void start()}
            disabled={running}
          >
            {job?.state === "running"
              ? "Exporting…"
              : job?.state === "ready"
                ? "Export again"
                : "Start export"}
          </button>
        </div>
      </div>
    </div>
  );
}
