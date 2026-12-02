"""Pick a clean 15-20s reference span from a prepared voice profile.

Usage: python ref.py <profile_dir> <out_dir>
Writes ref-20s.wav, ref-20s.txt and ref-20s.json.
"""
import json
import pathlib
import subprocess
import sys

MIN_SECONDS = 15.0
MAX_SECONDS = 20.0
IDEAL_SECONDS = 18.0
MAX_GAP = 0.7


def ends_sentence(text: str) -> bool:
    return text.rstrip("\"')]}”’").endswith((".", "!", "?"))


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


def main() -> None:
    profile = pathlib.Path(sys.argv[1]).resolve()
    out_dir = pathlib.Path(sys.argv[2]).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    rows = json.loads((profile / "train" / "transcript.json").read_text())
    words = [
        {"text": w["word"], "start": w["start"], "end": w["end"], "prob": w.get("prob", 1.0)}
        for row in rows
        for w in row.get("words") or []
        if w.get("word")
    ]
    words.sort(key=lambda w: w["start"])

    starts = [
        i for i, w in enumerate(words)
        if i == 0 or ends_sentence(words[i - 1]["text"])
    ]

    best = None
    for i in starts:
        j = i
        while j + 1 < len(words):
            span = words[j]["end"] - words[i]["start"]
            if span > MAX_SECONDS:
                break
            gap = words[j + 1]["start"] - words[j]["end"]
            if gap > MAX_GAP:
                break
            j += 1
            if not ends_sentence(words[j]["text"]):
                continue
            span = words[j]["end"] - words[i]["start"]
            if span < MIN_SECONDS:
                continue
            avg_prob = sum(w["prob"] for w in words[i:j + 1]) / (j - i + 1)
            marks = sum(w["text"].count(m) for w in words[i:j + 1] for m in "?!")
            score = avg_prob - 0.1 * abs(span - IDEAL_SECONDS) - 0.03 * marks
            if best is None or score > best[0]:
                best = (score, i, j, span, avg_prob)

    if best is None:
        raise SystemExit("No clean 15-20s sentence span found")

    _, i, j, span, avg_prob = best
    start = max(0.0, words[i]["start"] - 0.15)
    end = words[j]["end"] + 0.25
    text = join_words([w["text"] for w in words[i:j + 1]])

    wav = out_dir / "ref-20s.wav"
    subprocess.run([
        "ffmpeg", "-y", "-nostdin", "-ss", f"{start:.3f}", "-to", f"{end:.3f}",
        "-i", str(profile / "work" / "vocals.wav"),
        "-af", "highpass=f=60",
        "-ac", "1", "-ar", "32000", "-c:a", "pcm_s16le", str(wav),
    ], check=True, capture_output=True)

    (out_dir / "ref-20s.txt").write_text(text)
    meta = {
        "start": round(start, 3),
        "end": round(end, 3),
        "seconds": round(end - start, 3),
        "avg_word_prob": round(avg_prob, 3),
        "first_word": words[i]["text"],
        "last_word": words[j]["text"],
        "text": text,
    }
    (out_dir / "ref-20s.json").write_text(json.dumps(meta, indent=2))
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
