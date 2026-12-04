#!/bin/zsh
set -euo pipefail

COMFY_PID="/tmp/posewear-comfyui.pid"
PW_PID="/tmp/posewear-preview.pid"

stop_service() {
  local name="$1" port="$2" pidfile="$3"
  local stopped=0

  if [ -f "$pidfile" ]; then
    local pid
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      stopped=1
    fi
    rm -f "$pidfile"
  fi

  local pids
  pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN -P -n 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    echo "$pids" | xargs kill 2>/dev/null || true
    stopped=1
  fi

  if [ "$stopped" -eq 1 ]; then
    echo "✓ Đã dừng $name (port $port)"
  else
    echo "• $name (port $port) hiện không chạy"
  fi
}

echo "=== Dừng PoseWear + ComfyUI ==="
stop_service "PoseWear" 8787 "$PW_PID"
stop_service "ComfyUI" 8188 "$COMFY_PID"
echo ""
echo "Hoàn tất. Bạn có thể đóng cửa sổ này."
