# 02 — Transcription and captions

Captions are only as good as the word timings. This stage produces those timings and turns
them into on-screen text.

## Transcribe

```bash
npm run transcribe -- <slug> audio/voiceover.wav --model medium.en
# or directly:
npx hyperframes transcribe audio/voiceover.wav --model medium.en
```

- Writes `assets/transcript.json` (word-level) and overwrites on the next run.
- `--to srt` / `--to vtt` also writes a caption sidecar.
- `--json` prints the result; progress goes to stderr.
- Engines: `auto` (Parakeet if installed, else whisper), `whisper`, `parakeet`, `heygen`.
  Parakeet is faster and more accurate; install with `hyperframes models install parakeet`.

### Model choice

| Content | Model |
|---|---|
| English speech | `small.en` (default) |
| English over music / noisy | `medium.en` |
| Non-English | `small` / `medium` / `large-v3` **with** `--language` |
| Highest quality | `large-v3` (slow) |

`.en` models translate non-English into English. Never rely on the default for non-English.

### Transcript shape

A normalized word array:

```json
[
  { "id": "w0", "text": "Hello", "start": 0.0, "end": 0.5 },
  { "id": "w1", "text": "world", "start": 0.52, "end": 0.9 }
]
```

Also accepted: whisper.cpp JSON, OpenAI Whisper `verbose_json` with word granularity, SRT,
VTT. SRT/VTT are phrase-level and cannot drive per-word animation.

### Mandatory quality check

Read the transcript before using it.

- More than 20% `♪` / `�` tokens, or nonsense words → transcription failed. Retry with
  `medium.en`; if it still fails, ask the user for an SRT or lyrics.
- Whisper hallucinates "Thank you." over silence and repeats lines over a silent tail.
  Drop words that start inside a final silence
  (`silencedetect=noise=-35dB:d=0.6`; real speech sits ~−16 to −26 dB).
- Very short spans (`end - start < 0.05`) are unreliable.

## Captions

Rules that matter (from HyperFrames' caption guidance):

- **One word per timed entry.** Never two words sharing a timestamp.
- **Match by position, not text** — a repeated word otherwise steals the wrong time.
- **Groups**: 2–3 words high energy, 3–5 conversational, 4–6 calm. Break at sentence end, a
  pause ≥150 ms, or the word limit.
- **One group visible at a time.** Open at or before the first word's start, close at or
  after the last word's end. Start 0.1–0.3 s in (a caption at exactly 0 s looks pre-existing).
- **Hard kill** after the exit, or a stale group stays on screen:
  ```js
  tl.to(group, { opacity: 0, duration: 0.12, ease: "power2.in" }, end - 0.12);
  tl.set(group, { opacity: 0, visibility: "hidden" }, end);
  ```
- **Fit**: use `fitTextFontSize` against a max width (≈1600 landscape, ≈900 portrait).
- **Safe area**: landscape 80–120 px from bottom; portrait (1080×1920) caption bottom edge
  at least 672 px from the bottom (y 1248). Never over a face.
- **Over footage**: pick blend by background brightness — under 60 `screen`, 60–180
  `overlay`, over 180 `normal` with opaque colour. Sub 60 brightness gets a scrim sized to
  the text (30–40%), not a full-width bar.
- Caption groups live under one host with `data-track-kind="captions"` so Studio shows one
  caption track.

## Recut from a transcript

Because the transcript is word-level and the timeline is code, you can cut dead air or a
misread by editing the audio offsets and re-timing the words — no manual scrubbing. The
`/media-use` skill ships `transcript-cut` helpers; the principle is: trim audio at word
boundaries, shift subsequent word times by the same amount.
