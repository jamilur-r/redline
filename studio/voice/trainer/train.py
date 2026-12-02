#!/usr/bin/env python3
"""Fine-tune GPT-SoVITS on one prepared voice profile.

Runs inside the gpt-sovits image. The voice service prepares
/data/voices/<id>/train/list.txt and train/wavs/ before calling this.
"""
import json
import os
import pathlib
import subprocess
import sys
import time

import yaml

ROOT = pathlib.Path("/workspace/GPT-SoVITS")
MODELS = pathlib.Path("/workspace/models/pretrained_models")
PY = sys.executable
GPU = "0"
SOVITS_EPOCHS = 8
GPT_EPOCHS = 15
BATCH = 2
GPT_BATCH = 1


def write_status(train_dir: pathlib.Path, **fields) -> None:
    path = train_dir / "status.json"
    current = {}
    if path.exists():
        try:
            current = json.loads(path.read_text())
        except json.JSONDecodeError:
            current = {}
    current.update(fields)
    current["updatedAt"] = time.time()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(current, indent=2))
    tmp.replace(path)


def run(train_dir: pathlib.Path, label: str, script: str, env: dict, args: list[str] | None = None) -> None:
    log = train_dir / "logs" / f"{label}.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("a", encoding="utf8") as handle:
        handle.write(f"\n=== {label} {time.ctime()} ===\n")
        handle.flush()
        python_path = os.pathsep.join(
            [str(ROOT / "GPT_SoVITS"), str(ROOT), os.environ.get("PYTHONPATH", "")]
        )
        proc = subprocess.Popen(
            [PY, "-s", str(ROOT / script), *(args or [])],
            cwd=ROOT,
            env={**os.environ, **env, "PYTHONPATH": python_path},
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
        assert proc.stdout is not None
        for line in proc.stdout:
            handle.write(line)
            handle.flush()
            if os.environ.get("STREAM") == "1":
                print(line, end="", flush=True)
        proc.wait()
    if proc.returncode != 0:
        tail = "\n".join(log.read_text(errors="replace").splitlines()[-30:])
        raise RuntimeError(f"{label} failed\n{tail}")


def merge_text(exp: pathlib.Path) -> None:
    parts = sorted(exp.glob("2-name2text-*.txt"))
    lines = []
    for part in parts:
        lines += part.read_text(encoding="utf8").strip("\n").split("\n")
        part.unlink()
    (exp / "2-name2text.txt").write_text("\n".join(lines) + "\n", encoding="utf8")


def merge_semantic(exp: pathlib.Path) -> None:
    parts = sorted(exp.glob("6-name2semantic-*.tsv"))
    lines = ["item_name\tsemantic_audio"]
    for part in parts:
        lines += part.read_text(encoding="utf8").strip("\n").split("\n")
        part.unlink()
    (exp / "6-name2semantic.tsv").write_text("\n".join(lines) + "\n", encoding="utf8")


def main() -> None:
    profile = pathlib.Path("/data/voices") / sys.argv[1]
    train_dir = profile / "train"
    exp = train_dir / "exp"
    exp.mkdir(parents=True, exist_ok=True)
    (exp / "logs_s2_v2Pro").mkdir(parents=True, exist_ok=True)
    (exp / "logs_s2_v2ProPlus").mkdir(parents=True, exist_ok=True)
    (exp / "logs_s1_v2Pro").mkdir(parents=True, exist_ok=True)
    weights_s2 = train_dir / "weights_s2"
    weights_s1 = train_dir / "weights_s1"
    weights_s2.mkdir(parents=True, exist_ok=True)
    weights_s1.mkdir(parents=True, exist_ok=True)

    list_file = train_dir / "list.txt"
    wav_dir = train_dir / "wavs"
    if not list_file.exists() or not any(wav_dir.glob("*.wav")):
        raise RuntimeError("Training data is missing. Prepare the dataset first.")

    base = {
        "inp_text": str(list_file),
        "inp_wav_dir": str(wav_dir),
        "exp_name": "redline",
        "opt_dir": str(exp),
        "i_part": "0",
        "all_parts": "1",
        "_CUDA_VISIBLE_DEVICES": GPU,
        "is_half": "True",
    }

    try:
        write_status(train_dir, state="running", stage="text", progress=5,
                     message="Extracting text features", error=None)
        run(train_dir, "1-text", "GPT_SoVITS/prepare_datasets/1-get-text.py", {
            **base,
            "bert_pretrained_dir": str(MODELS / "chinese-roberta-wwm-ext-large"),
            "version": "v2",
        })
        merge_text(exp)

        write_status(train_dir, stage="ssl", progress=15,
                     message="Extracting voice features")
        run(train_dir, "2-hubert", "GPT_SoVITS/prepare_datasets/2-get-hubert-wav32k.py", {
            **base,
            "cnhubert_base_dir": str(MODELS / "chinese-hubert-base"),
        })
        run(train_dir, "2-sv", "GPT_SoVITS/prepare_datasets/2-get-sv.py", {
            **base,
            "sv_path": str(MODELS / "sv/pretrained_eres2netv2w24s4ep4.ckpt"),
        })

        write_status(train_dir, stage="semantic", progress=25,
                     message="Extracting semantic tokens")
        run(train_dir, "3-semantic", "GPT_SoVITS/prepare_datasets/3-get-semantic.py", {
            **base,
            "pretrained_s2G": str(MODELS / "v2Pro/s2Gv2Pro.pth"),
            "s2config_path": str(ROOT / "GPT_SoVITS/configs/s2v2Pro.json"),
        })
        merge_semantic(exp)

        write_status(train_dir, stage="sovits", progress=30,
                     message="Training the voice model")
        s2 = json.loads((ROOT / "GPT_SoVITS/configs/s2v2Pro.json").read_text())
        s2["train"].update({
            "epochs": SOVITS_EPOCHS,
            "batch_size": BATCH,
            "fp16_run": True,
            "grad_ckpt": True,
            "text_low_lr_rate": 0.4,
            "save_every_epoch": 2,
            "if_save_latest": True,
            "if_save_every_weights": True,
            "gpu_numbers": GPU,
        })
        s2["train"]["pretrained_s2G"] = str(MODELS / "v2Pro/s2Gv2Pro.pth")
        s2["train"]["pretrained_s2D"] = str(MODELS / "v2Pro/s2Dv2Pro.pth")
        s2["data"]["exp_dir"] = str(exp)
        s2["s2_ckpt_dir"] = str(exp)
        s2["save_weight_dir"] = str(weights_s2)
        s2["name"] = "redline"
        s2["version"] = "v2Pro"
        s2["model"]["version"] = "v2Pro"
        s2_path = train_dir / "tmp_s2.json"
        s2_path.write_text(json.dumps(s2, indent=2))
        run(train_dir, "s2-train", "GPT_SoVITS/s2_train.py", {},
            ["--config", str(s2_path)])

        write_status(train_dir, stage="gpt", progress=65,
                     message="Training the delivery model")
        s1 = yaml.safe_load((ROOT / "GPT_SoVITS/configs/s1longer-v2.yaml").read_text())
        s1["train"].update({
            "epochs": GPT_EPOCHS,
            "batch_size": GPT_BATCH,
            "save_every_n_epoch": 2,
            "if_save_every_weights": True,
            "if_save_latest": True,
            "if_dpo": False,
            "precision": "32-true",
        })
        s1["optimizer"]["lr"] = 0.001
        s1["pretrained_s1"] = str(MODELS / "s1v3.ckpt")
        s1["train_semantic_path"] = str(exp / "6-name2semantic.tsv")
        s1["train_phoneme_path"] = str(exp / "2-name2text.txt")
        s1["output_dir"] = str(exp / "logs_s1_v2Pro")
        s1["train"]["half_weights_save_dir"] = str(weights_s1)
        s1["train"]["exp_name"] = "redline"
        s1_path = train_dir / "tmp_s1.yaml"
        s1_path.write_text(yaml.safe_dump(s1, allow_unicode=True))
        run(train_dir, "s1-train", "GPT_SoVITS/s1_train.py",
            {"hz": "25hz", "_CUDA_VISIBLE_DEVICES": GPU},
            ["--config_file", str(s1_path)])

        sovits = sorted(weights_s2.glob("*.pth"), key=lambda p: p.stat().st_mtime)
        gpt = sorted(weights_s1.glob("*.ckpt"), key=lambda p: p.stat().st_mtime)
        if not sovits or not gpt:
            raise RuntimeError("Training finished but no weights were saved.")
        weights = {"sovits": str(sovits[-1]), "gpt": str(gpt[-1])}
        (train_dir / "weights.json").write_text(json.dumps(weights, indent=2))

        write_status(train_dir, state="ready", stage="done", progress=100,
                     message="Voice training is ready", weights=weights, error=None)
    except Exception as error:
        write_status(train_dir, state="failed", message="Voice training failed",
                     error=str(error)[-1600:])
        raise


if __name__ == "__main__":
    main()
