"""Build _lab/compare.html from generated samples.

Usage: python make_compare.py <lab_dir>
"""
import json
import pathlib
import sys

LAB = pathlib.Path(sys.argv[1]).resolve()
ENGINES = [
    ("qwen", "Qwen3-TTS 1.7B — 18s ref"),
    ("chatterbox-9s", "Chatterbox Turbo — 9.5s ref"),
    ("chatterbox-9s-cfg05", "Chatterbox — 9.5s, cfg 0.5"),
    ("chatterbox-9s-ex03", "Chatterbox — 9.5s, expr 0.3"),
    ("chatterbox", "Chatterbox Turbo — 18s ref"),
    ("gpt-sovits-9s", "GPT-SoVITS — 9.5s ref (its max)"),
    ("gpt-sovits", "GPT-SoVITS — your current 5s ref"),
]
REF = LAB / "ref" / "ref-20s.json"
ref = json.loads(REF.read_text()) if REF.exists() else {}

rows = []
for index in range(1, 7):
    cells = []
    for folder, label in ENGINES:
        audio = LAB / folder / f"sample-{index}.wav"
        if audio.exists():
            cells.append(
                f'<div class="cell"><span class="engine">{label}</span>'
                f'<audio controls preload="none" src="{folder}/sample-{index}.wav"></audio></div>'
            )
        else:
            cells.append(
                f'<div class="cell"><span class="engine">{label}</span>'
                f'<span class="missing">not generated</span></div>'
            )
    rows.append(f'<section><h2>Line {index}</h2><div class="grid">{"".join(cells)}</div></section>')

html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Voice clone A/B</title>
<style>
  :root {{ color-scheme: dark; }}
  body {{ margin: 0; padding: 32px 20px 64px; background: #101010; color: #f2ede8;
         font: 15px/1.5 ui-sans-serif, system-ui, sans-serif; }}
  h1 {{ font-size: 22px; margin: 0 0 4px; }}
  p.sub {{ margin: 0 0 28px; color: #a9a29a; max-width: 760px; }}
  section {{ border-top: 1px solid #2a2724; padding: 20px 0; }}
  h2 {{ font-size: 13px; letter-spacing: .08em; text-transform: uppercase; color: #a9a29a;
        margin: 0 0 12px; }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; }}
  .cell {{ background: #191715; border: 1px solid #2a2724; border-radius: 10px; padding: 12px; }}
  .engine {{ display: block; font-size: 12px; color: #d8d1c8; margin-bottom: 8px; }}
  audio {{ width: 100%; }}
  .missing {{ color: #6b655f; font-size: 12px; }}
  .ref {{ background: #191715; border: 1px solid #2a2724; border-radius: 10px;
          padding: 14px 16px; margin-bottom: 24px; }}
  .ref audio {{ width: 100%; margin-top: 8px; }}
  .ref p {{ margin: 0; color: #cfc7bd; font-size: 13px; }}
</style>
</head>
<body>
  <h1>Voice clone A/B</h1>
  <p class="sub">Same 18s reference for every engine, same six lines. Listen for timbre,
     rhythm and whether it sounds like the original narrator rather than a TTS.</p>
  {f'<div class="ref"><p><strong>Full pipeline output (Qwen3-TTS, 5 lines, 69s total):</strong></p><audio controls preload="none" src="qwen/final-test.wav"></audio></div>' if (LAB / "qwen" / "final-test.wav").exists() else ""}
  <div class="ref">
    <p><strong>Reference used by the models:</strong> {ref.get('seconds', '?')}s &mdash; {ref.get('text', '')}</p>
    <audio controls preload="none" src="ref/ref-20s.wav"></audio>
    <p style="margin-top:14px"><strong>Held-out source (30s, never shown to any model):</strong></p>
    <audio controls preload="none" src="ref/truth-30s.wav"></audio>
  </div>
  {''.join(rows)}
</body>
</html>
"""
(LAB / "compare.html").write_text(html)
print(LAB / "compare.html")
