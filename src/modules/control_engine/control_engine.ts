import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { SqliteDriver } from '../memory_system/sqlite_driver.js';
import {
  HIDDEN_DIR_NAMES,
  isForbiddenSystemRoot,
  isSecretFileName,
} from '../memory_system/folder_indexer.js';
import { SecurityError } from '../security_guard/errors.js';

const execFileAsync = promisify(execFile);

export type ActionTier = 0 | 1 | 2 | 3;
export type LedgerStatus = 'executed' | 'awaiting_approval' | 'denied' | 'blocked' | 'rolled_back' | 'failed';
export type ApprovalDecision = 'pending' | 'approved' | 'denied';
export type SafeCommandPreset = 'git_status' | 'git_diff' | 'npm_typecheck' | 'npm_test' | 'npm_build' | 'node_version';

export const SAFE_COMMAND_PRESETS: readonly SafeCommandPreset[] = [
  'git_status',
  'git_diff',
  'npm_typecheck',
  'npm_test',
  'npm_build',
  'node_version',
] as const;

const PROTECTED_DIRS = new Set(['.git', '.ssh', '.aws', '.gnupg', '.nox-data']);
const MAX_DEV_FILE_BYTES = 1024 * 1024; // 1 MB
const COMMAND_TIMEOUT_MS = 15_000;

export interface ActionLedgerEntry {
  readonly id: string;
  readonly userId: string;
  readonly tier: ActionTier;
  readonly actionType: string;
  readonly target: string;
  readonly status: LedgerStatus;
  readonly detail: string;
  readonly rollbackJson: string | null;
  readonly rolledBackAt: string | null;
  readonly createdAt: string;
}

export interface ControlApprovalRecord {
  readonly id: string;
  readonly userId: string;
  readonly ledgerId: string;
  readonly tier: ActionTier;
  readonly actionType: string;
  readonly target: string;
  readonly payloadJson: string;
  readonly status: ApprovalDecision;
  readonly decisionNote: string | null;
  readonly decidedAt: string | null;
  readonly createdAt: string;
}

export interface DevFileEntry {
  readonly path: string;
  readonly name: string;
  readonly kind: 'file' | 'directory';
  readonly size: number;
}

export interface DevCommandResult {
  readonly preset: SafeCommandPreset;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly ledgerId: string;
}

export type CommandRunnerFn = (
  command: string,
  args: readonly string[],
  cwd: string,
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

export interface ControlEngineOptions {
  readonly driver?: SqliteDriver;
  readonly commandRunner?: CommandRunnerFn;
  readonly now?: () => Date;
}

export class ApprovalRequiredError extends Error {
  readonly code = 'APPROVAL_REQUIRED';
  readonly approval: ControlApprovalRecord;
  readonly ledgerEntry: ActionLedgerEntry;

  constructor(approval: ControlApprovalRecord, ledgerEntry: ActionLedgerEntry) {
    super(`Action "${approval.actionType}" (Tier ${approval.tier}) on "${approval.target}" requires explicit approval.`);
    this.name = 'ApprovalRequiredError';
    this.approval = approval;
    this.ledgerEntry = ledgerEntry;
  }
}

function defaultCommandRunner(): CommandRunnerFn {
  return async (command, args, cwd) => {
    try {
      const { stdout, stderr } = await execFileAsync(command, [...args], {
        cwd,
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: 512 * 1024,
        windowsHide: true,
      });
      return { exitCode: 0, stdout: stdout ?? '', stderr: stderr ?? '' };
    } catch (err: unknown) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      const exitCode = typeof e.code === 'number' ? e.code : 1;
      return {
        exitCode,
        stdout: e.stdout ?? '',
        stderr: e.stderr || e.message || 'Command failed.',
      };
    }
  };
}

function resolveCommandTuple(preset: SafeCommandPreset): { command: string; args: readonly string[] } {
  const npmCliCandidate =
    process.env.npm_execpath && existsSync(process.env.npm_execpath)
      ? process.env.npm_execpath
      : join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');

  switch (preset) {
    case 'node_version':
      return { command: process.execPath, args: ['-v'] };
    case 'git_status':
      return { command: 'git', args: ['status', '--short'] };
    case 'git_diff':
      return { command: 'git', args: ['diff'] };
    case 'npm_typecheck':
      return existsSync(npmCliCandidate)
        ? { command: process.execPath, args: [npmCliCandidate, 'run', 'typecheck'] }
        : { command: 'npm', args: ['run', 'typecheck'] };
    case 'npm_test':
      return existsSync(npmCliCandidate)
        ? { command: process.execPath, args: [npmCliCandidate, 'test', '--', '--run'] }
        : { command: 'npm', args: ['test', '--', '--run'] };
    case 'npm_build':
      return existsSync(npmCliCandidate)
        ? { command: process.execPath, args: [npmCliCandidate, 'run', 'build'] }
        : { command: 'npm', args: ['run', 'build'] };
  }
}

export function assertValidWorkspaceRoot(workspacePath: string): string {
  const raw = workspacePath.trim();
  if (!raw) throw new SecurityError('workspacePath is required.');
  if (isForbiddenSystemRoot(raw)) {
    throw new SecurityError(`Workspace root "${raw}" is forbidden.`);
  }
  const abs = resolve(raw);
  if (dirname(abs) === abs) {
    throw new SecurityError(`Filesystem root "${abs}" cannot be used as a workspace root.`);
  }
  if (!existsSync(abs)) {
    throw new SecurityError(`Workspace root "${abs}" does not exist.`);
  }
  const canonical = realpathSync(abs);
  if (isForbiddenSystemRoot(canonical) || dirname(canonical) === canonical) {
    throw new SecurityError(`Canonical workspace root "${canonical}" is forbidden.`);
  }
  return canonical;
}

export function assertContainedWorkspaceTarget(
  canonicalRoot: string,
  targetPath: string,
): { resolved: string; relativePath: string } {
  const trimmed = targetPath.trim();
  if (!trimmed) throw new SecurityError('Target path is required.');

  const resolved = resolve(canonicalRoot, trimmed);
  const rel = relative(canonicalRoot, resolved);
  if (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel)) {
    throw new SecurityError(`Path "${targetPath}" escapes the authorized workspace root.`);
  }

  const segments = rel.split(/[\\/]/).filter(Boolean);
  for (const seg of segments) {
    if (PROTECTED_DIRS.has(seg.toLowerCase()) || isSecretFileName(seg)) {
      throw new SecurityError(`Access to protected/secret segment "${seg}" is denied.`);
    }
  }

  // Verify existing path or nearest existing parent does not symlink outside workspace
  let probe = resolved;
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (existsSync(probe)) {
    const canonicalProbe = realpathSync(probe);
    const probeRel = relative(canonicalRoot, canonicalProbe);
    if (probeRel === '..' || probeRel.startsWith(`..${sep}`) || probeRel.startsWith('../') || isAbsolute(probeRel)) {
      throw new SecurityError(`Target "${targetPath}" resolves outside the workspace via symlink.`);
    }
  }
  if (existsSync(resolved)) {
    const lst = lstatSync(resolved);
    if (lst.isSymbolicLink()) {
      const linkTarget = realpathSync(resolved);
      const linkRel = relative(canonicalRoot, linkTarget);
      if (linkRel === '..' || linkRel.startsWith(`..${sep}`) || linkRel.startsWith('../') || isAbsolute(linkRel)) {
        throw new SecurityError(`Symlink "${targetPath}" points outside the authorized workspace.`);
      }
    }
  }

  return { resolved, relativePath: rel.split(sep).join('/') || '.' };
}

export class ControlEngine {
  private readonly driver: SqliteDriver | undefined;
  private readonly commandRunner: CommandRunnerFn;
  private readonly now: () => Date;
  private readonly memLedger: ActionLedgerEntry[] = [];
  private readonly memApprovals = new Map<string, ControlApprovalRecord>();
  private opened = false;

  constructor(options: ControlEngineOptions = {}) {
    this.driver = options.driver;
    this.commandRunner = options.commandRunner ?? defaultCommandRunner();
    this.now = options.now ?? (() => new Date());
  }

  open(): void {
    if (this.opened) return;
    if (this.driver) {
      this.driver.exec(`
        CREATE TABLE IF NOT EXISTS action_ledger (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          tier INTEGER NOT NULL,
          action_type TEXT NOT NULL,
          target TEXT NOT NULL,
          status TEXT NOT NULL,
          detail TEXT NOT NULL,
          rollback_json TEXT,
          rolled_back_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON action_ledger (user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS control_approvals (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          ledger_id TEXT NOT NULL,
          tier INTEGER NOT NULL,
          action_type TEXT NOT NULL,
          target TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          decision_note TEXT,
          decided_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_approvals_user_status ON control_approvals (user_id, status, created_at DESC);
      `);
    }
    this.opened = true;
  }

  close(): void {
    this.opened = false;
  }

  // ── Ledger & Approvals ──────────────────────────────────────────────────

  listLedger(userId: string, limit = 50): ActionLedgerEntry[] {
    this.open();
    const bounded = Math.max(1, Math.min(limit, 200));
    if (this.driver) {
      const rows = this.driver.all<Record<string, unknown>>(
        `SELECT * FROM action_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`,
        [userId, bounded],
      );
      return rows.map((r) => this.rowToLedger(r));
    }
    return this.memLedger
      .filter((e) => e.userId === userId)
      .slice(-bounded)
      .reverse();
  }

  listApprovals(userId: string, status?: ApprovalDecision): ControlApprovalRecord[] {
    this.open();
    if (this.driver) {
      const rows = status
        ? this.driver.all<Record<string, unknown>>(
            `SELECT * FROM control_approvals WHERE user_id = ? AND status = ? ORDER BY created_at DESC`,
            [userId, status],
          )
        : this.driver.all<Record<string, unknown>>(
            `SELECT * FROM control_approvals WHERE user_id = ? ORDER BY created_at DESC`,
            [userId],
          );
      return rows.map((r) => this.rowToApproval(r));
    }
    return Array.from(this.memApprovals.values())
      .filter((a) => a.userId === userId && (!status || a.status === status))
      .reverse();
  }

  getApproval(userId: string, approvalId: string): ControlApprovalRecord | undefined {
    this.open();
    if (this.driver) {
      const row = this.driver.get<Record<string, unknown>>(
        `SELECT * FROM control_approvals WHERE id = ? AND user_id = ? LIMIT 1`,
        [approvalId, userId],
      );
      return row ? this.rowToApproval(row) : undefined;
    }
    const existing = this.memApprovals.get(approvalId);
    return existing && existing.userId === userId ? existing : undefined;
  }

  decideApproval(
    userId: string,
    approvalId: string,
    decision: 'approved' | 'denied',
    note?: string,
  ): ControlApprovalRecord | undefined {
    const existing = this.getApproval(userId, approvalId);
    if (!existing) return undefined;
    if (existing.status !== 'pending') return existing;

    const decidedAt = this.now().toISOString();
    const updated: ControlApprovalRecord = {
      ...existing,
      status: decision,
      decisionNote: note?.trim() || null,
      decidedAt,
    };

    if (this.driver) {
      this.driver.run(
        `UPDATE control_approvals SET status = ?, decision_note = ?, decided_at = ? WHERE id = ? AND user_id = ?`,
        [updated.status, updated.decisionNote, updated.decidedAt, approvalId, userId],
      );
      if (decision === 'denied') {
        this.driver.run(
          `UPDATE action_ledger SET status = 'denied', detail = ? WHERE id = ? AND user_id = ?`,
          [note ? `Denied: ${note}` : 'Denied by user', existing.ledgerId, userId],
        );
      }
    } else {
      this.memApprovals.set(approvalId, updated);
      if (decision === 'denied') {
        const idx = this.memLedger.findIndex((l) => l.id === existing.ledgerId);
        if (idx >= 0) {
          this.memLedger[idx] = { ...this.memLedger[idx], status: 'denied' };
        }
      }
    }
    return updated;
  }

  // ── Workspace Files & Diffs (Tier 0 read / Tier 1 write + rollback) ─────

  listWorkspaceFiles(userId: string, workspacePath: string, maxFiles = 200): DevFileEntry[] {
    const root = assertValidWorkspaceRoot(workspacePath);
    const out: DevFileEntry[] = [];
    const stack: string[] = [root];

    while (stack.length > 0 && out.length < maxFiles) {
      const dir = stack.pop()!;
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (out.length >= maxFiles) break;
        if (HIDDEN_DIR_NAMES.has(entry.name.toLowerCase()) || isSecretFileName(entry.name)) continue;
        const full = join(dir, entry.name);
        try {
          const check = assertContainedWorkspaceTarget(root, full);
          if (entry.isDirectory()) {
            out.push({ path: check.relativePath, name: entry.name, kind: 'directory', size: 0 });
            stack.push(full);
          } else if (entry.isFile()) {
            const st = lstatSync(full);
            out.push({ path: check.relativePath, name: entry.name, kind: 'file', size: st.size });
          }
        } catch {
          // Skip symlink escapes or protected segments
        }
      }
    }

    this.appendLedger({
      userId,
      tier: 0,
      actionType: 'dev.list_files',
      target: root,
      status: 'executed',
      detail: `Listed ${out.length} workspace entries`,
      rollbackJson: null,
    });
    return out;
  }

  readWorkspaceFile(userId: string, workspacePath: string, filePath: string): { path: string; content: string; bytes: number } {
    const root = assertValidWorkspaceRoot(workspacePath);
    const target = assertContainedWorkspaceTarget(root, filePath);
    if (!existsSync(target.resolved)) {
      throw new Error(`File "${target.relativePath}" not found.`);
    }
    const content = readFileSync(target.resolved, 'utf8');
    if (Buffer.byteLength(content, 'utf8') > MAX_DEV_FILE_BYTES) {
      throw new Error(`File "${target.relativePath}" exceeds ${MAX_DEV_FILE_BYTES} bytes.`);
    }
    this.appendLedger({
      userId,
      tier: 0,
      actionType: 'dev.read_file',
      target: target.relativePath,
      status: 'executed',
      detail: `Read ${content.length} chars`,
      rollbackJson: null,
    });
    return { path: target.relativePath, content, bytes: Buffer.byteLength(content, 'utf8') };
  }

  writeWorkspaceFile(
    userId: string,
    workspacePath: string,
    filePath: string,
    content: string,
  ): { path: string; bytes: number; ledgerEntry: ActionLedgerEntry } {
    if (Buffer.byteLength(content, 'utf8') > MAX_DEV_FILE_BYTES) {
      throw new Error(`Content exceeds ${MAX_DEV_FILE_BYTES} bytes limit.`);
    }
    const root = assertValidWorkspaceRoot(workspacePath);
    const target = assertContainedWorkspaceTarget(root, filePath);

    const existed = existsSync(target.resolved);
    const previousContent = existed ? readFileSync(target.resolved, 'utf8') : null;
    mkdirSync(dirname(target.resolved), { recursive: true });
    writeFileSync(target.resolved, content, 'utf8');

    const rollbackPayload = JSON.stringify({
      workspaceRoot: root,
      resolvedPath: target.resolved,
      existed,
      previousContent,
    });
    const ledgerEntry = this.appendLedger({
      userId,
      tier: 1,
      actionType: 'dev.write_file',
      target: target.relativePath,
      status: 'executed',
      detail: existed ? `Updated file (${content.length} chars)` : `Created file (${content.length} chars)`,
      rollbackJson: rollbackPayload,
    });

    return { path: target.relativePath, bytes: Buffer.byteLength(content, 'utf8'), ledgerEntry };
  }

  deleteWorkspaceFile(
    userId: string,
    workspacePath: string,
    filePath: string,
    approvalId?: string,
  ): { deleted: boolean; path: string; ledgerEntry: ActionLedgerEntry } {
    const root = assertValidWorkspaceRoot(workspacePath);
    const target = assertContainedWorkspaceTarget(root, filePath);
    if (!existsSync(target.resolved)) {
      throw new Error(`File "${target.relativePath}" not found.`);
    }

    if (!approvalId) {
      return this.blockForApproval(userId, 3, 'dev.delete_file', target.relativePath, {
        workspaceRoot: root,
        targetPath: target.relativePath,
      });
    }

    const approval = this.getApproval(userId, approvalId);
    if (!approval || approval.status !== 'approved' || approval.actionType !== 'dev.delete_file' || approval.target !== target.relativePath) {
      throw new SecurityError('Valid approved control_approval record is required for Tier 3 delete.');
    }

    const previousContent = readFileSync(target.resolved, 'utf8');
    unlinkSync(target.resolved);
    const ledgerEntry = this.appendLedger({
      userId,
      tier: 3,
      actionType: 'dev.delete_file',
      target: target.relativePath,
      status: 'executed',
      detail: `Deleted file under approval ${approval.id}`,
      rollbackJson: JSON.stringify({
        workspaceRoot: root,
        resolvedPath: target.resolved,
        existed: true,
        previousContent,
      }),
    });
    return { deleted: true, path: target.relativePath, ledgerEntry };
  }

  rollbackAction(userId: string, ledgerId: string): ActionLedgerEntry {
    this.open();
    const entry = this.listLedger(userId, 200).find((e) => e.id === ledgerId);
    if (!entry) throw new Error(`Ledger entry "${ledgerId}" not found.`);
    if (!entry.rollbackJson) throw new Error(`Ledger entry "${ledgerId}" does not contain a rollback snapshot.`);
    if (entry.status === 'rolled_back') return entry;

    const snap = JSON.parse(entry.rollbackJson) as {
      workspaceRoot: string;
      resolvedPath: string;
      existed: boolean;
      previousContent: string | null;
    };
    const root = assertValidWorkspaceRoot(snap.workspaceRoot);
    const verified = assertContainedWorkspaceTarget(root, snap.resolvedPath);

    if (snap.existed) {
      mkdirSync(dirname(verified.resolved), { recursive: true });
      writeFileSync(verified.resolved, snap.previousContent ?? '', 'utf8');
    } else if (existsSync(verified.resolved)) {
      unlinkSync(verified.resolved);
    }

    const rolledBackAt = this.now().toISOString();
    if (this.driver) {
      this.driver.run(
        `UPDATE action_ledger SET status = 'rolled_back', rolled_back_at = ? WHERE id = ? AND user_id = ?`,
        [rolledBackAt, ledgerId, userId],
      );
    } else {
      const idx = this.memLedger.findIndex((e) => e.id === ledgerId && e.userId === userId);
      if (idx >= 0) {
        this.memLedger[idx] = { ...this.memLedger[idx], status: 'rolled_back', rolledBackAt };
      }
    }

    return this.appendLedger({
      userId,
      tier: 1,
      actionType: 'control.rollback',
      target: entry.target,
      status: 'executed',
      detail: `Rolled back ${entry.actionType} (${entry.id})`,
      rollbackJson: null,
    });
  }

  // ── Safe Allowlisted Workspace Command Runner ───────────────────────────

  async runSafeCommand(
    userId: string,
    workspacePath: string,
    preset: SafeCommandPreset,
  ): Promise<DevCommandResult> {
    if (!SAFE_COMMAND_PRESETS.includes(preset)) {
      throw new SecurityError(`Command preset "${String(preset)}" is not in allowlist.`);
    }
    const root = assertValidWorkspaceRoot(workspacePath);
    const { command, args } = resolveCommandTuple(preset);
    const tier: ActionTier = preset === 'git_status' || preset === 'git_diff' || preset === 'node_version' ? 0 : 1;

    const out = await this.commandRunner(command, args, root);
    const entry = this.appendLedger({
      userId,
      tier,
      actionType: `dev.command.${preset}`,
      target: root,
      status: out.exitCode === 0 ? 'executed' : 'failed',
      detail: `exit=${out.exitCode} args=[${args.join(' ')}]`,
      rollbackJson: null,
    });

    return {
      preset,
      exitCode: out.exitCode,
      stdout: out.stdout,
      stderr: out.stderr,
      ledgerId: entry.id,
    };
  }

  submitTierAction(
    userId: string,
    input: { tier: ActionTier; actionType: string; target: string; detail?: string; payload?: Record<string, unknown>; approvalId?: string },
  ): { executed: boolean; ledgerEntry: ActionLedgerEntry } {
    if (input.tier === 3) {
      if (!input.approvalId) {
        this.blockForApproval(userId, 3, input.actionType, input.target, input.payload ?? {});
      }
      const approval = this.getApproval(userId, input.approvalId!);
      if (!approval || approval.status !== 'approved' || approval.actionType !== input.actionType) {
        throw new SecurityError('Tier 3 action requires an approved request matching actionType.');
      }
    }
    const entry = this.appendLedger({
      userId,
      tier: input.tier,
      actionType: input.actionType,
      target: input.target,
      status: 'executed',
      detail: input.detail ?? `Executed Tier ${input.tier} ${input.actionType}`,
      rollbackJson: null,
    });
    return { executed: true, ledgerEntry: entry };
  }

  private blockForApproval(
    userId: string,
    tier: ActionTier,
    actionType: string,
    target: string,
    payload: Record<string, unknown>,
  ): never {
    const ts = this.now().toISOString();
    const ledgerEntry = this.appendLedger({
      userId,
      tier,
      actionType,
      target,
      status: 'awaiting_approval',
      detail: `Tier ${tier} action queued for approval`,
      rollbackJson: null,
    });
    const approval: ControlApprovalRecord = {
      id: randomUUID(),
      userId,
      ledgerId: ledgerEntry.id,
      tier,
      actionType,
      target,
      payloadJson: JSON.stringify(payload),
      status: 'pending',
      decisionNote: null,
      decidedAt: null,
      createdAt: ts,
    };
    if (this.driver) {
      this.driver.run(
        `INSERT INTO control_approvals (id, user_id, ledger_id, tier, action_type, target, payload_json, status, decision_note, decided_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          approval.id,
          approval.userId,
          approval.ledgerId,
          approval.tier,
          approval.actionType,
          approval.target,
          approval.payloadJson,
          approval.status,
          approval.decisionNote,
          approval.decidedAt,
          approval.createdAt,
        ],
      );
    } else {
      this.memApprovals.set(approval.id, approval);
    }
    throw new ApprovalRequiredError(approval, ledgerEntry);
  }

  private appendLedger(input: {
    userId: string;
    tier: ActionTier;
    actionType: string;
    target: string;
    status: LedgerStatus;
    detail: string;
    rollbackJson: string | null;
  }): ActionLedgerEntry {
    this.open();
    const entry: ActionLedgerEntry = {
      id: randomUUID(),
      userId: input.userId,
      tier: input.tier,
      actionType: input.actionType,
      target: input.target,
      status: input.status,
      detail: input.detail,
      rollbackJson: input.rollbackJson,
      rolledBackAt: null,
      createdAt: this.now().toISOString(),
    };
    if (this.driver) {
      this.driver.run(
        `INSERT INTO action_ledger (id, user_id, tier, action_type, target, status, detail, rollback_json, rolled_back_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.id,
          entry.userId,
          entry.tier,
          entry.actionType,
          entry.target,
          entry.status,
          entry.detail,
          entry.rollbackJson,
          entry.rolledBackAt,
          entry.createdAt,
        ],
      );
    } else {
      this.memLedger.push(entry);
    }
    return entry;
  }

  private rowToLedger(row: Record<string, unknown>): ActionLedgerEntry {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      tier: Number(row.tier) as ActionTier,
      actionType: String(row.action_type),
      target: String(row.target),
      status: String(row.status) as LedgerStatus,
      detail: String(row.detail),
      rollbackJson: row.rollback_json ? String(row.rollback_json) : null,
      rolledBackAt: row.rolled_back_at ? String(row.rolled_back_at) : null,
      createdAt: String(row.created_at),
    };
  }

  private rowToApproval(row: Record<string, unknown>): ControlApprovalRecord {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      ledgerId: String(row.ledger_id),
      tier: Number(row.tier) as ActionTier,
      actionType: String(row.action_type),
      target: String(row.target),
      payloadJson: String(row.payload_json),
      status: String(row.status) as ApprovalDecision,
      decisionNote: row.decision_note ? String(row.decision_note) : null,
      decidedAt: row.decided_at ? String(row.decided_at) : null,
      createdAt: String(row.created_at),
    };
  }
}
