FROM python:3.12-slim

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DEFAULT_TIMEOUT=120 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/root/.cache/huggingface

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libsndfile1 sox git \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --retries 10 \
    --index-url https://download.pytorch.org/whl/cu124 \
    torch==2.6.0 torchaudio==2.6.0

RUN pip install --retries 10 qwen-tts fastapi uvicorn

WORKDIR /app
COPY server.py /app/server.py

CMD ["python", "-m", "uvicorn", "server:app", "--host", "0.0.0.0", "--port", "9881"]
