#!/bin/bash
# Build a notarized-ready Alfred.app for this Mac.
#
# The app is the menu-bar server plus a Talk and Settings window.
# It keeps the Desktop Client ID already in this repo's data/ directory,
# and reads API keys from the repo .env into the Keychain and
# ~/Library/Application Support/Alfred/env.
#
# Notarization runs only when a Developer ID Application certificate is
# available and NOTARY_KEYCHAIN_PROFILE is set. An Apple Development
# certificate still produces an app this Mac can open.
#
#   make mac-app
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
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
STAGE="$ROOT/dist/mac-app-stage"
APP="$STAGE/Alfred.app"
OUT="$ROOT/dist/Alfred"
SUPPORT="$HOME/Library/Application Support/Alfred"
ENTITLEMENTS="$ROOT/apps/mac-app/Alfred.entitlements"

rm -rf "$STAGE"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/server" "$APP/Contents/Resources/helpers"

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
  --filter "@alfred/provider-local" \
  run build
pnpm --filter @alfred/provider-apple-stt run build:native || echo "  (Apple STT helper build failed)"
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

if [[ -d "$ROOT/packages/provider-apple-stt/bin/AlfredAppleSTT.app" ]]; then
  for dest in desktop voice; do
    target="$APP/Contents/Resources/server/$dest/node_modules/@alfred/provider-apple-stt/bin"
    if [[ -d "$APP/Contents/Resources/server/$dest/node_modules/@alfred/provider-apple-stt" ]]; then
      mkdir -p "$target"
      rm -rf "$target/AlfredAppleSTT.app"
      cp -R "$ROOT/packages/provider-apple-stt/bin/AlfredAppleSTT.app" "$target/AlfredAppleSTT.app"
    fi
  done
fi

echo "→ calendar and reminders helpers"
swiftc -O -framework EventKit -framework AppKit \
  -o "$APP/Contents/Resources/helpers/calendar-helper" \
  "$ROOT/packages/calendar-gateway/native/main.swift"
mkdir -p "$APP/Contents/Resources/helpers/CalendarHelper.app/Contents/MacOS"
mv "$APP/Contents/Resources/helpers/calendar-helper" \
  "$APP/Contents/Resources/helpers/CalendarHelper.app/Contents/MacOS/calendar-helper"
cp "$ROOT/packages/calendar-gateway/native/CalendarHelper.app/Contents/Info.plist" \
  "$APP/Contents/Resources/helpers/CalendarHelper.app/Contents/Info.plist"

swiftc -O -framework EventKit -framework AppKit \
  -o "$APP/Contents/Resources/helpers/reminders-helper" \
  "$ROOT/packages/reminders-gateway/native/main.swift"
mkdir -p "$APP/Contents/Resources/helpers/RemindersHelper.app/Contents/MacOS"
mv "$APP/Contents/Resources/helpers/reminders-helper" \
  "$APP/Contents/Resources/helpers/RemindersHelper.app/Contents/MacOS/reminders-helper"
cp "$ROOT/packages/reminders-gateway/native/RemindersHelper.app/Contents/Info.plist" \
  "$APP/Contents/Resources/helpers/RemindersHelper.app/Contents/Info.plist"

echo "→ bundle Node $NODE_VERSION ($NODE_ARCH)"
curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-darwin-$NODE_ARCH.tar.gz" -o "$STAGE/node.tar.gz"
tar -xzf "$STAGE/node.tar.gz" -C "$STAGE"
mv "$STAGE/node-$NODE_VERSION-darwin-$NODE_ARCH" "$APP/Contents/Resources/node"
rm "$STAGE/node.tar.gz"

cp "$ROOT/apps/mac-app/Info.plist" "$APP/Contents/Info.plist"
cp "$ROOT/apps/mac-app/README-owner.txt" "$APP/Contents/Resources/README.txt"

echo "→ compile menu bar"
swiftc -parse-as-library -O -target "${ARCH}-apple-macosx13.0" \
  -o "$APP/Contents/MacOS/Alfred" \
  "$ROOT/apps/mac-app/AlfredApp.swift" \
  -framework SwiftUI -framework AppKit -framework ServiceManagement -framework WebKit -framework Security

echo "→ this Mac's identity and keys"
mkdir -p "$SUPPORT"
if [[ -f "$ROOT/data/desktop-client/identity.json" ]]; then
  printf '%s\n' "$ROOT/data" > "$SUPPORT/data-root"
  echo "  data root → $ROOT/data"
else
  rm -f "$SUPPORT/data-root"
  echo "  no existing identity; the app will create one in Application Support"
fi

if [[ -f "$ROOT/.env" ]]; then
  umask 077
  ENV_OUT="$SUPPORT/env"
  : > "$ENV_OUT"
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    line="${line#export }"
    key="${line%%=*}"
    value="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "$key" == "HOST" || "$key" == "PORT" || "$key" == "ALFRED_DATA_ROOT" || "$key" == "NODE_ENV" ]] && continue
    if [[ "$value" == \"*\" && "$value" == *\" ]]; then
      value="${value:1:${#value}-2}"
    fi
    [[ -z "$key" || -z "$value" ]] && continue
    printf '%s=%s\n' "$key" "$value" >> "$ENV_OUT"
  done < "$ROOT/.env"
  chmod 600 "$ENV_OUT"
  echo "  stored keys in Application Support/Alfred/env"
fi

IDENTITY="${CODESIGN_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
  IDENTITY="$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application:.*\)"/\1/p' | head -1)"
fi
if [[ -z "$IDENTITY" ]]; then
  IDENTITY="$(security find-identity -v -p codesigning | sed -n 's/.*"\(Apple Development:.*\)"/\1/p' | head -1)"
fi
if [[ -z "$IDENTITY" ]]; then
  IDENTITY="-"
fi

echo "→ sign ($IDENTITY)"
sign_one() {
  codesign --force --options runtime --timestamp=none --entitlements "$ENTITLEMENTS" --sign "$IDENTITY" "$1" >/dev/null
}
while IFS= read -r -d '' bin; do
  sign_one "$bin" || true
done < <(find "$APP/Contents" -type f \( -name "*.dylib" -o -name "*.node" -o -name "*.so" \) -print0)
sign_one "$APP/Contents/Resources/node/bin/node"
sign_one "$APP/Contents/Resources/helpers/CalendarHelper.app/Contents/MacOS/calendar-helper"
sign_one "$APP/Contents/Resources/helpers/RemindersHelper.app/Contents/MacOS/reminders-helper"
sign_one "$APP/Contents/Resources/helpers/CalendarHelper.app"
sign_one "$APP/Contents/Resources/helpers/RemindersHelper.app"
if [[ -d "$APP/Contents/Resources/server/desktop/node_modules/@alfred/provider-apple-stt/bin/AlfredAppleSTT.app" ]]; then
  sign_one "$APP/Contents/Resources/server/desktop/node_modules/@alfred/provider-apple-stt/bin/AlfredAppleSTT.app"
fi
sign_one "$APP/Contents/MacOS/Alfred"
codesign --force --options runtime --timestamp=none --entitlements "$ENTITLEMENTS" --sign "$IDENTITY" "$APP"

mkdir -p "$OUT"
rm -rf "$OUT/Alfred.app"
mv "$APP" "$OUT/Alfred.app"
cp "$ROOT/apps/mac-app/README-owner.txt" "$OUT/README.txt"
rm -rf "$STAGE"

if [[ "$IDENTITY" == Developer\ ID\ Application:* && -n "${NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
  echo "→ notarize"
  ZIP="$ROOT/dist/Alfred-notarize.zip"
  ditto -c -k --keepParent "$OUT/Alfred.app" "$ZIP"
  xcrun notarytool submit "$ZIP" --keychain-profile "$NOTARY_KEYCHAIN_PROFILE" --wait
  xcrun stapler staple "$OUT/Alfred.app"
  rm -f "$ZIP"
else
  echo "→ notarization skipped"
  echo "  A Developer ID Application certificate and NOTARY_KEYCHAIN_PROFILE are required"
  echo "  before Gatekeeper will open this app on a Mac that is not yours."
fi

DMG="$ROOT/dist/Alfred.dmg"
rm -f "$DMG"
hdiutil create -volname Alfred -srcfolder "$OUT" -ov -format UDZO "$DMG" >/dev/null
echo "Wrote $OUT/Alfred.app"
echo "Wrote $DMG"
echo "Quit any pnpm desktop already using port 3000, then open Alfred.app."
