# 07 — Script tag grammar (proposal)

The script is the single input. Narration is plain text; square-bracket tags place media
and effects. Tags attach to the **word they follow**, so no timecodes are ever typed — the
TTS transcript supplies the clock.

## Grammar

```
Narration text [tag: value] more narration [tag]
```

- A tag is `[name]` or `[name: value]`. Names are lowercase; values are free text.
- A tag binds to the preceding word. A tag at the very start binds to the first word.
- Narration must not contain stray `[` or `]`; the linter rejects unbalanced brackets.
- One tag per bracket. Multiple tags = multiple brackets.

## Vocabulary (v1)

| Tag | Value | Effect |
|---|---|---|
| `[broll: path]` | asset path or `search: query` | Full-frame b-roll while narration continues. |
| `[meme: path]` | asset path or tag | Reaction GIF/meme, centred, never repeated. |
| `[zoom: in]` / `[zoom: out]` | optional `1.2x` | Camera zoom on the current shot. |
| `[cut]` | — | Hard cut to the next visual. |
| `[speed: 1.5x]` | multiplier | Speed-ramp the current clip. |
| `[sfx: name]` | sound name | Fire a sound effect at the tag. |
| `[music: lofi]` | bed name | Set/switch the music bed. |
| `[pause: 0.6]` | seconds | Insert narration silence. |
| `[caption: off]` | — | Suppress captions until `[caption: on]`. |
| `[emphasis: word]` | word | Force accent colour on a word. |
| `[scene: title]` | label | Section break; resets shot context. |
| `[hold]` | — | Keep the current visual still (suppresses dead-air lint). |

Unknown tags are a **hard error** so typos never render silently. The vocabulary is
extensible: add a name to the parser table and document it here.

## Example

```
Most people think editing takes hours. [meme: assets/memes/confused.gif] [cut]
I made this one in four minutes. [broll: assets/broll/keyboard.mp4] [zoom: in 1.1x]
Here is the trick. [pause: 0.4] [emphasis: trick] [cut]
```

## Parsing output

The parser produces an ordered list of segments:

```json
[
  { "kind": "narration", "text": "Most people think editing takes hours.", "anchor": "hours" },
  { "kind": "meme", "src": "assets/memes/confused.gif", "anchor": "hours" },
  { "kind": "cut", "anchor": "hours" }
]
```

Then an aligner maps each `anchor` to the word's `start`/`end` from `transcript.json`,
producing timed shots. If an anchor word is ambiguous, match by position, not text.

## Lint rules

- Balanced brackets; no unknown tag names.
- Every `broll`/`meme`/`sfx` asset must exist and pass the license policy for the render's
  audience (owner vs platform user).
- No two `meme` tags may reference the same asset in one video (learned rule).
- A `cut` with no following visual is an error.
- Estimated duration decides format: `< 90 s` → 9:16 short, else 16:9 long.
