# 03 — Reverse-engineering a style

Turning "I want it to feel like these videos" into numbers the pipeline can reproduce.

## Method: three reference videos

Pick exactly three that share the look you want. More dilutes the signal; fewer under-samples.

For each, measure — don't eyeball:

| Dimension | How to measure |
|---|---|
| Cut rate | count cuts / duration → average seconds per shot |
| On-camera ratio | seconds with a face on screen / total |
| Shot types | % talking head, % b-roll, % screen capture, % text card, % reaction GIF |
| Text | size (px of frame height), position, colour, casing, font family class |
| Colour | dominant ground + accent, sampled from frames |
| Motion | zoom amount (scale start→end), easing feel, transition type |
| Sound | music bed present?, SFX density per minute, ducking under voice |
| Captions | style, words per group, position, emphasis treatment |

### Commands

```bash
# scene-change timestamps (cut rate)
ffmpeg -i ref.mp4 -vf "select='gt(scene,0.4)',showinfo" -f null - 2>&1 | grep showinfo

# contact sheet, 1 frame per second, to read pacing and layout
ffmpeg -i ref.mp4 -vf "fps=1,scale=480:-1,tile=6x5" -frames:v 1 sheet.png

# dominant colours from a few frames
ffmpeg -i ref.mp4 -vf "fps=1/5,scale=1:1" -f rawvideo -pix_fmt rgb24 - | xxd | head
```

Then write the numbers into `brand/brand.json` so the edit reproduces them rather than
imitating them by feel.

## HyperFrames has this built in (Pro)

- `reverse-any-video` — rebuild any video file as an editable HyperFrames project and check
  it frame by frame against the original.
- `style-sampling` — make a new episode in one of five proven styles.

These are HyperFrames Pro features. Without them, the ffmpeg method above plus frame
sampling gets most of the way.

## Turning a style into brand rules

Example of the translation:

```
measured: cuts every ~7s, on camera 4s of every 10s, gold captions
→ brand.json:
   motion.cut_interval_s = [6, 8]
   motion.on_camera_ratio = 0.4
   color.accent = "#e8b04b"
   captions.style = "solid accent, no outline"
```

The agent then composes against these constants instead of improvising.

## What cannot be copied

Pacing and cut rhythm transfer. Personality, voice and taste do not — that is what the
brand interview and the feedback loop are for. Copy the *grammar*, not the *jokes*.
