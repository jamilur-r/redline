import json
import os
import pathlib
import re
import subprocess
import threading
import time

import httpx

import gsv
import prepare_training
import qwen

ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
TRAINER_URL = os.environ.get("TRAINER_URL", "http://trainer:8001").rstrip("/")
ENGINE = os.environ.get("TTS_ENGINE", "qwen").lower()

STAGES = {
    "download": 5,
    "extract": 15,
    "dataset": 20,
    "training": 30,
    "reference": 92,
    "samples": 96,
    "done": 100,
}


def clean_tail(text: str) -> str:
    text = ANSI.sub("", text).replace("\r", "\n")
    lines = [line.strip() for line in text.split("\n") if line.strip()]
    return "\n".join(lines[-12:])[-800:]


def run(cmd: list[str], cwd: pathlib.Path | None = None) -> None:
    proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    if proc.returncode != 0:
        tail = clean_tail(proc.stderr or proc.stdout or "")
        raise RuntimeError(f"{pathlib.Path(cmd[0]).name} failed: {tail}")


def write_status(profile_dir: pathlib.Path, **fields) -> None:
    path = profile_dir / "status.json"
    current = {}
    if path.exists():
        try:
            current = json.loads(path.read_text())
        except json.JSONDecodeError:
            current = {}
    current.update(fields)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(current, indent=2))
    tmp.replace(path)


def download(url: str, source_dir: pathlib.Path) -> pathlib.Path:
    before = set(source_dir.iterdir())
    run([
        "yt-dlp",
        "-x", "--audio-format", "wav", "--audio-quality", "0",
        "--no-playlist", "--restrict-filenames",
        "-o", str(source_dir / "%(id)s.%(ext)s"),
        url,
    ])
    added = [p for p in source_dir.iterdir() if p not in before and p.suffix == ".wav"]
    if not added:
        raise RuntimeError(f"No audio was downloaded from {url}")
    return added[0]


def duration(path: pathlib.Path) -> float:
    proc = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True,
    )
    try:
        return float(proc.stdout.strip())
    except ValueError:
        return 600.0


def to_wav(source: pathlib.Path, out: pathlib.Path, limit: float) -> None:
    run([
        "ffmpeg", "-y", "-i", str(source), "-t", f"{limit:.1f}",
        "-vn", "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", str(out),
    ])


def concat(vocals: list[pathlib.Path], out: pathlib.Path) -> None:
    if len(vocals) == 1:
        out.write_bytes(vocals[0].read_bytes())
        return
    list_file = out.with_suffix(".txt")
    list_file.write_text("".join(f"file '{v}'\n" for v in vocals))
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(list_file), "-c:a", "pcm_s16le", str(out)])
    list_file.unlink()


def ends_sentence(text: str) -> bool:
    return text.rstrip("\"')]}”’").endswith((".", "!", "?"))


def transcribe_reference(ref: pathlib.Path) -> str:
    from faster_whisper import WhisperModel

    model = WhisperModel("large-v3-turbo", device="cpu", compute_type="int8")
    segments, _ = model.transcribe(str(ref), language="en", beam_size=5, vad_filter=False)
    return " ".join(seg.text.strip() for seg in segments).strip()


def pick_reference(rows: list[dict], vocal: pathlib.Path, profile_dir: pathlib.Path) -> tuple[pathlib.Path, str]:
    words = [
        {
            "text": word["word"],
            "start": word["start"],
            "end": word["end"],
            "prob": word.get("prob", 1.0),
        }
        for row in rows
        for word in row.get("words") or []
        if word.get("word")
    ]

    candidates: list[tuple[float, int, int]] = []
    if words:
        sentences = []
        sentence_start = 0
        for index, word in enumerate(words):
            if ends_sentence(word["text"]):
                sentences.append((sentence_start, index))
                sentence_start = index + 1
        if sentence_start < len(words):
            sentences.append((sentence_start, len(words) - 1))

        for first, (a, _) in enumerate(sentences):
            for last in range(first, min(first + 3, len(sentences))):
                b = sentences[last][1]
                span = words[b]["end"] - words[a]["start"]
                if span > 9.5:
                    break
                if span < 4.5:
                    continue
                text = " ".join(word["text"] for word in words[a:b + 1])
                bonus = min(0.5, 0.12 * sum(text.count(mark) for mark in ",?!"))
                confidence = sum(word["prob"] for word in words[a:b + 1]) / (b - a + 1)
                proper = sum(
                    1
                    for word in words[a + 1:b + 1]
                    if word["text"][:1].isupper()
                    and word["text"] not in {"I", "I'm", "I've", "I'd", "I'll"}
                )
                score = abs(span - 7.0) - bonus + 2.0 * (1 - confidence) + 0.35 * proper
                candidates.append((score, a, b))

    if candidates:
        _, a, b = min(candidates, key=lambda entry: entry[0])
        start = max(0.0, words[a]["start"] - 0.08)
        end = words[b]["end"] + 0.15
        text = " ".join(word["text"] for word in words[a:b + 1])
    else:
        row = max(rows, key=lambda item: item["end"] - item["start"])
        start, end = row["start"], min(row["end"], row["start"] + 10)
        text = row["text"]

    ref = profile_dir / "ref.wav"
    run([
        "ffmpeg", "-y", "-ss", f"{start:.3f}", "-to", f"{end:.3f}", "-i", str(vocal),
        "-af",
        "highpass=f=60,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,"
        "areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse",
        "-ac", "1", "-ar", "32000", "-c:a", "pcm_s16le", str(ref),
    ])

    refined = transcribe_reference(ref)
    if refined:
        text = refined

    (profile_dir / "ref.txt").write_text(text)
    return ref, text


def join_words(words: list[str]) -> str:
    out = ""
    for word in words:
        if not out:
            out = word
        elif word.startswith(("-", "'")):
            out += word
        else:
            out += " " + word
    return out.strip()


def pick_qwen_reference(
    rows: list[dict], vocal: pathlib.Path, profile_dir: pathlib.Path,
) -> tuple[pathlib.Path, str]:
    if not (profile_dir / "ref.wav").exists():
        pick_reference(rows, vocal, profile_dir)

    words = [
        {
            "text": word["word"],
            "start": word["start"],
            "end": word["end"],
            "prob": word.get("prob", 1.0),
        }
        for row in rows
        for word in row.get("words") or []
        if word.get("word")
    ]
    words.sort(key=lambda word: word["start"])

    best = None
    if words:
        starts = [
            index for index, word in enumerate(words)
            if index == 0 or ends_sentence(words[index - 1]["text"])
        ]
        for first in starts:
            last = first
            while last + 1 < len(words):
                if words[last + 1]["start"] - words[last]["end"] > 0.7:
                    break
                last += 1
                span = words[last]["end"] - words[first]["start"]
                if span > 20.0:
                    break
                if span < 15.0 or not ends_sentence(words[last]["text"]):
                    continue
                text = join_words([word["text"] for word in words[first:last + 1]])
                confidence = sum(word["prob"] for word in words[first:last + 1]) / (last - first + 1)
                marks = sum(text.count(mark) for mark in "?!")
                score = confidence - 0.1 * abs(span - 18.0) - 0.03 * marks
                if best is None or score > best[0]:
                    best = (score, first, last)

    if best is None:
        ref, text = pick_reference(rows, vocal, profile_dir)
        (profile_dir / "ref-qwen.wav").write_bytes(ref.read_bytes())
        (profile_dir / "ref-qwen.txt").write_text(text)
        return profile_dir / "ref-qwen.wav", text

    _, first, last = best
    start = max(0.0, words[first]["start"] - 0.15)
    end = words[last]["end"] + 0.25
    text = join_words([word["text"] for word in words[first:last + 1]])

    ref = profile_dir / "ref-qwen.wav"
    run([
        "ffmpeg", "-y", "-ss", f"{start:.3f}", "-to", f"{end:.3f}", "-i", str(vocal),
        "-af", "highpass=f=60",
        "-ac", "1", "-ar", "32000", "-c:a", "pcm_s16le", str(ref),
    ])

    (profile_dir / "ref-qwen.txt").write_text(text)
    return ref, text


def apply_weights(profile_dir: pathlib.Path) -> None:
    weights_file = profile_dir / "train" / "weights.json"
    if not weights_file.exists():
        return
    weights = json.loads(weights_file.read_text())
    for key, endpoint in (("sovits", "/set_sovits_weights"), ("gpt", "/set_gpt_weights")):
        with httpx.Client(timeout=300) as client:
            response = client.get(
                f"{gsv.GSV_URL}{endpoint}", params={"weights_path": weights[key]}
            )
            response.raise_for_status()


def train_voice(profile_dir: pathlib.Path) -> None:
    train_dir = profile_dir / "train"
    write_status(profile_dir, stage="training", progress=STAGES["training"],
                 message="Training your voice", error=None)
    with httpx.Client(timeout=30) as client:
        response = client.post(f"{TRAINER_URL}/train", json={"profileId": profile_dir.name})
        if response.status_code == 409:
            pass
        elif response.status_code >= 400:
            raise RuntimeError(f"The trainer rejected the job: {response.text[:300]}")

    status_file = train_dir / "status.json"
    while True:
        time.sleep(5)
        try:
            status = json.loads(status_file.read_text())
        except (FileNotFoundError, json.JSONDecodeError):
            continue
        state = status.get("state")
        if state == "ready":
            return
        if state == "failed":
            raise RuntimeError(status.get("error") or "Voice training failed.")
        progress = STAGES["training"] + min(60, (status.get("progress") or 0) * 0.6)
        write_status(profile_dir, stage="training", progress=progress,
                     message=status.get("message") or "Training your voice", error=None)


def prepare(profile_dir: pathlib.Path, urls: list[str], files: list[str], reuse: bool = False) -> None:
    source_dir = profile_dir / "sources"
    work = profile_dir / "work"
    source_dir.mkdir(parents=True, exist_ok=True)
    work.mkdir(parents=True, exist_ok=True)
    train_transcript = profile_dir / "train" / "transcript.json"
    fallback_transcript = profile_dir / "transcript.json"

    try:
        if reuse:
            vocal = work / "vocals.wav"
            if not vocal.exists():
                raise RuntimeError("The clean source audio is missing. Add your sources again.")
            write_status(profile_dir, state="running", stage="samples",
                         progress=STAGES["samples"],
                         message="Preparing your voice" if ENGINE == "qwen" else "Loading your trained voice",
                         error=None, samples=[])
            transcript_file = train_transcript if train_transcript.exists() else fallback_transcript
            if not transcript_file.exists():
                raise RuntimeError("The training transcript is missing. Train this voice again.")
            rows = json.loads(transcript_file.read_text())
            if ENGINE == "qwen":
                if not (profile_dir / "ref-qwen.wav").exists():
                    pick_qwen_reference(rows, vocal, profile_dir)
            else:
                apply_weights(profile_dir)
        else:
            write_status(profile_dir, state="running", stage="download",
                         progress=STAGES["download"], message="Collecting your source audio",
                         error=None, samples=[])

            sources = [pathlib.Path(f) for f in files]
            for url in urls:
                sources.append(download(url, source_dir))
            if not sources:
                raise RuntimeError("Add at least one YouTube URL or audio file")

            write_status(profile_dir, stage="extract", progress=STAGES["extract"],
                         message="Extracting audio")
            wavs = []
            share = 900.0 / len(sources)
            for index, source in enumerate(sources):
                length = min(duration(source), share)
                wav = work / f"source-{index + 1}.wav"
                to_wav(source, wav, length)
                wavs.append(wav)

            vocal = work / "vocals.wav"
            concat(wavs, vocal)

            write_status(profile_dir, stage="dataset", progress=STAGES["dataset"],
                         message="Analyzing your source audio" if ENGINE == "qwen"
                         else "Preparing training data")
            prepare_training.build_dataset(profile_dir)
            rows = json.loads(train_transcript.read_text())

            if ENGINE == "qwen":
                write_status(profile_dir, stage="reference", progress=60,
                             message="Preparing your voice")
                pick_qwen_reference(rows, vocal, profile_dir)
            else:
                qwen.unload()
                write_status(profile_dir, stage="training", progress=STAGES["training"],
                             message="Training your voice")
                train_voice(profile_dir)
                apply_weights(profile_dir)

        if ENGINE == "qwen":
            prompt_text = (profile_dir / "ref-qwen.txt").read_text().strip()
        elif (profile_dir / "ref.lock").exists():
            prompt_text = (profile_dir / "ref.txt").read_text().strip()
        else:
            write_status(profile_dir, stage="reference", progress=STAGES["reference"],
                         message="Choosing the best reference clip")
            _, prompt_text = pick_reference(rows, vocal, profile_dir)

        write_status(profile_dir, stage="samples", progress=STAGES["samples"],
                     message="Generating sample lines")
        if ENGINE == "qwen":
            samples = qwen.generate_samples(profile_dir, prompt_text)
        else:
            samples = gsv.generate_samples(profile_dir, prompt_text)

        write_status(profile_dir, state="ready", stage="done", progress=100,
                     message="Samples are ready", promptText=prompt_text,
                     samples=samples, error=None)
    except Exception as error:
        write_status(profile_dir, state="failed", message="Voice preparation failed",
                     error=str(error))
        raise


def start(profile_dir: pathlib.Path, urls: list[str], files: list[str], reuse: bool = False) -> None:
    thread = threading.Thread(target=prepare, args=(profile_dir, urls, files, reuse), daemon=True)
    thread.start()
