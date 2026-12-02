# 00 — Pipeline overview

The whole system is seven stages. Each has a clear input and output, so a failure can be
localised instead of triggering a re-roll.

```
reference videos ──▶ style profile ──┐
                                     ▼
brief ──▶ BRAND ──────────────▶  design tokens (brand/)
                                     │
voiceover ──▶ TRANSCRIBE ──▶  transcript.json (word-level)
                                     │
assets ──────────────────────────────┼──▶ PLAN ──▶ TIMELINE (html)
                                     │                 │
                                     │            CHECK ─▶ SNAPSHOT ─▶ (you look)
                                     │                 │
                                     │            NOTES ─▶ dated rules
                                     │                 │
                                     └────────────▶ RENDER ──▶ mp4
```

## Why "code" and not a video model

A generative video model produces a new take every time. A timeline is a program: the
0:23 shot has its own block of code. Fixing it edits that block and re-renders identical
output everywhere else. That is the core advantage the source video calls out — "it didn't
reroll a new video, it changed just those shots."

## The stages

| # | Stage | Tool | Output |
|---|---|---|---|
| 1 | Brand | `brand-interview` skill | `brand/brand.json`, `palette.css`, guidelines |
| 2 | Research (optional) | transcript + frame sampling | what performs, reference style |
| 3 | Transcribe | `hyperframes transcribe` | `assets/transcript.json` |
| 4 | Plan | agent + brand rules | shot list mapped to transcript |
| 5 | Compose | agent writes HTML/GSAP | `index.html`, `compositions/` |
| 6 | Verify | `hyperframes check` + `snapshot` | lint results, PNG frames |
| 7 | Render | `hyperframes render` | MP4 |

## Design principles this pipeline adopts

- **Deterministic.** Same input → same MP4. No `Date.now()`, no `Math.random()`, no
  network at render time.
- **Brand is data, not vibes.** Colours, fonts, motion and caption rules live in one file
  every project reads.
- **Feedback is memory.** A critique becomes a dated rule so it is not repeated. This is the
  single biggest quality lever; most workflows lose it between sessions.
- **Review frames before render.** A render is expensive; a snapshot at a suspect second is
  cheap.
- **Only touch what was called out.** Local edits, not global regeneration.

See the numbered files in this folder for the detail behind stages 3–7.
