# Redline Studio

Redline Studio is a single-user, local-LAN video studio for one creator. Connect an LLM
provider, clone one voice from your own footage, write a script, generate the voiceover, fill
the visuals, and export a finished MP4. Media and renders stay on your machine; model calls go
to the provider you configure.

**Local-first. One cloned voice. Chat-driven editing. Deterministic HyperFrames export.**

![Kinetic typography fill](docs/screenshots/kinetic-type.png)

*Kinetic typography, the punchiest text recipe: words land one at a time, the last word is the
hero, and earlier words recede.*

## The flow

1. **Provider** - choose a known provider (Anthropic, OpenAI, Gemini, OpenRouter, Groq) or a
   custom OpenAI-compatible base URL, enter the model and API key. The key is tested before it
   is saved.
2. **Voice gate** - add up to 15 minutes of your own speech from YouTube links or files.
   Redline extracts the audio, transcribes it, prepares a local voice and generates six sample
   lines. Approve one voice; until then the app shows only voice creation and no video list.
3. **Video** - name a video, write the script, generate a numbered take, then preview and
   approve it. The editor opens with the voice waveform, an empty visual track and a
   persistent chat.
4. **Fill** - press Auto-fill, choose Images only, Text only or Text + images, then drag b-roll
   from the library or select a clip and use chat to change its framing, copy, recipe,
   transition, treatment or generated image.
5. **Export** - choose 16:9 or 9:16 and render a 1080p H.264 MP4 with the approved take,
   ducked music and b-roll audio mixed in.

## Features

| Area | What you get |
|---|---|
| Provider setup | Anthropic, OpenAI, Gemini, OpenRouter, Groq or a custom endpoint; connection test; key encrypted at rest and returned to the UI masked. |
| Voice onboarding | YouTube URLs or audio/video uploads; yt-dlp and ffmpeg extraction; faster-whisper transcription; Qwen3-TTS zero-shot clone from a short reference (typically 15-20 seconds); six sample lines; one approved voice. |
| Numbered takes | Every generation is a numbered take. Preview, approve, rename, delete, cancel. Each line is checked for recognizability, timbre and pace, and retried when it drifts. |
| Timeline editing | Waveform and audio clips; drag to move, drag edges to trim, split at the playhead, delete, undo/redo, zoom, range selection, and an empty visual lane. |
| Media library | One global library for video, image and audio; generated thumbnails; tags; music roles (background/ambient); SHA-256 deduplication; 1 GB per file. |
| Smart fill | Auto-fill always asks for a mode - Images only, Text only or Text + images - then splits each empty span into beats and plans one treatment per beat: library b-roll, generated collage or animated typography with an optional supporting image. |
| Chat clip editing | Select a clip or range and ask in chat. The planner can change framing, rewrite on-screen copy, switch the recipe or icon, change a transition, swap the treatment, drop a supporting image or regenerate a scene image. |
| Music beds | Separate background and ambient beds with levels from -40 to -6 dB; both sidechain-duck under the voice at export. |
| Export | 16:9 (1920x1080) or 9:16 (1080x1920), 30 fps H.264 MP4, rendered through HyperFrames with an ffmpeg audio mix. |
| Also | AI-assisted YouTube title, description and tags for an approved take. |

### Fill treatments

Auto-fill divides every gap in the visual track into beats of roughly ten seconds, then always
asks which mode to use:

- **Images only** - library b-roll and generated collage images, with animated captions on
  generated scenes.
- **Text only** - animated typography over the brand background. Zero images.
- **Text + images** - animated typography with an optional supporting image per beat, mixed
  with library b-roll and generated collage.

The planner reads the take transcript and a compact library catalog (the first 40 video/image
assets) and picks one treatment per beat. Library b-roll is used only when a catalog asset
clearly matches the narration; the planner is told to reuse an asset no more than twice and
never in consecutive beats. Text beats draw from the explainer recipe set - masked line reveal,
word rise, highlight sweep, underline draw, typewriter, count-up and split layout - plus the
punchier word-cluster kinetic treatment and at most one quiet card, which the server enforces.
An optional line icon (bolt, money, clock, chart, rocket and others) accents text beats. In
Text + images, a text beat can also carry a supporting image: an inset card or a full-bleed
backdrop.

Every beat after the first enters with a transition: crossfade, slide, wipe or whip. The
planner varies them and the server turns a repeated type into a crossfade; chat can change any
clip's transition later. Transitions are render-only: stored clips never overlap, and the
outgoing clip's `data-duration` is extended by the transition duration.

Generated images are made locally with ComfyUI and have no cap: the planner generates one for
every beat it judges needs one, up to one image per beat. Every image is a deliberately
childish paper collage - cut-out photos, torn edges, tape, crayon scribbles. The file name is a
hash of the prompt, so a repeated prompt reuses the existing image. If ComfyUI is absent or a
render fails, that beat is downgraded to typography and the fill continues; a failed support
image only drops the support.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/recipe-reveal-inset.png" alt="Reveal recipe with a bolt icon and an inset support card"></td>
<td width="50%"><img src="docs/screenshots/recipe-highlight.png" alt="Highlight recipe sweeping the accent behind key words"></td>
</tr>
<tr>
<td><em>Masked line reveal with a bolt icon and a support image as an inset card.</em></td>
<td><em>Highlight sweep: the accent block lands behind each key phrase.</em></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/kinetic-type-2.png" alt="Kinetic typography with a ghost backdrop"></td>
<td width="50%"><img src="docs/screenshots/generated-collage.png" alt="A generated paper-collage scene"></td>
</tr>
<tr>
<td><em>Kinetic type: word placement and the ghost backdrop are deterministic.</em></td>
<td><em>A generated collage scene in the house style: cut-outs, torn edges, crayon scribbles.</em></td>
</tr>
</table>

### Chat editing

Select a visual clip, or drag a range over the track, then ask in chat: "zoom in on the top
left", "pan left", "make it a plain card", "use typewriter here", "add a bolt icon", "make
this a whip", "rewrite the title to ...", "drop the image", "use the harbour clip", "regenerate
the image". The planner returns one of six patches - `motion`, `copy`, `recipe`, `transition`,
`treatment` or `regenerate` - and the API re-validates every asset, image, recipe, icon,
transition and motion value before applying it. "Drop the image" removes the companion support
image on a text clip. Library clips have no on-screen copy or animation recipe; switch them to
a motion scene first.

Useful commands: `/help`, `/takes`, `/update-script`, `/regen-voice`, `/preview`, `/approve`,
`/rename`, `/delete`, `/cancel`, `/mix-audio`.

## Requirements

| Requirement | Notes |
|---|---|
| Docker Engine with Compose v2 | `docker compose version` must work. |
| NVIDIA GPU, driver and nvidia-container-toolkit | Needed for voice preparation and take generation. An RTX 3060 12 GB is tested; reserve about 10 GB of VRAM. Compose runs the GPU voice containers with `runtime: nvidia`. |
| 20-30 GB free disk | CUDA images, Qwen3-TTS weights, media and renders. The first pull is large. |
| Optional: ComfyUI | At `http://host.docker.internal:8188`. Without it, fills have no generated imagery and fall back to library b-roll and typography. The built-in graph expects `z_image_turbo_int8_convrot.safetensors`, `qwen_3_4b.safetensors` and `ae.safetensors`. |
| No GPU? | The UI, editor and export renderer still run (if an approved voice already exists), but voice onboarding and take generation do not. Bring up only `postgres`, `api` and `web`. |

## Quick start

```bash
git clone https://github.com/jamilur-r/redline.git
cd redline
./setup.sh
```

`setup.sh` creates `studio/.env` with generated secrets, makes `studio/media` writable by the
containers (uid 1000) and runs `docker compose up -d --build`. Re-running it leaves an existing
`studio/.env` unchanged. Open `http://<lan-ip>:8080` (or `http://localhost:8080`).

### Manual setup

```bash
cd studio
cp .env.example .env
```

Edit `studio/.env` and replace the placeholders:

```ini
POSTGRES_PASSWORD=<openssl rand -hex 24>
SETTINGS_SECRET=<openssl rand -base64 32>
```

`SETTINGS_SECRET` must be a base64-encoded 32-byte key; `change-me` is not valid and the API
will refuse to start. Then:

```bash
docker compose up -d --build
```

### First run

1. **Connect a model.** Pick a provider, model and API key, test the connection and save.
2. **Create your voice.** Add YouTube links or upload files, wait for the samples, listen to
   all six and approve the voice.
3. **Make a video.** Create a video, paste the script, press Generate voice, then preview and
   approve the take.
4. **Fill the picture.** Press Auto-fill and choose Images only, Text only or Text + images,
   then drag clips from the B-roll tray or select a clip and refine it in chat.
5. **Mix and export.** Add background/ambient music if you have it, then export 16:9 or 9:16
   and download the MP4.

## Configuration

Most variables live in `studio/.env` and are forwarded into the service environments;
`COMFY_URL` is set directly in `compose.yml`. `studio/.env.example` documents the core set.

| Variable | Default | Read by | Meaning |
|---|---|---|---|
| `POSTGRES_USER` | `studio` | postgres, api | Database user. |
| `POSTGRES_PASSWORD` | `change-me` | postgres, api | Database password. Generate one. |
| `POSTGRES_DB` | `studio` | postgres, api | Database name. |
| `SETTINGS_SECRET` | `change-me` | api | Base64-encoded 32-byte key for AES-256-GCM encryption of the provider API key. Generate with `openssl rand -base64 32`. |
| `WEB_PORT` | `8080` | compose, web | Host port for the UI. |
| `HYPERFRAMES_GPU` | `0` | api | Set to `1` to pass `--gpu` to the HyperFrames render. |
| `TTS_ENGINE` | `qwen` | voice | `qwen` uses Qwen3-TTS zero-shot; `gpt` uses the GPT-SoVITS training path and requires the `gpt` profile. |
| `COMFY_URL` | `http://host.docker.internal:8188` | api | ComfyUI endpoint for generated collage images. |

`compose.yml` forwards `HYPERFRAMES_GPU` (default `0`) and `TTS_ENGINE` (default `qwen`) from
`studio/.env` into the service environments. `COMFY_URL` is still set directly in the `api`
service.

The GPT-SoVITS fallback is optional: set `TTS_ENGINE=gpt` in `studio/.env` and start with
`docker compose --profile gpt up -d`. The `gpt-sovits` and `trainer` services are behind the
`gpt` profile, so only then is the ~10 GB CUDA image pulled and started.

## Architecture

```text
Browser on the LAN
   |  HTTP :8080
   v
web (Caddy) -- /api --> api (Fastify, :3101)
                          |-- postgres:16                 internal; host 127.0.0.1:55432
                          |-- voice :8000
                          |     |-- qwen-tts :9881        GPU, default
                          |     `-- gpt-sovits :9880      optional, profile gpt
                          |         trainer :8001          optional, profile gpt
                          |-- ComfyUI host.docker.internal:8188   optional
                          `-- HyperFrames + ffmpeg        inside the API image
```

Only `web` is reachable from the LAN. Caddy serves the built React app and proxies `/api` to
Fastify. The voice service runs on CPU for extraction and transcription and calls the GPU
containers for synthesis. The API stages a self-contained HyperFrames project, renders it with
the headless Chrome baked into the API image, then uses ffmpeg to mix audio and finalize the
MP4.

## Security model

- **Local LAN only, no authentication.** Every visitor who can reach the port has the same
  access. Do not expose the app to the public internet, port-forward it, or run it on an
  untrusted network without putting it behind your own access control.
- **Provider keys are encrypted at rest** with AES-256-GCM using `SETTINGS_SECRET`, and are
  only returned to the browser masked (`••••1234`).
- **Provider connection tests are scoped.** The test sends the key only to the configured base
  URL and no longer echoes the upstream response body. Custom base URLs are intended for local
  or self-hosted providers; run the app only on a trusted LAN.
- **Only the web port listens on the LAN.** Postgres is published only to
  `127.0.0.1:55432` for local debugging; the API, voice and GPU services have no host ports.
- Caddy sets a strict content security policy, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY` and a restrictive permissions policy.
- Media files are stored unencrypted under `studio/media`; the encryption applies to the
  provider key, not to your footage.

## Local development

Run Postgres and the voice stack with compose, then run the API and UI from source.

```bash
cd studio
docker compose up -d postgres voice
```

```bash
cd studio/server
npm install
# studio/server/.env (loaded automatically) or the shell:
# DATABASE_URL=postgres://studio:<password>@127.0.0.1:55432/studio
# SETTINGS_SECRET=<base64 32-byte key>
npm run dev          # API on http://127.0.0.1:3101
```

```bash
cd studio/web
npm install
npm run dev          # UI on http://127.0.0.1:5173
```

Vite proxies `/api` to `http://127.0.0.1:8080`. Either run the compose `web` container at that
port, or change the proxy target in `studio/web/vite.config.ts` to `http://127.0.0.1:3101`.
Both packages have `npm run typecheck`.

## Troubleshooting

- **Media permission errors (`EACCES`).** The API image runs as uid/gid 1000 and deliberately
  does not chown the bind mount. Make `studio/media` writable by that id:
  `sudo chown -R 1000:1000 studio/media` (setup.sh does this).
- **GPU runtime errors.** Compose requires the NVIDIA container runtime. Install the driver
  and `nvidia-container-toolkit`, then verify with
  `docker run --rm --gpus all nvidia/cuda:12.4.0-base-ubuntu22.04 nvidia-smi`. Without a GPU,
  bring up only `postgres api web`.
- **ComfyUI is absent.** Image beats are downgraded to typography; the fill still completes.
  ComfyUI running without the expected models behaves the same way.
- **The first pull is large.** Qwen3-TTS weights download on first voice use, while the
  GPT-SoVITS CUDA image (~10 GB) is only pulled with the `gpt` profile.
- **HyperFrames cannot find a browser.** No host browser is used: headless Chrome is downloaded
  into the API image at build time with `npx hyperframes browser ensure`. Rebuild `api` if it
  is missing. Fonts and GSAP are copied into the image as well.
- **The voice service restarted mid-job.** Jobs that were running are marked failed on restart.
  Generate the take again.
- **"Generation in progress".** Run `/cancel` before starting another generation.
- **Port 8080 is taken.** Set `WEB_PORT` in `studio/.env`.
- **GPT-SoVITS is slow to start.** This applies only when using the `gpt` profile. Its health
  check allows a 180-second start period. Watch `docker compose ps` and
  `docker compose logs gpt-sovits`.

## Limitations

- Single user. No accounts, authentication, roles, TLS or collaboration.
- One approved voice. The app has no voice switcher and does not create a second voice while
  one is approved.
- Voiceover is English-only in this build. Supported script tags are `[pause]`,
  `[pause:1.2s]`, `[slow]` and `[fast]`; emotion tags are removed.
- Voice synthesis needs the GPU services. CPU-only setups can run the UI, editor and export
  renderer.
- Visual editing is intentionally basic: one visual lane, move/trim/split/delete, four preset
  transitions, no keyframes or colour tools.
- Generated collage images need ComfyUI. Without it, image beats degrade to typography and
  fills are limited to library b-roll and text.
- No cloud sync, mobile app or remote rendering.

## License

[MIT](LICENSE)
