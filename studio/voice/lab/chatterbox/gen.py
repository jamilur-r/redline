import os
import pathlib
import time

import torch
import torchaudio as ta

from lines import LINES

DATA = pathlib.Path("/data")
OUT = DATA / "_lab" / "chatterbox"
REF = DATA / "_lab" / "ref" / "ref-20s.wav"

variant = os.environ.get("VARIANT", "turbo").lower()

if variant == "turbo":
    from chatterbox.tts_turbo import ChatterboxTurboTTS

    model = ChatterboxTurboTTS.from_pretrained(device="cuda")
    kwargs = {}
elif variant == "original":
    from chatterbox.tts import ChatterboxTTS

    model = ChatterboxTTS.from_pretrained(device="cuda")
    kwargs = {"exaggeration": 0.5, "cfg_weight": 0.5}
else:
    raise SystemExit(f"Unknown VARIANT {variant}")

OUT.mkdir(parents=True, exist_ok=True)
print(f"chatterbox {variant} | sample rate {model.sr} | cuda {torch.cuda.get_device_name(0)}")

for index, line in enumerate(LINES, 1):
    started = time.time()
    wav = model.generate(line, audio_prompt_path=str(REF), **kwargs)
    ta.save(str(OUT / f"sample-{index}.wav"), wav, model.sr)
    elapsed = time.time() - started
    seconds = wav.shape[-1] / model.sr
    print(f"sample-{index}: {seconds:.2f}s audio in {elapsed:.2f}s", flush=True)

print("vram peak", round(torch.cuda.max_memory_allocated() / 1e9, 2), "GB")
