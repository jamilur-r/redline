"""Speaker similarity against a held-out truth clip, using GPT-SoVITS' ERes2NetV2."""
import pathlib
import sys

import numpy as np
import torch
import torchaudio

sys.path.append("/workspace/GPT-SoVITS")
sys.path.append("/workspace/GPT-SoVITS/GPT_SoVITS/eres2net")
import kaldi as Kaldi
from ERes2NetV2 import ERes2NetV2

SV_PATH = "/workspace/models/pretrained_models/sv/pretrained_eres2netv2w24s4ep4.ckpt"
DEVICE = "cpu"
TRUTH = "/data/_lab/ref/truth-30s.wav"
DIRS = [
    "gpt-sovits",
    "gpt-sovits-9s",
    "chatterbox",
    "chatterbox-9s",
    "chatterbox-9s-cfg05",
    "chatterbox-9s-ex03",
    "qwen",
]

model = ERes2NetV2(baseWidth=24, scale=4, expansion=4)
model.load_state_dict(torch.load(SV_PATH, map_location="cpu"))
model.eval().to(DEVICE)
resample = torchaudio.transforms.Resample(32000, 16000).to(DEVICE)


def embed(path: pathlib.Path) -> torch.Tensor:
    wav, sr = torchaudio.load(str(path))
    if wav.shape[0] > 1:
        wav = wav.mean(0, keepdim=True)
    if sr != 32000:
        wav = torchaudio.functional.resample(wav, sr, 32000)
    with torch.no_grad():
        wav = resample(wav.to(DEVICE))
        feat = torch.stack([
            Kaldi.fbank(row.unsqueeze(0), num_mel_bins=80, sample_frequency=16000, dither=0)
            for row in wav
        ])
        out = model.forward3(feat)
    return torch.nn.functional.normalize(out, dim=-1)


truth = embed(pathlib.Path(TRUTH))
for name in DIRS:
    files = sorted((pathlib.Path("/data/_lab") / name).glob("sample-*.wav"))
    if not files:
        continue
    sims = [float((embed(path) * truth).sum()) for path in files]
    print(f"{name:22s} mean {np.mean(sims):.3f}  min {min(sims):.3f}  max {max(sims):.3f}")
