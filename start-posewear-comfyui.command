#!/bin/zsh
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

POSEWEAR_DIR="$(cd "$(dirname "$0")" && pwd)"
COMFY_DIR="/Users/jimmyhuynh/Development/antigravity/ComfyUI"
WORKFLOW_PATH="${POSEWEAR_COMFY_WORKFLOW:-$COMFY_DIR/workflows/posewear-flux2-klein-9b-kv-dynamic-api.json}"
WORKFLOW_3D_PATH="${POSEWEAR_COMFY_WORKFLOW_3D:-$COMFY_DIR/workflows/posewear-img2glb-hunyuan3d-v21-api.json}"

COMFY_LOG="/tmp/posewear-comfyui.log"
COMFY_PID="/tmp/posewear-comfyui.pid"
PW_LOG="/tmp/posewear-preview.log"
PW_PID="/tmp/posewear-preview.pid"

echo "=== Khởi động ComfyUI + PoseWear (2D FLUX.2 Klein 9B + 3D Hunyuan3D v2.1) ==="

# 1. Start ComfyUI if port 8188 is not listening
if lsof -iTCP:8188 -sTCP:LISTEN -P -n >/dev/null 2>&1; then
  echo "✓ ComfyUI đã đang chạy tại http://127.0.0.1:8188"
else
  echo "→ Đang khởi chạy ComfyUI..."
  (
    cd "$COMFY_DIR"
    nohup "$COMFY_DIR/venv/bin/python" main.py >"$COMFY_LOG" 2>&1 </dev/null &
    echo $! >"$COMFY_PID"
  )
  printf "  Đang chờ ComfyUI sẵn sàng"
  for i in {1..60}; do
    if curl -fsS http://127.0.0.1:8188/system_stats >/dev/null 2>&1; then
      echo " ✓"
      break
    fi
    printf "."
    sleep 1
    if [ "$i" -eq 60 ]; then
      echo ""
      echo "✗ ComfyUI khởi động quá lâu. Xem log tại: $COMFY_LOG"
      exit 1
    fi
  done
fi

# 2. Start PoseWear preview if port 8787 is not listening
OFFLINE_DIR=""
if [ -f "$POSEWEAR_DIR/local-cache/catalogs/poses.json" ]; then
  OFFLINE_DIR="$POSEWEAR_DIR/local-cache"
fi
if lsof -iTCP:8787 -sTCP:LISTEN -P -n >/dev/null 2>&1; then
  echo "✓ PoseWear đã đang chạy tại http://127.0.0.1:8787"
else
  echo "→ Đang khởi chạy PoseWear với workflow: $(basename "$WORKFLOW_PATH")"
  if [ -n "$OFFLINE_DIR" ]; then
    echo "  (Chế độ tài nguyên cục bộ: $OFFLINE_DIR)"
  fi
  (
    cd "$POSEWEAR_DIR"
    nohup env \
      POSEWEAR_LOCAL_ENGINE=comfyui \
      POSEWEAR_COMFY_WORKFLOW="$WORKFLOW_PATH" \
      POSEWEAR_COMFY_WORKFLOW_3D="$WORKFLOW_3D_PATH" \
      POSEWEAR_OFFLINE_DIR="$OFFLINE_DIR" \
      node scripts/preview.mjs >"$PW_LOG" 2>&1 </dev/null &
    echo $! >"$PW_PID"
  )
  printf "  Đang chờ PoseWear sẵn sàng"
  for i in {1..20}; do
    if curl -fsS -H "x-posewear-local: 1" http://127.0.0.1:8787/api/local/status >/dev/null 2>&1; then
      echo " ✓"
      break
    fi
    printf "."
    sleep 0.5
    if [ "$i" -eq 20 ]; then
      echo ""
      echo "✗ PoseWear khởi động lỗi. Xem log tại: $PW_LOG"
      exit 1
    fi
  done
fi

echo ""
echo "🎉 Sẵn sàng!"
echo "  • PoseWear Studio: http://127.0.0.1:8787/#studio"
echo "  • ComfyUI:         http://127.0.0.1:8188"
echo "  • Log ComfyUI:     $COMFY_LOG"
echo "  • Log PoseWear:    $PW_LOG"
echo ""

if [ "${NO_OPEN:-0}" != "1" ]; then
  open "http://127.0.0.1:8787/#studio"
fi
