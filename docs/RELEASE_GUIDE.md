# NOXXIN AI Desktop v2.1.0 — Release Guide

This guide covers building, staging standalone runtimes, signing, and distributing the NOXXIN AI Desktop v2.1.0 Sovereign Edition for Windows, Linux, and macOS.

---

## Prerequisites

### Windows (Local Build)
- **Visual Studio 2022 Build Tools** with **C++ Desktop Development** workload (provides `link.exe` for MSVC)
- **Rust stable** (`rustup default stable-msvc`)
- **Node.js 22+** and **npm**
- **WebView2 Runtime** (pre-installed on Windows 10/11)

### Linux (Local Build)
- **Rust stable**
- **Node.js 22+** and **npm**
- **WebKitGTK 4.1**: `sudo apt-get install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev`

### macOS (Local Build)
- **Rust stable**
- **Node.js 22+** and **npm**
- **Xcode Command Line Tools** (`xcode-select --install`)

---

## Local Build Commands

### 1. Standalone Windows Installer Build (Bundled Node + NSIS `.exe` + MSI)

```powershell
# From repository root
npm.cmd run desktop:build
```

This runs:
1. `npm run build` — compiles TypeScript core to `dist/`
2. `node scripts/stage-desktop-resources.cjs --bundle-node` — stages `dist/src/`, `skills/`, portable `runtime/node.exe`, and `sidecar-manifest.json` (`"bundledNode": true`) into `desktop/src-tauri/resources/sidecar/` with zero secrets
3. `npm --prefix desktop run build` — builds React frontend (`tsc --noEmit && vite build`) to `desktop/dist/`
4. `tauri build` — compiles Rust, bundles sidecar + Node runtime resources, and creates `.exe` (NSIS `currentUser`) and `.msi` installers

**Output:**
- `desktop/src-tauri/target/release/bundle/nsis/NOXXIN AI_2.1.0_x64-setup.exe`
- `desktop/src-tauri/target/release/bundle/msi/NOXXIN AI_2.1.0_x64.msi`

To test standalone staging without compiling Rust:

```powershell
npm.cmd run desktop:stage:standalone
```

### 2. Development Build (No Installer)

```powershell
npm.cmd run tauri:dev
```

### 3. Linux / macOS Builds

```bash
# Stage compiled sidecar + bundled Node runtime first
npm run desktop:stage:standalone

# Linux (.deb + .AppImage)
APPIMAGE_EXTRACT_AND_RUN=1 npm run tauri:build -- --bundles deb,appimage

# macOS (.dmg)
npm run tauri:build -- --bundles dmg
```

---

## GitHub Actions Cloud Build & Automated Releases

The [`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml) workflow runs on GitHub-hosted runners (`windows-latest`, `ubuntu-latest`, `macos-latest`) where native linkers (`link.exe`, GCC, Xcode) are pre-installed.

### Trigger a Release

1. **Push a version tag (automatically builds & attaches installers to GitHub Releases):**
   ```bash
   git tag v2.1.0
   git push origin v2.1.0
   ```

2. **Or run manually via Actions UI:**
   - Go to **Actions → Desktop Release → Run workflow**
   - Select `release_channel`: `stable` or `beta`

### Pipeline Gates

1. **`verify-core` (`ubuntu-latest`, `contents: read`):** Runs Root `typecheck` / `build` / `test`, Desktop `typecheck` / `test` / `build`, and zero-`FakeProvider` / zero-`innerHTML` / zero-`allow-scripts` scans.
2. **`build-desktop` (`windows-latest`, `ubuntu-latest`, `macos-latest`, `contents: read`):** Runs `npm run build`, `npm run desktop:stage:standalone` (`--bundle-node`), `cargo check`, `cargo test`, and `tauri-apps/tauri-action@v0` (`projectPath: desktop`) with OS-specific `--bundles` (`nsis,msi` | `deb,appimage` | `dmg`).
3. **`create-release` (tag `v*` only, `contents: write`):** Downloads all 3 OS artifact bundles and publishes the GitHub Release via `softprops/action-gh-release@v2`.

### Workflow Artifacts

- `noxxin-ai-windows` — `.exe` (NSIS) and `.msi` (with bundled `node.exe`)
- `noxxin-ai-linux` — `.deb` and `.AppImage` (with bundled `node`)
- `noxxin-ai-macos` — `.dmg` (with bundled `node`)

---

## Updater Signing (Ed25519) & Windows Authenticode

### Ed25519 Updater Keys (Optional)

```bash
cargo install tauri-cli
tauri signer generate -w ~/.tauri/nox-ai-signing.key
```

Store `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in **GitHub Repository Settings → Secrets → Actions**. Unsigned builds succeed cleanly when these secrets are omitted.

### Windows Authenticode (Optional)

For SmartScreen reputation on public Windows releases, sign `NOXXIN AI_2.1.0_x64-setup.exe` with an Authenticode certificate using `signtool`:

```powershell
signtool sign /fd sha256 /tr http://timestamp.digicert.com /td sha256 /a "desktop\src-tauri\target\release\bundle\nsis\NOXXIN AI_2.1.0_x64-setup.exe"
```

---

## Clean VM QA Checklist

Run on a fresh Windows 10/11 VM (without Node.js pre-installed):

- [ ] Run `NOXXIN AI_2.1.0_x64-setup.exe` — installs cleanly under `%LOCALAPPDATA%\NOXXIN AI\` with no UAC prompt
- [ ] Launch NOXXIN AI — bundled `sidecar/runtime/node.exe` spawns silently (no flashing console window) and `/readyz` reports healthy (`10` skills)
- [ ] First-run **1-Click Sovereign Setup Wizard** opens with hardware summary; **Use Offline Tools Only** dismisses cleanly and persists across restart
- [ ] Verify all 7 hubs (`Ctrl+1`..`Ctrl+7`): Command, Workspaces, Research, Studio, Developer, Memory, Labs & Control
- [ ] **Settings → Updates & Diagnostics → Export Redacted Diagnostics** writes `<app_data_dir>/diagnostics/noxxin-diagnostics-*.json` with secrets scrubbed
- [ ] **Right-click Tray → Quit** cleanly shuts down sidecar with zero orphan `node.exe` processes

---

## Troubleshooting

| Issue | Resolution |
|---|---|
| `link.exe not found` locally | Install Visual Studio Build Tools with C++ Desktop Development, or tag `v2.1.0` to build on GitHub Actions |
| `cargo check` fails on Windows | Ensure `rustup default stable-msvc` |
| Sidecar fails to start | Check `%LOCALAPPDATA%\NOXXIN AI\logs\noxxin-desktop.log` |
| SmartScreen warning on unsigned `.exe` | Click **More info → Run anyway** (or sign with Authenticode certificate) |
| AppImage fails on headless Linux container | Set `APPIMAGE_EXTRACT_AND_RUN=1` (already configured in CI) |

---

## Links

- **Repository:** [https://github.com/Noxxin-coder/Nox-AI](https://github.com/Noxxin-coder/Nox-AI)
- **Releases:** [https://github.com/Noxxin-coder/Nox-AI/releases](https://github.com/Noxxin-coder/Nox-AI/releases)
- **Issues:** [https://github.com/Noxxin-coder/Nox-AI/issues](https://github.com/Noxxin-coder/Nox-AI/issues)
