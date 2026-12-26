#!/usr/bin/env bash
# Idempotent DGX Spark setup for Spark Remote + OpenCode.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_DIR="${HOME}/.config/spark-remote"
ENV_FILE="${CONFIG_DIR}/env"
SYSTEMD_DIR="${HOME}/.config/systemd/user"
ENABLE_TAILSCALE=0
SKIP_OPENCODE_INSTALL=0

usage() {
  cat <<'EOF'
Usage: scripts/setup-dgx-spark.sh [--tailscale] [--skip-opencode-install]

Installs or updates Spark Remote on Ubuntu ARM64 (DGX Spark):
  - Node.js 20+ if missing
  - OpenCode 2 if missing
  - npm dependencies and production build
  - ~/.config/spark-remote/env
  - systemd user services for OpenCode and the PWA bridge

Pass --tailscale to also run:
  tailscale serve --bg --https=443 http://127.0.0.1:8787
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tailscale) ENABLE_TAILSCALE=1; shift ;;
    --skip-opencode-install) SKIP_OPENCODE_INSTALL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

need_cmd() {
  command -v "$1" >/dev/null 2>&1
}

is_stock_spark_agents() {
  local file="$1"
  [[ -f "${file}" ]] || return 1
  # Keep user-customized instructions. Refresh only earlier stock Spark Remote copies.
  if grep -Fq "128 GB unified LPDDR5X" "${file}"; then
    return 1
  fi
  if grep -q "You are helping the owner of this DGX Spark" "${file}" \
    && grep -q "CHANGE_LOG.md" "${file}" \
    && grep -q "Never download a multi-GB model unless the user says yes" "${file}"; then
    return 0
  fi
  if grep -Fq "web-search/search.py" "${file}"; then
    return 1
  fi
  if grep -q "Never download a multi-GB model unless the user says yes" "${file}" \
    && grep -q "CHANGE_LOG.md" "${file}" \
    && grep -q "You are helping the owner of this DGX Spark" "${file}"; then
    return 0
  fi
  if grep -q "Never download a multi-GB model unless the user says yes" "${file}"; then
    return 1
  fi
  if grep -q "When asked to build or fix something, choose sensible defaults" "${file}" \
    && ! grep -q "Work as one unified Agent" "${file}"; then
    return 0
  fi
  if grep -q "Work as one unified Agent" "${file}" \
    && grep -q "You are helping the owner of this DGX Spark" "${file}" \
    && grep -q "Prefer small, reversible steps, and keep the project working." "${file}" \
    && ! grep -q "CHANGE_LOG.md" "${file}"; then
    local lines
    lines="$(wc -l < "${file}" | tr -d ' ')"
    [[ "${lines}" -le 20 ]]
    return
  fi
  return 1
}

echo "==> Checking host"
uname -a
if [[ "$(uname -m)" != "aarch64" && "$(uname -m)" != "arm64" ]]; then
  echo "Note: this machine is $(uname -m). The script still works, but DGX Spark is ARM64."
fi

if ! need_cmd node || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
  echo "==> Installing Node.js 22.x"
  if need_cmd apt-get; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    sudo apt-get install -y nodejs
  else
    echo "Install Node.js 20+ and re-run this script." >&2
    exit 1
  fi
fi

echo "==> Node $(node -v) / npm $(npm -v)"

if [[ "${SKIP_OPENCODE_INSTALL}" -eq 0 ]] && ! need_cmd opencode && [[ ! -x "${HOME}/.opencode/bin/opencode" ]]; then
  echo "==> Installing OpenCode 2"
  curl -fsSL https://opencode.ai/v2/install | bash
fi

export PATH="${HOME}/.opencode/bin:${PATH}"
if need_cmd opencode; then
  echo "==> OpenCode $(opencode --version || true)"
else
  echo "OpenCode is not on PATH yet. Add ${HOME}/.opencode/bin to PATH."
fi

echo "==> Installing npm dependencies and building"
cd "${ROOT}"
npm install
npm run build
python3 scripts/generate-icons.py >/dev/null || true

mkdir -p "${CONFIG_DIR}" "${SYSTEMD_DIR}" "${HOME}/.config/opencode"

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "==> Writing ${ENV_FILE}"
  PASSWORD="$(openssl rand -base64 24 | tr -d '\n')"
  cat > "${ENV_FILE}" <<EOF
OPENCODE_PASSWORD=${PASSWORD}
OPENCODE_USERNAME=opencode
OPENCODE_URL=http://127.0.0.1:4096
BRIDGE_HOST=127.0.0.1
BRIDGE_PORT=8787
BRIDGE_TOKEN=
VLLM_URL=http://127.0.0.1:8000
OLLAMA_URL=http://127.0.0.1:11434
SPARK_REMOTE_ROOT=${HOME}
STATIC_DIR=${ROOT}/web/dist
EOF
  chmod 600 "${ENV_FILE}"
else
  echo "==> Keeping existing ${ENV_FILE}"
  if ! grep -q '^STATIC_DIR=' "${ENV_FILE}"; then
    echo "STATIC_DIR=${ROOT}/web/dist" >> "${ENV_FILE}"
  fi
fi

write_opencode_config() {
  local dest="$1"
  local tags_json=""
  if need_cmd curl; then
    tags_json="$(curl -fsS --max-time 3 http://127.0.0.1:11434/api/tags || true)"
  fi
  OPENCODE_TAGS_JSON="${tags_json}" python3 - "${dest}" "${ROOT}/deploy/opencode.json.example" <<'PY'
import json
import os
import sys
import urllib.error
import urllib.request

dest, example_path = sys.argv[1], sys.argv[2]
with open(example_path, encoding="utf-8") as handle:
    config = json.load(handle)

def model_supports_tools(name: str) -> bool:
    payload = json.dumps({"name": name, "model": name}).encode("utf-8")
    request = urllib.request.Request(
        "http://127.0.0.1:11434/api/show",
        data=payload,
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=3) as response:
            body = json.loads(response.read().decode("utf-8") or "{}")
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ValueError):
        lowered = name.lower()
        return "deepseek-r1" not in lowered
    capabilities = body.get("capabilities") or []
    if isinstance(capabilities, list) and capabilities:
        return "tools" in [str(item).lower() for item in capabilities]
    return "deepseek-r1" not in name.lower()

models = []
raw = os.environ.get("OPENCODE_TAGS_JSON", "").strip()
if raw:
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        payload = {}
    for item in payload.get("models") or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or item.get("model") or "").strip()
        if name and name not in models:
            models.append(name)

ollama = config.setdefault("provider", {}).setdefault("ollama", {})
ollama["npm"] = "@ai-sdk/openai-compatible"
ollama["name"] = ollama.get("name") or "Ollama"
ollama["options"] = {"baseURL": "http://127.0.0.1:11434/v1"}
if models:
    ollama["models"] = {
        name: {"name": name, "tools": model_supports_tools(name)}
        for name in models
    }
    preferred = next((name for name in models if model_supports_tools(name)), models[0])
    config["model"] = f"ollama/{preferred}"
else:
    ollama.setdefault("models", config.get("provider", {}).get("ollama", {}).get("models") or {
        "qwen3-coder-next:latest": {"name": "qwen3-coder-next:latest", "tools": True}
    })
    config.setdefault("model", "ollama/qwen3-coder-next:latest")

config.setdefault("skills", [])

with open(dest, "w", encoding="utf-8") as handle:
    json.dump(config, handle, indent=2)
    handle.write("\n")
print(f"Wrote {dest} with {len(ollama.get('models') or {})} Ollama model(s).")
PY
}

OPENCODE_JSON="${HOME}/.config/opencode/opencode.json"
OPENCODE_JSONC="${HOME}/.config/opencode/opencode.jsonc"
if [[ ! -f "${OPENCODE_JSON}" && ! -f "${OPENCODE_JSONC}" ]]; then
  echo "==> Writing OpenCode config from installed Ollama models"
  if need_cmd python3; then
    write_opencode_config "${OPENCODE_JSON}"
  else
    echo "python3 is missing; installing the example OpenCode config."
    cp "${ROOT}/deploy/opencode.json.example" "${OPENCODE_JSON}"
  fi
elif [[ -f "${OPENCODE_JSON}" ]] && grep -q '"providers"' "${OPENCODE_JSON}" && ! grep -q '"npm"' "${OPENCODE_JSON}"; then
  echo "==> Replacing inert OpenCode providers/settings config with the working provider schema"
  if need_cmd python3; then
    write_opencode_config "${OPENCODE_JSON}"
  else
    cp "${ROOT}/deploy/opencode.json.example" "${OPENCODE_JSON}"
  fi
fi

AGENTS_FILE="${HOME}/.config/opencode/AGENTS.md"
if [[ ! -f "${AGENTS_FILE}" ]]; then
  echo "==> Installing plain-English OpenCode agent instructions"
  cp "${ROOT}/deploy/AGENTS.md.example" "${AGENTS_FILE}"
elif is_stock_spark_agents "${AGENTS_FILE}"; then
  echo "==> Updating stock Spark Remote agent instructions"
  cp "${ROOT}/deploy/AGENTS.md.example" "${AGENTS_FILE}"
fi

echo "==> Installing starter OpenCode skills"
mkdir -p "${HOME}/.config/opencode/skills"
if [[ -d "${ROOT}/deploy/skills" ]]; then
  for skill_dir in "${ROOT}/deploy/skills/"*; do
    [[ -d "${skill_dir}" && -f "${skill_dir}/SKILL.md" ]] || continue
    skill_name="$(basename "${skill_dir}")"
    dest="${HOME}/.config/opencode/skills/${skill_name}"
    if [[ ! -d "${dest}" ]]; then
      cp -a "${skill_dir}" "${dest}"
    else
      # Add missing helper files. The bridge upgrades unmodified starter files on startup.
      while IFS= read -r rel; do
        if [[ ! -e "${dest}/${rel}" ]]; then
          mkdir -p "$(dirname "${dest}/${rel}")"
          cp -a "${skill_dir}/${rel}" "${dest}/${rel}"
        fi
      done < <(cd "${skill_dir}" && find . -type f | sed 's|^\./||')
    fi
    find "${dest}" -type f \( -name '*.py' -o -name '*.sh' \) -exec chmod +x {} +
  done
fi

echo "==> Installing systemd user units"
sed "s|%h/src/spark-remote|${ROOT}|g; s|%h/.opencode/bin/opencode|${HOME}/.opencode/bin/opencode|g" \
  "${ROOT}/deploy/systemd/opencode.service" > "${SYSTEMD_DIR}/opencode.service"
sed "s|%h/src/spark-remote|${ROOT}|g" \
  "${ROOT}/deploy/systemd/spark-remote.service" > "${SYSTEMD_DIR}/spark-remote.service"

# Point WorkingDirectory at this clone even if it is not ~/src/spark-remote.
sed -i "s|^WorkingDirectory=.*|WorkingDirectory=${ROOT}|" "${SYSTEMD_DIR}/spark-remote.service"
sed -i "s|^ExecStart=.*|ExecStart=$(command -v node) ${ROOT}/server/dist/index.js|" "${SYSTEMD_DIR}/spark-remote.service"

systemctl --user daemon-reload
systemctl --user enable --now opencode.service spark-remote.service

if need_cmd loginctl; then
  sudo loginctl enable-linger "${USER}" || true
fi

echo
echo "Spark Remote is installed."
echo "  Bridge:  http://127.0.0.1:8787"
echo "  Health:  curl -s http://127.0.0.1:8787/api/health"
echo "  Logs:    journalctl --user -u opencode -u spark-remote -f"
echo
echo "Expose it privately over Tailscale HTTPS:"
echo "  tailscale serve --bg --https=443 http://127.0.0.1:8787"
echo "Then open the printed https://<spark>.<tailnet>.ts.net URL on your phone and Add to Home Screen."

if [[ "${ENABLE_TAILSCALE}" -eq 1 ]]; then
  if need_cmd tailscale; then
    echo "==> Enabling Tailscale Serve"
    tailscale serve --bg --https=443 http://127.0.0.1:8787
    tailscale serve status || true
  else
    echo "tailscale is not installed. Install it from https://tailscale.com/download and re-run with --tailscale." >&2
    exit 1
  fi
fi
