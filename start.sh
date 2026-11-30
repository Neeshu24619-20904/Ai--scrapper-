#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_PID=""

cleanup() {
  if [[ -n "$BACKEND_PID" ]] && kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo ""
    echo "[career-radar] Shutting down FastAPI backend (PID $BACKEND_PID)..."
    kill "$BACKEND_PID" 2>/dev/null || true
    wait "$BACKEND_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

echo "[1/3] Starting PostgreSQL (pgvector) on port 5433..."
if ! docker info >/dev/null 2>&1; then
  sudo service docker start >/dev/null
fi
docker compose -f "$ROOT_DIR/docker-compose.yml" up -d >/dev/null
until docker exec career-radar-db pg_isready -U radar -d career_radar >/dev/null 2>&1; do
  sleep 1
done

echo "[2/3] Starting FastAPI backend on http://127.0.0.1:8000..."
if curl -sf http://127.0.0.1:8000/profile >/dev/null 2>&1; then
  echo "      Backend already listening on port 8000."
else
  (
    cd "$ROOT_DIR/backend"
    exec .venv/bin/uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
  ) &
  BACKEND_PID=$!

  for _ in $(seq 1 30); do
    if curl -sf http://127.0.0.1:8000/profile >/dev/null 2>&1; then
      break
    fi
    if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
      echo "      ERROR: FastAPI exited unexpectedly."
      exit 1
    fi
    sleep 1
  done
fi

echo "[3/3] Launching Tauri v2 + Next.js..."
[[ -f "$HOME/.cargo/env" ]] && source "$HOME/.cargo/env"
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export LIBGL_ALWAYS_SOFTWARE=1
export NO_PROXY="127.0.0.1,localhost"
export no_proxy="127.0.0.1,localhost"

cd "$ROOT_DIR/frontend"
if [[ "${1:-}" == "--web" ]]; then
  npm run dev
else
  npm run tauri dev
fi
