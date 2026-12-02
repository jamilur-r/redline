# Brand guidelines

> **Status: DEFAULTS.** These are placeholders so the pipeline runs. Replace them by running
> the `brand-interview` skill (ask the agent: "grill me for my brand design system"). The
> interview writes `brand.json`, `palette.css` and this file.

## Identity

- **Format:** 16:9, 1920×1080, 30 fps. Videos target 5–10 minutes.
- **Mood:** clean, confident, warm.
- **Ground:** dark.

## Type

- Inter for display and body.
- Display weight 700, body 400, sentence case.

## Colour

| Role | Hex | Use |
|---|---|---|
| Ground | `#0d0d10` | Background |
| Ink | `#f5f3ee` | Primary text |
| Primary | `#e8b04b` | Emphasis, keywords, accents |
| Accent | `#5b8cff` | Secondary highlights, links |
| Muted | `#8a8a93` | Secondary text, rules |

## Motion

- Cuts every 4–8 s; on camera ~40% of the time.
- Zooms subtle (1.0 → 1.08), easing `power3.out`, hard cuts (no crossfades by default).
- One signature move: none yet — define one in the interview.

## Captions

- Solid ink text, accent colour on the emphasised keyword only.
- Bottom-centre, 3–5 words per group, 72 px, max width 1600 px, 96 px from the bottom.

## Sound

- Low ambient music bed, ducked ~18 dB under voice. ~6 SFX per minute.

## Constraints

- 96 px safe margin. No logo or outro defined yet.

## For the agent (actionable)

Read `brand/brand.json` for exact values. Never hardcode a colour or font in a composition —
use the CSS variables in `brand.css` (copied from `palette.css`). If a video needs to break
the brand, the user must say so; record it in the project's `rules/RULES.md`.
