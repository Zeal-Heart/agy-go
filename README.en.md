<div align="center">

<img src="docs/assets/agy-go-banner.svg" alt="AGY Go" width="760">

# AGY Go

**Antigravity CLI Mobile Client & Phone Automation Companion (Ported from [ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go))**

[中文 README](README.md) · [Assets & Attribution (ASSETS.md)](ASSETS.md) · [AGPL-3.0 License](LICENSE)

</div>

---

> **License, Attribution & Asset Compliance**
>
> - **AGY Go** is an open-source derivative of **[ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go)** licensed under **GNU AGPL-3.0-or-later** ([LICENSE](LICENSE)).
> - All upstream brand marks, mascot sprites, and non-AGPL artwork listed in upstream `ASSETS.md` have been completely removed and replaced with original **AGY Go** graphics and the **Orbit Bot** pixel pet generated deterministically under AGPL-3.0 (see [ASSETS.md](ASSETS.md)).

## Architecture

`AGY Go` preserves the native Flutter chat UI, WebSocket mux transport (`/api/remote.mux`), workspace/session management, and Android Accessibility/Shizuku phone-control engine from `dsh-Go`, while replacing the DeepSeek backend with official **Antigravity CLI (`agy acp --stdio`)** via **`packages/agy-dsh-bridge`** (zero-dependency pure Node.js ESM gateway).

### Supported Modes

1. **Mode A — Android Connected to PC Antigravity Bridge**:
   - Run `agy-bridge` on Windows / macOS / Linux alongside your desktop Antigravity installation.
   - Connect over LAN / Tailscale or through the built-in SSH tunnel (`127.0.0.1:3080/?token=...`).
   - Supports multi-turn streaming thoughts & text, tool-call tracking, live permission approvals (`session/request_permission` <-> `$events` waterfall), model & thinking-level switching, and file uploads.
2. **Mode B — Standalone On-Device Android Runtime + Phone Control MCP**:
   - `runtime/build-agy-runtime.sh` bundles Ubuntu 24.04 (`arm64-v8a`), Node.js, Termux PRoot, official Antigravity Linux ARM64 CLI (`cli_linux_arm64.tar.gz`), and the `/usr/local/bin/dsh` compatibility shim.
   - `PhoneGuest.kt` automatically registers the phone-control stdio relay in `/root/.gemini/config/mcp_config.json`, and `GuestSetup.kt` writes mobile usage & `mcp__phone__*` guidance to `/root/.gemini/GEMINI.md`.

## Quick Start (Mode A: PC Bridge)

Prerequisites on your computer: **Node.js >= 20** and authenticated **Antigravity CLI (`agy`)**.

### Windows (PowerShell)

```powershell
# Localhost bind (for SSH tunnel mode):
.\start-agy-bridge.ps1

# LAN / Tailscale bind:
.\start-agy-bridge.ps1 -BindHost 0.0.0.0 -Port 3080
```

### Linux / macOS

```bash
bash start-agy-bridge.sh --host 0.0.0.0 --port 3080
```

The bridge outputs:

```text
dsh web: http://127.0.0.1:3080/?token=<token>
```

Open or connect with that URL and token in AGY Go (or open it directly in any desktop browser for the built-in AGY Go Web Console).

## Building the Android APK (Mode B)

### GitHub Actions Workflow (Recommended)

Trigger [.github/workflows/build-agy-apk.yml](.github/workflows/build-agy-apk.yml) via `workflow_dispatch` or push to `main`:
1. Runs `node --test packages/agy-dsh-bridge/test/*.test.mjs`.
2. Generates original AGY Go brand graphics, mipmaps, and Orbit Bot sprites (`tooling/generate_agy_assets.py` + `app/tool/make_brand_mark.py`).
3. Builds the `arm64-v8a` Antigravity + PRoot runtime (`bash runtime/build-agy-runtime.sh --abi arm64-v8a`).
4. Runs `flutter build apk --release --flavor arm64 --target-platform android-arm64` and uploads **`AGY-Go-arm64-v8a-release.apk`**.

### Local Linux Build

```bash
node --test packages/agy-dsh-bridge/test/*.test.mjs
python3 tooling/generate_agy_assets.py
python3 app/tool/make_brand_mark.py
python3 app/tool/l10n_merge.py --check
bash runtime/build-agy-runtime.sh --abi arm64-v8a
cd app
flutter pub get --enforce-lockfile
python3 tool/l10n_merge.py
flutter build apk --release --flavor arm64 --target-platform android-arm64
```
