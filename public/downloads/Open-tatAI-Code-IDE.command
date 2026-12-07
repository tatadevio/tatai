#!/bin/bash
# Fixes macOS Gatekeeper "Not Opened" / "can't be opened" for unsigned builds.
set +e
DIR="$(cd "$(dirname "$0")" && pwd)"
APP=""
for candidate in \
  "$DIR/tatAI Code IDE.app" \
  "/Applications/tatAI Code IDE.app" \
  "$HOME/Applications/tatAI Code IDE.app" \
  "$HOME/Downloads/tatAI Code IDE.app"
do
  if [ -d "$candidate" ]; then
    APP="$candidate"
    break
  fi
done

# Also find nested unzip folders
if [ -z "$APP" ]; then
  FOUND="$(find "$DIR" "$HOME/Downloads" -maxdepth 3 -type d -name 'tatAI Code IDE.app' 2>/dev/null | head -1)"
  if [ -n "$FOUND" ]; then
    APP="$FOUND"
  fi
fi

if [ -z "$APP" ] || [ ! -d "$APP" ]; then
  osascript <<'EOF'
display dialog "Could not find tatAI Code IDE.app.

1) Unzip the download
2) Drag tatAI Code IDE.app into Applications
3) Run this Open-.command again" buttons {"OK"} default button 1 with title "tatAI Code IDE"
EOF
  exit 1
fi

# Copy to Applications if still in Downloads / ZIP folder
DEST="/Applications/tatAI Code IDE.app"
if [[ "$APP" != "$DEST" ]]; then
  rm -rf "$DEST"
  ditto "$APP" "$DEST"
  APP="$DEST"
fi

# Strip quarantine (this is what triggers “Apple could not verify…”)
xattr -cr "$APP" 2>/dev/null
find "$APP" -print0 2>/dev/null | xargs -0 xattr -d com.apple.quarantine 2>/dev/null

# Ad-hoc re-sign (universal merge breaks signatures)
codesign --force --deep --sign - "$APP" 2>/dev/null

# Open without Gatekeeper UI when possible
open "$APP"
OPEN_OK=$?

if [ $OPEN_OK -ne 0 ]; then
  osascript <<EOF
display dialog "macOS still blocked the app.

Do this once:
1) System Settings → Privacy & Security
2) Scroll down to the message about tatAI Code IDE
3) Click “Open Anyway” → Open

App path:
$APP" buttons {"Open Settings", "OK"} default button 1 with title "tatAI Code IDE"
EOF
  if [ "$?" -eq 0 ]; then
    open "x-apple.systempreferences:com.apple.preference.security"
  fi
fi

osascript -e 'display notification "tatAI Code IDE should be opening…" with title "tatAI Code IDE"'
exit 0
