#!/bin/bash
# Update the kitchen screen on this computer and open it again.
set -euo pipefail

ROOT="${KDS_ROOT:-$HOME/Better Clover KDS}"
if [ ! -d "$ROOT/.git" ]; then
  echo "Could not find the kitchen project at: $ROOT"
  exit 1
fi

cd "$ROOT"
echo "Closing the kitchen window..."
pkill -f "Better Clover KDS/desktop/node_modules/electron" || true
sleep 1

echo "Pulling the latest code..."
git pull

echo "Building the kitchen screen..."
npm run export:web

echo "Clearing the saved page..."
rm -rf \
  "$HOME/.config/Better Clover KDS/Cache" \
  "$HOME/.config/Better Clover KDS/Code Cache" \
  "$HOME/.config/Better Clover KDS/GPUCache"

echo "Opening the kitchen screen..."
nohup ./desktop/node_modules/electron/dist/electron --no-sandbox ./desktop --windowed >/tmp/kds-electron.log 2>&1 &
echo "Done. Open Settings and confirm it says version 1.0.4."
