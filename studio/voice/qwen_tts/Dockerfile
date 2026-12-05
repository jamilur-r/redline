FROM python:3.12-slim

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DEFAULT_TIMEOUT=120 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/home/u/.cache/huggingface

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libsndfile1 sox git \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --retries 10 \
    --index-url https://download.pytorch.org/whl/cu124 \
    torch==2.6.0 torchaudio==2.6.0

RUN pip install --retries 10 qwen-tts fastapi uvicorn

WORKDIR /app
COPY server.py /app/server.py

# Run as the host "nex" uid; keeps the shared media volume writable by the
# api container and preserves the HF cache volume contents.
RUN useradd -u 1000 -m u
ENV HOME=/home/u
USER 1000:1000

CMD ["python", "-m", "uvicorn", "server:app", "--host", "0.0.0.0", "--port", "9881"]
