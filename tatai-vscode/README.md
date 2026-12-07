# tatAI Code Agent — VS Code Extension

**Track A** toward a Cursor-class IDE: run the tatAI agent **inside VS Code / Code-OSS** now.  
Later, bundle this extension into a branded **Code-OSS fork** (see `docs/TATAI-CODE-OSS-FORK-PLAN.md`).

## What you get today

- Activity bar **tatAI → Agent** webview  
- Agent loop calling `https://www.tatai.cloud/api/agent/step`  
- Workspace tools: list / read / search / create / apply_patch (VS Code FS APIs)  

## Setup

```bash
cd tatai-vscode
npm install
npm run compile
```

### Run in Extension Development Host

1. Open the **kimik1** repo in VS Code / Cursor  
2. Open `tatai-vscode` compile output is ready (`npm run compile`)  
3. Run **Extensions: Launch** using `.vscode/launch.json` in this folder,  
   or from kimik1 root: start debug **“Run tatAI Extension”** if launch config is picked up  
4. In the new window: **File → Open Folder** (a test project)  
5. Command Palette → **tatAI: Set Auth Token** (Firebase ID token from a logged-in tatai.cloud session)  
6. Click the tatAI icon in the activity bar → type a task → **Run Agent**

## Commands

| Command | Purpose |
|---------|---------|
| `tatAI: Open Agent` | Focus the Agent view |
| `tatAI: Set Auth Token` | Store Firebase ID token (dev) |
| `tatAI: Set API Base URL` | Default `https://www.tatai.cloud` |

## Next (roadmap)

1. Proper Sign-in (OAuth / device flow) — no pasted tokens  
2. Accept/Reject diff UI  
3. Port full tool set from `tatai-ide/electron/agent/`  
4. Extract shared `@tatai/agent-core`  
5. Bundle into Code-OSS fork as built-in extension  

## Package .vsix

```bash
npm install -g @vscode/vsce
npm run compile
npx vsce package --no-dependencies
```

Install: `code --install-extension tatai-code-agent-0.1.0.vsix`
