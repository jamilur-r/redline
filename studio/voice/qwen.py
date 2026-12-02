import os
import pathlib

import httpx

import gsv

QWEN_URL = os.environ.get("QWEN_URL", "http://qwen-tts:9881").rstrip("/")


def synthesize(
    text: str,
    ref_audio: str,
    prompt_text: str,
    seed: int = 1234,
    temperature: float | None = None,
    top_p: float | None = None,
    repetition_penalty: float | None = None,
) -> bytes:
    payload = {
        "text": text,
        "ref_audio_path": ref_audio,
        "ref_text": prompt_text,
        "seed": seed,
    }
    if temperature is not None:
        payload["temperature"] = temperature
    if top_p is not None:
        payload["top_p"] = top_p
    if repetition_penalty is not None:
        payload["repetition_penalty"] = repetition_penalty
    with httpx.Client(timeout=600) as client:
        response = client.post(f"{QWEN_URL}/tts", json=payload)
        response.raise_for_status()
        return response.content


def unload() -> None:
    try:
        with httpx.Client(timeout=10) as client:
            client.post(f"{QWEN_URL}/unload")
    except httpx.HTTPError:
        pass


def generate_samples(profile_dir: pathlib.Path, prompt_text: str) -> list[str]:
    samples_dir = profile_dir / "samples"
    samples_dir.mkdir(parents=True, exist_ok=True)
    ref_audio = f"/data/voices/{profile_dir.name}/ref-qwen.wav"
    written: list[str] = []

    for index, line in enumerate(gsv.SAMPLE_LINES):
        seed = 4567 if index == 2 else 6789 if index == 3 else 1234
        audio = synthesize(line, ref_audio, prompt_text, seed=seed)
        name = f"sample-{index + 1}.wav"
        path = samples_dir / name
        path.write_bytes(audio)
        gsv.polish(path)
        written.append(name)

    return written
