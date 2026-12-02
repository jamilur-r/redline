import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, matchPath, useLocation, useNavigate } from "react-router-dom";
import WaveSurfer from "wavesurfer.js";
import Timeline, { type TimeRange } from "./Timeline.tsx";
import MixAudioModal from "./MixAudioModal.tsx";
import ExportModal from "./ExportModal.tsx";
import YoutubeModal from "./YoutubeModal.tsx";
import VisualPreview, {
  type PreviewVisual,
  type VisualPreviewHandle,
} from "./VisualPreview.tsx";
import {
  ApiError,
  approveTake,
  approveVoice,
  cancelGeneration,
  clearProjectMusic,
  createProject,
  createTake,
  deleteLibraryAsset,
  deleteTake,
  getChat,
  getOnboarding,
  getProject,
  getVoice,
  listLibrary,
  listProjects,
  normalizeProjectVisual,
  prepareVoice,
  regenerateVoice,
  renameTake,
  saveProvider,
  saveScript,
  sendChat,
  testProvider,
  updateLibraryAsset,
  uploadLibraryAsset,
  type ChatMessage,
  type ChatTurn,
  type CurrentProvider,
  type LibraryAsset,
  type LibraryRole,
  type Onboarding,
  type Project,
  type ProjectMusic,
  type ProjectVisual,
  type ProviderDef,
  type ProviderInput,
  type Take,
  type VisualMotion,
  type VisualPatch,
  type VoiceState,
} from "./api.ts";
import { motionLabel } from "./motion.ts";

type View = "setup" | "voice" | "projects" | "project" | "settings" | "library";

const PROVIDER_LOGOS: Record<string, string> = {
  anthropic: "/providers/anthropic.svg",
  openai: "/providers/openai.ico",
  gemini: "/providers/gemini.svg",
  openrouter: "/providers/openrouter.svg",
  groq: "/providers/groq.ico",
  custom: "/providers/custom.svg",
};

function providerLogo(id: string | null | undefined): string {
  return PROVIDER_LOGOS[id ?? "custom"] ?? PROVIDER_LOGOS.custom;
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Something went wrong.";
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3.1" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.09a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.09a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m7 10 5 5 5-5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12 4.5 4.5L19 7" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.3 3.9 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

function BrandMark() {
  return <img className="brand-mark" src="/brand/logo-mark.png" alt="Redline" />;
}

function ModelBadge({
  model,
  provider,
  onSettings,
}: {
  model: string;
  provider?: string | null;
  onSettings: () => void;
}) {
  return (
    <button
      type="button"
      className="model-badge"
      onClick={onSettings}
      title={`Model settings — ${model}`}
      aria-label={`Model settings for ${model}`}
    >
      <img className="model-logo" src={providerLogo(provider)} alt="" />
      <span className="model-name">{model}</span>
      <GearIcon />
    </button>
  );
}

function ProviderSelect({
  providers,
  value,
  onChange,
}: {
  providers: ProviderDef[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const selected = providers.find((provider) => provider.id === value) ?? providers[0];

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="provider-select" ref={root}>
      <button
        type="button"
        className="provider-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <img className="provider-logo" src={providerLogo(selected?.id)} alt="" />
        <span>{selected?.name ?? "Provider"}</span>
        <span className="provider-chevron">
          <ChevronIcon />
        </span>
      </button>

      {open && (
        <div className="provider-menu" role="listbox" aria-label="Provider">
          {providers.map((provider) => {
            const active = provider.id === value;
            return (
              <button
                key={provider.id}
                type="button"
                role="option"
                aria-selected={active}
                className={active ? "provider-option on" : "provider-option"}
                onClick={() => {
                  onChange(provider.id);
                  setOpen(false);
                }}
              >
                <img className="provider-logo" src={providerLogo(provider.id)} alt="" />
                <span>{provider.name}</span>
                {active && (
                  <span className="provider-check">
                    <CheckIcon />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ProviderForm({
  providers,
  current,
  canCancel,
  onSaved,
  onCancel,
}: {
  providers: ProviderDef[];
  current: CurrentProvider | null;
  canCancel: boolean;
  onSaved: (next: Onboarding) => void;
  onCancel?: () => void;
}) {
  const initial = providers.find((entry) => entry.id === current?.provider) ?? providers[0];
  const [providerId, setProviderId] = useState(initial?.id ?? "anthropic");
  const [model, setModel] = useState(current?.model ?? initial?.defaultModel ?? "");
  const [baseUrl, setBaseUrl] = useState(current?.baseUrl ?? initial?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [mode, setMode] = useState<null | "testing" | "saving">(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const busy = mode !== null;

  const def = providers.find((entry) => entry.id === providerId);
  const custom = providerId === "custom";
  const keyAvailable =
    Boolean(apiKey) || Boolean(current?.hasKey && current.provider === providerId);

  function selectProvider(id: string) {
    const next = providers.find((entry) => entry.id === id);
    setProviderId(id);
    setModel(next?.defaultModel ?? "");
    setBaseUrl(next?.baseUrl ?? "");
    setApiKey("");
    setTest(null);
    setError(null);
  }

  function input(): ProviderInput {
    return {
      provider: providerId,
      model,
      apiKey: apiKey || undefined,
      baseUrl: custom ? baseUrl : undefined,
    };
  }

  async function handleTest() {
    setMode("testing");
    setError(null);
    setTest(null);
    try {
      setTest(await testProvider(input()));
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setMode(null);
    }
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (!keyAvailable || !model) return;

    setMode("testing");
    setTest(null);
    setError(null);

    let result: { ok: boolean; message: string };
    try {
      result = await testProvider(input());
    } catch (caught) {
      setError(errorText(caught));
      setMode(null);
      return;
    }

    setTest(result);
    if (!result.ok) {
      setMode(null);
      return;
    }

    setMode("saving");
    try {
      onSaved(await saveProvider(input()));
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setMode(null);
    }
  }

  return (
    <form className="form" onSubmit={handleSave}>
      <div className="field">
        <span>Provider</span>
        <ProviderSelect providers={providers} value={providerId} onChange={selectProvider} />
      </div>

      {custom && (
        <label className="field">
          <span>Base URL</span>
          <input
            value={baseUrl}
            onChange={(event) => {
              setBaseUrl(event.target.value);
              setTest(null);
              setError(null);
            }}
            placeholder="https://api.example.com/v1"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      )}

      <label className="field">
        <span>Model</span>
        <input
          value={model}
          onChange={(event) => {
            setModel(event.target.value);
            setTest(null);
            setError(null);
          }}
          placeholder={def?.defaultModel || "model name"}
          autoComplete="off"
          spellCheck={false}
        />
      </label>

      <label className="field">
        <span>API key</span>
        <input
          type="password"
          value={apiKey}
          onChange={(event) => {
            setApiKey(event.target.value);
            setTest(null);
            setError(null);
          }}
          placeholder={
            current?.hasKey && current.provider === providerId
              ? `Saved ${current.keyMasked} — leave blank to keep`
              : "Paste the provider key"
          }
          autoComplete="off"
        />
      </label>

      {(mode === "testing" || test || error) && (
        <div
          className={`test-status ${
            error || (test && !test.ok) ? "bad" : test?.ok ? "ok" : "info"
          }`}
          role="status"
          aria-live="polite"
        >
          <span className="test-status-icon">
            {error || (test && !test.ok) ? (
              <AlertIcon />
            ) : test?.ok ? (
              <CheckIcon />
            ) : (
              <Spinner />
            )}
          </span>
          <span>
            {error ??
              (mode === "testing"
                ? "Checking the provider…"
                : test?.message ?? "")}
          </span>
        </div>
      )}

      <div className="form-actions">
        <button
          type="button"
          className="btn secondary"
          onClick={handleTest}
          disabled={busy || !keyAvailable || !model}
        >
          {mode === "testing" ? "Testing…" : "Test connection"}
        </button>
        {canCancel && (
          <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
            Back
          </button>
        )}
        <button type="submit" className="btn primary" disabled={busy || !keyAvailable || !model}>
          {mode === "testing"
            ? "Verifying…"
            : mode === "saving"
              ? "Saving…"
              : "Verify and save"}
        </button>
      </div>

      <p className="fine">
        The key is verified with the provider before it is saved, then encrypted on this machine.
      </p>
    </form>
  );
}

function LibraryIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="7" height="7" rx="1.4" />
      <rect x="14" y="4" width="7" height="7" rx="1.4" />
      <rect x="3" y="15" width="7" height="5" rx="1.4" />
      <rect x="14" y="15" width="7" height="5" rx="1.4" />
    </svg>
  );
}

function VideosIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="M10 9.5v5l4-2.5z" fill="currentColor" stroke="none" />
    </svg>
  );
}

function NavItem({
  active,
  to,
  label,
  icon,
}: {
  active: boolean;
  to: string;
  label: string;
  icon: ReactNode;
}) {
  const content = (
    <>
      {icon}
      <span className="nav-label">{label}</span>
    </>
  );
  if (active) {
    return (
      <span className="nav-item on" aria-current="page" aria-label={label}>
        {content}
      </span>
    );
  }
  return (
    <Link to={to} className="nav-item" aria-label={label}>
      {content}
    </Link>
  );
}

function MainNav({ current }: { current: "videos" | "library" }) {
  return (
    <>
      <NavItem
        active={current === "videos"}
        to="/videos"
        label="Videos"
        icon={<VideosIcon />}
      />
      <NavItem
        active={current === "library"}
        to="/library"
        label="Media library"
        icon={<LibraryIcon />}
      />
    </>
  );
}

function Bar({
  title,
  model,
  provider,
  voice,
  onHome,
  onSettings,
  nav,
  action,
}: {
  title: string;
  model?: string | null;
  provider?: string | null;
  voice?: string;
  onHome?: () => void;
  onSettings?: () => void;
  nav?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className={`bar${nav ? " with-nav" : ""}`}>
      {onHome ? (
        <button className="brand-btn" onClick={onHome} aria-label="Redline">
          <BrandMark />
        </button>
      ) : (
        <span className="brand-btn" aria-hidden="true">
          <BrandMark />
        </span>
      )}
      {title && <span className="bar-title">{title}</span>}
      {nav && (
        <nav className="bar-nav" aria-label="Primary">
          {nav}
        </nav>
      )}
      <div className="bar-actions">
        {(voice || (model && onSettings)) && (
          <div className="bar-status">
            {voice && (
              <span className="voice-chip">
                <span className="dot" />
                {voice}
              </span>
            )}
            {model && onSettings && (
              <ModelBadge model={model} provider={provider} onSettings={onSettings} />
            )}
          </div>
        )}
        {action}
      </div>
    </header>
  );
}

function Setup({ onboarding, onSaved }: { onboarding: Onboarding; onSaved: (next: Onboarding) => void }) {
  return (
    <div className="page">
      <Bar title="Setup" />
      <main className="center">
        <section className="card">
          <h1>Connect a model.</h1>
          <p className="lede">
            Redline uses one model for the chat that builds your visuals. It is stored on this
            machine and used only for the requests you make.
          </p>
          <ProviderForm
            providers={onboarding.providers}
            current={onboarding.provider}
            canCancel={false}
            onSaved={onSaved}
          />
        </section>
      </main>
    </div>
  );
}

function VoiceCreate({
  model,
  provider,
  onSettings,
  onReady,
}: {
  model: string;
  provider?: string | null;
  onSettings: () => void;
  onReady: (next: Onboarding) => void;
}) {
  const [state, setState] = useState<VoiceState | null>(null);
  const [urls, setUrls] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [approving, setApproving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const profile = state?.profile ?? null;
  const job = state?.job ?? null;
  const samples = profile?.samples?.length ? profile.samples : job?.samples ?? [];
  const preparing = profile?.status === "preparing" || job?.state === "running";
  const ready = profile?.status === "ready" && samples.length > 0;
  const failed = profile?.status === "failed";
  const training = job?.stage === "training";
  const progress = Math.max(5, Math.min(99, job?.progress ?? 5));

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await getVoice();
        if (!cancelled) setState(next);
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
    if (!state?.profile || state.voice || ready || failed) return;
    const id = window.setInterval(() => {
      void getVoice()
        .then(setState)
        .catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(id);
  }, [state?.profile?.id, state?.voice, ready, failed]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!urls.trim() && files.length === 0) {
      setError("Add a YouTube link or a file first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { profile: started } = await prepareVoice(urls, files);
      setState({
        voice: null,
        profile: started,
        job: { state: "running", progress: 5, message: "Starting" },
      });
      setUrls("");
      setFiles([]);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function handleRegenerate() {
    if (!profile) return;
    setRegenerating(true);
    setError(null);
    try {
      const { profile: started } = await regenerateVoice(profile.id);
      setState({
        voice: null,
        profile: started,
        job: { state: "running", progress: 5, message: "Starting" },
      });
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setRegenerating(false);
    }
  }

  async function handleApprove() {
    if (!profile) return;
    setApproving(true);
    setError(null);
    try {
      onReady(await approveVoice(profile.id));
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setApproving(false);
    }
  }

  return (
    <div className="page">
      <Bar title="Voice" model={model} provider={provider} onSettings={onSettings} />
      <main className="center">
        <section className="card voice-card">
          <h1>Create your voice.</h1>
          <p className="lede">
            Every video is narrated by one voice. Add speech from your own channel — Redline
            extracts it, prepares a local voice and makes sample lines to approve.
          </p>

          {loading ? (
            <div className="test-status">
              <span className="test-status-icon">
                <Spinner />
              </span>
              <span>Checking the voice…</span>
            </div>
          ) : preparing ? (
            <>
              <div className="progress-head">
                <Spinner />
                <span>{job?.message ?? "Preparing your voice"}</span>
              </div>
              <div
                className={training ? "progress-track training" : "progress-track"}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={training ? undefined : progress}
              >
                <span style={training ? undefined : { width: `${progress}%` }} />
              </div>
              <p className="fine">
                {training
                  ? "Preparing the voice. This usually takes a few minutes; you can leave this page and come back."
                  : job?.stage === "dataset"
                    ? "Building the reference set from your audio."
                    : "Extracting the audio, then preparing the takes."}
              </p>
            </>
          ) : ready ? (
            <>
              <p className="status ok">Samples are ready. Listen to each one.</p>
              <div className="samples">
                {samples.map((name, index) => (
                  <div className="sample-row" key={name}>
                    <span className="mono muted">Take {index + 1}</span>
                    <audio
                      controls
                      preload="none"
                      src={`/api/voice/samples/${profile?.id}/${name}?v=${encodeURIComponent(
                        profile?.updatedAt ?? "",
                      )}`}
                    />
                  </div>
                ))}
              </div>
              {error && <p className="status bad">{error}</p>}
              <div className="form-actions">
                <button
                  type="button"
                  className="btn secondary"
                  onClick={handleRegenerate}
                  disabled={regenerating || approving}
                >
                  {regenerating ? "Regenerating…" : "Regenerate samples"}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={approving || regenerating}
                  onClick={() => {
                    setState({ voice: null, profile: null, job: null });
                    setError(null);
                  }}
                >
                  Start over
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={handleApprove}
                  disabled={approving || regenerating}
                >
                  {approving ? "Approving…" : "Use this voice"}
                </button>
              </div>
            </>
          ) : (
            <form className="form" onSubmit={handleSubmit}>
              {failed && profile?.error && (
                <div className="test-status bad" role="status">
                  <span className="test-status-icon">
                    <AlertIcon />
                  </span>
                  <span>{profile.error}</span>
                </div>
              )}

              <label className="field">
                <span>YouTube links</span>
                <textarea
                  rows={3}
                  value={urls}
                  onChange={(event) => {
                    setUrls(event.target.value);
                    setError(null);
                  }}
                  placeholder={"https://youtube.com/watch?v=…\nOne link per line"}
                  spellCheck={false}
                />
              </label>

              <label className="field">
                <span>Or add audio or video files</span>
                <input
                  type="file"
                  multiple
                  accept="audio/*,video/*"
                  onChange={(event) => {
                    setFiles(Array.from(event.target.files ?? []));
                    setError(null);
                  }}
                />
                {files.length > 0 && (
                  <span className="fine">
                    {files.length} file{files.length === 1 ? "" : "s"} selected
                  </span>
                )}
              </label>

              {error && <p className="status bad">{error}</p>}

              <div className="form-actions">
                <button className="btn primary" disabled={busy}>
                  {busy ? "Starting…" : "Create voice"}
                </button>
              </div>

              <p className="fine">
                Prepares on this machine, usually in a few minutes. Use only your own recordings
                or your own channel; nothing is uploaded anywhere.
              </p>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}

function WaveformPreview({ project, active }: { project: Project; active: boolean }) {
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<WaveSurfer | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!container.current || !project.audioUrl) return;
    const wavesurfer = WaveSurfer.create({
      container: container.current,
      url: `${project.audioUrl}?v=${encodeURIComponent(project.updatedAt)}`,
      height: 64,
      waveColor: "#3a443c",
      progressColor: "#d14318",
      cursorWidth: 0,
      barWidth: 2,
      barGap: 2,
      normalize: true,
      interact: false,
    });
    instance.current = wavesurfer;
    return () => {
      wavesurfer.destroy();
      instance.current = null;
    };
  }, [project.audioUrl, project.updatedAt]);

  useEffect(() => {
    const wavesurfer = instance.current;
    if (!wavesurfer) return;
    if (active) {
      void wavesurfer.play().catch(() => undefined);
      timer.current = window.setTimeout(() => {
        wavesurfer.pause();
        wavesurfer.seekTo(0);
      }, 6000);
    } else {
      if (timer.current) window.clearTimeout(timer.current);
      wavesurfer.pause();
      wavesurfer.seekTo(0);
    }
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [active]);

  return <div className="bento-wave" ref={container} />;
}

function ProjectCard({
  project,
  featured,
  onOpen,
}: {
  project: Project;
  featured: boolean;
  onOpen: (project: Project) => void;
}) {
  const [hover, setHover] = useState(false);
  const hasAudio = Boolean(project.audioUrl) && project.audioStatus === "ready";

  return (
    <button
      type="button"
      className={`bento-card${featured ? " featured" : ""}${hover ? " hovering" : ""}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      onClick={() => onOpen(project)}
    >
      <div className="bento-art">
        {hasAudio ? (
          <WaveformPreview project={project} active={hover} />
        ) : (
          <div className="bento-art-empty">
            <span className="bento-art-mark" />
          </div>
        )}
        <span className={`bento-badge mono${project.audioStatus === "failed" ? " bad" : ""}`}>
          {project.audioStatus === "ready"
            ? formatTime(project.duration ?? 0)
            : project.audioStatus === "generating"
              ? "Recording…"
              : project.audioStatus === "failed"
                ? "Failed"
                : "No voiceover"}
        </span>
      </div>
      <div className="bento-meta">
        <span className="bento-name">{project.name}</span>
        <span className="mono muted">
          {new Date(project.createdAt).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
          })}
        </span>
      </div>
    </button>
  );
}

function Projects({
  onboarding,
  projects,
  onCreate,
  onOpen,
  onSettings,
}: {
  onboarding: Onboarding;
  projects: Project[];
  onCreate: () => void;
  onOpen: (project: Project) => void;
  onSettings: () => void;
}) {
  const model = onboarding.provider?.model ?? "";
  return (
    <div className="shell">
      <Bar
        title=""
        model={model}
        provider={onboarding.provider?.provider}
        voice={onboarding.voice?.name}
        onHome={() => undefined}
        onSettings={onSettings}
        nav={<MainNav current="videos" />}
        action={
          <button className="btn primary" onClick={onCreate}>
            New video
          </button>
        }
      />
      <main className="content">
        <div className="bento-head">
          <h1 className="page-title">Videos</h1>
          <p className="lede small-lede">
            Scripts become voiceovers. Hover a card to hear it.
          </p>
        </div>
        {projects.length === 0 ? (
          <div className="empty">
            <p className="empty-title">No videos yet.</p>
            <p className="muted">Create a video to write the script and make the voiceover.</p>
            <button className="btn primary" onClick={onCreate}>
              New video
            </button>
          </div>
        ) : (
          <div className="bento">
            {projects.map((project, index) => (
              <ProjectCard
                key={project.id}
                project={project}
                featured={index === 0}
                onOpen={onOpen}
              />
            ))}
            <button type="button" className="bento-new" onClick={onCreate}>
              <span className="bento-new-plus">+</span>
              <span>New video</span>
            </button>
          </div>
        )}
      </main>
    </div>
  );
}

function kindName(kind: LibraryAsset["kind"]): string {
  return kind === "video" ? "Video" : kind === "image" ? "Image" : "Audio";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function roleName(role: LibraryRole): string {
  return role === "background"
    ? "Background music"
    : role === "ambient"
      ? "Ambient music"
      : "No music role";
}

function LibraryCard({ asset, onOpen }: { asset: LibraryAsset; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="lib-card"
      onClick={onOpen}
      title={asset.description || asset.title}
    >
      <span className="lib-thumb">
        {asset.thumbUrl ? (
          <img src={asset.thumbUrl} alt="" loading="lazy" />
        ) : (
          <span className="lib-thumb-empty mono">{kindName(asset.kind)}</span>
        )}
        <span className="bento-badge">
          {asset.kind === "image"
            ? "IMG"
            : asset.duration
              ? formatTime(asset.duration)
              : kindName(asset.kind).toUpperCase()}
        </span>
        {asset.role !== "none" && (
          <span className={`lib-role mono ${asset.role}`}>
            {asset.role === "background" ? "BG" : "AMB"}
          </span>
        )}
      </span>
      <span className="lib-meta">
        <span className="lib-title">{asset.title}</span>
        <span className="lib-sub muted">
          {asset.role !== "none" ? roleName(asset.role) : kindName(asset.kind)}
          {asset.tags.length ? ` · ${asset.tags.slice(0, 2).join(", ")}` : ""}
        </span>
      </span>
    </button>
  );
}

function AssetModal({
  asset,
  onClose,
  onSaved,
  onDeleted,
}: {
  asset: LibraryAsset;
  onClose: () => void;
  onSaved: (asset: LibraryAsset) => void;
  onDeleted: (id: string) => void;
}) {
  const [title, setTitle] = useState(asset.title);
  const [description, setDescription] = useState(asset.description);
  const [tags, setTags] = useState(asset.tags.join(", "));
  const [role, setRole] = useState<LibraryRole>(asset.role);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await updateLibraryAsset(asset.id, {
        title: title.trim(),
        description: description.trim(),
        tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean),
        ...(asset.kind === "audio" ? { role } : {}),
      });
      onSaved(next);
      onClose();
    } catch (caught) {
      setError(errorText(caught));
      setBusy(false);
    }
  }

  async function remove() {
    if (busy) return;
    if (!confirm) {
      setConfirm(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await deleteLibraryAsset(asset.id);
      onDeleted(asset.id);
      onClose();
    } catch (caught) {
      setError(errorText(caught));
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal asset-modal"
        role="dialog"
        aria-modal="true"
        aria-label={asset.title}
        onClick={(event) => event.stopPropagation()}
      >
        <p className="kicker mono">{kindName(asset.kind)}</p>
        <div className="asset-preview">
          {asset.kind === "video" ? (
            <video src={asset.fileUrl} controls playsInline preload="metadata" />
          ) : asset.kind === "image" ? (
            <img src={asset.fileUrl} alt={asset.title} />
          ) : (
            <audio src={asset.fileUrl} controls preload="metadata" />
          )}
        </div>
        <p className="fine">
          {asset.width && asset.height ? `${asset.width}×${asset.height} · ` : ""}
          {formatBytes(asset.bytes)}
        </p>
        <label className="field">
          <span>Title</span>
          <input
            value={title}
            maxLength={160}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Description (optional)</span>
          <textarea
            rows={3}
            value={description}
            maxLength={2000}
            placeholder="What's in this clip? Aerial city at night, slow push in."
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        {asset.kind === "audio" && (
          <label className="field">
            <span>Music role</span>
            <select
              value={role}
              onChange={(event) => setRole(event.target.value as LibraryRole)}
            >
              <option value="none">None</option>
              <option value="background">Background music</option>
              <option value="ambient">Ambient music</option>
            </select>
          </label>
        )}
        <label className="field">
          <span>Tags</span>
          <input
            value={tags}
            placeholder="city, night, tutorial"
            onChange={(event) => setTags(event.target.value)}
          />
        </label>
        {error && <p className="status bad">{error}</p>}
        {confirm && <p className="fine">This removes the file from disk.</p>}
        <div className="form-actions asset-actions">
          <button className="btn ghost" onClick={onClose} disabled={busy}>
            Close
          </button>
          <button
            className={`btn ${confirm ? "danger" : "secondary"}`}
            onClick={remove}
            disabled={busy}
          >
            {confirm ? "Confirm delete" : "Delete"}
          </button>
          <button
            className="btn primary"
            onClick={save}
            disabled={busy || !title.trim()}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Library({
  model,
  provider,
  voice,
  onHome,
  onSettings,
}: {
  model: string;
  provider?: string | null;
  voice?: string;
  onHome: () => void;
  onSettings: () => void;
}) {
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [activeTag, setActiveTag] = useState("");
  const [roleFilter, setRoleFilter] = useState<LibraryRole | "">("");
  const [uploadRole, setUploadRole] = useState<LibraryRole>("none");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploading, setUploading] = useState<{
    done: number;
    total: number;
    percent: number;
    name: string;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState<LibraryAsset | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  async function load(q = query, tag = activeTag, role = roleFilter) {
    try {
      setError(null);
      const data = await listLibrary(q, tag, role);
      setAssets(data.assets);
      setTags(data.tags);
      if (tag && !data.tags.includes(tag)) setActiveTag("");
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      void load(query, activeTag, roleFilter);
    }, 250);
    return () => clearTimeout(timer);
  }, [query, activeTag, roleFilter]);

  async function upload(files: FileList | File[]) {
    const list = Array.from(files).filter(
      (file) => !file.type || /^(video|image|audio)\//.test(file.type),
    );
    if (!list.length) {
      setError("Choose video, image or audio files.");
      return;
    }

    setError(null);
    setNotice(null);
    let done = 0;
    const failures: string[] = [];
    const duplicates: string[] = [];

    for (const file of list) {
      setUploading({ done, total: list.length, percent: 0, name: file.name });
      try {
        const result = await uploadLibraryAsset(
          file,
          /^audio\//.test(file.type) ? uploadRole : "none",
          (percent) => {
            setUploading({ done, total: list.length, percent, name: file.name });
          },
        );
        if (result.duplicate) duplicates.push(file.name);
        done += 1;
      } catch (caught) {
        failures.push(`${file.name}: ${errorText(caught)}`);
      }
    }

    setUploading(null);
    if (duplicates.length) {
      setNotice(`${duplicates.join(", ")} already in the library.`);
    }
    if (failures.length) setError(failures.join(" "));
    await load();
  }

  function onFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (files?.length) void upload(files);
    event.target.value = "";
  }

  const overall = uploading
    ? Math.round(((uploading.done + uploading.percent / 100) / uploading.total) * 100)
    : 0;

  return (
    <div className="shell">
      <Bar
        title=""
        model={model}
        provider={provider}
        voice={voice}
        onHome={onHome}
        onSettings={onSettings}
        nav={<MainNav current="library" />}
        action={
          <button
            className="btn primary"
            onClick={() => inputRef.current?.click()}
            disabled={Boolean(uploading)}
          >
            Add footage
          </button>
        }
      />
      <main className="content">
        <div className="bento-head">
          <h1 className="page-title">Media library</h1>
          <p className="lede small-lede">
            Video, images and audio shared by every video. Everything stays on this machine.
          </p>
        </div>

        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          accept="video/*,image/*,audio/*"
          onChange={onFiles}
        />

        <div className="lib-tools">
          <input
            className="lib-search"
            value={query}
            placeholder="Search name or description"
            aria-label="Search media library"
            onChange={(event) => setQuery(event.target.value)}
          />
          <label className="lib-role-select">
            <span className="mono muted">Audio role</span>
            <select
              value={uploadRole}
              onChange={(event) => setUploadRole(event.target.value as LibraryRole)}
              aria-label="Role for uploaded audio"
            >
              <option value="none">None</option>
              <option value="background">Background music</option>
              <option value="ambient">Ambient music</option>
            </select>
          </label>
          <span className="muted mono">
            {assets.length} {assets.length === 1 ? "asset" : "assets"}
          </span>
        </div>

        <div className="tag-row">
          <span className="mono muted">Music</span>
          {(["", "background", "ambient"] as const).map((role) => (
            <button
              type="button"
              key={role || "all"}
              className={`tag-chip${roleFilter === role ? " on" : ""}`}
              onClick={() => setRoleFilter(role)}
            >
              {role === ""
                ? "All"
                : role === "background"
                  ? "Background"
                  : "Ambient"}
            </button>
          ))}
        </div>

        {tags.length > 0 && (
          <div className="tag-row">
            <button
              type="button"
              className={`tag-chip${activeTag === "" ? " on" : ""}`}
              onClick={() => setActiveTag("")}
            >
              All
            </button>
            {tags.map((tag) => (
              <button
                type="button"
                key={tag}
                className={`tag-chip${activeTag === tag ? " on" : ""}`}
                onClick={() => setActiveTag((current) => (current === tag ? "" : tag))}
              >
                {tag}
              </button>
            ))}
          </div>
        )}

        <div
          className={`dropzone${dragging ? " over" : ""}`}
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") inputRef.current?.click();
          }}
          onDragEnter={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (event.dataTransfer.files.length) void upload(event.dataTransfer.files);
          }}
        >
          {uploading ? (
            <>
              <strong>Uploading {uploading.name}</strong>
              <div className="progress">
                <span className="progress-bar" style={{ width: `${overall}%` }} />
              </div>
              <span className="muted mono">
                {overall}% · {uploading.done}/{uploading.total}
              </span>
            </>
          ) : (
            <>
              <strong>Drop footage here</strong>
              <span className="muted">Video, images or audio. Stored on this machine.</span>
            </>
          )}
        </div>

        {notice && <p className="status ok">{notice}</p>}
        {error && <p className="status bad">{error}</p>}

        {loading ? (
          <p className="muted">Loading library…</p>
        ) : assets.length === 0 ? (
          <div className="empty">
            <p className="empty-title">
              {query || activeTag || roleFilter ? "No matches." : "No media yet."}
            </p>
            <p className="muted">
              {query || activeTag || roleFilter
                ? "Try a different search, tag or music role."
                : "Drop footage above to start the library."}
            </p>
          </div>
        ) : (
          <div className="lib-grid">
            {assets.map((asset) => (
              <LibraryCard
                key={asset.id}
                asset={asset}
                onOpen={() => setEditing(asset)}
              />
            ))}
          </div>
        )}
      </main>

      {editing && (
        <AssetModal
          key={editing.id}
          asset={editing}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            setAssets((current) => current.map((asset) => (asset.id === next.id ? next : asset)));
            setEditing(next);
            void load();
          }}
          onDeleted={(id) => {
            setAssets((current) => current.filter((asset) => asset.id !== id));
            setEditing(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

function formatTime(value: number): string {
  const seconds = Math.max(0, Math.floor(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

interface ToolCallData {
  type?: string;
  takeId?: string;
  number?: number;
  name?: string;
  status?: string;
  audioStatus?: string;
  audioUrl?: string | null;
  music?: ProjectMusic[];
  [key: string]: unknown;
}

function toolCallData(value: unknown): ToolCallData | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as ToolCallData;
}

const COMMANDS = [
  {
    name: "update-script",
    args: "<full script>",
    description: "Replace the script and make a draft take.",
  },
  {
    name: "regen-voice",
    args: "<feedback>",
    description: "Revise script and pace from feedback, then make a draft take.",
  },
  {
    name: "regen-video",
    args: "<feedback>",
    description: "Points you to Auto-fill and chat framing.",
  },
  {
    name: "mix-audio",
    args: "",
    description: "Choose background and ambient music under the voice.",
  },
  {
    name: "takes",
    args: "",
    description: "List takes and their status.",
  },
  {
    name: "preview",
    args: "<n>",
    description: "Play a take without changing the approved take.",
  },
  {
    name: "approve",
    args: "<n>",
    description: "Make a take the active audio.",
  },
  {
    name: "rename",
    args: "<n> <name>",
    description: "Rename a take.",
  },
  {
    name: "delete",
    args: "<n>",
    description: "Delete a draft take.",
  },
  {
    name: "cancel",
    args: "",
    description: "Stop the running generation.",
  },
  {
    name: "help",
    args: "",
    description: "Show commands and tag syntax.",
  },
];

function ToolCallCard({
  tool,
  onPreview,
  onPreviewMix,
  onRemoveMix,
}: {
  tool: ToolCallData;
  onPreview: (url: string, takeId: string) => void;
  onPreviewMix: () => void;
  onRemoveMix: () => void;
}) {
  if (tool.type === "visual-edit") {
    const patch =
      tool.patch && typeof tool.patch === "object" && !Array.isArray(tool.patch)
        ? (tool.patch as VisualPatch)
        : undefined;
    const motion = (patch?.motion ?? tool.motion) as VisualMotion | undefined;
    let label = "Visual updated";
    if (motion && typeof motion === "object") {
      label = `Framing · ${motionLabel(motion)}`;
    } else if (patch?.kind === "library") {
      label = "B-roll · updated";
    } else if (patch?.kind === "motion") {
      label = "Motion scene · updated";
    } else if (patch?.kind === "scene") {
      label = "Scene · updated";
    }
    return (
      <div className="chat-card">
        <span className="mono">{label}</span>
        {typeof tool.note === "string" && tool.note && (
          <span className="fine">{tool.note}</span>
        )}
      </div>
    );
  }
  if (tool.type === "mix-result") {
    const tracks = Array.isArray(tool.music) ? tool.music : [];
    return (
      <div className="chat-card mix-card">
        <span className="mono">Music bed</span>
        {tracks.length ? (
          <span className="mix-card-list">
            {tracks.map((track) => (
              <span key={track.role}>
                {track.role === "background" ? "Background" : "Ambient"} ·{" "}
                {track.title} · {Math.round(track.levelDb)} dB
              </span>
            ))}
          </span>
        ) : (
          <span className="fine">Removed.</span>
        )}
        <span className="chat-card-actions">
          {tracks.length > 0 && (
            <>
              <button type="button" className="btn ghost" onClick={onPreviewMix}>
                Preview
              </button>
              <button type="button" className="btn ghost" onClick={onRemoveMix}>
                Remove
              </button>
            </>
          )}
        </span>
      </div>
    );
  }

  const label =
    tool.type === "take"
      ? `Take ${tool.number ?? "?"} · ${tool.audioStatus ?? "draft"}`
      : tool.type === "preview"
        ? `Take ${tool.number ?? "?"} · preview`
        : tool.type === "approved"
          ? `Take ${tool.number ?? "?"} · active`
          : null;
  if (!label) return null;
  return (
    <div className="chat-card">
      <span className="mono">{label}</span>
      {typeof tool.audioUrl === "string" && (
        <button
          type="button"
          className="btn ghost"
          onClick={() => onPreview(tool.audioUrl as string, String(tool.takeId ?? ""))}
        >
          Preview
        </button>
      )}
    </div>
  );
}

function ChatLogRow({
  row,
  onPreview,
  onPreviewMix,
  onRemoveMix,
}: {
  row: ChatMessage;
  onPreview: (url: string, takeId: string) => void;
  onPreviewMix: () => void;
  onRemoveMix: () => void;
}) {
  if (row.role === "user") {
    return <div className="chat-msg user">{row.content}</div>;
  }
  const tool = toolCallData(row.toolCalls);
  return (
    <div className="chat-msg system">
      <span className="chat-msg-text">{row.content}</span>
      {tool && (
        <ToolCallCard
          tool={tool}
          onPreview={onPreview}
          onPreviewMix={onPreviewMix}
          onRemoveMix={onRemoveMix}
        />
      )}
    </div>
  );
}

function CommandMenu({
  query,
  onPick,
}: {
  query: string;
  onPick: (name: string) => void;
}) {
  const matches = COMMANDS.filter((command) => command.name.startsWith(query));
  if (!matches.length) return null;
  return (
    <div className="command-menu">
      {matches.map((command) => (
        <button
          type="button"
          key={command.name}
          className="command-item"
          onClick={() => onPick(command.name)}
        >
          <span className="command-name mono">
            /{command.name} {command.args}
          </span>
          <span className="command-desc">{command.description}</span>
        </button>
      ))}
    </div>
  );
}

function TakeStripCard({
  take,
  previewing,
  approving,
  onPreview,
  onApprove,
}: {
  take: Take;
  previewing: boolean;
  approving: boolean;
  onPreview: (take: Take) => void;
  onApprove: (take: Take) => void;
}) {
  const meta =
    take.audioStatus === "generating"
      ? `${take.progress}%`
      : take.audioStatus === "failed"
        ? "failed"
        : formatTime(take.duration ?? 0);
  const details =
    [take.feedback, take.notes].filter(Boolean).join(" · ") ||
    take.script.slice(0, 240);
  return (
    <div
      className={`take-card${take.status === "approved" ? " on" : ""}${
        take.audioStatus === "failed" ? " failed" : ""
      }`}
      title={details}
    >
      <div className="take-top">
        <span className="mono">Take {take.number}</span>
        <span className={`take-status ${take.status}`}>{take.status}</span>
      </div>
      {take.name !== `Take ${take.number}` && (
        <div className="take-name">{take.name}</div>
      )}
      <div className="take-meta mono muted">{meta}</div>
      <div className="take-actions">
        {take.audioUrl && take.audioStatus === "ready" && (
          <button
            type="button"
            className="btn ghost"
            onClick={() => onPreview(take)}
          >
            {previewing ? "Pause" : "Preview"}
          </button>
        )}
        {take.status !== "approved" && take.audioStatus === "ready" && (
          <button
            type="button"
            className="btn secondary"
            onClick={() => onApprove(take)}
            disabled={approving}
          >
            {approving ? "Approving…" : "Approve"}
          </button>
        )}
      </div>
    </div>
  );
}

function ProjectView({
  project: initial,
  model,
  provider,
  voice,
  onBack,
  onSettings,
}: {
  project: Project;
  model: string;
  provider?: string | null;
  voice?: string;
  onBack: () => void;
  onSettings: () => void;
}) {
  const [project, setProject] = useState<Project>(initial);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [script, setScript] = useState(initial.script ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<TimeRange | null>(null);
  const [selectedVisualId, setSelectedVisualId] = useState<string | null>(null);
  const [visualEdit, setVisualEdit] = useState<{
    nonce: number;
    visualId: string;
    patch: VisualPatch;
    note?: string;
  } | null>(null);
  const visualEditNonceRef = useRef(0);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [mixOpen, setMixOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [youtubeOpen, setYoutubeOpen] = useState(false);
  const [playSignal, setPlaySignal] = useState(0);
  const [previewHasVisual, setPreviewHasVisual] = useState(false);
  const visualPreviewRef = useRef<VisualPreviewHandle | null>(null);
  const lastVisualIdRef = useRef<string | null>(null);

  const scriptRef = useRef<HTMLTextAreaElement | null>(null);
  const chatLogRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  const previewAudio = useRef<HTMLAudioElement | null>(null);
  const lastSaved = useRef(initial.script ?? "");

  const takes = project.takes ?? [];
  const music = project.music ?? [];
  const visuals = project.visuals ?? [];
  const approvedTake = takes.find(
    (take) => take.status === "approved" && take.audioStatus === "ready",
  );
  const generatingTake = takes.find((take) => take.audioStatus === "generating");
  const readyTakes = takes.filter((take) => take.audioStatus === "ready");
  const displayTake =
    approvedTake ??
    [...readyTakes].sort((left, right) => right.number - left.number)[0] ??
    null;
  const latestTake = takes[takes.length - 1];
  const failedTake =
    !generatingTake && latestTake?.audioStatus === "failed" ? latestTake : null;
  const hasTakes = takes.length > 0;
  const displayIsDraft = Boolean(displayTake && displayTake.status !== "approved");
  const stale = Boolean(
    approvedTake && script.trim() !== approvedTake.script.trim(),
  );
  const statusNotes = latestTake?.notes ?? null;
  const generating = Boolean(generatingTake);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [next, messages] = await Promise.all([
          getProject(initial.id),
          getChat(initial.id),
        ]);
        if (cancelled) return;
        applyProject(next);
        setChat(messages);
        setScript(next.script ?? "");
        lastSaved.current = next.script ?? "";
      } catch (caught) {
        if (!cancelled) setError(errorText(caught));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initial.id]);

  useEffect(() => {
    if (script === lastSaved.current) return;
    const timer = window.setTimeout(() => {
      void saveScript(project.id, script)
        .then(() => {
          lastSaved.current = script;
        })
        .catch((caught) => setError(errorText(caught)));
    }, 700);
    return () => window.clearTimeout(timer);
  }, [script, project.id]);

  async function flushScript() {
    if (script === lastSaved.current) return;
    await saveScript(project.id, script);
    lastSaved.current = script;
  }

  const displayTakeId = displayTake?.id ?? null;

  useEffect(() => {
    setSelection(null);
  }, [displayTakeId]);

  function applyProject(next: Project) {
    setProject((current) => ({
      ...next,
      music: next.music ?? current.music ?? [],
      visuals: (next.visuals ?? current.visuals ?? []).map((clip) =>
        normalizeProjectVisual({ ...clip }),
      ),
    }));
  }

  function handlePreviewVisual(visual: PreviewVisual | null) {
    const id = visual?.clip?.id ?? null;
    if (id !== lastVisualIdRef.current) {
      lastVisualIdRef.current = id;
      setPreviewHasVisual(Boolean(id));
    }
    visualPreviewRef.current?.update(visual);
  }

  function handleVisualsSaved(next: ProjectVisual[]) {
    setProject((current) => ({
      ...current,
      visuals: next.map((clip) => normalizeProjectVisual({ ...clip })),
    }));
  }

  function handleTimelineSaved(saved: Take) {
    setProject((current) => ({
      ...current,
      takes: (current.takes ?? []).map((take) =>
        take.id === saved.id ? saved : take,
      ),
    }));
  }

  function handleApplyMix(nextMusic: ProjectMusic[], message: ChatMessage) {
    setProject((current) => ({ ...current, music: nextMusic }));
    setChat((current) => [...current, message]);
    setMixOpen(false);
  }

  async function handleRemoveMix() {
    try {
      const result = await clearProjectMusic(project.id);
      setProject((current) => ({ ...current, music: result.music }));
      setChat((current) => [...current, result.message]);
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  useEffect(() => {
    if (!generating) return;
    const id = window.setInterval(() => {
      void getProject(project.id)
        .then((next) => applyProject(next))
        .catch((caught) => setError(errorText(caught)));
    }, 2000);
    return () => window.clearInterval(id);
  }, [generating, project.id]);

  useEffect(() => {
    if (!generatingTake) {
      setElapsed(0);
      return;
    }
    const started = Date.now();
    setElapsed(0);
    const id = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [generatingTake?.id]);

  useEffect(() => {
    const log = chatLogRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [chat.length]);

  async function handleGenerate() {
    const text = script.trim();
    if (!text) {
      setError("Paste your script first.");
      return;
    }
    if (generating || busy) return;
    setBusy(true);
    setError(null);
    try {
      await flushScript();
      const result = await createTake(project.id, text);
      applyProject(result.project);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    setCancelling(true);
    setError(null);
    try {
      const result = await cancelGeneration(project.id);
      applyProject(result.project);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setCancelling(false);
    }
  }

  async function handleRetry() {
    await handleGenerate();
  }

  async function handleApprove(take: Take) {
    setApprovingId(take.id);
    setError(null);
    try {
      const result = await approveTake(project.id, take.id);
      applyProject(result.project);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setApprovingId(null);
    }
  }

  function playPreview(url: string, takeId: string) {
    const audio = previewAudio.current;
    if (!audio) return;
    if (previewingId === takeId && !audio.paused) {
      audio.pause();
      setPreviewingId(null);
      return;
    }
    audio.pause();
    audio.src = url;
    audio.currentTime = 0;
    void audio
      .play()
      .then(() => setPreviewingId(takeId))
      .catch((caught) => setError(errorText(caught)));
  }

  function handlePreview(take: Take) {
    if (!take.audioUrl) return;
    playPreview(take.audioUrl, take.id);
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    const content = message.trim();
    if (!content || busy) return;
    setBusy(true);
    setError(null);
    setMenuOpen(false);
    try {
      await flushScript();
      const result = await sendChat(project.id, content, {
        visualId: selectedVisualId,
        selection,
      });
      setChat((current) => [...current, ...result.messages]);
      setMessage("");
      if (result.project) {
        const next = result.project;
        const previous = project.script;
        applyProject(next);
        if (next.script !== previous && next.script !== script) {
          setScript(next.script);
          lastSaved.current = next.script;
        }
      }
      const preview = result.messages
        .map((row) => toolCallData(row.toolCalls))
        .find(
          (tool) =>
            tool?.type === "preview" &&
            typeof tool.audioUrl === "string" &&
            typeof tool.takeId === "string",
        );
      if (preview) {
        playPreview(preview.audioUrl as string, preview.takeId as string);
      }
      const wantsMix = result.messages.some(
        (row) => toolCallData(row.toolCalls)?.type === "mix-open",
      );
      if (wantsMix) setMixOpen(true);
      const edit = result.messages
        .map((row) => toolCallData(row.toolCalls))
        .find((tool) => tool?.type === "visual-edit");
      if (edit && typeof edit.visualId === "string") {
        const patch =
          edit.patch && typeof edit.patch === "object" && !Array.isArray(edit.patch)
            ? { ...(edit.patch as VisualPatch) }
            : ({} as VisualPatch);
        // Backward compatibility: the first tool-call shape put motion at the top.
        const legacyMotion = edit.motion as VisualMotion | undefined;
        if (
          !patch.motion &&
          legacyMotion &&
          typeof legacyMotion === "object"
        ) {
          patch.motion = legacyMotion;
        }
        if (Object.keys(patch).length > 0) {
          visualEditNonceRef.current += 1;
          setVisualEdit({
            nonce: visualEditNonceRef.current,
            visualId: edit.visualId,
            patch,
            note: typeof edit.note === "string" ? edit.note : undefined,
          });
        }
      }
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  function insertTag(tag: string) {
    const element = scriptRef.current;
    if (!element) {
      setScript((current) => `${current}${current && !current.endsWith(" ") ? " " : ""}${tag} `);
      return;
    }
    const start = element.selectionStart ?? script.length;
    const end = element.selectionEnd ?? script.length;
    const next = `${script.slice(0, start)}${tag}${script.slice(end)}`;
    setScript(next);
    window.requestAnimationFrame(() => {
      element.focus();
      const position = start + tag.length;
      element.setSelectionRange(position, position);
    });
  }

  function onChatChange(value: string) {
    setMessage(value);
    setError(null);
    setMenuOpen(value.startsWith("/") && !/\s/.test(value.slice(1)));
  }

  function pickCommand(name: string) {
    setMessage(`/${name} `);
    setMenuOpen(false);
    window.requestAnimationFrame(() => chatInputRef.current?.focus());
  }

  return (
    <div className="shell">
      <Bar
        title={project.name}
        model={model}
        provider={provider}
        voice={voice}
        onHome={onBack}
        onSettings={onSettings}
      />
      <main className="project-page">
        <section className="script-composer">
          <div className="script-head">
            <div className="script-heading">
              <span className="kicker mono">Script</span>
              <span className="fine">
                Auto-saved · Emotion tags are not supported yet
              </span>
            </div>
            <button
              type="button"
              className="btn primary"
              onClick={handleGenerate}
              disabled={busy || generating || !script.trim()}
              title={
                !script.trim()
                  ? "Paste a script first."
                  : generating
                    ? "A take is already generating."
                    : undefined
              }
            >
              {generating ? "Generating…" : hasTakes ? "Generate new take" : "Generate voice"}
            </button>
          </div>
          <textarea
            ref={scriptRef}
            className="script-input"
            rows={8}
            value={script}
            placeholder="Paste your script here. One video, one voiceover."
            onChange={(event) => {
              setScript(event.target.value);
              setError(null);
            }}
          />
          <div className="script-tags">
            <span className="mono muted">Insert</span>
            {["[pause]", "[pause:1s]", "[slow]", "[fast]"].map((tag) => (
              <button
                type="button"
                key={tag}
                className="tag-insert mono"
                onClick={() => insertTag(tag)}
              >
                {tag}
              </button>
            ))}
            <span className="fine">
              Pauses and pace work now. Emotion tags are removed before the voice.
            </span>
          </div>
          {stale && approvedTake && (
            <div className="stale-bar">
              <span className="fine">
                Script changed since take {approvedTake.number} was approved.
              </span>
              <button
                type="button"
                className="btn secondary"
                onClick={handleGenerate}
                disabled={busy || generating}
              >
                Generate new take
              </button>
            </div>
          )}
        </section>

        {(generatingTake || failedTake || statusNotes) && (
          <section className={`gen-status${failedTake ? " failed" : ""}`}>
            {generatingTake ? (
              <>
                <div className="gen-line">
                  <Spinner />
                  <span>{generatingTake.message || "Preparing the voice"}</span>
                  <span className="mono muted">
                    {generatingTake.progress}% · {formatTime(elapsed)}
                  </span>
                  <button
                    type="button"
                    className="btn ghost gen-action"
                    onClick={handleCancel}
                    disabled={cancelling}
                  >
                    {cancelling ? "Stopping…" : "Cancel"}
                  </button>
                </div>
                <div className="gen-bar">
                  <span
                    style={{
                      width: `${Math.max(0, Math.min(100, generatingTake.progress))}%`,
                    }}
                  />
                </div>
              </>
            ) : failedTake ? (
              <>
                <div className="gen-line">
                  <span className="status bad">
                    Take {failedTake.number} failed.
                  </span>
                  <span className="fine">{failedTake.error}</span>
                  <button
                    type="button"
                    className="btn secondary gen-action"
                    onClick={handleRetry}
                    disabled={busy || !script.trim()}
                  >
                    Retry
                  </button>
                </div>
                {failedTake.error && (
                  <details className="gen-details">
                    <summary>Details</summary>
                    <pre>{failedTake.error}</pre>
                  </details>
                )}
              </>
            ) : null}
            {statusNotes && <p className="fine gen-note">{statusNotes}</p>}
          </section>
        )}

        {error && <p className="status bad project-error">{error}</p>}

        {!hasTakes ? (
          <div className="empty project-empty">
            <p className="empty-title">No voiceover yet.</p>
            <p className="muted">
              Paste a script above and generate the first take.
            </p>
          </div>
        ) : (
          <div className="editor">
            <section className="stage">
              <div className="preview-frame">
                <span className="preview-tag mono">Preview</span>
                <div className="preview-actions">
                  {displayIsDraft && (
                    <span className="draft-badge mono">
                      Draft — approve to activate
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn secondary preview-mix"
                    onClick={() => setMixOpen(true)}
                    disabled={!approvedTake}
                    title={
                      approvedTake
                        ? "Choose background and ambient music"
                        : "Approve a take before mixing music"
                    }
                  >
                    Mix audio
                  </button>
                  <button
                    type="button"
                    className="btn secondary preview-mix"
                    onClick={() => setYoutubeOpen(true)}
                    disabled={!approvedTake}
                    title={
                      approvedTake
                        ? "Generate a YouTube title, description and tags"
                        : "Approve a take before writing metadata"
                    }
                  >
                    YouTube
                  </button>
                  <button
                    type="button"
                    className="btn primary preview-export"
                    onClick={() => setExportOpen(true)}
                    disabled={!approvedTake}
                    title={
                      approvedTake
                        ? "Render this video to an MP4"
                        : "Approve a take before exporting"
                    }
                  >
                    Export
                  </button>
                </div>
                <VisualPreview ref={visualPreviewRef} />
                {!previewHasVisual && (
                  <>
                    {displayTake ? (
                      <div className="preview-state">
                        <span className="mono">
                          {formatTime(displayTake.duration ?? 0)}
                        </span>
                        <span className="preview-hint">
                          {approvedTake
                            ? "Visuals get placed here."
                            : "Approve this take to activate the voiceover."}
                        </span>
                      </div>
                    ) : generatingTake ? (
                      <div className="preview-state">
                        <Spinner />
                        <span>
                          {generatingTake.message || "Recording the voiceover…"}
                        </span>
                      </div>
                    ) : (
                      <div className="preview-state">
                        <span className="preview-hint">
                          The voiceover lands here.
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>

              {displayTake?.audioUrl ? (
                <Timeline
                  key={displayTake.id}
                  projectId={project.id}
                  take={displayTake}
                  music={music}
                  visuals={visuals}
                  selection={selection}
                  onSelectionChange={setSelection}
                  pausedByPreview={Boolean(previewingId)}
                  canMix={Boolean(approvedTake)}
                  onMixAudio={() => setMixOpen(true)}
                  playSignal={playSignal}
                  onPreviewVisual={handlePreviewVisual}
                  onVisualsSaved={handleVisualsSaved}
                  onVisualSelect={setSelectedVisualId}
                  visualEdit={visualEdit}
                  onPlaybackStart={() => {
                    previewAudio.current?.pause();
                    setPreviewingId(null);
                  }}
                  onSaved={handleTimelineSaved}
                  onError={setError}
                />
              ) : (
                <div className="timeline-empty fine">
                  {generatingTake
                    ? "The timeline appears when this take is ready."
                    : "No voiceover to edit yet."}
                </div>
              )}

              <div className="take-strip">
                <div className="take-strip-head">
                  <span className="mono muted">Takes</span>
                  <span className="fine">
                    {takes.length} {takes.length === 1 ? "take" : "takes"}
                  </span>
                </div>
                <div className="take-strip-list">
                  {takes.map((take) => (
                    <TakeStripCard
                      key={take.id}
                      take={take}
                      previewing={previewingId === take.id}
                      approving={approvingId === take.id}
                      onPreview={handlePreview}
                      onApprove={handleApprove}
                    />
                  ))}
                </div>
              </div>
            </section>

            <aside className="chat-panel">
              <div className="chat-head">
                <span className="mono">Chat</span>
                <span className="fine">/help for commands</span>
              </div>
              <div className="chat-log" ref={chatLogRef}>
                {chat.length === 0 && (
                  <p className="fine">
                    Select a visual clip and ask for a zoom or pan. Use /help for commands.
                  </p>
                )}
                {chat.map((row) => (
                  <ChatLogRow
                    key={row.id}
                    row={row}
                    onPreview={playPreview}
                    onPreviewMix={() => {
                      previewAudio.current?.pause();
                      setPreviewingId(null);
                      setPlaySignal((value) => value + 1);
                    }}
                    onRemoveMix={handleRemoveMix}
                  />
                ))}
              </div>
              <form className="chat-compose" onSubmit={handleSend}>
                {menuOpen && (
                  <CommandMenu
                    query={message.startsWith("/") ? message.slice(1) : ""}
                    onPick={pickCommand}
                  />
                )}
                <textarea
                  ref={chatInputRef}
                  rows={3}
                  value={message}
                  placeholder="Ask for a zoom or pan, or type / for commands"
                  onChange={(event) => onChatChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setMenuOpen(false);
                  }}
                />
                <div className="chat-actions">
                  <span className="chat-hint fine">
                    Select a visual clip, then say “zoom in on …”, “pan left” or “zoom out”.
                  </span>
                  <button
                    type="submit"
                    className="btn primary"
                    disabled={busy || !message.trim()}
                  >
                    {busy ? "Working…" : "Send"}
                  </button>
                </div>
              </form>
            </aside>
          </div>
        )}

        {mixOpen && approvedTake && (
          <MixAudioModal
            projectId={project.id}
            music={music}
            onClose={() => setMixOpen(false)}
            onApplied={handleApplyMix}
            onError={setError}
          />
        )}

        {exportOpen && approvedTake && (
          <ExportModal
            projectId={project.id}
            duration={displayTake?.duration ?? project.duration ?? 0}
            onClose={() => setExportOpen(false)}
            onError={setError}
          />
        )}

        {youtubeOpen && approvedTake && (
          <YoutubeModal
            projectId={project.id}
            onClose={() => setYoutubeOpen(false)}
          />
        )}

        <audio
          ref={previewAudio}
          hidden
          onEnded={() => setPreviewingId(null)}
        />
      </main>
    </div>
  );
}

export function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const [onboarding, setOnboarding] = useState<Onboarding | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [active, setActive] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newBusy, setNewBusy] = useState(false);

  const projectId = matchPath("/videos/:id", location.pathname)?.params.id ?? null;
  const view: View =
    location.pathname === "/setup"
      ? "setup"
      : location.pathname === "/voice"
        ? "voice"
        : location.pathname === "/library"
          ? "library"
          : location.pathname === "/settings"
            ? "settings"
            : projectId
              ? "project"
              : "projects";

  async function refresh(next?: Onboarding) {
    const data = next ?? (await getOnboarding());
    setOnboarding(data);
    if (data.voiceReady) setProjects(await listProjects());
    else setProjects([]);
    return data;
  }

  useEffect(() => {
    void (async () => {
      try {
        const data = await refresh();
        const path = window.location.pathname;
        if (!data.providerReady) {
          if (path !== "/setup") navigate("/setup", { replace: true });
        } else if (!data.voiceReady) {
          if (path !== "/voice") navigate("/voice", { replace: true });
        } else if (path === "/" || path === "/setup" || path === "/voice") {
          navigate("/videos", { replace: true });
        } else if (
          !matchPath("/videos/:id", path) &&
          path !== "/videos" &&
          path !== "/settings" &&
          path !== "/library"
        ) {
          navigate("/videos", { replace: true });
        }
      } catch (caught) {
        setError(errorText(caught));
      } finally {
        setLoading(false);
      }
    })();
  }, [navigate]);

  useEffect(() => {
    if (!onboarding?.providerReady || !onboarding.voiceReady || !projectId) {
      if (!projectId && active) setActive(null);
      return;
    }
    if (active?.id === projectId) return;
    const known = projects.find((project) => project.id === projectId);
    if (known) {
      setActive(known);
      return;
    }
    let cancelled = false;
    void getProject(projectId)
      .then((project) => {
        if (!cancelled) setActive(project);
      })
      .catch(() => {
        if (!cancelled) navigate("/videos", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, onboarding, projects, active, navigate]);

  function afterProvider(next: Onboarding) {
    setOnboarding(next);
    navigate(next.voiceReady ? "/videos" : "/voice");
    void refresh(next).catch((caught) => setError(errorText(caught)));
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setNewBusy(true);
    setError(null);
    try {
      const project = await createProject(name);
      setProjects((prev) => [project, ...prev]);
      setNewName("");
      setNewOpen(false);
      setActive(project);
      navigate(`/videos/${project.id}`);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setNewBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="splash">
        <BigMark />
        <span className="splash-line" />
      </div>
    );
  }

  if (!onboarding) {
    return (
      <div className="splash">
        <BigMark />
        <p className="status bad">{error ?? "Could not load the studio."}</p>
      </div>
    );
  }

  if (!onboarding.providerReady) {
    return <Setup onboarding={onboarding} onSaved={afterProvider} />;
  }

  const model = onboarding.provider?.model ?? "";
  const provider = onboarding.provider?.provider;
  const goHome = () => navigate(onboarding.voiceReady ? "/videos" : "/voice");

  if (view === "settings") {
    return (
      <div className="shell">
        <Bar
          title="Model"
          model={model}
          provider={provider}
          onHome={goHome}
          onSettings={goHome}
        />
        <main className="content narrow">
          <h1 className="page-title">Model provider</h1>
          <p className="lede small-lede">
            The chat agent uses this model. The key is encrypted on this machine.
          </p>
          <section className="card flat">
            <ProviderForm
              providers={onboarding.providers}
              current={onboarding.provider}
              canCancel
              onCancel={goHome}
              onSaved={afterProvider}
            />
          </section>
        </main>
      </div>
    );
  }

  if (!onboarding.voiceReady) {
    return (
      <VoiceCreate
        model={model}
        provider={provider}
        onSettings={() => navigate("/settings")}
        onReady={(next) => {
          setOnboarding(next);
          navigate("/videos");
          void refresh(next).catch((caught) => setError(errorText(caught)));
        }}
      />
    );
  }

  if (view === "library") {
    return (
      <Library
        model={model}
        provider={provider}
        voice={onboarding.voice?.name}
        onHome={() => navigate("/videos")}
        onSettings={() => navigate("/settings")}
      />
    );
  }

  if (view === "project" && projectId) {
    if (!active || active.id !== projectId) {
      return (
        <div className="splash">
          <BigMark />
          <span className="splash-line" />
        </div>
      );
    }
    return (
      <ProjectView
        key={active.id}
        project={active}
        model={model}
        provider={provider}
        voice={onboarding.voice?.name}
        onBack={() => {
          void refresh().catch((caught) => setError(errorText(caught)));
          navigate("/videos");
        }}
        onSettings={() => navigate("/settings")}
      />
    );
  }

  return (
    <>
      <Projects
        onboarding={onboarding}
        projects={projects}
        onCreate={() => {
          setError(null);
          setNewOpen(true);
        }}
        onOpen={(project) => {
          setActive(project);
          navigate(`/videos/${project.id}`);
        }}
        onSettings={() => navigate("/settings")}
      />

      {newOpen && (
        <div className="modal-backdrop" onClick={() => setNewOpen(false)}>
          <form className="modal" onClick={(event) => event.stopPropagation()} onSubmit={handleCreate}>
            <p className="kicker mono">New video</p>
            <h2>Name the video.</h2>
            <label className="field">
              <span>Name</span>
              <input
                autoFocus
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="Untitled video"
              />
            </label>
            {error && <p className="status bad">{error}</p>}
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setNewOpen(false)}>
                Cancel
              </button>
              <button className="btn primary" disabled={newBusy || !newName.trim()}>
                {newBusy ? "Creating…" : "Create"}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

function BigMark() {
  return <img className="splash-mark" src="/brand/logo-mark.png" alt="Redline" />;
}
