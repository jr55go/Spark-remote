#!/usr/bin/env bash
# Fast DGX Spark diagnostics for the dgx-system-ops skill.
set -u

echo "=== host ==="
uname -a
hostname
date -Is

echo
echo "=== unified memory ==="
free -h

echo
echo "=== disk ==="
df -h

echo
echo "=== GPU ==="
if command -v nvidia-smi >/dev/null 2>&1; then
  nvidia-smi
else
  echo "nvidia-smi not found"
fi

echo
echo "=== Ollama models ==="
if command -v ollama >/dev/null 2>&1; then
  ollama list || true
  echo
  ollama ps || true
else
  echo "ollama not found"
fi

echo
echo "=== Docker ==="
if command -v docker >/dev/null 2>&1; then
  docker ps || true
else
  echo "docker not found"
fi

echo
echo "=== systemd user services ==="
if command -v systemctl >/dev/null 2>&1; then
  systemctl --user --no-pager --full status opencode.service spark-remote.service || true
else
  echo "systemctl not found"
fi

echo
echo "=== bridge health ==="
if command -v curl >/dev/null 2>&1; then
  if [[ -n "${BRIDGE_TOKEN:-}" ]]; then
    curl -sS --max-time 3 -H "Authorization: Bearer ${BRIDGE_TOKEN}" http://127.0.0.1:8787/api/health || echo "bridge not reachable"
  else
    curl -sS --max-time 3 http://127.0.0.1:8787/api/health || echo "bridge not reachable"
  fi
  echo
else
  echo "curl not found"
fi
