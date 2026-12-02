import json
import os
import pathlib
import re
import subprocess
import threading

import numpy as np
import soundfile as sf

import gsv
import qwen
from ingest import apply_weights

DATA = pathlib.Path("/data")
ENGINE = os.environ.get("TTS_ENGINE", "qwen").lower()

SEEDS = (1234, 4567, 6789, 2468, 1357, 9870)
QWEN_ATTEMPTS = ((1234, 0.8), (4567, 0.9), (6789, 1.0))
MAX_CHUNK_WORDS = 24
TARGET_RATE = 0.36
RATE_WINDOW = (0.26, 0.50)
MAX_WER = 0.20
MAX_FAIL_WER = 0.35
DEFAULT_SENTENCE_GAP = 0.35


def write_status(project_dir: pathlib.Path, **fields) -> None:
    path = project_dir / "narrate-status.json"
    current = {}
    if path.exists():
        try:
            current = json.loads(path.read_text())
        except json.JSONDecodeError:
            current = {}
    current.update(fields)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(current, indent=2))
    tmp.replace(path)


def probe_duration(path: pathlib.Path) -> float:
    proc = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True,
    )
    try:
        return round(float(proc.stdout.strip()), 3)
    except ValueError:
        return 0.0


DOT_MASK = "\x00"


def mask_abbreviations(text: str) -> str:
    masked = re.sub(r"(?<=\d)\.(?=\d)", DOT_MASK, text)
    masked = re.sub(r"\.{2,}", lambda match: DOT_MASK * len(match.group(0)), masked)
    masked = re.sub(
        r"\b(?:[A-Za-z]\.){2,}",
        lambda match: match.group(0).replace(".", DOT_MASK),
        masked,
    )
    masked = re.sub(
        r"\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Mt|vs|etc|Inc|Ltd|Co|No)\.(?!\w)",
        lambda match: match.group(0)[:-1] + DOT_MASK,
        masked,
        flags=re.IGNORECASE,
    )
    masked = re.sub(
        r"\b([A-Z])\.(?=\s+[A-Z])",
        lambda match: match.group(1) + DOT_MASK,
        masked,
    )
    return masked


def split_sentences(text: str) -> list[str]:
    protected = mask_abbreviations(text)
    pieces = [piece.strip() for piece in re.split(r"(?<=[.!?])\s+", protected) if piece.strip()]
    sentences: list[str] = []
    for piece in pieces:
        if sentences and re.match(r"^[\"'(\[]?[a-z0-9]", piece):
            sentences[-1] = f"{sentences[-1]} {piece}"
        else:
            sentences.append(piece)
    return [sentence.replace(DOT_MASK, ".") for sentence in sentences]


def chunk_text(text: str) -> list[tuple[str, bool]]:
    units: list[tuple[str, bool]] = []
    for sentence in split_sentences(text):
        if len(sentence.split()) <= MAX_CHUNK_WORDS:
            units.append((sentence, True))
            continue
        pieces: list[str] = []
        current: list[str] = []
        count = 0
        for part in re.split(r"(?<=[,;:])\s+", sentence):
            words = len(part.split())
            if current and count + words > MAX_CHUNK_WORDS:
                pieces.append(" ".join(current))
                current, count = [], 0
            current.append(part)
            count += words
        if current:
            pieces.append(" ".join(current))
        for index, piece in enumerate(pieces):
            units.append((piece, index == len(pieces) - 1))
    return units


TAG_RE = re.compile(r"\[([^\[\]]+)\]")
PACE_MULTIPLIERS = {"slow": 0.85, "fast": 1.15}
DEFAULT_PAUSE = 0.5
MIN_PAUSE = 0.1
MAX_PAUSE = 10.0


class CancelledError(RuntimeError):
    pass


def parse_pause_seconds(value: str) -> float | None:
    value = value.strip().lower()
    if not value:
        return DEFAULT_PAUSE
    match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(ms|s)?", value)
    if not match:
        return None
    seconds = float(match.group(1))
    if (match.group(2) or "s") == "ms":
        seconds /= 1000
    if not MIN_PAUSE <= seconds <= MAX_PAUSE:
        return None
    return round(seconds, 3)


def parse_script(text: str) -> tuple[list[dict], float, list[str]]:
    chunks: list[dict] = []
    removed: list[str] = []
    pending_pace = 1.0
    leading_pause = 0.0

    def add_text(segment: str) -> None:
        nonlocal pending_pace
        for unit, sentence_end in chunk_text(segment):
            chunks.append({
                "text": unit,
                "pace": pending_pace,
                "pause": None,
                "hard": sentence_end,
            })
            if sentence_end:
                pending_pace = 1.0

    position = 0
    for match in TAG_RE.finditer(text):
        if match.start() > position:
            add_text(text[position:match.start()])
        raw = match.group(1).strip().lower()
        name, separator, argument = raw.partition(":")
        if name == "pause":
            seconds = parse_pause_seconds(argument if separator else "")
            if seconds is None:
                removed.append(raw)
            elif chunks:
                chunks[-1]["pause"] = round((chunks[-1]["pause"] or 0.0) + seconds, 3)
                chunks[-1]["hard"] = True
            else:
                leading_pause = round(leading_pause + seconds, 3)
        elif not separator and raw in PACE_MULTIPLIERS:
            pending_pace = PACE_MULTIPLIERS[raw]
        else:
            removed.append(raw)
        position = match.end()
    if position < len(text):
        add_text(text[position:])

    seen: set[str] = set()
    unique_removed: list[str] = []
    for tag in removed:
        if tag not in seen:
            seen.add(tag)
            unique_removed.append(tag)
    return chunks, leading_pause, unique_removed


def apply_pace(path: pathlib.Path, pace: float) -> None:
    if abs(pace - 1.0) < 1e-3:
        return
    tmp = path.with_name(path.stem + ".pace.wav")
    subprocess.run([
        "ffmpeg", "-y", "-nostdin", "-i", str(path),
        "-filter:a", f"atempo={pace:.3f}", "-c:a", "pcm_s16le", str(tmp),
    ], check=True, capture_output=True)
    tmp.replace(path)


def make_silence(path: pathlib.Path, seconds: float) -> None:
    subprocess.run([
        "ffmpeg", "-y", "-nostdin", "-f", "lavfi", "-i", "anullsrc=r=32000:cl=mono",
        "-t", f"{seconds:.3f}", "-c:a", "pcm_s16le", str(path),
    ], check=True, capture_output=True)


NUMBER_UNITS = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
    "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12,
    "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
    "seventeen": 17, "eighteen": 18, "nineteen": 19,
}
NUMBER_TENS = {
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
}
NUMBER_SCALES = {"hundred": 100, "thousand": 1000, "million": 1_000_000, "billion": 1_000_000_000}


def number_run_value(words: list[str]) -> int | None:
    total = 0
    current = 0
    for word in words:
        if word in NUMBER_UNITS:
            current += NUMBER_UNITS[word]
        elif word in NUMBER_TENS:
            current += NUMBER_TENS[word]
        elif word in NUMBER_SCALES:
            scale = NUMBER_SCALES[word]
            if scale == 100:
                current = (current or 1) * scale
            else:
                total += (current or 1) * scale
                current = 0
        else:
            return None
    return total + current


def words_of(text: str) -> list[str]:
    text = text.lower()
    text = re.sub(
        r"[$£€]?\d[\d,]*(?:\.\d+)?",
        lambda match: " " + str(int(float(re.sub(r"[,$£€]", "", match.group(0))))) + " ",
        text,
    )
    tokens = re.findall(r"[a-z0-9']+", text)
    result: list[str] = []
    run: list[str] = []
    for token in tokens:
        if token in NUMBER_UNITS or token in NUMBER_TENS or token in NUMBER_SCALES:
            run.append(token)
            continue
        if run:
            value = number_run_value(run)
            result.append(str(value) if value is not None else " ".join(run))
            run = []
        result.append(token)
    if run:
        value = number_run_value(run)
        result.append(str(value) if value is not None else " ".join(run))
    return result


def word_error_rate(expected: str, heard: str) -> float:
    a, b = words_of(expected), words_of(heard)
    inf = float("inf")
    dp = [[inf] * (len(b) + 1) for _ in range(len(a) + 1)]
    dp[0][0] = 0
    for i in range(len(a) + 1):
        for j in range(len(b) + 1):
            cost = dp[i][j]
            if cost == inf:
                continue
            if i < len(a) and j < len(b):
                dp[i + 1][j + 1] = min(dp[i + 1][j + 1], cost + (a[i] != b[j]))
            if i < len(a):
                dp[i + 1][j] = min(dp[i + 1][j], cost + 1)
            if j < len(b):
                dp[i][j + 1] = min(dp[i][j + 1], cost + 1)
            # "voiceover" heard as "voice over" (or written as one word) is not an error
            if i < len(a) and j + 1 < len(b) and a[i] == b[j] + b[j + 1]:
                dp[i + 1][j + 2] = min(dp[i + 1][j + 2], cost)
            if i + 1 < len(a) and j < len(b) and a[i] + a[i + 1] == b[j]:
                dp[i + 2][j + 1] = min(dp[i + 2][j + 1], cost)
    return dp[len(a)][len(b)] / max(1, len(a))


BANDS = (
    (120, 250), (250, 500), (500, 1000), (1000, 2000), (2000, 3000),
    (3000, 4000), (4000, 6000), (6000, 8000), (8000, 11000),
)


def long_term_spectrum(path: pathlib.Path) -> np.ndarray | None:
    try:
        data, rate = sf.read(str(path), dtype="float32")
    except Exception:
        return None
    if data.ndim > 1:
        data = data.mean(axis=1)
    win, hop = int(0.04 * rate), int(0.02 * rate)
    freqs = np.fft.rfftfreq(win, 1 / rate)
    acc = np.zeros(len(freqs))
    frames = 0
    for start in range(0, len(data) - win, hop):
        segment = data[start:start + win]
        if float(np.sqrt((segment ** 2).mean())) < 0.02:
            continue
        acc += np.abs(np.fft.rfft(segment * np.hanning(win))) ** 2
        frames += 1
    if not frames:
        return None
    db = 10 * np.log10(acc / frames + 1e-12)
    return np.array([db[(freqs >= lo) & (freqs < hi)].mean() for lo, hi in BANDS])


def click_ratio(path: pathlib.Path) -> float:
    try:
        data, _ = sf.read(str(path), dtype="float32")
    except Exception:
        return 0.0
    if data.ndim > 1:
        data = data.mean(axis=1)
    if len(data) < 3:
        return 0.0
    second = np.abs(np.diff(data, n=2))
    base = float(np.percentile(second, 99.0)) + 1e-9
    return float(min(np.max(second) / base, 100.0))


def profile_spectrum(profile_dir: pathlib.Path) -> np.ndarray | None:
    spectra = [
        spectrum
        for path in sorted((profile_dir / "samples").glob("*.wav"))
        if (spectrum := long_term_spectrum(path)) is not None
    ]
    return np.mean(spectra, axis=0) if spectra else None


def load_model():
    from faster_whisper import WhisperModel

    return WhisperModel("large-v3-turbo", device="cpu", compute_type="int8", cpu_threads=8)


def transcribe(model, path: pathlib.Path) -> list[dict]:
    segments, _ = model.transcribe(
        str(path), language="en", vad_filter=True, beam_size=5, word_timestamps=True,
    )
    rows = []
    for segment in segments:
        text = segment.text.strip()
        if not text:
            continue
        words = [
            {
                "word": word.word.strip(),
                "start": round(word.start, 3),
                "end": round(word.end, 3),
            }
            for word in segment.words or []
            if word.word.strip()
        ]
        rows.append({
            "start": round(segment.start, 3),
            "end": round(segment.end, 3),
            "text": text,
            "words": words,
        })
    return rows


def heard_text(model, path: pathlib.Path) -> str:
    segments, _ = model.transcribe(str(path), language="en", vad_filter=True, beam_size=5)
    return " ".join(segment.text.strip() for segment in segments)


def record_chunk(
    chunk: str,
    ref_audio: str,
    prompt_text: str,
    model,
    parts_dir: pathlib.Path,
    index: int,
    target_spectrum: np.ndarray | None,
    pace: float = 1.0,
    cancel_event: threading.Event | None = None,
) -> tuple[pathlib.Path, bool]:
    expected_words = max(1, len(chunk.split()))
    # short chunks get exactly one allowance, long chunks hold the 20% floor
    wer_limit = max(MAX_WER, min(0.5, 1.0 / expected_words))
    if ENGINE == "qwen":
        timbre_limit, rate_window, target_rate = 9.0, (0.15, 0.55), 0.26
    else:
        timbre_limit, rate_window, target_rate = 2.0, RATE_WINDOW, TARGET_RATE
    best: tuple[tuple[float, float], pathlib.Path] | None = None
    attempts = QWEN_ATTEMPTS if ENGINE == "qwen" else [(seed, None) for seed in SEEDS]
    for seed, temperature in attempts:
        if cancel_event is not None and cancel_event.is_set():
            raise CancelledError("Generation cancelled")
        take = parts_dir / f"take-{index:04d}-{seed}.wav"
        if ENGINE == "qwen":
            audio = qwen.synthesize(
                chunk, ref_audio, prompt_text, seed=seed, temperature=temperature,
            )
        else:
            audio = gsv.synthesize(chunk, ref_audio, prompt_text, seed=seed)
        take.write_bytes(audio)
        gsv.polish(take)
        error = word_error_rate(chunk, heard_text(model, take))
        rate = probe_duration(take) / expected_words
        timbre = 0.0
        if target_spectrum is not None:
            spectrum = long_term_spectrum(take)
            if spectrum is not None:
                timbre = float(np.sqrt(np.mean((spectrum - target_spectrum) ** 2)))
        score = (error, timbre + 0.3 * abs(rate - target_rate) + 0.005 * click_ratio(take))
        if best is None or score < best[0]:
            if best is not None:
                best[1].unlink(missing_ok=True)
            best = (score, take)
        else:
            take.unlink(missing_ok=True)
        if error <= 0.05 and timbre <= timbre_limit and rate_window[0] <= rate <= rate_window[1]:
            break

    assert best is not None
    if best[0][0] > MAX_FAIL_WER:
        raise RuntimeError(
            f'The voice came out garbled on one line: "{chunk[:70]}"'
        )
    apply_pace(best[1], pace)
    return best[1], best[0][0] > wer_limit


def narrate(
    profile_dir: pathlib.Path,
    project_dir: pathlib.Path,
    text: str,
    cancel_event: threading.Event | None = None,
) -> None:
    project_dir.mkdir(parents=True, exist_ok=True)
    parts_dir = project_dir / "parts"
    parts_dir.mkdir(parents=True, exist_ok=True)

    try:
        write_status(project_dir, state="running", progress=2, message="Preparing the voice",
                     audio=None, duration=None, error=None)
        if ENGINE != "qwen":
            apply_weights(profile_dir)

        ref_path = profile_dir / "ref.wav"
        if ENGINE == "qwen" and (profile_dir / "ref-qwen.wav").exists():
            ref_path = profile_dir / "ref-qwen.wav"
        ref_audio = f"/data/voices/{profile_dir.name}/{ref_path.name}"
        ref_text_path = ref_path.with_suffix(".txt")
        prompt_text = ref_text_path.read_text().strip() if ref_text_path.exists() else ""

        chunks, leading_pause, removed = parse_script(text)
        if removed:
            write_status(
                project_dir,
                removedTags=removed,
                note="Removed unsupported tags: " + ", ".join(removed),
            )
        if not chunks:
            raise RuntimeError("The script has no sentences to record.")

        model = load_model()
        if ENGINE == "qwen":
            target_spectrum = long_term_spectrum(ref_path)
            if target_spectrum is None:
                target_spectrum = profile_spectrum(profile_dir)
        else:
            target_spectrum = profile_spectrum(profile_dir)
        parts: list[pathlib.Path] = []
        warnings: list[str] = []
        for index, chunk in enumerate(chunks):
            if cancel_event is not None and cancel_event.is_set():
                raise CancelledError("Generation cancelled")
            write_status(
                project_dir,
                progress=5 + int(80 * index / len(chunks)),
                message=f"Recording line {index + 1} of {len(chunks)}",
            )
            part, uncertain = record_chunk(
                chunk["text"], ref_audio, prompt_text, model, parts_dir, index,
                target_spectrum, pace=chunk["pace"], cancel_event=cancel_event,
            )
            parts.append(part)
            if uncertain:
                warnings.append(f"line {index + 1}: {chunk['text'][:60]}")

        if warnings:
            note = "Check these lines: " + "; ".join(f'"{warning}…"' for warning in warnings)
            if removed:
                note = "Removed unsupported tags: " + ", ".join(removed) + " · " + note
            write_status(project_dir, note=note)

        gaps = [
            chunk["pause"]
            if chunk["pause"] is not None
            else (DEFAULT_SENTENCE_GAP if chunk["hard"] else 0.0)
            for chunk in chunks[:-1]
        ]
        if leading_pause > 0:
            lead = parts_dir / "lead-silence.wav"
            make_silence(lead, leading_pause)
            parts = [lead] + parts
            gaps = [0.0] + gaps

        write_status(project_dir, progress=90, message="Assembling the voiceover")
        audio_path = project_dir / "audio.wav"
        gsv.concat_parts(parts, audio_path, gaps)

        write_status(project_dir, progress=96, message="Aligning words")
        rows = transcribe(model, audio_path)
        (project_dir / "transcript.json").write_text(json.dumps(rows, indent=2))

        duration = probe_duration(audio_path)
        write_status(project_dir, state="ready", progress=100, message="Voiceover ready",
                     audio="audio.wav", duration=duration, error=None)
    except CancelledError:
        write_status(project_dir, state="failed", message="Cancelled", progress=0,
                     error="Generation cancelled")
        raise
    except Exception as error:
        write_status(project_dir, state="failed", message="Voiceover failed", error=str(error))
        raise
    finally:
        for part in parts_dir.glob("*.wav"):
            part.unlink(missing_ok=True)


def start(
    profile_dir: pathlib.Path,
    project_dir: pathlib.Path,
    text: str,
    cancel_event: threading.Event | None = None,
) -> None:
    project_dir.mkdir(parents=True, exist_ok=True)
    write_status(project_dir, state="running", progress=2, message="Preparing the voice",
                 audio=None, duration=None, error=None)
    thread = threading.Thread(
        target=narrate,
        args=(profile_dir, project_dir, text, cancel_event),
        daemon=True,
    )
    thread.start()
