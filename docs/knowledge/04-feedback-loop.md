# 04 — The feedback loop

The highest-leverage part of the pipeline, and the part most tutorials skip: the first take
is never the edit you want. Quality comes from precise, local notes that accumulate.

## Giving a note

Be frame-specific and prescribe the fix. Vague notes force a guess.

| Weak | Strong |
|---|---|
| "the GIF looks bad" | "at 0:23 the GIF repeats — swap for the B-roll on row 2" |
| "text is wrong" | "at 0:23 the text is all gold — only the keyword should be gold" |
| "fix the cut" | "at 0:28–0:29 there's a lag in my voice — tighten the cut to the next word" |

Precise notes map to a single shot's code, so the edit touches one block and re-renders
everything else unchanged.

## How the agent applies a note

1. Locate the shot at that timestamp in `index.html`.
2. Change only that shot.
3. Append to `projects/<slug>/rules/RULES.md`:
   `- 2026-11-29: Reaction GIFs must be centred and never repeat within a video.`
4. If the rule generalises, mirror it into `brand/brand.json` → `rules`.
5. `check` + `snapshot` the changed seconds, then re-render.

## Why dated rules

A rule is memory across sessions. Without it, the agent repeats the same mistake on the
next video. With it, the brand gets sharper every episode. The date makes each rule
auditable and lets old ones be retired deliberately.

## Rules file format

`projects/<slug>/rules/RULES.md`:

```markdown
# Rules — <slug>

- 2026-11-29: Reaction GIFs centred, never repeated within one video.
- 2026-11-29: Voice lags at a cut: trim to the next word boundary, never leave 200ms+ of dead air.
- 2026-11-30: Roadmap slides use the exact wording from the voiceover, not shortened labels.
```

Channel-wide rules go to `brand/brand.json`:

```json
{
  "rules": [
    { "date": "2026-11-29", "rule": "Caption text is white; only emphasised keywords take the accent colour." }
  ]
}
```

## Reviewing without rendering

`npm run snapshot -- <slug> --at 23,28.5,29` writes PNGs of those exact seconds. Look at
them. A render of a 10-minute video is minutes; a snapshot of three suspect frames is
seconds. Iterate on snapshots, render once at the end.
