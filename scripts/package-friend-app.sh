#!/bin/bash
# Build a zip a friend can unzip and double-click.
# Your API keys stay in the broker you run. They are not copied into the zip.
#
#   BROKER_URL=https://your-tunnel.example pnpm friend-zip
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BROKER_URL="${BROKER_URL:-}"
if [[ -z "$BROKER_URL" ]]; then
  echo "Set BROKER_URL to the address friends will use to reach the broker you run."
  echo "Example: BROKER_URL=https://alfred.example.com pnpm friend-zip"
  exit 1
fi

ARCH="$(uname -m)"
case "$ARCH" in
  arm64) NODE_ARCH="arm64" ;;
  x86_64) NODE_ARCH="x64" ;;
  *)
    echo "Unsupported architecture: $ARCH"
    exit 1
    ;;
esac

NODE_VERSION="v22.22.0"
STAGE="$ROOT/dist/friend-stage"
APP="$STAGE/Alfred.app"
OUT="$ROOT/dist/Alfred-friend"
ZIP="$ROOT/dist/Alfred-friend-$NODE_ARCH.zip"

rm -rf "$STAGE" "$OUT"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/server"

echo "→ build server"
cd "$ROOT"
pnpm --filter "@alfred/desktop-client" --filter "@alfred/voice-agent" --filter "@alfred/voice-client" \
  --filter "@alfred/memory" --filter "@alfred/agents" --filter "@alfred/briefing" \
  --filter "@alfred/calendar-gateway" --filter "@alfred/reminders-gateway" \
  --filter "@alfred/livekit" --filter "@alfred/core" --filter "@alfred/contracts" \
  --filter "@alfred/browser" --filter "@alfred/conversations" --filter "@alfred/elgato" \
  --filter "@alfred/persistence" --filter "@alfred/providers" --filter "@alfred/provider-openai" \
  --filter "@alfred/provider-xai" --filter "@alfred/provider-deepgram" \
  --filter "@alfred/provider-elevenlabs" --filter "@alfred/provider-apple-stt" \
  run build
pnpm --filter @alfred/voice-client run build:desktop

echo "→ assemble runtime"
pnpm --filter @alfred/desktop-client deploy --prod "$APP/Contents/Resources/server/desktop"
pnpm --filter @alfred/voice-agent deploy --prod "$APP/Contents/Resources/server/voice"
node "$ROOT/scripts/rewrite-alfred-exports.mjs" "$APP/Contents/Resources/server/desktop"
node "$ROOT/scripts/rewrite-alfred-exports.mjs" "$APP/Contents/Resources/server/voice"
mkdir -p "$APP/Contents/Resources/server/desktop/dist/ui"
cp -R "$ROOT/apps/desktop-client/src/ui/." "$APP/Contents/Resources/server/desktop/dist/ui/"
mkdir -p "$APP/Contents/Resources/server/voice-client"
cp -R "$ROOT/apps/voice-client/dist" "$APP/Contents/Resources/server/voice-client/dist"
rm -f "$APP/Contents/Resources/server/desktop/.env" "$APP/Contents/Resources/server/voice/.env"

echo "→ bundle Node $NODE_VERSION ($NODE_ARCH)"
curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-darwin-$NODE_ARCH.tar.gz" -o "$STAGE/node.tar.gz"
tar -xzf "$STAGE/node.tar.gz" -C "$STAGE"
mv "$STAGE/node-$NODE_VERSION-darwin-$NODE_ARCH" "$APP/Contents/Resources/node"
rm "$STAGE/node.tar.gz"

printf '%s\n' "$BROKER_URL" > "$APP/Contents/Resources/broker.url"
cp "$ROOT/apps/mac-app/Info.plist" "$APP/Contents/Info.plist"

echo "→ compile menu bar"
swiftc -parse-as-library -O -target "${ARCH}-apple-macosx13.0" \
  -o "$APP/Contents/MacOS/Alfred" \
  "$ROOT/apps/mac-app/AlfredApp.swift" \
  -framework SwiftUI -framework AppKit -framework ServiceManagement

codesign --force --sign "${CODESIGN_IDENTITY:--}" "$APP"

mkdir -p "$OUT"
mv "$APP" "$OUT/Alfred.app"
cp "$ROOT/apps/mac-app/README.txt" "$OUT/README.txt"
rm -rf "$STAGE"
ditto -c -k --keepParent "$OUT" "$ZIP"
echo "Wrote $ZIP"
echo "Run pnpm friend-broker, issue a code with pnpm friend-code -- Name, and send the zip plus that code."
