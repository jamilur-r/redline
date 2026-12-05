FROM python:3.11-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg libsndfile1 libgomp1 ca-certificates nodejs \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu \
      torch==2.5.1 torchaudio==2.5.1

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py ingest.py gsv.py narrate.py prepare_training.py qwen.py ./

EXPOSE 8000

# Run as the host "nex" uid so files it writes under the shared media
# volume are writable by the api container (uid 1000).
RUN useradd -u 1000 -m u
ENV HOME=/home/u
USER 1000:1000

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
