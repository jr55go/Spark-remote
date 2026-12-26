#!/usr/bin/env bash
# Start a loopback-only SearXNG instance for Spark Remote web search.
set -euo pipefail

CONFIG_DIR="${HOME}/.config/spark-remote/searxng"
SETTINGS_FILE="${CONFIG_DIR}/settings.yml"
CONTAINER_NAME="spark-searxng"
IMAGE_NAME="searxng/searxng:latest"
HOST_BIND="127.0.0.1:8888:8080"
SEARCH_URL="http://127.0.0.1:8888/search?q=test&format=json"

need_cmd() {
  command -v "$1" >/dev/null 2>&1
}

if ! need_cmd docker; then
  echo "Docker is required to run local SearXNG. Install Docker and re-run scripts/setup-searxng.sh." >&2
  exit 1
fi

if ! need_cmd curl; then
  echo "curl is required to verify SearXNG. Install curl and re-run scripts/setup-searxng.sh." >&2
  exit 1
fi

mkdir -p "${CONFIG_DIR}"

SECRET_KEY=""
if [[ -f "${SETTINGS_FILE}" ]]; then
  SECRET_KEY="$(python3 - "${SETTINGS_FILE}" <<'PY'
import pathlib, re, sys
text = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
match = re.search(r'secret_key:\s*["\']?([A-Za-z0-9_-]+)', text)
print(match.group(1) if match else "")
PY
)"
fi
if [[ -z "${SECRET_KEY}" ]]; then
  if need_cmd openssl; then
    SECRET_KEY="$(openssl rand -hex 32)"
  else
    SECRET_KEY="$(python3 - <<'PY'
import secrets
print(secrets.token_hex(32))
PY
)"
  fi
fi

cat > "${SETTINGS_FILE}" <<EOF
use_default_settings: true
server:
  secret_key: "${SECRET_KEY}"
  limiter: false
search:
  formats:
    - html
    - json
EOF

echo "==> Wrote ${SETTINGS_FILE}"

if docker ps -a --format '{{.Names}}' | grep -qx "${CONTAINER_NAME}"; then
  echo "==> Recreating existing container ${CONTAINER_NAME}"
  docker rm -f "${CONTAINER_NAME}" >/dev/null
fi

echo "==> Starting ${CONTAINER_NAME} on 127.0.0.1:8888"
docker run -d \
  --name "${CONTAINER_NAME}" \
  --restart unless-stopped \
  -p "${HOST_BIND}" \
  -v "${CONFIG_DIR}:/etc/searxng:rw" \
  "${IMAGE_NAME}" >/dev/null

echo "==> Waiting for SearXNG JSON search"
ok=0
for _ in $(seq 1 30); do
  if curl -sf "${SEARCH_URL}" >/dev/null; then
    ok=1
    break
  fi
  sleep 1
done

if [[ "${ok}" -ne 1 ]]; then
  echo "SearXNG did not become ready at ${SEARCH_URL}" >&2
  docker logs "${CONTAINER_NAME}" >&2 || true
  exit 1
fi

echo "SearXNG is ready."
echo "  Container: ${CONTAINER_NAME}"
echo "  Bind:      127.0.0.1:8888"
echo "  Verify:    curl -sf \"${SEARCH_URL}\""
echo "  Search:    python3 ~/.config/opencode/skills/web-search/search.py \"dgx spark unified memory\""
