#!/usr/bin/env bash
export PATH="$HOME/.local/bin:$HOME/.local/lib/nodejs/node-v22.11.0-linux-x64/bin:$PWD/bin:$PATH"
PORT="${PORT:-3000}"
if [ ! -f "${AETHER_PROFILE:-$HOME/.aether-mirror}/localhost.pem" ] || [ ! -f "${AETHER_PROFILE:-$HOME/.aether-mirror}/localhost-key.pem" ]; then
  echo "Secure Mode is preparing its local certificate..."
  npm run setup:tls || exit 1
fi
echo ""
echo "========================================================"
echo "  🚀 Starting Android Web Mirror"
echo "  Open your browser at: https://127.0.0.1:${PORT}"
echo "========================================================"
echo ""
npm start
