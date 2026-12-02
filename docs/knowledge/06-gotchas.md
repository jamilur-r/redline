# 06 — Gotchas and failure modes

Things that waste the most time, in order of frequency.

## Rendering

- **Non-deterministic code breaks frames.** `Date.now()`, `Math.random()`, `fetch`, rAF
  loops and timers make the seeked frame differ from what you see in the browser. Remove them.
- **Paused child timelines don't advance.** Only the registered root timeline should be
  paused; children added to it must not be.
- **Missing `data-start` = not timed.** An element without it renders as if always present
  or never present depending on context. Every timed element needs start + duration.
- **Chrome Headless Shell missing** → run `npx hyperframes browser ensure`. `doctor` reports it.
- **Fonts**: declare them explicitly (local file or Google Fonts) or the render substitutes
  a fallback and the layout shifts.

## Audio

- A `<video>` that should be audible needs `data-has-audio="true"` and must not be `muted`.
- Voiceover on its own `<audio>` track; duck music under it rather than raising both.
- Whisper invents words over silence; drop words starting inside a final silence.

## Captions

- Two words in one timed entry → both animate together and break per-word emphasis.
- A caption starting at exactly 0 s looks pre-existing; start 0.1–0.3 s in.
- A group without a hard kill after its exit stays on screen forever.
- `left: 50%; transform: translateX(-50%)` clips at the frame edges; use a full-width
  absolute container with centred text instead.
- `overflow: hidden` clips scaled words and glows; use `visible`.

## Layout / check

- `check` treats a `<video>` box as opaque, so captions behind a cutout fail
  `text_occluded` unless the cutout has `data-layout-allow-occlusion` (then judge from
  `snapshot`).
- A passing `check` does **not** mean it looks right. Always snapshot and look.

## Workflow

- Editing without a transcript means guessing caption timings. Transcribe first.
- Rendering before snapshotting wastes minutes per iteration. Snapshot the suspect seconds.
- Changing many shots from one note ("make it better") destroys the local-edit advantage.
  Ask for the specific frame.
- Losing feedback because it wasn't written down. Every note becomes a dated rule.

## Environment

`hyperframes doctor` is the first stop for anything that isn't an authoring mistake. It
reports CPU/RAM/disk, FFmpeg/FFprobe, Chrome, Whisper, Parakeet, Docker and TTS status with
fix hints.
