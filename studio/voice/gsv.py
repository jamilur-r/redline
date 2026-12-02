import os
import pathlib
import re
import subprocess

import httpx
import numpy as np
import soundfile as sf

GSV_URL = os.environ.get("GSV_URL", "http://gpt-sovits:9880").rstrip("/")
SAMPLE_LINES = [
    "Here's the thing, the voice should slow down at the right moment, hold for a beat, and then pick up again without losing the energy, because the listener needs a second to follow the idea before the next point lands.",
    "Do you hear the difference in the middle? The pauses, the lift at the end, and the way the sentence lands should all feel natural, even when the words get complicated and the thought runs a little longer than expected.",
    "Every take should keep the same tone, the same warmth, and the same rhythm, even when the script moves quickly from one idea to the next, and the voice has to carry the listener through the whole paragraph without dropping a word.",
    "Numbers, names, and brand words still need to land cleanly, without swallowing the ending or rushing through the important part, because the details are exactly what people remember after the video is over.",
    "Let's keep this one calm and warm, like the opening of a good video, and give the listener a moment to follow the thought before we move on to the next scene and the next idea.",
    "One more line, with a little more energy, a clear beginning, a steady middle, and a finish that does not fade out, so we can hear how the voice handles a longer stretch without losing the thread.",
]


def synthesize(
    text: str,
    ref_audio: str,
    prompt_text: str,
    prompt_lang: str = "en",
    seed: int = 1234,
    temperature: float = 1.0,
    top_k: int = 15,
    top_p: float = 1.0,
) -> bytes:
    payload = {
        "text": text,
        "text_lang": "en",
        "ref_audio_path": ref_audio,
        "prompt_text": prompt_text,
        "prompt_lang": prompt_lang,
        "text_split_method": "cut0",
        "batch_size": 1,
        "media_type": "wav",
        "streaming_mode": False,
        "speed_factor": 1.05,
        "seed": seed,
        "parallel_infer": True,
        "repetition_penalty": 1.35,
        "temperature": temperature,
        "top_k": top_k,
        "top_p": top_p,
    }
    with httpx.Client(timeout=180) as client:
        response = client.post(f"{GSV_URL}/tts", json=payload)
        response.raise_for_status()
        return response.content


def dereverb(path: pathlib.Path) -> None:
    import numpy as np
    import scipy.signal
    import soundfile as sf
    from scipy.signal import windows

    for window_name in ("blackman", "hann", "hamming"):
        if not hasattr(scipy.signal, window_name):
            setattr(scipy.signal, window_name, getattr(windows, window_name))
    for alias, builtin in (("int", int), ("float", float), ("bool", bool), ("complex", complex)):
        if not hasattr(np, alias):
            setattr(np, alias, builtin)

    from nara_wpe.utils import istft, stft
    from nara_wpe.wpe import wpe

    data, rate = sf.read(str(path), dtype="float32", always_2d=False)
    if data.ndim > 1:
        data = data.mean(axis=1)
    spectrum = stft(data, size=512, shift=128)
    cleaned = wpe(spectrum, taps=10, delay=3, iterations=3)
    output = istft(cleaned, size=512, shift=128)
    sf.write(str(path), np.asarray(output, dtype="float32"), rate)


def polish(path: pathlib.Path) -> None:
    tmp = path.with_name(path.stem + ".polished.wav")
    subprocess.run([
        "ffmpeg", "-y", "-nostdin", "-i", str(path),
        "-af",
        "adeclick=t=5,deesser=i=0.35:m=0.5:f=0.5,highshelf=f=6500:g=-1.5,"
        "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05,"
        "areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse",
        "-ac", "1", "-ar", "32000", "-c:a", "pcm_s16le", str(tmp),
    ], check=True, capture_output=True)
    tmp.replace(path)


def soften(part: pathlib.Path) -> None:
    tmp = part.with_name(part.stem + ".soft.wav")
    subprocess.run([
        "ffmpeg", "-y", "-nostdin", "-i", str(part),
        "-af", "afade=t=in:st=0:d=0.008,areverse,afade=t=in:st=0:d=0.015,areverse",
        "-c:a", "pcm_s16le", str(tmp),
    ], check=True, capture_output=True)
    tmp.replace(part)


TARGET_RMS_DB = -20.0
SPEECH_FLOOR_DB = -45.0
MAX_GAIN_DB = 12.0
CROSSFADE_SECONDS = 0.02
EDGE_FADE_OUT_SECONDS = 0.04
EDGE_FADE_IN_SECONDS = 0.012


def _speech_rms_db(samples: np.ndarray, rate: int) -> float | None:
    frame = max(1, int(0.02 * rate))
    count = len(samples) // frame
    if count == 0:
        return None
    frames = samples[: count * frame].reshape(count, frame)
    levels = np.sqrt((frames ** 2).mean(axis=1))
    voiced = levels[levels > 10 ** (SPEECH_FLOOR_DB / 20)]
    if len(voiced) < 3:
        return None
    return float(20 * np.log10(np.sqrt((voiced ** 2).mean()) + 1e-12))


def _edge_fade(samples: np.ndarray, rate: int, direction: str) -> np.ndarray:
    # Fade from the last (or first) sample that is actually audible, not from
    # the end of the buffer: the model can stop mid-waveform, leaving a step
    # of tens of dB at the part edge that a fade over the sub-floor tail alone
    # would never touch.
    floor = 10 ** (SPEECH_FLOOR_DB / 20)
    audible = np.flatnonzero(np.abs(samples) > floor)
    if not len(audible):
        return samples
    faded = samples.copy()
    if direction == "in":
        start = int(audible[0])
        count = min(len(faded) - start, int(EDGE_FADE_IN_SECONDS * rate))
        if count > 0:
            curve = 0.5 - 0.5 * np.cos(np.linspace(0.0, np.pi, count, dtype=np.float32))
            faded[start:start + count] *= curve
        faded[:start] = 0.0
    else:
        end = int(audible[-1]) + 1
        count = min(end, int(EDGE_FADE_OUT_SECONDS * rate))
        if count > 0:
            curve = 0.5 + 0.5 * np.cos(np.linspace(0.0, np.pi, count, dtype=np.float32))
            faded[end - count:end] *= curve
        faded[end:] = 0.0
    return faded


def concat_parts(
    parts: list[pathlib.Path],
    out: pathlib.Path,
    gaps: list[float] | None = None,
) -> None:
    if not parts:
        raise ValueError("No audio parts to join")
    if gaps is None:
        gaps = [0.25] * (len(parts) - 1)

    rate = None
    arrays: list[np.ndarray] = []
    for part in parts:
        data, part_rate = sf.read(str(part), dtype="float32", always_2d=False)
        if data.ndim > 1:
            data = data.mean(axis=1)
        if rate is None:
            rate = int(part_rate)
        elif int(part_rate) != rate:
            raise ValueError("Audio parts have different sample rates")
        level = _speech_rms_db(data, rate)
        if level is not None:
            gain = 10 ** ((TARGET_RMS_DB - level) / 20)
            gain = float(np.clip(gain, 10 ** (-MAX_GAIN_DB / 20), 10 ** (MAX_GAIN_DB / 20)))
            data = (data * gain).astype(np.float32)
        arrays.append(data)

    result = _edge_fade(arrays[0], rate, "in")
    for index in range(1, len(arrays)):
        gap = float(gaps[index - 1]) if index - 1 < len(gaps) else 0.25
        following = arrays[index]
        if gap > 0:
            result = np.concatenate([
                _edge_fade(result, rate, "out"),
                np.zeros(int(round(gap * rate)), dtype=np.float32),
                _edge_fade(following, rate, "in"),
            ])
        else:
            overlap = min(int(CROSSFADE_SECONDS * rate), len(result), len(following))
            if overlap <= 0:
                result = np.concatenate([result, following])
            else:
                curve = np.linspace(0.0, np.pi / 2, overlap, dtype=np.float32)
                result = np.concatenate([
                    result[:-overlap],
                    result[-overlap:] * np.cos(curve) + following[:overlap] * np.sin(curve),
                    following[overlap:],
                ])

    result = _edge_fade(result, rate, "out")
    if len(result):
        result = np.clip(result, -0.999, 0.999)
    sf.write(str(out), result, rate, subtype="PCM_16")


def generate_samples(profile_dir: pathlib.Path, prompt_text: str) -> list[str]:
    samples_dir = profile_dir / "samples"
    samples_dir.mkdir(parents=True, exist_ok=True)
    ref_audio = f"/data/voices/{profile_dir.name}/ref.wav"
    written: list[str] = []

    for index, line in enumerate(SAMPLE_LINES):
        seed = 4567 if index == 2 else 6789 if index == 3 else 1234
        audio = synthesize(line, ref_audio, prompt_text, seed=seed)
        name = f"sample-{index + 1}.wav"
        path = samples_dir / name
        path.write_bytes(audio)
        polish(path)
        written.append(name)

    return written
