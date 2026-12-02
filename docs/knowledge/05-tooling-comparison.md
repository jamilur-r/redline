# 05 — Tooling: Antigravity vs Claude Code, and the cost model

Context for why this workspace is agent-agnostic and what it costs.

## The source video's comparison

The creator ran the same prompt against Claude Code and Google Antigravity, same voice
take, same assets, same brand:

| | Claude Code | Antigravity |
|---|---|---|
| Understanding intent | Noticed things faster, nailed some shots first try | Needed one round of notes |
| First-take quality | Cleaner text cards, centred | Text missed centre, over-gold |
| Cost | Paid, weekly limit | $0 |
| Context window | Limits hit mid-project | Large, took all assets + transcripts at once |
| Edit fidelity | — | Changed only the called-out shots on re-render |

Conclusion in the video: not either/or. Free tool for volume and big-context passes; paid
tool when understanding matters. This workspace is deliberately not tied to one — `CLAUDE.md`
plus plain HTML means any agent that can edit files can drive it.

## What is actually free

- HyperFrames — Apache-2.0.
- Whisper transcription — local, via `hyperframes transcribe` (builds whisper.cpp).
- This pipeline's scripts and skills.
- Rendering — local Chrome + FFmpeg.

Paid only if you opt in: HeyGen speech model (`--engine heygen`), HyperFrames Pro skills
(`reverse-any-video`, `style-sampling`), or cloud render backends.

## Practical cost of a video here

- CPU: transcription (whisper.cpp) + Chrome frame capture + FFmpeg encode. A 10-min video is
  minutes, not hours.
- Disk: models (~0.5–3 GB per Whisper model) and Chrome (~300 MB) live in caches, not the repo.
- Money: $0 for the local path.

## Why the pipeline is agent-agnostic

The durable assets are plain files: `brand/`, HTML compositions, `transcript.json`,
`rules/RULES.md`. Swapping agents costs nothing because nothing is stored in a proprietary
project format. That is a deliberate hedge against subscription limits and tool churn.
