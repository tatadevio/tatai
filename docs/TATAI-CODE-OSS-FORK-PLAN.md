# tatAI → VS Code (Code-OSS) Fork Plan

**Goal:** Ship a Cursor-class shell by forking Microsoft’s open-source VS Code (`Code - OSS`), then embedding **tatAI Brain / Agent** + billing.

**Do not** replace the current Electron+Monaco app until the fork can: open a folder, run the agent, Accept/Reject edits, and sign in.

---

## Strategy (two tracks)

| Track | What | Why |
|-------|------|-----|
| **A. Extension first** (`tatai-vscode/`) | VS Code extension with Agent side panel | Fast iteration inside normal VS Code / Cursor / Code-OSS |
| **B. Product fork** (separate repo later) | Branded Code-OSS build | Real “tatAI Code IDE” like Cursor/Qoder |

Ship **A** now → prove agent UX → **B** bundles the same extension (or in-tree UI) as the default download.

---

## Phase 0 — Prerequisites

- [ ] Mac build machine with plenty of disk (VS Code build needs many GB)
- [ ] Node version matching upstream vscode docs for the tag you pin
- [ ] Python 3 + native build tools (Xcode CLT on Mac)
- [ ] Decide: **Open VSX** for extensions (don’t assume MS Marketplace)

---

## Phase 1 — Extension MVP (this repo: `tatai-vscode/`)

- [x] Scaffold extension + Agent webview
- [ ] Sign in via tatai.cloud (Firebase token)
- [ ] Run agent task against workspace (port tools from `tatai-ide/electron/agent/`)
- [ ] Show diff / Accept–Reject using VS Code SCM or custom diff
- [ ] Meter Pro / free limits via existing `/api/agent/*`
- [ ] Publish privately as `.vsix` for testers

**Success:** A developer installs the `.vsix` in VS Code and completes: open folder → ask agent → files change → review.

---

## Phase 2 — Fork Code-OSS (new repo recommended)

```bash
git clone https://github.com/microsoft/vscode.git tatai-code-oss
cd tatai-code-oss
git checkout <stable-tag>   # pin! e.g. 1.96.x — check current stable
```

### Branding checklist (`product.json` and related)

- [ ] `nameShort` / `nameLong` → tatAI Code IDE  
- [ ] `applicationName` → `tatai-code`  
- [ ] `dataFolderName` → `.tatai-code`  
- [ ] `urlProtocol` → `tatai-code`  
- [ ] Icons (tray, dock, win)  
- [ ] Welcome / release notes URLs → tatai.cloud/ide  
- [ ] Disable or replace Microsoft extension gallery → Open VSX or none  

### Build (Mac example — follow upstream README for exact commands)

- [ ] `yarn` / npm install per upstream  
- [ ] Compile watch / run OSS build  
- [ ] Produce Darwin arm64 + x64 or universal  
- [ ] Ad-hoc or Developer ID sign + notarize (Gatekeeper)  

### Bundle Agent

- [ ] Ship `tatai-vscode` as a **built-in** extension, or  
- [ ] In-tree chat UI that calls the same agent services  

---

## Phase 3 — Cutover

- [ ] `/ide` download points to Code-OSS build  
- [ ] Keep Monaco app as “Legacy” for one release if needed  
- [ ] Same account / Pro $15 / meter  

---

## What to port from `tatai-ide/`

| Keep / port | Drop as long-term shell |
|-------------|-------------------------|
| `electron/agent/*` (loop, tools, safety, ollama, brain) | Custom Monaco layout |
| Accept/Reject + pending edits idea | Rebuilding terminal/git |
| Firebase + PayPal + meter APIs | Homegrown extension host |
| Chat UX patterns | |

Agent core should become a **shared Node package** later (`@tatai/agent-core`) used by:

1. Current Electron IDE  
2. VS Code extension  
3. Code-OSS fork  

---

## Licensing / legal (read before shipping)

- VS Code source is MIT; **product** restrictions differ for Marketplace & trademarks  
- Don’t call it “VS Code” or use Microsoft logos  
- Prefer **Open VSX** or first-party extensions only at launch  
- Not legal advice — confirm with counsel if unsure  

---

## 90-day sketch

| Days | Focus |
|------|--------|
| 1–30 | Extension: login + agent edits + limits |
| 31–60 | Shared agent-core; harden tools; .vsix beta |
| 61–90 | First branded Code-OSS Mac build + signed ZIP on /ide |

---

## Related

- Current Mac product: `tatai-ide/`  
- Extension scaffold: `tatai-vscode/`  
- Agent MVP DoD: `docs/TATAI-CODE-AGENT-MVP-DOD.md`  
