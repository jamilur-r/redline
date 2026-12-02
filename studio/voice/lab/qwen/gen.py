import os
import pathlib
import time

import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

from lines import LINES

DATA = pathlib.Path("/data")
OUT = DATA / "_lab" / "qwen"
REF = DATA / "_lab" / "ref" / "ref-20s.wav"
MODEL_ID = os.environ.get("QWEN_MODEL", "Qwen/Qwen3-TTS-12Hz-1.7B-Base")

model = Qwen3TTSModel.from_pretrained(
    MODEL_ID,
    device_map="cuda:0",
    dtype=torch.bfloat16,
)
OUT.mkdir(parents=True, exist_ok=True)
ref_text = (DATA / "_lab" / "ref" / "ref-20s.txt").read_text().strip()

prompt = model.create_voice_clone_prompt(
    ref_audio=str(REF),
    ref_text=ref_text,
    x_vector_only_mode=False,
)
print(f"qwen {MODEL_ID} | cuda {torch.cuda.get_device_name(0)}")

for index, line in enumerate(LINES, 1):
    started = time.time()
    wavs, sr = model.generate_voice_clone(
        text=line,
        language="English",
        voice_clone_prompt=prompt,
    )
    sf.write(str(OUT / f"sample-{index}.wav"), wavs[0], sr)
    elapsed = time.time() - started
    print(f"sample-{index}: {len(wavs[0]) / sr:.2f}s audio in {elapsed:.2f}s", flush=True)

print("vram peak", round(torch.cuda.max_memory_allocated() / 1e9, 2), "GB")
