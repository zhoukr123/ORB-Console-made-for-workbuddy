<div align="center">

# ORB Console

**A desktop AI employee that actually operates your computer.**

Say one sentence. It takes a screenshot, figures out where to click, clicks / types / scrolls for you, and hands back the whole process. A floating ball stays on your desktop and parks in the corner when you don't need it.

[简体中文](README.md) · [Download](#download) · [Guide](%E4%BD%BF%E7%94%A8%E8%AF%B4%E6%98%8E.md) · [What's new](docs/%E6%9B%B4%E6%96%B0%E8%AF%B4%E6%98%8E-v1.6.0.md) · [Roadmap](ROADMAP.md)

![platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D6)
![license](https://img.shields.io/badge/license-MIT-brightgreen)
![release](https://img.shields.io/github/v/release/zhoukr123/ORB-Console-made-for-workbuddy)
![stars](https://img.shields.io/github/stars/zhoukr123/ORB-Console-made-for-workbuddy)

<p align="center"><sub>Built for the WorkBuddy / CodeBuddy ecosystem · the background track calls your own local CodeBuddy CLI, no extra API key needed</sub></p>

</div>

![ORB Console](docs/icon/icon-256.png)

---

## What's new in v1.6.0

v1.6.0 closes out the changes landed since v1.5.0 (2026-11-09). Focus: **make the sprite-sheet pet animation correct**, **let the companion speak and decide on its own terms**, and **make the security and packaging claims true**.

| Area | In short |
| --- | --- |
| **Desktop pet** | Sprite-sheet ghosting (four hands in one frame) fixed at the decode layer; original artwork restored; animation-group switching works; frames play at full original timing with no truncation |
| **Companion** | Proactive speech no longer pitches capabilities or sits behind a fake gate; varied greetings; less robotic wording with length limits removed; persona switch updates mood immediately |
| **Operations** | Text-selection recognition and range fixes; "take a look" camera merged with device selection; background model switching and credit display corrected |
| **Security & packaging** | Credential redaction wired into logs / docs / receipts / argv; sprite atlas and Live2D licenses added to the package; VRM configs bundled but not auto-activated |
| **UI & taste** | Three taste knobs (layout variance / motion intensity / information density); first-run wizard optional components now describe newly landed capabilities |

Full item-by-item notes: [v1.6.0 release notes](docs/%E6%9B%B4%E6%96%B0%E8%AF%B4%E6%98%8E-v1.6.0.md).

---

## Safety first: it moves your mouse, so there is an emergency stop

| Mechanism | What it does |
| --- | --- |
| **Emergency stop** | `Ctrl + Alt + Backspace` or the red top-bar button. Foreground, background and queued tasks all stop; no new tasks until resumed |
| **Stop, don't kill** | The global pause blocks new jobs but does not hard-kill a running one — that would leave half state behind |
| **Permission tiers** | Read-only / workspace-writable / full access, saved per session. No visual loop without full access |
| **Capability clock** | Every side effect carries a capability checked before and after execution; stale instructions die on tier change |
| **Observation border** | A border highlights the window being operated |
| **Human confirmation** | Delete / pay / send and other irreversible actions require confirmation; browser writes require explicit `confirm` |
| **Token auth** | Every bridge endpoint requires a random `X-Orb-Token`; a random web page cannot drive your computer |
| **No credentials in logs** | One redaction policy shared by logs, generated docs and receipts; keys never go into argv |
| **No telemetry** | No outbound telemetry; the "machine telemetry" module is a read-only one-shot snapshot |
| **Local memory** | Long-term memory is a local JSON file; recall and compaction happen on this machine |

---

## Four tracks + one mode

| Track | What it does | Good for |
| --- | --- | --- |
| **Foreground** | Clicks, typing, shortcuts, scrolling, long-press, drag, screenshots | Opening apps, filling forms, organizing files |
| **Background** | Hands long jobs to a headless Agent; answers stream back as they grow | Reading codebases, writing long docs, batch jobs |
| **Vision** | Screenshot → vision model → action → screenshot loop | Software with no API, where you can only look |
| **Browser** | Drives tabs through an extension: read text, open, click, type, scroll — without touching the mouse | Research, scraping, web forms |
| **Team mode** | You talk to the orchestrator; it splits work among workers in parallel | Work that can be split into pieces |

All four tracks are chosen automatically from what you type — "open / type / click / press" goes to the foreground track, web tasks to the browser, long jobs to the background, and image understanding to vision. No manual channel switching. The slider above the input box controls **thinking depth** (auto / fast / balanced / deep), not the channel; `Ctrl + K` is only a function finder. Team mode is a separate top-bar switch, orthogonal to the tracks.

Vision coordinates use **per-mille (0–1000)** rather than pixels; supports `zoom` / `reset` and automatic fallback to a backup model.

---

## Browser fast lane: read a site without touching the mouse

Load `orb/browser-extension/` unpacked in your browser, and the panel talks straight to the tab: read page text, open pages, click, type, scroll.

Only a hardcoded whitelist of **17 commands** is accepted (8 read, 9 write). Writes require `params.confirm === true`. The `cua.*` / `cookie.*` families and `eval` / `upload` / `submit` / `script.execute` are always rejected. Reading a page does not create a tab group or leave a trace.

After changing or upgrading the extension, click "Reload" once at `chrome://extensions` — otherwise the browser keeps running the old in-memory script.

---

## Plugins: drop a package in

`pluginHost` defines the protocol; `pluginPack` / `pluginEcosystem` unpack local packages; `pluginMarket` is a read-only offline index; `pluginArtifactGate` validates plugin output before it counts as a result. Drop in a `.zip`, `plugin.json`, `SKILL.md`, a whole folder, or paste a manifest JSON. Plugin code is in-process JS built at compile time; network / disk / shell capabilities need explicit approval.

---

## Governance: four tiers, two orthogonal switches

| Tier | Team | Max | Governance |
| --- | --- | --- | --- |
| Normal (default) | off | off | none |
| Normal + Max | off | on | none (Max only raises single-agent concurrency) |
| Team (light) | on | off | light governance: cost routing / file channel / evidence / acceptance / collaboration rules |
| Team + Max (full) | on | on | light + heavy governance: independent review + multi-agent context |

Hard constraints live in code: no team means no team governance; Tier A is bound to team + Max, Tier B to team alone. Team mode is a task distribution mechanism, not a review switch.

---

## Automation: record once, then let events fire it

Pre-run checks (target window and anchor text still there), resume from checkpoint, versioned recipes with diff and rollback, a run ledger from real records (never padded with zeros), a recycle bin, classified errors with limited retries, and evidence-based result judgment.

---

## Storage: one root, by type and day

```
ORBStorage/
  recordings/  screenshots/  vidx/  exports/     ← artifacts: <type>/<date>/<name>
  archive/<date>/                                 ← archived
  logs/<date>/
  governance/  history/  misc/
```

Recordings land in `recordings/<date>/` after an atomic same-volume rename. First launch offers to migrate existing files — copy only, never delete, idempotent.

---

## Download

Each release ships **two editions**, identical in features; the only difference is whether a Python runtime (~115 MB) is bundled:

| Edition | Asset suffix | For | Requirement |
| --- | --- | --- | --- |
| **Full** (recommended) | `...-1.6.0-<timestamp>` (no suffix) | Clean machines, zero setup | No preinstalled Node / Python; double-click to run |
| **Slim** | `...-1.6.0-<timestamp>-slim` | Machines with Python already installed, save 45 MB | Python on system PATH; front channel needs one-time "Repair front channel" click to install windows-mcp |

Both editions come in three asset forms:

| Way | Notes |
| --- | --- |
| **Portable single `.exe`** | From [Releases](https://github.com/zhoukr123/ORB-Console-made-for-workbuddy/releases): grab the `-portable` / `-slim-portable` exe, double-click to run |
| **Setup `.exe`** | Same release: welcome → install settings → install → done |
| **Portable `.zip`** | Unzip and run the start script |
| **From source** | Node.js 22+, see below |

The portable exe self-extracts to `%LOCALAPPDATA%\ORBConsole` and starts — no install, no registry. The **Full** edition carries the Electron runtime, a bundled Python runtime, Node dependencies and an offline voice pack (360 pre-generated lines, no network needed); the **Slim** edition drops the bundled Python and is otherwise identical.

> **Slim front channel**: the bridge looks for Python in order `ORB_PY_EXE → ORB_BASE_PY → system PATH`. Once found, open "Settings → Channels" and click "Repair front channel" once — it installs windows-mcp and connects automatically. If no interpreter is found the button is disabled with a hint. Voice, vision, backend and native input are unaffected.

- Data dir: `%APPDATA%\ORB 控制台` (artifacts under `ORBStorage/`)
- Uninstall: run `卸载 ORB 控制台.cmd` in the same folder
- SmartScreen on first run: choose "More info → Run anyway" (releases are not signed yet)
- GitHub converts asset filenames to ASCII; the Chinese name appears in each asset's caption

### From source

```bat
npm install --prefix orb
npm install --prefix orb/desktop
:: then double-click 启动 ORB 控制台.cmd
```

### First use

1. **First-run wizard** — pops up once, checks all four channels for real and explains what is ready vs what needs your key / CLI / model import. Reopen from Settings → About.
2. **Configure the vision model** — Settings → Vision: base URL, model name, API key. A "selftest" preset is available without a key.
3. **Pick a permission tier** — workspace-writable for daily use.
4. **Just talk** — e.g. `open Notepad`, `take a screenshot`.
5. **Browser work** — load the extension, then `open example.com and save the page text as txt`.

---

## Features

| Feature | Notes |
| --- | --- |
| Floating ball | Always on top; hover to expand, click to pin, drag to reposition, edge-snap to a thin tab |
| Conversational control | Auto-routes to foreground / vision / background; web tasks go to the browser track |
| Browser channel | 17-command whitelist, confirm-gated writes, no tab-group side effects |
| Plugins | Installed / market tabs, search, enable / disable, self-check, uninstall, drag-and-drop install |
| Governance | Four tiers; light and heavy governance enabled separately |
| Team mode | Orchestrator-workers with deterministic validators; work is distributed |
| Automation ops | Pre-check, checkpoint resume, version / rollback, run ledger, recycle bin, classified retries |
| Storage root | `<type>/<date>/`, copy-only idempotent migration |
| Vision loop | Per-mille coordinates, zoom, backup model fallback |
| Selection tools | Toolbar on text selection; character-level brush selection |
| Voice input | Streaming transcription; pluggable browser speech or local Whisper |
| Recording | Native MP4; region presets (half screen / center / custom); floating control bar |
| Camera inset | Circle / rounded / square shapes, multiple aspect ratios, device selection |
| Screenshot | Calls your local Snipaste for selection and annotation; archives into the storage root |
| Tray resident | Left-click toggles the panel, right-click menu; no taskbar / Alt+Tab footprint |
| Workflow recording | Top-bar record button; replay / edit / AI-write in the workflow panel |
| Command palette | `Ctrl + K` to find and run a function |
| Settings | 11 sections: appearance / vision / voice / capture & record / automation / security / channels / storage / plugins / about / persona |
| Smart takeover | Vision model takes a few actions to get a replay back on track; backend owns the judgment |
| Five personas | Gentle guardian / energetic buddy / driven teammate / wise guide / playful tsundere; switching updates mood immediately |
| Companion layer | Self-decided proactive speech, varied greetings, less robotic wording, anti-confabulation, live lookup, layered memory, safe chart rendering |
| Taste knobs (v1.6.0) | Layout variance / motion intensity / information density, 1–10, saved locally |
| Desktop pet (v1.6.0) | Q-version / sprite sheet / 2.5D; sprite frames at full original timing, animation-group switching works |
| Custom model | Your own OpenAI-compatible endpoint can take over background tasks; deletable with CLI manifest cleanup |
| Token accounting | Status bar shows total tokens and companion line items; per-task credit popup |
| Streaming background | Answers fill into the bubble as the CLI writes |
| Offline voice pack | 360 pre-generated opus lines bundled (~9 MB), no network or quota |
| Two audio sources | Offline pack and generated speech are independent — keep only the offline pack to stay fully offline |
| Seven-layer memory | soul / user / rules always injected; project / fact / lesson / topic retrieved; auto-layering and compaction |
| Live lookup | Off by default, credentials never leak, failures never silently fall back to screenshots |
| Four themes | Deep space / Daylight / Aurora / custom wallpaper |
| First-run wizard | Checks four channels for real; optional-component notes cover ASR video indexing and CLI custom-model takeover; reopen from Settings → About |

### Two audio sources

| Offline pack | Generated speech | Lines in the pack | Lines not in the pack |
| --- | --- | --- | --- |
| on | on | offline | generated |
| on | **off** | offline | **silent** |
| off | on | generated | generated |
| off | off | silent | silent |

The second row is the real unlock: keep only the offline pack and never contact a network. Model-improvised lines are silent but still shown as text bubbles.

---

## Project layout

```
orb/
  bridge.mjs          HTTP bridge (port 19387): capability proxy, token auth, SSE
  pack.cjs            one-shot packaging: portable dir → zip → self-extracting exe / setup exe
  selftest.mjs        chain self-check
  test/               unit tests
  tools/              verification scripts
  browser-extension/  browser extension
  desktop/
    main.js           Electron main process
    panel.html / panel.css  panel view and theme tokens
    pluginSettings.js / automation.js
    browserHost.cjs   native messaging host
    memory.js         seven-layer memory
    anim/ anim-alt/   Q-version GIFs and sprite atlas (bundled)
    live2d/ anime25d/ Live2D runtime and 2.5D engine (bundled)
  native/
    src/orb-input.c   native mouse primitives
    src/orb-cap.c     native recording (DXGI desktop duplication → MP4)
asr/                  optional local Whisper service
```

---

## Self-check

```bat
node orb\selftest.mjs
node orb\selftest.mjs --full
node orb\tools\verify-all.mjs
```

Exit code 0 means all gates pass.

---

## Third-party components

This project ships **only self-written source, docs and build scripts** — no third-party proprietary software:

- **WorkBuddy / CodeBuddy CLI** is Tencent proprietary software. The background track calls your own locally installed CLI; neither the repo nor the release contains it.
- Selection / screenshot / window operations rely on MCP services you install yourself.
- Screenshots call your locally installed **Snipaste** (closed-source freeware); ORB only detects, launches and archives.
- Licenses and attributions: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

The bundled 360 voice lines are **new voices generated from abstract acoustic attributes** by an open-source speech model. They do not sample or clone any real person's recording, and are not an imitation of any character or voice actor.

> ORB refers to the floating-ball form. It is unrelated to DeepSeek Orb or any same-named product, and has no affiliation with Tencent WorkBuddy / CodeBuddy. This is an independent third-party work.

---

## Icon and signing

The app icon (rounded blue square with a white figure) is this project's own visual identity; no third-party product artwork is used. Source files: [`docs/icon/`](docs/icon/).

Releases are **not signed yet**, so Windows shows SmartScreen. Choose "More info → Run anyway". Signing tooling is ready and will be used once a trusted code-signing certificate is available. Signing does not affect functionality.

---

## FAQ

**Will it use my computer without me noticing?**
No. Without full access there is no vision loop, foreground actions show an observation border, and `Ctrl + Alt + Backspace` stops everything. Browser writes require explicit confirmation.

**Do I need CodeBuddy / WorkBuddy?**
Only for the background track. Foreground, vision, browser, recording and screenshots do not depend on it.

**Can I use it without a vision API key?**
Yes. Pick the "selftest" preset to run everything except the third-party endpoint.

**Does the browser channel create a tab group?**
No. Reading a page should not leave a trace in your UI.

**Can it speak offline?**
Yes. The offline pack has 360 lines and works immediately; generated speech is optional.

**Why is it sometimes silent when it "speaks"?**
Check "② Generated speech" under Settings → Persona → Voice. Turning it off means lines outside the offline pack are silent — the text bubble is still shown.

**Does memory compaction delete my data?**
No. Merged originals are marked "archived": out of recall and budget, but kept with reasons and physically cleaned only after 90 days. Rules / preferences / persona never participate.

**Why did the sprite pet have ghosting?**
Source WebP frames were flagged to blend with the previous frame, so old limb positions accumulated. v1.6.0 decodes each frame independently and plays the full frame table at original timing.

**Do Live2D / VRM models ship with the release?**
No — models are your own data. Live2D needs an imported character pack; VRM currently has an interface and config only, with no rendering promise. Q-version, sprite sheet and 2.5D work out of the box.

---

## Docs

| Doc | For |
| --- | --- |
| [使用说明.md](%E4%BD%BF%E7%94%A8%E8%AF%B4%E6%98%8E.md) | Users: UI, operations, FAQ, env vars, uninstall |
| [更新说明-v1.6.0.md](docs/%E6%9B%B4%E6%96%B0%E8%AF%B4%E6%98%8E-v1.6.0.md) | Users: what changed, what was fixed, upgrade notes |
| [更新说明-v1.5.0.md](docs/%E6%9B%B4%E6%96%B0%E8%AF%B4%E6%98%8E-v1.5.0.md) | Previous release (older ones under `docs/`) |
| [ROADMAP.md](ROADMAP.md) | Everyone: what's next |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Contributors: how to run and submit PRs |
| [SRC-INDEX.md](SRC-INDEX.md) | Developers: which root files are source vs runtime data |

---

## License

[MIT](LICENSE)
