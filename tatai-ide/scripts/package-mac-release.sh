#!/bin/bash
# Build universal Mac app, ad-hoc resign AFTER merge, ship public ZIP.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$ROOT/.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "require('./package.json').version")"
echo "==> Building UI + universal app (v${VERSION})…"
npm run ui:build
SIGN_ARGS=()
if ! security find-identity -v -p codesigning | grep -q "Developer ID Application: TATADEV"; then
  echo "WARNING: no 'Developer ID Application: TATADEV' cert in keychain — building unsigned."
  SIGN_ARGS=(-c.mac.identity=null)
fi
npx electron-builder --mac --universal "${SIGN_ARGS[@]}"

APP="$ROOT/dist/mac-universal/tatAI Code IDE.app"
if [ ! -d "$APP" ]; then
  echo "ERROR: app not found at $APP"
  exit 1
fi

# With a "Developer ID Application" cert + Apple notary credentials
# (APPLE_API_KEY/APPLE_API_KEY_ID/APPLE_API_ISSUER or
#  APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID), electron-builder
# signs and notarizes: no Gatekeeper warning, and the DMG is the download.
if xcrun stapler validate "$APP" >/dev/null 2>&1; then
  echo "==> Signed + notarized ✓"
  DMG="$ROOT/dist/tatAI-Code-IDE-mac.dmg"
  mkdir -p "$REPO/public/downloads"
  cp "$DMG" "$REPO/public/downloads/tatAI-Code-IDE-mac.dmg"
  cp "$ROOT/dist/tatAI-Code-IDE-mac.zip" "$REPO/public/downloads/tatAI-Code-IDE-mac.zip"
  echo "DONE v${VERSION} (notarized)"
  exit 0
fi

echo "WARNING: not notarized — users will see “Apple could not verify…”."
echo "==> Ad-hoc resign (post-universal)"
xattr -cr "$APP" || true
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"
codesign -dv --verbose=2 "$APP" 2>&1 | head -12

STAGE="$(mktemp -d)/release"
mkdir -p "$STAGE"
ditto "$APP" "$STAGE/tatAI Code IDE.app"
cp "$ROOT/build/Open-tatAI-Code-IDE.command" "$STAGE/Open-tatAI-Code-IDE.command"
chmod +x "$STAGE/Open-tatAI-Code-IDE.command"
cat > "$STAGE/README.txt" <<EOF
tatAI Code IDE v${VERSION} (Universal — Apple Silicon + Intel)

INSTALL
1. Drag "tatAI Code IDE.app" to Applications.
2. Double-click Open-tatAI-Code-IDE.command
   (clears quarantine + fixes signature — required on first launch).
3. If macOS still blocks: right-click the app → Open → Open.

If you see "The application can't be opened" — always use step 2.

Sign in with your tatAI account for Brain / OpenAI.
EOF

OUT_ZIP="$REPO/public/downloads/tatAI-Code-IDE-mac.zip"
mkdir -p "$REPO/public/downloads"
rm -f "$OUT_ZIP"
(cd "$STAGE" && zip -ry "$OUT_ZIP" "tatAI Code IDE.app" "Open-tatAI-Code-IDE.command" "README.txt")
cp "$ROOT/build/Open-tatAI-Code-IDE.command" "$REPO/public/downloads/Open-tatAI-Code-IDE.command"
chmod +x "$REPO/public/downloads/Open-tatAI-Code-IDE.command"
echo "tatAI Code IDE v${VERSION} — unzip and run Open-tatAI-Code-IDE.command if the app won't open." \
  > "$REPO/public/downloads/README.txt"

echo "==> ZIP ready: $OUT_ZIP ($(du -h "$OUT_ZIP" | awk '{print $1}'))"
unzip -l "$OUT_ZIP" | head -8
echo "DONE v${VERSION}"
