#!/usr/bin/env bash
# Redline Studio — one-command setup.
# Creates studio/.env with generated secrets (if missing), prepares the media
# directory, then builds and starts the Docker stack. Safe to run repeatedly.
set -eu

ROOT="$(cd "$(dirname "$0")" && pwd)"
STUDIO="$ROOT/studio"

# --- Prerequisites -----------------------------------------------------------
if ! command -v docker >/dev/null 2>&1; then
  echo "error: docker is not installed or not on PATH." >&2
  echo "       Install Docker Engine: https://docs.docker.com/engine/install/" >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "error: 'docker compose' (Compose v2) is not available." >&2
  echo "       Install the Docker Compose plugin: https://docs.docker.com/compose/install/" >&2
  exit 1
fi

cd "$STUDIO"

# --- Secrets ---------------------------------------------------------------
if [ -f .env ]; then
  echo "studio/.env already exists; leaving it unchanged."
else
  if [ ! -f .env.example ]; then
    echo "error: studio/.env.example is missing." >&2
    exit 1
  fi

  cp .env.example .env

  if command -v openssl >/dev/null 2>&1; then
    postgres_password="$(openssl rand -hex 24)"
    settings_secret="$(openssl rand -base64 32 | tr -d '\n')"
  else
    echo "warning: openssl not found; falling back to /dev/urandom." >&2
    postgres_password="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    settings_secret="$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
  fi

  # Use | as the sed delimiter: neither hex nor base64 contains it.
  sed -i.bak "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${postgres_password}|" .env
  sed -i.bak "s|^SETTINGS_SECRET=.*|SETTINGS_SECRET=${settings_secret}|" .env
  rm -f .env.bak

  echo "Created studio/.env with generated secrets."
fi

# --- Media directory --------------------------------------------------------
mkdir -p media

# The API container runs as uid 1000. media/ is bind-mounted, so if the host
# user differs the container may be unable to write to it.
if [ "$(id -u)" -eq 1000 ]; then
  : # media/ is already owned by the container user.
else
  echo "note: the API container runs as uid 1000, but you are uid $(id -u)."
  echo "      media/ is bind-mounted; the container may hit EACCES writing to it."
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    echo "      Taking ownership: sudo chown -R 1000:1000 media"
    sudo chown -R 1000:1000 media
  else
    echo "      No passwordless sudo available, so ownership was not changed."
    echo "      Fix it once with: sudo chown -R 1000:1000 \"$(pwd)/media\""
  fi
fi

# --- Build and start --------------------------------------------------------
echo "Building and starting the stack (the first run can take a while)..."
docker compose up -d --build

# --- Done -------------------------------------------------------------------
lan_ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
if [ -z "${lan_ip:-}" ]; then
  lan_ip="$(ip route get 1.1.1.1 2>/dev/null | awk '{for (i=1;i<=NF;i++) if ($i=="src") {print $(i+1); exit}}')"
fi
if [ -z "${lan_ip:-}" ]; then
  lan_ip="localhost"
fi

cat <<EOF

Redline Studio is up.
  Open: http://${lan_ip}:8080

First run:
  1. Create your voice. Voice creation needs an NVIDIA GPU and the
     NVIDIA Container Runtime installed on this host.
  2. Approve the voice, then create your first video.
EOF
