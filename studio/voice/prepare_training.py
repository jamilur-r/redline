import json
import pathlib
import shutil
import subprocess
import sys

SPEAKER = "speaker"
LANGUAGE = "en"
CHUNK_SECONDS = 300


def ends_sentence(text: str) -> bool:
    return text.rstrip("\"')]}”’").endswith((".", "!", "?"))


def run(cmd: list[str]) -> None:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or "")[-800:])


def audio_duration(path: pathlib.Path) -> float:
    proc = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True,
    )
    try:
        return float(proc.stdout.strip())
    except ValueError:
        return 0.0


def build_dataset(profile: pathlib.Path) -> dict:
    profile = profile.resolve()
    audio = profile / "work" / "vocals.wav"
    out = profile / "train"
    wavs = out / "wavs"
    wavs.mkdir(parents=True, exist_ok=True)
    for old in wavs.glob("*.wav"):
        old.unlink()

    from faster_whisper import WhisperModel

    total = audio_duration(audio)
    if total <= 0:
        raise RuntimeError("The source audio is empty")
    chunks_dir = out / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)

    model = WhisperModel("large-v3-turbo", device="cpu", compute_type="int8", cpu_threads=8)
    words = []
    transcript = []
    starts = list(range(0, int(total), CHUNK_SECONDS))
    for index, offset in enumerate(starts):
        chunk = chunks_dir / f"{index:03d}.wav"
        run([
            "ffmpeg", "-y", "-ss", str(offset), "-t", str(CHUNK_SECONDS), "-i", str(audio),
            "-ac", "1", "-ar", "32000", "-c:a", "pcm_s16le", str(chunk),
        ])
        segments, _ = model.transcribe(
            str(chunk), language="en", beam_size=5, word_timestamps=True,
            vad_filter=True, condition_on_previous_text=False,
        )
        chunk_words = 0
        chunk_segments = 0
        for segment in segments:
            segment_words = [
                {
                    "word": word.word.strip(),
                    "start": round(word.start + offset, 3),
                    "end": round(word.end + offset, 3),
                    "prob": round(word.probability, 3),
                }
                for word in segment.words or []
                if word.word.strip()
            ]
            for word in segment_words:
                words.append({"text": word["word"], "start": word["start"], "end": word["end"]})
            text = segment.text.strip()
            if text:
                chunk_segments += 1
                chunk_words += len(segment_words)
                transcript.append({
                    "start": round(segment.start + offset, 3),
                    "end": round(segment.end + offset, 3),
                    "text": text,
                    "words": segment_words,
                })
        print(
            f"chunk {index + 1}/{len(starts)}: {chunk_segments} segments, {chunk_words} words",
            flush=True,
        )
    shutil.rmtree(chunks_dir, ignore_errors=True)

    if not words:
        raise RuntimeError("No speech found in the source audio")
    (out / "transcript.json").write_text(json.dumps(transcript, indent=2))

    sentences: list[list[dict]] = []
    current: list[dict] = []
    for word in words:
        current.append(word)
        if ends_sentence(word["text"]):
            sentences.append(current)
            current = []
    if current:
        sentences.append(current)

    clips: list[list[dict]] = []
    pending: list[dict] = []
    for sentence in sentences:
        if pending:
            sentence = pending + sentence
            pending = []
        if sentence[-1]["end"] - sentence[0]["start"] < 3.0:
            pending = sentence
            continue
        part: list[dict] = []
        for word in sentence:
            if part and word["end"] - part[0]["start"] > 9.5:
                clips.append(part)
                part = []
            part.append(word)
        if part:
            if part[-1]["end"] - part[0]["start"] < 2.0 and clips:
                clips[-1].extend(part)
            else:
                clips.append(part)
    if pending:
        clips.append(pending)

    manifest = []
    for clip in clips:
        text = " ".join(word["text"] for word in clip).strip()
        if len(text.split()) < 3:
            continue
        start = max(0.0, clip[0]["start"] - 0.05)
        end = clip[-1]["end"] + 0.1
        name = f"{len(manifest) + 1:04d}.wav"
        run([
            "ffmpeg", "-y", "-ss", f"{start:.3f}", "-to", f"{end:.3f}", "-i", str(audio),
            "-af", "highpass=f=60",
            "-ac", "1", "-ar", "32000", "-c:a", "pcm_s16le", str(wavs / name),
        ])
        manifest.append({
            "file": name,
            "text": text,
            "start": round(start, 3),
            "end": round(end, 3),
            "duration": round(end - start, 3),
        })

    (out / "list.txt").write_text(
        "".join(f"{row['file']}|{SPEAKER}|{LANGUAGE}|{row['text']}\n" for row in manifest)
    )
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
    total = sum(row["duration"] for row in manifest)
    return {"clips": len(manifest), "seconds": round(total, 1)}


if __name__ == "__main__":
    print(json.dumps(build_dataset(pathlib.Path(sys.argv[1]))))
