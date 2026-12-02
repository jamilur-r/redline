import json
import os
import pathlib
import threading
import time

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

import ingest
import narrate

DATA = pathlib.Path(os.environ.get("VOICE_DATA", "/data")).resolve()
VOICES = DATA / "voices"
PROJECTS = DATA / "projects"
CANCEL_EVENTS: dict[str, threading.Event] = {}

app = FastAPI(title="Redline voice service")


class PrepareRequest(BaseModel):
    profileId: str
    urls: list[str] = []
    files: list[str] = []
    reuse: bool = False


class NarrateRequest(BaseModel):
    profileId: str
    projectId: str
    text: str
    takeId: str | None = None


class CancelRequest(BaseModel):
    projectId: str
    takeId: str | None = None


def profile_dir(profile_id: str) -> pathlib.Path:
    if not profile_id or "/" in profile_id or profile_id in {".", ".."}:
        raise HTTPException(status_code=400, detail="Invalid profile id")
    path = (VOICES / profile_id).resolve()
    if not path.is_relative_to(VOICES):
        raise HTTPException(status_code=400, detail="Invalid profile id")
    return path


def read_status(path: pathlib.Path) -> dict:
    status_path = path / "status.json"
    if not status_path.exists():
        return {"state": "idle", "progress": 0}
    try:
        return json.loads(status_path.read_text())
    except json.JSONDecodeError:
        return {"state": "failed", "error": "Status file is unreadable"}


def read_narrate_status(path: pathlib.Path) -> dict:
    status_path = path / "narrate-status.json"
    if not status_path.exists():
        return {"state": "idle", "progress": 0}
    try:
        return json.loads(status_path.read_text())
    except json.JSONDecodeError:
        return {"state": "failed", "error": "Status file is unreadable"}


@app.on_event("startup")
def recover_interrupted() -> None:
    if VOICES.exists():
        for path in VOICES.iterdir():
            if not path.is_dir():
                continue
            status = read_status(path)
            if status.get("state") == "running":
                ingest.write_status(path, state="failed", message="Preparation was interrupted",
                                    error="The voice service restarted before this job finished.")
    if PROJECTS.exists():
        for take_path in PROJECTS.glob("*/takes/*"):
            if not take_path.is_dir():
                continue
            status = read_narrate_status(take_path)
            if status.get("state") == "running":
                narrate.write_status(
                    take_path, state="failed", progress=0, message="Interrupted",
                    error="The voice service restarted before this take finished.",
                )


@app.get("/health")
def health() -> dict:
    return {"ok": True, "data": str(DATA)}


@app.post("/prepare", status_code=202)
def prepare(body: PrepareRequest) -> dict:
    path = profile_dir(body.profileId)
    if path.exists() and read_status(path).get("state") == "running":
        raise HTTPException(status_code=409, detail="A job is already running for this voice")
    path.mkdir(parents=True, exist_ok=True)

    files = []
    for item in body.files:
        candidate = pathlib.Path(item).resolve()
        if not candidate.is_relative_to(path) or not candidate.is_file():
            raise HTTPException(status_code=400, detail=f"Unknown source file: {item}")
        files.append(str(candidate))

    ingest.start(path, body.urls, files, body.reuse)
    return {"ok": True, "profileId": body.profileId}


@app.get("/status/{profile_id}")
def status(profile_id: str) -> dict:
    path = profile_dir(profile_id)
    result = read_status(path)
    result["hasReference"] = (path / "ref.wav").exists()
    return result


@app.get("/samples/{profile_id}/{name}")
def sample(profile_id: str, name: str) -> FileResponse:
    path = profile_dir(profile_id)
    if "/" in name or name in {".", ".."}:
        raise HTTPException(status_code=400, detail="Invalid sample name")
    file = (path / "samples" / name).resolve()
    if not file.is_relative_to(path) or not file.is_file():
        raise HTTPException(status_code=404, detail="Sample not found")
    return FileResponse(file, media_type="audio/wav")


def project_dir(project_id: str) -> pathlib.Path:
    if not project_id or "/" in project_id or project_id in {".", ".."}:
        raise HTTPException(status_code=400, detail="Invalid project id")
    path = (PROJECTS / project_id).resolve()
    if not path.is_relative_to(PROJECTS):
        raise HTTPException(status_code=400, detail="Invalid project id")
    return path


def take_dir(project_id: str, take_id: str) -> pathlib.Path:
    if not take_id or "/" in take_id or take_id in {".", ".."}:
        raise HTTPException(status_code=400, detail="Invalid take id")
    base = project_dir(project_id)
    path = (base / "takes" / take_id).resolve()
    if not path.is_relative_to(base):
        raise HTTPException(status_code=400, detail="Invalid take id")
    return path


@app.post("/narrate", status_code=202)
def narrate_route(body: NarrateRequest) -> dict:
    voice = profile_dir(body.profileId)
    target = take_dir(body.projectId, body.takeId) if body.takeId else project_dir(body.projectId)
    if not (voice / "ref.wav").exists():
        raise HTTPException(status_code=400, detail="The voice has no reference audio")
    if not body.text.strip():
        raise HTTPException(status_code=400, detail="The script is empty")

    status = read_narrate_status(target)
    if status.get("state") == "running":
        raise HTTPException(status_code=409, detail="A voiceover is already running")

    event = threading.Event()
    CANCEL_EVENTS[str(target)] = event
    narrate.start(voice, target, body.text, cancel_event=event)
    return {"ok": True, "takeId": body.takeId}


@app.post("/narrate/cancel")
def cancel_narrate(body: CancelRequest) -> dict:
    target = take_dir(body.projectId, body.takeId) if body.takeId else project_dir(body.projectId)
    event = CANCEL_EVENTS.get(str(target))
    if event is not None:
        event.set()

    deadline = time.monotonic() + 60
    state = "idle"
    while time.monotonic() < deadline:
        state = read_narrate_status(target).get("state", "idle")
        if state != "running":
            break
        time.sleep(0.5)
    CANCEL_EVENTS.pop(str(target), None)
    return {"ok": True, "state": state}


@app.get("/narrate/status/{project_id}")
def narrate_status(project_id: str) -> dict:
    return read_narrate_status(project_dir(project_id))


@app.get("/narrate/status/{project_id}/{take_id}")
def narrate_take_status(project_id: str, take_id: str) -> dict:
    return read_narrate_status(take_dir(project_id, take_id))
