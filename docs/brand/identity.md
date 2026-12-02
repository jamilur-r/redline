# Redline — brand identity v0.1

Status: proposed, awaiting sign-off.

Visual reference: `docs/brand/board.html` (also served at `/brand/board.html` on the dev
server). Tokens are taken verbatim from the Kozzi design tokens.

## Positioning

A code-driven video studio for one creator that behaves like a studio built for many.
Editorial, precise, expensive-feeling. It is not a suite: the script is the timeline, the
draft is cheap, the render is earned.

## Logo

Assets: `docs/brand/logo-lockup.png` (transparent lockup), `logo-mark.png` (mark only),
`logo-source.webp` (original on cream). The logo is supplied artwork, not set in UI type.

- Logo colour is `#D2411E`, within two units of the signal token `#D14318`; keep them aligned.
- Lockup minimum width 120px; mark minimum 24px.
- Clear space on every side equals the height of one bar in the mark.
- On dark, use the transparent PNG. On light, the same art sits on `#F4F6F1`.
- Never recolour, stretch, outline, rotate, or place the logo on signal red.
- The UI wordmark is the logo; do not set "Redline" in Hanken as a substitute.
- App header uses the lockup at 42px; the favicon is the mark.

## Colour

Adopted exactly from Kozzi.

| Role | Value | Use |
|---|---|---|
| Canvas | `#0B0D0C` | Page ground |
| Surface 1 | `#151917` | Panels, editor, inputs |
| Surface 2 | `#212723` | Raised rows, popovers |
| Border | `#343D35` | Hairlines, dividers |
| Ink | `#F7F9F3` | Primary text |
| Ink 2 | `#ADB7AC` | Secondary text, labels |
| Signal | `#D14318` | Primary action, playhead, selection, active act |
| Signal pressed | `#B93710` | Pressed state |
| Signal text | `#FF7A52` | Tag names, inline technical text |
| Approve | `#4DDDAA` | Approved, licensed, success |
| Warning | `#F9BD62` | Caution |
| Negative | `#FF7C79` | Errors |
| Link | `#B5D9FF` | Values, links |

Rules:
- Red is never a surface. No red panels, headers, or backgrounds.
- Red covers under ~10% of a screen. If a screen feels red, remove some.
- Never communicate state by colour alone; pair with an icon or word.

## Type

- **Hanken Grotesk** (variable, OFL) for interface, display and narration.
- **Geist Mono** (variable) for timecodes, identifiers, tag code and technical labels.
- No third family.

| Role | Size / line / weight | Notes |
|---|---|---|
| Display | 84 / 0.94 / 700 | Hero only, tracking −0.05em |
| Headline | 40 / 1.06 / 600 | Section titles |
| Section | 24 / 1.15 / 600 | Panel titles |
| Body | 17 / 1.6 / 400 | Max ~62 characters |
| Small | 14 / 1.45 / 400 | Supporting text |
| Caption | 12 / 1.35 / 500 | Metadata |
| Mono | 13 / 1.5 / 400 | Timecodes, tags |

- Sentence case everywhere. No all-caps labels.
- Numerals in timecode contexts are tabular.
- Never justify. Left-align prose; centre only inside frames and buttons.

## Layout

- Studio shell: 72px act rail, flexible canvas, 360px inspector.
- 8px spacing unit. Page padding 24–32px. Section gap 48–64px.
- Hairline rules separate regions; avoid boxing everything.
- Structure encodes time: rulers, ticks, rails, mono timecodes.
- Controls are pills: buttons, fields and chips use a full 999px radius. Surfaces are softer
  and larger: 24 asset cards, 28 editors and review frames, 20 popovers, 14 swatches. Never
  one radius for everything.

## Components

- **Primary button:** signal fill, white text, pill radius, 44px tall, label is a verb.
- **Secondary:** surface 2 with pill border. **Ghost:** text only, ink 2.
- **Field:** surface 1, border, pill radius, 12px 20px padding; focus ring is a 2px signal
  border plus a soft 3px halo at 22% signal.
- **Tag token:** pill, mono 12px, signal-tinted background, signal border, brackets in ink 2,
  name in signal text, value in link.
- **Asset card:** 16:9 thumbnail, name in Hanken 13/600, licence badge in approve green.
- **Runtime meter:** 4px track, signal fill, a hairline marker at the target; timecode in
  mono; format badge in approve green.
- **Selection box:** 2px signal outline, 7px corner handles, 22% signal halo on the comment
  pin.
- **Comment:** 2px signal left rule, mono meta line, body in Hanken 14. Approved comments
  switch the rule to approve green.

## Motion

- 180–240ms, `cubic-bezier(0.22, 1, 0.36, 1)`.
- One orchestrated reveal per screen. No ambient loops.
- Signal may pulse only for live states: recording, rendering, playhead while playing.
- Respect `prefers-reduced-motion`; skip movement, keep the state change.

## Voice and copy

- Plain verbs. The button says what happens: "Render draft", "Send note", "Approve".
- Name things by what the user controls, not how the system works.
- Errors state what happened and the next action. No apologies, no vagueness.
- Empty screens invite the next action: "Write the first line, then add a tag."

## Don'ts

- No gradients as decoration, no glassmorphism, no drop shadows except popovers.
- No uniform card grids; differentiate regions by rule and surface.
- No red surfaces; no all-caps eyebrows; no middle-dot meta strings; no arrows appended to
  button labels.
- Do not use colour alone for state.

## Implementation notes

- The studio UI is hand-written React + plain CSS in `studio/web/src/styles.css`; the tokens
  above are the source of truth. Astryx was evaluated and reverted at the user's request, so
  do not reintroduce a UI component library without asking.
- Fonts are self-hosted from `@fontsource-variable/*`; no Google Fonts request at runtime.
- The script editor is CodeMirror 6, styled to this system; Astryx has no token editor.
