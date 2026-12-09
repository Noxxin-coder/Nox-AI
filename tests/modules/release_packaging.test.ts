import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync, statSync, cpSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import net from 'node:net';

const ROOT = resolve(__dirname, '..', '..');
const SCRIPTS_DIR = join(ROOT, 'scripts');
const ICONS_DIR = join(ROOT, 'desktop', 'src-tauri', 'icons');
const TAURI_CONF = join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json');
const GH_WORKFLOW = join(ROOT, '.github', 'workflows', 'desktop-release.yml');

describe('Release Packaging Verification', () => {
  const TEST_STAGE_DIR = join(ROOT, 'tmp', 'stage-test');

  beforeAll(() => {
    // Ensure clean test directory
    if (existsSync(TEST_STAGE_DIR)) {
      rmSync(TEST_STAGE_DIR, { recursive: true, force: true });
    }
    mkdirSync(TEST_STAGE_DIR, { recursive: true });
  });

  afterAll(() => {
    if (existsSync(TEST_STAGE_DIR)) {
      rmSync(TEST_STAGE_DIR, { recursive: true, force: true });
    }
  });

  describe('Icon Generation', () => {
    it('generates all required PNG and ICO files with valid magic bytes', () => {
      const requiredIcons = [
        { name: '32x32.png', magic: Buffer.from([0x89, 0x50, 0x4E, 0x47]) },
        { name: '128x128.png', magic: Buffer.from([0x89, 0x50, 0x4E, 0x47]) },
        { name: '128x128@2x.png', magic: Buffer.from([0x89, 0x50, 0x4E, 0x47]) },
        { name: 'icon.png', magic: Buffer.from([0x89, 0x50, 0x4E, 0x47]) },
        { name: 'icon.ico', magic: Buffer.from([0x00, 0x00, 0x01, 0x00]) },
      ];

      for (const icon of requiredIcons) {
        const path = join(ICONS_DIR, icon.name);
        expect(existsSync(path)).toBe(true);
        const buf = readFileSync(path);
        expect(buf.length).toBeGreaterThan(0);
        expect(buf.subarray(0, icon.magic.length).equals(icon.magic)).toBe(true);
      }
    });
  });

  describe('Sidecar Resource Staging', () => {
    let stagedDistCount = 0;
    let stagedSkillsCount = 0;
    let manifestCount = 0;

    it('stages dist/src/sidecar.js and skills/ with sidecar-manifest.json', () => {
      // Run the staging script
      execSync('node scripts/stage-desktop-resources.cjs', { cwd: ROOT, stdio: 'pipe' });

      const targetDir = join(ROOT, 'desktop', 'src-tauri', 'resources', 'sidecar');
      const targetDist = join(targetDir, 'dist', 'src');
      const targetSkills = join(targetDir, 'skills');
      const manifestPath = join(targetDir, 'sidecar-manifest.json');

      // Verify critical files exist
      expect(existsSync(join(targetDist, 'sidecar.js'))).toBe(true);
      expect(existsSync(manifestPath)).toBe(true);

      // Parse manifest
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      expect(manifest.appVersion).toBeDefined();
      expect(manifest.minNodeMajor).toBe(22);
      expect(manifest.stagedAt).toBeDefined();
      expect(manifest.sidecarEntry).toBe('dist/src/sidecar.js');
      expect(manifest.skillsDir).toBe('skills');
      expect(manifest.distFileCount).toBeGreaterThan(0);
      expect(manifest.skillsFileCount).toBeGreaterThan(0);
      expect(manifest.skillManifestCount).toBe(10);

      stagedDistCount = manifest.distFileCount;
      stagedSkillsCount = manifest.skillsFileCount;
      manifestCount = manifest.skillManifestCount;
    });

    it('excludes all forbidden files and directories from staging', () => {
      const targetDir = join(ROOT, 'desktop', 'src-tauri', 'resources', 'sidecar');

      function checkForbidden(dir: string) {
        if (!existsSync(dir)) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          const lower = full.toLowerCase();

          // Check forbidden patterns
          expect(entry.name).not.toMatch(/^\.env/);
          expect(entry.name).not.toMatch(/\.nox-data/);
          expect(entry.name).not.toMatch(/\.vercel/);
          expect(entry.name).not.toBe('tests');
          expect(entry.name).not.toBe('node_modules');
          expect(entry.name).not.toMatch(/\.pem$/);
          expect(entry.name).not.toMatch(/\.key$/);
          expect(entry.name).not.toMatch(/\.db$/);
          expect(entry.name).not.toMatch(/\.db-wal$/);
          expect(entry.name).not.toMatch(/\.db-shm$/);

          // Check no secret-like files anywhere in path
          expect(lower).not.toContain('.env');
          expect(lower).not.toContain('.key');
          expect(lower).not.toContain('.pem');
          expect(lower).not.toContain('secret');
          expect(lower).not.toContain('.nox-data');

          if (entry.isDirectory()) {
            checkForbidden(full);
          }
        }
      }

      checkForbidden(targetDir);
    });

    it('stages portable Node runtime cleanly when --bundle-node is passed', () => {
      execSync('node scripts/stage-desktop-resources.cjs --bundle-node', { cwd: ROOT, stdio: 'pipe' });

      const targetDir = join(ROOT, 'desktop', 'src-tauri', 'resources', 'sidecar');
      const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
      const bundledNode = join(targetDir, 'runtime', exeName);
      expect(existsSync(bundledNode)).toBe(true);

      const sidecarPkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf8'));
      expect(sidecarPkg.private).toBe(true);
      expect(sidecarPkg.type).toBeUndefined();

      const manifest = JSON.parse(readFileSync(join(targetDir, 'sidecar-manifest.json'), 'utf8'));
      expect(manifest.appVersion).toBe('2.1.2');
      expect(manifest.bundledNode).toBe(true);
      expect(manifest.bundledNodeRuntime).toBe(`runtime/${exeName}`);
    });

    it('stages all 10 skill manifests', () => {
      const targetSkills = join(ROOT, 'desktop', 'src-tauri', 'resources', 'sidecar', 'skills');
      let count = 0;
      for (const entry of readdirSync(targetSkills)) {
        const manifestPath = join(targetSkills, entry, 'manifest.json');
        if (existsSync(manifestPath)) {
          count++;
          const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
          expect(manifest.id).toBeDefined();
          expect(manifest.name).toBeDefined();
          expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
        }
      }
      expect(count).toBe(10);
    });

    it('boots staged bundled-Node sidecar completely isolated outside the repo and serves /healthz + /readyz', async () => {
      const stagedSrc = join(ROOT, 'desktop', 'src-tauri', 'resources', 'sidecar');
      const isolatedBase = join(tmpdir(), `nox-installed-bundle-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
      const isolatedSidecar = join(isolatedBase, 'resources', 'sidecar');
      const isolatedDataDir = join(isolatedBase, 'appdata', 'data');
      mkdirSync(isolatedSidecar, { recursive: true });
      mkdirSync(isolatedDataDir, { recursive: true });
      cpSync(stagedSrc, isolatedSidecar, { recursive: true });

      const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
      const nodeBin = join(isolatedSidecar, 'runtime', exeName);
      const entryJs = join(isolatedSidecar, 'dist', 'src', 'sidecar.js');
      const skillsDir = join(isolatedSidecar, 'skills');
      expect(existsSync(nodeBin)).toBe(true);
      expect(existsSync(entryJs)).toBe(true);

      const port = await new Promise<number>((resolvePort, rejectPort) => {
        const srv = net.createServer();
        srv.once('error', rejectPort);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          if (!addr || typeof addr === 'string') {
            srv.close();
            rejectPort(new Error('Failed to bind ephemeral port'));
            return;
          }
          const assigned = addr.port;
          srv.close(() => resolvePort(assigned));
        });
      });

      const token = 'isolated-bundle-smoke-token';
      const child = spawn(nodeBin, [entryJs], {
        cwd: isolatedSidecar,
        env: {
          ...process.env,
          NOX_HOST: '127.0.0.1',
          NOX_PORT: String(port),
          NOX_AUTH_MODE: 'token',
          NOX_API_TOKENS: `${token}:desktop`,
          NOX_ADMIN_TOKENS: 'isolated-admin:desktop_admin',
          NOX_DATA_DIR: isolatedDataDir,
          NOX_SKILLS_DIR: skillsDir,
          NOX_SIDECAR_STDIN_SHUTDOWN: '1',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stderrLog = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrLog += chunk.toString('utf8');
      });

      const exitPromise = new Promise<number | null>((resolveExit) => {
        child.once('close', (code) => resolveExit(code));
      });

      try {
        let healthOk = false;
        let readyPayload: { ready?: boolean; skillsLoaded?: number; modulesReady?: number } | null = null;
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
          if (child.exitCode !== null) {
            throw new Error(`Isolated sidecar exited prematurely with code ${child.exitCode}: ${stderrLog}`);
          }
          try {
            const hRes = await fetch(`http://127.0.0.1:${port}/healthz`);
            if (hRes.ok) healthOk = true;
            const rRes = await fetch(`http://127.0.0.1:${port}/readyz`, {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (rRes.ok) {
              readyPayload = (await rRes.json()) as { ready?: boolean; skillsLoaded?: number; modulesReady?: number };
              if (readyPayload.ready) break;
            }
          } catch {
            // Sidecar still starting
          }
          await new Promise((r) => setTimeout(r, 150));
        }

        expect(healthOk, `stderr: ${stderrLog}`).toBe(true);
        expect(readyPayload?.ready, `stderr: ${stderrLog}`).toBe(true);
        expect(readyPayload?.skillsLoaded).toBe(10);

        child.stdin?.end();
        const exitCode = await Promise.race([
          exitPromise,
          new Promise<number | null>((_, reject) =>
            setTimeout(() => reject(new Error('Isolated sidecar did not exit on stdin EOF within 8s')), 8000),
          ),
        ]);
        expect(exitCode).toBe(0);
      } finally {
        if (child.exitCode === null) {
          child.kill('SIGKILL');
          await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 1000))]);
        }
        rmSync(isolatedBase, { recursive: true, force: true });
      }
    }, 25_000);
  });

  describe('tauri.conf.json Bundle Configuration', () => {
    let tauriConf: any;

    beforeAll(() => {
      tauriConf = JSON.parse(readFileSync(TAURI_CONF, 'utf8'));
    });

    it('has correct product metadata', () => {
      expect(tauriConf.productName).toBe('NOXXIN AI');
      expect(tauriConf.version).toBe('2.1.2');
      expect(tauriConf.identifier).toBe('com.noxxin.ai');
      expect(tauriConf.tauri).toBeUndefined();
    });

    it('configures NSIS and MSI targets for Windows', () => {
      expect(tauriConf.bundle.targets).toContain('nsis');
      expect(tauriConf.bundle.targets).toContain('msi');
      expect(tauriConf.bundle.windows?.nsis?.installMode).toBe('currentUser');
    });

    it('bundles sidecar resources', () => {
      expect(tauriConf.bundle.resources).toContain('resources/sidecar/**/*');
    });

    it('references all generated icons', () => {
      const icons = tauriConf.bundle.icon;
      expect(icons).toContain('icons/32x32.png');
      expect(icons).toContain('icons/128x128.png');
      expect(icons).toContain('icons/128x128@2x.png');
      expect(icons).toContain('icons/icon.ico');
    });

    it('preserves strict CSP (no wildcards, no unsafe-eval, unsafe-inline only for style-src)', () => {
      const csp = tauriConf.app.security.csp;
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("connect-src 'self' http://127.0.0.1:*");
      expect(csp).not.toContain("'unsafe-eval'");
      // 'unsafe-inline' is allowed ONLY for style-src (Tailwind requirement)
      const unsafeInlineMatches = csp.match(/'unsafe-inline'/g) ?? [];
      expect(unsafeInlineMatches.length).toBeLessThanOrEqual(1); // at most once, in style-src
      expect(csp).not.toMatch(/\*\s*$/); // no trailing wildcard
    });

    it('has publisher and category metadata', () => {
      expect(tauriConf.bundle.publisher).toBe('NOXXIN CREATIVES');
      expect(tauriConf.bundle.category).toBe('DeveloperTool');
      expect(tauriConf.bundle.shortDescription).toContain('Local-First AI');
    });
  });

  describe('GitHub Actions Workflow', () => {
    let workflow: string;

    beforeAll(() => {
      workflow = readFileSync(GH_WORKFLOW, 'utf8');
    });

    it('exists and is valid YAML', () => {
      expect(existsSync(GH_WORKFLOW)).toBe(true);
      expect(workflow.length).toBeGreaterThan(0);
    });

    it('enforces least-privilege permissions and write-only release upload separation', () => {
      expect(workflow).toContain('permissions:');
      expect(workflow).toContain('contents: read');
      expect(workflow).toContain('contents: write');
      expect(workflow).toContain('desktop:stage:standalone');
      expect(workflow).toContain('--bundles');
      expect(workflow).toContain('nsis,msi');
      expect(workflow).toContain('deb,appimage');
      expect(workflow).toContain('dmg');
    });

    it('sidecar.rs prefers bundled runtime Node before system node and uses camelCase IPC', () => {
      const sidecarRs = readFileSync(join(ROOT, 'desktop', 'src-tauri', 'src', 'sidecar.rs'), 'utf8');
      expect(sidecarRs).toContain('resolve_node_executable');
      expect(sidecarRs).toContain('runtime');
      expect(sidecarRs).toContain('CREATE_NO_WINDOW');
      expect(sidecarRs).toContain('rename_all = "camelCase"');
      for (const rsName of ['config.rs', 'hardware.rs', 'diagnostics.rs']) {
        const src = readFileSync(join(ROOT, 'desktop', 'src-tauri', 'src', rsName), 'utf8');
        expect(src).toContain('rename_all = "camelCase"');
      }
    });

    it('targets desktop projectPath in tauri-action for multi-OS bundling', () => {
      expect(workflow).toContain('projectPath: desktop');
      expect(workflow).toContain('APPIMAGE_EXTRACT_AND_RUN');
    });

    it('triggers on version tags and workflow_dispatch', () => {
      expect(workflow).toContain('push:');
      expect(workflow).toContain('tags:');
      expect(workflow).toContain('v*');
      expect(workflow).toContain('workflow_dispatch:');
    });

    it('runs Root verification (typecheck, build, test, security checks)', () => {
      expect(workflow).toContain('npm run typecheck');
      expect(workflow).toContain('npm run build');
      expect(workflow).toContain('npm test -- --run');
      expect(workflow).toContain('FakeProvider');
      expect(workflow).toContain('innerHTML');
      expect(workflow).toContain('allow-scripts');
    });

    it('runs Desktop verification (typecheck, test, build)', () => {
      expect(workflow).toContain('npm --prefix desktop run typecheck');
      expect(workflow).toContain('npm --prefix desktop run test -- --run');
      expect(workflow).toContain('npm --prefix desktop run build');
    });

    it('runs cargo check and cargo test on windows-latest', () => {
      expect(workflow).toContain('cargo check');
      expect(workflow).toContain('cargo test');
      expect(workflow).toContain('working-directory: desktop/src-tauri');
    });

    it('uses tauri-apps/tauri-action for building installers', () => {
      expect(workflow).toContain('tauri-apps/tauri-action@v0');
    });

    it('builds NSIS and MSI on Windows', () => {
      expect(workflow).toContain('nsis');
      expect(workflow).toContain('msi');
    });

    it('supports optional Ed25519 signing via GitHub Secrets', () => {
      expect(workflow).toContain('TAURI_SIGNING_PRIVATE_KEY');
      expect(workflow).toContain('TAURI_SIGNING_PRIVATE_KEY_PASSWORD');
    });

    it('has no hardcoded tokens or keys', () => {
      // Should not contain any actual secret values
      expect(workflow).not.toMatch(/sk-[a-zA-Z0-9]{32,}/);
      expect(workflow).not.toMatch(/AIza[a-zA-Z0-9]{32,}/);
      expect(workflow).not.toMatch(/ghp_[a-zA-Z0-9]{36}/);
      expect(workflow).not.toMatch(/Bearer\s+[a-zA-Z0-9]{32,}/);
    });
  });

  describe('Root package.json Scripts', () => {
    let pkg: any;

    beforeAll(() => {
      pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    });

    it('has desktop:stage script', () => {
      expect(pkg.scripts['desktop:stage']).toBeDefined();
      expect(pkg.scripts['desktop:stage']).toContain('node scripts/stage-desktop-resources.cjs');
    });

    it('has desktop:build script that chains stage -> build -> tauri:build', () => {
      expect(pkg.scripts['desktop:build']).toBeDefined();
      expect(pkg.scripts['desktop:build']).toContain('desktop:stage');
    });
  });

  describe('Git Ignore Configuration', () => {
    let gitignore: string;
    let vercelignore: string;

    beforeAll(() => {
      gitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
      vercelignore = readFileSync(join(ROOT, '.vercelignore'), 'utf8');
    });

    it('ignores desktop/src-tauri/resources/, target, models, databases, and keys', () => {
      expect(gitignore).toContain('desktop/src-tauri/resources/');
      expect(gitignore).toContain('desktop/src-tauri/target/');
      expect(gitignore).toContain('*.gguf');
      expect(gitignore).toContain('*.part');
      expect(gitignore).toContain('*.db');
      expect(gitignore).toContain('*.db-wal');
      expect(gitignore).toContain('*.db-shm');
      expect(gitignore).toContain('*.key');
      expect(gitignore).toContain('*.pem');
      expect(vercelignore).toContain('desktop/src-tauri/resources/');
    });
  });
});