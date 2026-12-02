import pathlib

import torch
import torchaudio as ta

from lines import LINES

DATA = pathlib.Path("/data")
REF = DATA / "_lab" / "ref" / "ref-9s.wav"

from chatterbox.tts_turbo import ChatterboxTurboTTS

model = ChatterboxTurboTTS.from_pretrained(device="cuda")
print(f"cuda {torch.cuda.get_device_name(0)} sr {model.sr}")

VARIANTS = [
    ("chatterbox-9s", {}),
    ("chatterbox-9s-cfg05", {"cfg_weight": 0.5}),
    ("chatterbox-9s-ex03", {"exaggeration": 0.3}),
]
for name, kwargs in VARIANTS:
    out = DATA / "_lab" / name
    out.mkdir(parents=True, exist_ok=True)
    for index, line in enumerate(LINES, 1):
        wav = model.generate(line, audio_prompt_path=str(REF), **kwargs)
        ta.save(str(out / f"sample-{index}.wav"), wav, model.sr)
    print(name, "done", flush=True)

print("vram peak", round(torch.cuda.max_memory_allocated() / 1e9, 2), "GB")
