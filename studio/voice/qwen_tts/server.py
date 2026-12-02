import hashlib
import io
import os
import pathlib
import threading
import time

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel
from qwen_tts import Qwen3TTSModel

MODEL_ID = os.environ.get("QWEN_MODEL", "Qwen/Qwen3-TTS-12Hz-1.7B-Base")
IDLE_UNLOAD_SECONDS = int(os.environ.get("IDLE_UNLOAD_SECONDS", "900"))
DATA = pathlib.Path("/data").resolve()

app = FastAPI(title="Redline Qwen TTS")

_lock = threading.Lock()
_model = None
_prompts: dict[tuple, object] = {}
_last_used = time.time()


class TTSRequest(BaseModel):
    text: str
    ref_audio_path: str
    ref_text: str
    temperature: float | None = None
    top_p: float | None = None
    repetition_penalty: float | None = None
    seed: int | None = None


def _load():
    global _model
    if _model is None:
        _model = Qwen3TTSModel.from_pretrained(
            MODEL_ID,
            device_map="cuda:0",
            dtype=torch.bfloat16,
        )
    return _model


def _prompt(model, path: pathlib.Path, ref_text: str):
    stat = path.stat()
    key = (str(path), stat.st_mtime_ns, stat.st_size,
           hashlib.sha1(ref_text.encode()).hexdigest())
    if key not in _prompts:
        _prompts[key] = model.create_voice_clone_prompt(
            ref_audio=str(path),
            ref_text=ref_text,
            x_vector_only_mode=False,
        )
    return _prompts[key]


def _unload() -> None:
    global _model
    _model = None
    _prompts.clear()
    torch.cuda.empty_cache()


@app.get("/health")
def health() -> dict:
    return {"ok": True, "loaded": _model is not None}


@app.post("/unload")
def unload() -> dict:
    with _lock:
        _unload()
    return {"ok": True}


@app.post("/tts")
def tts(body: TTSRequest) -> Response:
    global _last_used
    if not body.text.strip():
        raise HTTPException(status_code=400, detail="The script is empty")
    if not body.ref_text.strip():
        raise HTTPException(status_code=400, detail="The reference transcript is empty")
    path = pathlib.Path(body.ref_audio_path).resolve()
    if not path.is_relative_to(DATA) or not path.is_file():
        raise HTTPException(status_code=400, detail="Unknown reference audio")

    kwargs = {}
    if body.temperature is not None:
        kwargs["temperature"] = body.temperature
    if body.top_p is not None:
        kwargs["top_p"] = body.top_p
    if body.repetition_penalty is not None:
        kwargs["repetition_penalty"] = body.repetition_penalty

    with _lock:
        model = _load()
        if body.seed is not None:
            torch.manual_seed(body.seed)
            torch.cuda.manual_seed_all(body.seed)
        prompt = _prompt(model, path, body.ref_text)
        wavs, rate = model.generate_voice_clone(
            text=body.text,
            language="English",
            voice_clone_prompt=prompt,
            **kwargs,
        )
        audio = np.asarray(wavs[0], dtype=np.float32)
        buffer = io.BytesIO()
        sf.write(buffer, audio, rate, format="WAV", subtype="PCM_16")
        _last_used = time.time()

    return Response(content=buffer.getvalue(), media_type="audio/wav")


def _idle_unloader() -> None:
    while True:
        time.sleep(30)
        if _model is not None and time.time() - _last_used > IDLE_UNLOAD_SECONDS:
            with _lock:
                if _model is not None and time.time() - _last_used > IDLE_UNLOAD_SECONDS:
                    _unload()


threading.Thread(target=_idle_unloader, daemon=True).start()
