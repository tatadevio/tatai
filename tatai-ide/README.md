# tatAI Code IDE (Mac)

Native Mac desktop IDE — branded **tatAI Code IDE** (not Electron).

## Features
- Welcome: Open project · Clone repo · SSH · GitHub · Recents
- Monaco editor, save to disk, integrated terminal
- Run JS/TS/Python/Go/shell from your workspace
- tatAI chat (same account as tatai.cloud)

## Develop
```bash
npm install
npm run dev          # Vite UI + Electron
# or
npm start            # build UI then Electron
```

## Ship Mac build
```bash
npm run dist
open "dist/mac-arm64/tatAI Code IDE.app"
```

ZIP: `dist/tatAI Code IDE-1.0.0-arm64-mac.zip`

> Always open the **packaged .app** (or Applications copy) for the tatAI dock icon and menu name. `electron .` alone can still show the stock Electron icon in dock during raw CLI runs.
