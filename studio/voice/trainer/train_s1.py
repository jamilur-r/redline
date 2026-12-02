#!/usr/bin/env python3
"""Retrain only the GPT half of a prepared voice, with stable precision."""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import time

import yaml

ROOT = pathlib.Path("/workspace/GPT-SoVITS")
MODELS = pathlib.Path("/workspace/models/pretrained_models")
PY = sys.executable
GPU = "0"
EPOCHS = int(os.environ.get("S1_EPOCHS", "15"))
LONG = EPOCHS > 15
BATCH = 1


def main() -> None:
    profile = pathlib.Path("/data/voices") / sys.argv[1]
    train = profile / "train"
    exp = train / "exp"
    s1_dir = exp / ("logs_s1_long" if LONG else "logs_s1_v2Pro")
    weights = train / ("weights_s1_long" if LONG else "weights_s1")
    shutil.rmtree(s1_dir, ignore_errors=True)
    shutil.rmtree(weights, ignore_errors=True)
    s1_dir.mkdir(parents=True, exist_ok=True)
    weights.mkdir(parents=True, exist_ok=True)

    status_path = train / "status.json"
    status = json.loads(status_path.read_text()) if status_path.exists() else {}
    status.update({"state": "running", "stage": "gpt", "progress": 65,
                   "message": "Retraining the delivery model", "error": None,
                   "updatedAt": time.time()})
    status_path.write_text(json.dumps(status, indent=2))

    config = yaml.safe_load((ROOT / "GPT_SoVITS/configs/s1longer-v2.yaml").read_text())
    config["train"].update({
        "epochs": EPOCHS,
        "batch_size": BATCH,
        "save_every_n_epoch": 2,
        "if_save_every_weights": True,
        "if_save_latest": True,
        "if_dpo": False,
        "precision": "32-true",
    })
    config["optimizer"]["lr"] = 0.001
    config["pretrained_s1"] = os.environ.get("S1_INIT", str(MODELS / "s1v3.ckpt"))
    config["train_semantic_path"] = str(exp / "6-name2semantic.tsv")
    config["train_phoneme_path"] = str(exp / "2-name2text.txt")
    config["output_dir"] = str(s1_dir)
    config["train"]["half_weights_save_dir"] = str(weights)
    config["train"]["exp_name"] = "redline"

    tmp = train / "tmp_s1_retry.yaml"
    tmp.write_text(yaml.safe_dump(config, allow_unicode=True))

    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join(
            [str(ROOT / "GPT_SoVITS"), str(ROOT), os.environ.get("PYTHONPATH", "")]
        ),
        "hz": "25hz",
        "_CUDA_VISIBLE_DEVICES": GPU,
    }
    subprocess.run(
        [PY, "-s", str(ROOT / "GPT_SoVITS/s1_train.py"), "--config_file", str(tmp)],
        cwd=ROOT,
        env=env,
        check=True,
    )

    saved = sorted(weights.glob("*.ckpt"), key=lambda path: path.stat().st_mtime)
    if not saved:
        raise SystemExit("No GPT weights were saved")
    weights_json = json.loads((train / "weights.json").read_text())
    weights_json["gpt"] = str(saved[-1])
    (train / "weights.json").write_text(json.dumps(weights_json, indent=2))

    status.update({"state": "ready", "stage": "done", "progress": 100,
                   "message": "Voice training is ready", "weights": weights_json,
                   "error": None, "updatedAt": time.time()})
    status_path.write_text(json.dumps(status, indent=2))
    print("GPT weights:", saved[-1], flush=True)


if __name__ == "__main__":
    main()
