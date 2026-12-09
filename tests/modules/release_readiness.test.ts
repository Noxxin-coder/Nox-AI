import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function rootPath(...segments: string[]): string {
  return resolve(__dirname, '..', '..', ...segments);
}

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/,
  /AKIA[0-9A-Z]{16}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

// ── 1. Whole-file zero-innerHTML purity ───────────────────────────────────

describe('src/web/index.html purity', () => {
  const html = read(rootPath('src', 'web', 'index.html'));

  it('contains zero innerHTML / outerHTML / insertAdjacentHTML / document.write', () => {
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']) {
      expect(html.includes(sink)).toBe(false);
    }
  });

  it('contains zero inline onclick= handlers', () => {
    expect(/onclick=/i.test(html)).toBe(false);
  });
});

// ── 2. CI workflow ────────────────────────────────────────────────────────

describe('.github/workflows/ci.yml', () => {
  const ciPath = rootPath('.github', 'workflows', 'ci.yml');

  it('exists', () => {
    expect(existsSync(ciPath)).toBe(true);
  });

  it('pins Node 22, runs the verify steps, and builds Docker with least privilege', () => {
    const ci = read(ciPath);
    expect(ci).toContain('node-version: 22');
    expect(ci).toContain('npm run typecheck');
    expect(ci).toContain('npm run build');
    expect(ci).toContain('npm test');
    expect(ci).toContain('FakeProvider');
    expect(ci).toContain('docker build');
    expect(ci).toContain('permissions:');
    expect(ci).toContain('contents: read');
  });
});

// ── 3. Release docs & packaging present, zero secrets ─────────────────────

describe('release artifacts', () => {
  const artifacts = [
    'README.md',
    'CHANGELOG.md',
    'docs/DEPLOYMENT.md',
    'Dockerfile',
    '.dockerignore',
    'docker-compose.yml',
  ];

  for (const artifact of artifacts) {
    it(`${artifact} exists and contains zero hardcoded secrets`, () => {
      const path = rootPath(artifact);
      expect(existsSync(path)).toBe(true);
      const content = read(path);
      for (const pattern of SECRET_PATTERNS) {
        expect(pattern.test(content)).toBe(false);
      }
    });
  }
});