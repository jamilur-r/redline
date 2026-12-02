import json
import pathlib
import subprocess
import sys
import threading

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="Redline voice trainer")
PY = sys.executable
SCRIPT = "/trainer/train.py"
VOICES = pathlib.Path("/data/voices")
jobs: dict[str, bool] = {}


class TrainRequest(BaseModel):
    profileId: str


def train_dir(profile_id: str) -> pathlib.Path:
    if not profile_id or "/" in profile_id or profile_id in {".", ".."}:
        raise HTTPException(status_code=400, detail="Invalid profile id")
    path = (VOICES / profile_id).resolve()
    if not path.is_relative_to(VOICES):
        raise HTTPException(status_code=400, detail="Invalid profile id")
    return path / "train"


def read_status(path: pathlib.Path) -> dict:
    status_path = path / "status.json"
    if not status_path.exists():
        return {"state": "idle"}
    try:
        return json.loads(status_path.read_text())
    except json.JSONDecodeError:
        return {"state": "failed", "error": "Status file is unreadable"}


def run_job(profile_id: str) -> None:
    try:
        subprocess.run([PY, SCRIPT, profile_id], check=False)
    finally:
        jobs.pop(profile_id, None)


@app.get("/health")
def health() -> dict:
    return {"ok": True}


@app.post("/train", status_code=202)
def train(body: TrainRequest) -> dict:
    path = train_dir(body.profileId)
    if not (path / "list.txt").exists() or not any((path / "wavs").glob("*.wav")):
        raise HTTPException(status_code=400, detail="Training data is missing")
    if body.profileId in jobs or read_status(path).get("state") == "running":
        raise HTTPException(status_code=409, detail="Training is already running")
    jobs[body.profileId] = True
    threading.Thread(target=run_job, args=(body.profileId,), daemon=True).start()
    return {"ok": True}


@app.get("/status/{profile_id}")
def status(profile_id: str) -> dict:
    return read_status(train_dir(profile_id))
