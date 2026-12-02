import { describe, expect, it, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDriver } from '../../src/modules/memory_system/sqlite_driver.js';
import {
  ControlEngine,
  ApprovalRequiredError,
  assertValidWorkspaceRoot,
  type SafeCommandPreset,
} from '../../src/modules/control_engine/index.js';
import { DataAnalyzer } from '../../src/modules/data_studio/index.js';
import { SecurityError } from '../../src/modules/security_guard/errors.js';
import { createNoxPlatform } from '../../src/modules/platform.js';
import { startNoxServer } from '../../src/server.js';

const tempDirs: string[] = [];

function createTempDir(prefix = 'noxxin-w4-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Wave 4: NOXXIN CONTROL, Safe Runner & Data Studio', () => {
  it('enforces workspace containment, secret blocks, Tier 1 rollback, and Tier 3 approval gate', async () => {
    const dataDir = createTempDir('noxxin-w4-db-');
    const wsDir = createTempDir('noxxin-w4-ws-');
    const outsideDir = createTempDir('noxxin-w4-out-');
    writeFileSync(join(outsideDir, 'secret.txt'), 'top-secret', 'utf8');

    const driver = new SqliteDriver({ mode: 'file', dbPath: join(dataDir, 'control.db') });
    driver.open();
    const control = new ControlEngine({
      driver,
      commandRunner: async (cmd, args) => ({
        exitCode: 0,
        stdout: `mock:${cmd}:${args.join(' ')}`,
        stderr: '',
      }),
    });

    try {
      expect(() => assertValidWorkspaceRoot('C:\\Windows')).toThrow(SecurityError);
      expect(() => control.readWorkspaceFile('u1', wsDir, '../outside/secret.txt')).toThrow(SecurityError);
      expect(() => control.writeWorkspaceFile('u1', wsDir, '.env', 'SECRET=1')).toThrow(SecurityError);
      expect(() => control.writeWorkspaceFile('u1', wsDir, 'certs/prod.pem', 'KEY')).toThrow(SecurityError);
      expect(() => control.writeWorkspaceFile('u1', wsDir, '.ssh/id_rsa', 'PRIVATE')).toThrow(SecurityError);

      // Optional symlink escape check if OS permits unprivileged symlink creation
      const linkPath = join(wsDir, 'escape-link.txt');
      let symlinkCreated = false;
      try {
        symlinkSync(join(outsideDir, 'secret.txt'), linkPath);
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode raises EPERM on symlinks
      }
      if (symlinkCreated) {
        expect(() => control.readWorkspaceFile('u1', wsDir, 'escape-link.txt')).toThrow(SecurityError);
      }

      // Tier 1 write + edit + rollback restores original file contents
      const w1 = control.writeWorkspaceFile('u1', wsDir, 'src/app.ts', 'export const v = 1;\n');
      expect(w1.ledgerEntry.tier).toBe(1);
      const w2 = control.writeWorkspaceFile('u1', wsDir, 'src/app.ts', 'export const v = 2;\n');
      expect(readFileSync(join(wsDir, 'src/app.ts'), 'utf8')).toBe('export const v = 2;\n');

      const rolled = control.rollbackAction('u1', w2.ledgerEntry.id);
      expect(rolled.actionType).toBe('control.rollback');
      expect(readFileSync(join(wsDir, 'src/app.ts'), 'utf8')).toBe('export const v = 1;\n');

      // Tier 3 delete always blocks with ApprovalRequiredError until explicitly approved
      let capturedApprovalId = '';
      try {
        control.deleteWorkspaceFile('u1', wsDir, 'src/app.ts');
        expect.unreachable('Should have thrown ApprovalRequiredError');
      } catch (err) {
        expect(err).toBeInstanceOf(ApprovalRequiredError);
        capturedApprovalId = (err as ApprovalRequiredError).approval.id;
      }

      expect(control.listApprovals('u1', 'pending')).toHaveLength(1);
      const approved = control.decideApproval('u1', capturedApprovalId, 'approved', 'Verified cleanup');
      expect(approved?.status).toBe('approved');

      const delRes = control.deleteWorkspaceFile('u1', wsDir, 'src/app.ts', capturedApprovalId);
      expect(delRes.deleted).toBe(true);
      expect(existsSync(join(wsDir, 'src/app.ts'))).toBe(false);

      // Allowlisted command runner rejects unknown presets
      await expect(
        control.runSafeCommand('u1', wsDir, 'rm_rf' as unknown as SafeCommandPreset),
      ).rejects.toThrow(SecurityError);
      const cmdRes = await control.runSafeCommand('u1', wsDir, 'git_status');
      expect(cmdRes.exitCode).toBe(0);
      expect(cmdRes.stdout).toContain('mock:git:status --short');

      // Denial path marks ledger entry denied
      const dirSub = join(wsDir, 'notes.md');
      writeFileSync(dirSub, '# Note', 'utf8');
      let denyId = '';
      try {
        control.deleteWorkspaceFile('u1', wsDir, 'notes.md');
      } catch (err) {
        denyId = (err as ApprovalRequiredError).approval.id;
      }
      const denied = control.decideApproval('u1', denyId, 'denied', 'Keep notes');
      expect(denied?.status).toBe('denied');
    } finally {
      control.close();
      driver.close();
    }
  });

  it('analyzes CSV, JSON, Markdown, and HTML tables cleanly in DataAnalyzer with escaped exports', () => {
    const analyzer = new DataAnalyzer();

    const csvReport = analyzer.analyze({
      title: 'Latency CSV',
      content: 'service,ms,healthy\nnox,10,true\nollama,30,true\n,<script>alert(1)</script>,',
    });
    expect(csvReport.format).toBe('csv');
    expect(csvReport.rowCount).toBe(3);
    expect(csvReport.columns.find((c) => c.name === 'service')?.nullCount).toBe(1);
    expect(csvReport.exports.html).not.toContain('<script>');
    expect(csvReport.exports.html).toContain('&lt;script&gt;');

    const jsonReport = analyzer.analyze({
      content: JSON.stringify([{ k: 'a', score: 10 }, { k: 'b', score: 20 }]),
    });
    expect(jsonReport.format).toBe('json');
    expect(jsonReport.columns.find((c) => c.name === 'score')).toMatchObject({
      inferredType: 'number',
      min: 10,
      max: 20,
      avg: 15,
    });

    const mdReport = analyzer.analyze({
      content: '| model | tps |\n| --- | --- |\n| qwen | 42 |\n| llama | 58 |',
    });
    expect(mdReport.format).toBe('markdown');
    expect(mdReport.rowCount).toBe(2);
    expect(mdReport.columns.find((c) => c.name === 'tps')?.avg).toBe(50);

    const htmlReport = analyzer.analyze({
      content: '<table><tr><th>host</th><th>ok</th></tr><tr><td>local</td><td>true</td></tr></table>',
    });
    expect(htmlReport.format).toBe('html');
    expect(htmlReport.rowCount).toBe(1);
  });

  it('serves authenticated Wave 4 HTTP endpoints for CONTROL, Dev IDE, and Data Studio', async () => {
    const dataDir = createTempDir('noxxin-w4-srv-');
    const wsDir = createTempDir('noxxin-w4-srvws-');
    mkdirSync(join(wsDir, 'src'), { recursive: true });
    writeFileSync(join(wsDir, 'src', 'hello.ts'), 'export const x = 1;\n', 'utf8');

    const prevAuthMode = process.env.NOX_AUTH_MODE;
    const prevTokens = process.env.NOX_API_TOKENS;
    process.env.NOX_AUTH_MODE = 'token';
    process.env.NOX_API_TOKENS = 'w4-token:desktop-user';

    const platform = await createNoxPlatform({ dataDir, authMode: 'token' });
    const server = await startNoxServer({
      host: '127.0.0.1',
      port: 0,
      dataDirectory: dataDir,
      skipBrowserGuard: true,
      platform,
    });
    const baseUrl = `http://127.0.0.1:${server.address.port}`;
    const headers = {
      Authorization: 'Bearer w4-token',
      'Content-Type': 'application/json',
    };

    try {
      // Dev files + secret/traversal rejection
      const filesRes = await fetch(
        `${baseUrl}/api/v1/dev/files?workspacePath=${encodeURIComponent(wsDir)}`,
        { headers },
      );
      expect(filesRes.status).toBe(200);
      const { files } = (await filesRes.json()) as { files: Array<{ path: string }> };
      expect(files.some((f) => f.path === 'src/hello.ts')).toBe(true);

      const badEnvRes = await fetch(
        `${baseUrl}/api/v1/dev/file?workspacePath=${encodeURIComponent(wsDir)}&path=.env`,
        { headers },
      );
      expect(badEnvRes.status).toBe(403);

      // Write file + rollback
      const writeRes = await fetch(`${baseUrl}/api/v1/dev/file`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ workspacePath: wsDir, path: 'src/hello.ts', content: 'export const x = 2;\n' }),
      });
      expect(writeRes.status).toBe(200);
      const { ledgerEntry } = (await writeRes.json()) as { ledgerEntry: { id: string } };
      expect(readFileSync(join(wsDir, 'src', 'hello.ts'), 'utf8')).toBe('export const x = 2;\n');

      const rollbackRes = await fetch(`${baseUrl}/api/v1/control/actions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'rollback', ledgerId: ledgerEntry.id }),
      });
      expect(rollbackRes.status).toBe(200);
      expect(readFileSync(join(wsDir, 'src', 'hello.ts'), 'utf8')).toBe('export const x = 1;\n');

      // Delete queues approval (202), approve, then delete succeeds (200)
      const delQueueRes = await fetch(`${baseUrl}/api/v1/dev/file`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ workspacePath: wsDir, path: 'src/hello.ts' }),
      });
      expect(delQueueRes.status).toBe(202);
      const queueBody = (await delQueueRes.json()) as { approvalRequired: boolean; approval: { id: string } };
      expect(queueBody.approvalRequired).toBe(true);

      const decideRes = await fetch(`${baseUrl}/api/v1/control/approvals/${queueBody.approval.id}/decide`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ decision: 'approved' }),
      });
      expect(decideRes.status).toBe(200);

      const delExecRes = await fetch(`${baseUrl}/api/v1/dev/file`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ workspacePath: wsDir, path: 'src/hello.ts', approvalId: queueBody.approval.id }),
      });
      expect(delExecRes.status).toBe(200);

      // Safe runner rejects unsafe preset, executes node_version
      const badRunRes = await fetch(`${baseUrl}/api/v1/dev/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspacePath: wsDir, preset: 'arbitrary_shell' }),
      });
      expect(badRunRes.status).toBe(403);

      const nodeRunRes = await fetch(`${baseUrl}/api/v1/dev/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspacePath: wsDir, preset: 'node_version' }),
      });
      expect(nodeRunRes.status).toBe(200);
      const { result: nodeResult } = (await nodeRunRes.json()) as { result: { exitCode: number; stdout: string } };
      expect(nodeResult.exitCode).toBe(0);
      expect(nodeResult.stdout.trim()).toMatch(/^v\d+\./);

      // Data Studio analyzer HTTP endpoint
      const dataRes = await fetch(`${baseUrl}/api/v1/data/analyze`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ content: 'a,b\n1,2\n3,4', title: 'HTTP CSV' }),
      });
      expect(dataRes.status).toBe(200);
      const { report } = (await dataRes.json()) as { report: { rowCount: number; columnCount: number } };
      expect(report.rowCount).toBe(2);
      expect(report.columnCount).toBe(2);
    } finally {
      await server.stop();
      platform.close();
      if (prevAuthMode === undefined) delete process.env.NOX_AUTH_MODE;
      else process.env.NOX_AUTH_MODE = prevAuthMode;
      if (prevTokens === undefined) delete process.env.NOX_API_TOKENS;
      else process.env.NOX_API_TOKENS = prevTokens;
    }
  });
});
