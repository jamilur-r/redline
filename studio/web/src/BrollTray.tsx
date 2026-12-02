import { useEffect, useRef, useState } from "react";
import { listLibrary, type LibraryAsset } from "./api.ts";

function clock(value: number | null): string {
  if (!value || value <= 0) return "0:00";
  const seconds = Math.floor(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function BrollTray({
  open,
  onClose,
  onDragStart,
  onDragEnd,
  onPlace,
}: {
  open: boolean;
  onClose: () => void;
  onDragStart: (asset: LibraryAsset) => void;
  onDragEnd: () => void;
  onPlace: (asset: LibraryAsset) => void;
}) {
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clickBlocked = useRef(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void listLibrary("", "", "")
      .then((data) => {
        if (cancelled) return;
        setAssets(
          data.assets.filter((asset) => asset.kind === "video" || asset.kind === "image"),
        );
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : "Could not load the library.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="broll-tray">
      <div className="broll-head">
        <span className="mono">B-roll &amp; images</span>
        <span className="fine muted">
          Drag anywhere onto the timeline, or click a card to place at the
          selection/playhead. The active b-roll's audio plays with the preview.
        </span>
        <button type="button" className="btn ghost broll-close" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="broll-list">
        {loading && <span className="fine">Loading media…</span>}
        {error && <span className="status bad">{error}</span>}
        {!loading && !error && assets.length === 0 && (
          <span className="fine">
            No video or images in the library yet. Add them in Media library.
          </span>
        )}
        {assets.map((asset) => (
          <div
            key={asset.id}
            className="broll-card"
            draggable
            title={`${asset.title} — click to place, or drag onto the timeline`}
            onClick={() => {
              if (clickBlocked.current) return;
              onPlace(asset);
            }}
            onDragStart={(event) => {
              clickBlocked.current = true;
              event.dataTransfer.effectAllowed = "copy";
              event.dataTransfer.setData(
                "application/x-redline-asset",
                JSON.stringify({
                  id: asset.id,
                  kind: asset.kind,
                  title: asset.title,
                  duration: asset.duration,
                  fileUrl: asset.fileUrl,
                  thumbUrl: asset.thumbUrl,
                }),
              );
              event.dataTransfer.setData("text/plain", asset.title);
              onDragStart(asset);
            }}
            onDragEnd={() => {
              onDragEnd();
              window.setTimeout(() => {
                clickBlocked.current = false;
              }, 200);
            }}
          >
            <span className="broll-thumb">
              {asset.thumbUrl ? (
                <img src={asset.thumbUrl} alt="" draggable={false} />
              ) : (
                <span className="mono">
                  {asset.kind === "video" ? "VID" : "IMG"}
                </span>
              )}
            </span>
            <span className="broll-title">{asset.title}</span>
            <span className="broll-meta mono">
              {asset.kind === "video"
                ? asset.duration
                  ? clock(asset.duration)
                  : "VID"
                : "IMG"}
            </span>
            <button
              type="button"
              className="btn ghost broll-place"
              onClick={(event) => {
                event.stopPropagation();
                onPlace(asset);
              }}
            >
              Place
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
