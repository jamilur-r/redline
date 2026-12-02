# 01 — HyperFrames internals

HyperFrames (Apache-2.0, HeyGen) turns an HTML page into a video. It is not a generator: it
seeks a headless Chrome tab to each frame time, screenshots it, and FFmpeg encodes the
sequence. Because the page is seeked (not played), output is deterministic.

- Repo: <https://github.com/heygen-com/hyperframes>
- Docs index (machine-readable): <https://hyperframes.heygen.com/llms.txt>
- Local docs: `npx hyperframes docs <topic>`

## The composition contract

An HTML file. The root element carries the canvas and duration:

```html
<div id="root"
     data-composition-id="main"
     data-start="0"
     data-duration="30"
     data-width="1920"
     data-height="1080">
```

Timed elements sit inside it:

| Attribute | Meaning |
|---|---|
| `data-start` | Start time in seconds. Its presence is what makes an element "timed". |
| `data-duration` | Length in seconds. |
| `data-track-index` | Studio lane hint. The render does **not** read it for layering. |
| `class="clip"` | Gives the element the shared full-frame box; lint warns without it. |
| `data-has-audio="true"` | On a `<video>` that should keep its sound (no `muted`). |
| `data-composition-src` | Points to a sub-composition file in `compositions/`. |

## Animation

Animation must be **seekable**. A paused GSAP timeline registered per composition:

```js
window.__timelines = window.__timelines || {};
const tl = gsap.timeline({ paused: true });
tl.fromTo("#title", { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.6 }, 0);
window.__timelines["main"] = tl;
tl.seek(0);
```

- Child timelines added to the root must **not** be paused — a paused child does not
  advance when the root is seeked.
- Supported animation systems: GSAP, CSS, Lottie, Three.js, Anime.js, WAAPI, custom adapters.
- `window.__hyperframes.fitTextFontSize(text, opts)` sizes captions to fit a max width.

## Audio

- Voiceover / music: `<audio data-start data-duration data-track-index data-volume>`.
- Footage with sound: `<video data-has-audio="true">` and no `muted`.
- Silent b-roll: `muted`.

## Determinism rules (non-negotiable)

No `Date.now()`, no `Math.random()`, no `fetch`, no `requestAnimationFrame` loops, no
timers. Anything that reads the wall clock or the network breaks frame accuracy and makes
the render irreproducible.

## CLI

```bash
hyperframes init <dir>          # scaffold (blank template)
hyperframes preview             # Studio at localhost:3002
hyperframes render              # MP4
hyperframes check               # lint + runtime + layout + motion + contrast
hyperframes snapshot --at 3,12  # PNG frames
hyperframes transcribe <file>   # word-level transcript
hyperframes lint [--json]       # lint only
hyperframes doctor              # environment report
hyperframes browser ensure      # install headless Chrome
hyperframes models install parakeet
hyperframes docs <topic>
```

## Project structure it expects

```
index.html          # root composition
compositions/       # sub-compositions
meta.json           # { id, name }
assets/             # media + transcript.json
```

## Inspecting the environment

`hyperframes doctor` prints CPU/RAM/disk, FFmpeg/FFprobe paths, Chrome status, Whisper
status, Docker status. Run it first when a render fails for non-authoring reasons.
