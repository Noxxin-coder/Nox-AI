# NOXXIN AI Desktop v2.0.0 — Release Guide

This guide covers building, signing, and distributing the NOXXIN AI Desktop application for Windows, Linux, and macOS.

---

## Prerequisites

### Windows (Local Build)
- **Visual Studio 2022 Build Tools** with **C++ Desktop Development** workload (provides `link.exe` for MSVC)
- **Rust stable** (`rustup default stable`)
- **Node.js 22+** and **npm**
- **WebView2 Runtime** (usually pre-installed on Windows 10/11)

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

### 1. Full Windows Installer Build (NSIS + MSI)

```powershell
# From repository root
npm.cmd run desktop:build
```

This runs:
1. `npm run build` — compiles TypeScript core to `dist/`
2. `node scripts/stage-desktop-resources.cjs` — stages `dist/src/` + `skills/` into `desktop/src-tauri/resources/sidecar/`
3. `npm --prefix desktop run build` — builds React frontend to `desktop/dist/`
4. `tauri build` — compiles Rust, bundles sidecar resources, creates `.exe` (NSIS) and `.msi` installers

**Output**: `desktop/src-tauri/target/release/bundle/nsis/NOXXIN AI_2.0.0_x64-setup.exe` and `.../msi/NOXXIN AI_2.0.0_x64.msi`

### 2. Development Build (No Installer)

```powershell
npm.cmd run tauri:dev
```

### 3. Linux/macOS Builds

```bash
# Linux (AppImage + .deb)
npm run tauri:build

# macOS (DMG)
npm run tauri:build
```

---

## GitHub Actions Cloud Build (No Local MSVC Required)

The `.github/workflows/desktop-release.yml` workflow builds installers on GitHub-hosted runners where MSVC `link.exe` is pre-installed.

### Trigger a Release

1. **Push a version tag**:
   ```bash
   git tag v2.0.0
   git push origin v2.0.0
   ```

2. **Or manually via Actions UI**:
   - Go to Actions → Desktop Release → Run workflow
   - Select `release_channel`: `stable` or `beta`

### Workflow Artifacts

After completion, download artifacts:
- `noxxin-ai-windows` — `.exe` (NSIS) and `.msi`
- `noxxin-ai-linux` — `.deb` and `.AppImage`
- `noxxin-ai-macos` — `.dmg`

---

## Updater Signing (Ed25519)

NOXXIN AI uses Tauri's built-in updater with Ed25519 signatures.

### Generate Signing Keys (One-Time Setup)

```bash
# Install tauri-cli if not present
cargo install tauri-cli

# Generate keypair
tauri signer generate -w ~/.tauri/nox-ai-signing.key
```

This creates:
- `~/.tauri/nox-ai-signing.key` (private key — **keep secret!**)
- `~/.tauri/nox-ai-signing.key.pub` (public key — embed in app)

### Configure GitHub Secrets

Add to repository Settings → Secrets → Actions:
- `TAURI_SIGNING_PRIVATE_KEY` — contents of `nox-ai-signing.key`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — the passphrase you set (or empty string if none)

### Embed Public Key in App

Update `desktop/src-tauri/tauri.conf.json`:
```json
{
  "tauri": {
    "updater": {
      "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IGtleSBnZW5lcmF0ZWQgYnkgdGF1cmkgc2lnbmVyCnB1YmtleTogZD...",
      "endpoints": ["https://noxxin-ai.vercel.app/api/updater/{{target}}/{{current_version}}"]
    }
  }
}
```

---

## Windows Authenticode (Optional but Recommended)

For Windows SmartScreen reputation, sign the `.exe` installer with an Authenticode certificate.

### Prerequisites
- **Code Signing Certificate** (EV or standard) from a trusted CA (DigiCert, Sectigo, etc.)
- Certificate installed in Windows Certificate Store or available as `.pfx`

### Sign with signtool (Post-Build)

```powershell
# Using signtool from Windows SDK
signtool sign /fd sha256 /tr http://timestamp.digicert.com /td sha256 /a "path\to\NOXXIN AI_2.0.0_x64-setup.exe"
```

### Integrate into CI

Add a step in `.github/workflows/desktop-release.yml` after `tauri-action`:

```yaml
- name: Sign Windows installer (if cert available)
  if: runner.os == 'Windows' && env.CODESIGN_CERT != ''
  run: |
    echo "${{ secrets.CODESIGN_CERT_BASE64 }}" | base64 -d > cert.pfx
    signtool sign /fd sha256 /tr http://timestamp.digicert.com /td sha256 /f cert.pfx /p "${{ secrets.CODESIGN_PASSWORD }}" desktop/src-tauri/target/release/bundle/nsis/*.exe
```

Store `CODESIGN_CERT_BASE64` and `CODESIGN_PASSWORD` in GitHub Secrets.

---

## Clean VM Install / Upgrade / Uninstall QA Checklist

Run on a fresh Windows 10/11 VM (no prior NOXXIN installation):

### Fresh Install (NSIS)
- [ ] Download `.exe` from GitHub Releases
- [ ] Run installer — no UAC prompt (CurrentUser mode)
- [ ] Verify install to `%LOCALAPPDATA%\NOXXIN AI\`
- [ ] Launch from Start Menu → app opens, sidecar starts, shows "healthy"
- [ ] Verify all 7 hubs load: Command, Workspaces, Research, Studio, Developer, Memory, Labs & Control
- [ ] Settings → Updates & Diagnostics → Export Redacted Diagnostics → file created
- [ ] Settings → Provider API Keys → Set key → sidecar reloads
- [ ] Close window → minimize to tray works
- [ ] Right-click tray → Quit → sidecar shuts down cleanly (no orphan `node.exe`)

### Fresh Install (MSI)
- [ ] Run `.msi` — standard Windows installer UI
- [ ] Same verification as NSIS

### Upgrade (NSIS over NSIS)
- [ ] Install v2.0.0
- [ ] Configure settings, add API keys
- [ ] Run v2.0.1 installer
- [ ] Verify settings preserved, API keys preserved (in OS Keyring)
- [ ] Sidecar restarts with new version

### Upgrade (MSI over MSI)
- [ ] Same as NSIS upgrade

### Uninstall
- [ ] Settings → Apps → NOXXIN AI → Uninstall
- [ ] Verify `%LOCALAPPDATA%\NOXXIN AI\` removed (except `data/` if user data retention desired)
- [ ] Start Menu entry removed
- [ ] No orphan processes

---

## Release Checklist

- [ ] All tests pass: `npm run typecheck && npm run build && npm test -- --run`
- [ ] Desktop tests pass: `cd desktop && npm run typecheck && npm run test -- --run && npm run build`
- [ ] `scripts/generate-desktop-icons.cjs` produces valid icons
- [ ] `npm run desktop:stage` stages resources without secrets
- [ ] `tauri.conf.json` version matches `package.json` version
- [ ] `CHANGELOG.md` updated with v2.0.0 entries
- [ ] GitHub Actions workflow runs successfully on `windows-latest`
- [ ] Installers produced and tested on clean VM
- [ ] Ed25519 updater signing configured (for future updates)
- [ ] Authenticode signing configured (optional, for SmartScreen)
- [ ] Release notes drafted from `CHANGELOG.md`

---

## Troubleshooting

| Issue | Resolution |
|-------|------------|
| `link.exe not found` | Install Visual Studio Build Tools with C++ workload |
| `cargo check` fails on Windows | Ensure `rustup default stable-msvc` (not `gnu`) |
| WebView2 missing | Install Microsoft Edge WebView2 Runtime |
| Sidecar fails to start | Check `%LOCALAPPDATA%\NOXXIN AI\logs\noxxin-desktop.log` |
| Installer blocked by SmartScreen | Sign with Authenticode EV certificate |
| Updater fails | Verify `tauri.conf.json` updater `pubkey` and `endpoints` |

---

## Versioning Policy

- **Major** (X.0.0): Breaking changes to IPC, data formats, or hub architecture
- **Minor** (X.Y.0): New features, new hubs, new API endpoints (backward compatible)
- **Patch** (X.Y.Z): Bug fixes, security patches, documentation updates

Desktop version (`noxxin-desktop@2.0.0`) tracks the **Desktop v2.0 ecosystem** (Phases M1–M12). Core TypeScript version (`nox-ai@1.x`) tracks the web/CLI backend independently.

---

## Support

- **Issues**: https://github.com/Noxxin-coder/Nox-AI/issues
- **Security**: security@noxxin.ai
- **Docs**: https://noxxin-ai.vercel.app/docs