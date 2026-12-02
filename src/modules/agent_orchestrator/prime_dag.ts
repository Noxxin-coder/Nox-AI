import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../memory_system/sqlite_driver.js';
import type { PrivacyMode } from '../core_router/provider_types.js';

export const PRIME_MODES = [
  'autonomous',
  'direct',
  'collaboration',
  'debate',
  'council',
  'swarm',
  'sequential',
  'deep_research',
  'architect',
  'critic',
  'review',
  'simulation',
] as const;

export type PrimeMode = (typeof PRIME_MODES)[number];
export type WorkspacePrivacyMode = 'local_only' | 'hybrid' | 'cloud_allowed';

export interface WorkspaceRecord {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly rootPath: string | null;
  readonly privacyMode: WorkspacePrivacyMode;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type PrimeNodeStatus = 'pending' | 'running' | 'completed' | 'failed' | 'paused' | 'cancelled';
export type PrimeRunStatus = 'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed' | 'LOOP_LIMIT_EXCEEDED';

export interface PrimeDagNode {
  readonly id: string;
  readonly label: string;
  readonly role: string;
  readonly dependsOn: readonly string[];
  readonly depth: number;
  status: PrimeNodeStatus;
  retries: number;
  output?: string;
  error?: string;
}

export interface PrimeCheckpoint {
  readonly id: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly status: PrimeNodeStatus;
  readonly snapshotJson: string;
  readonly createdAt: string;
}

export interface PrimeRunRecord {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string | null;
  readonly goal: string;
  readonly mode: PrimeMode;
  readonly privacyMode: PrivacyMode;
  status: PrimeRunStatus;
  readonly nodes: PrimeDagNode[];
  error?: string;
  readonly createdAt: string;
  updatedAt: string;
}

export const PRIME_MAX_DEPTH = 3;
export const PRIME_MAX_TASKS = 16;
export const PRIME_MAX_RETRIES = 2;

export type PrimeStepExecutor = (
  node: PrimeDagNode,
  run: PrimeRunRecord,
) => Promise<string>;

export interface PrimeDagOrchestratorOptions {
  readonly driver?: SqliteDriver;
  readonly executor?: PrimeStepExecutor;
  readonly now?: () => Date;
}

/** Build deterministic DAG templates for all 12 PRIME operating modes. */
export function buildDagTemplate(mode: PrimeMode, goal: string): PrimeDagNode[] {
  const short = goal.slice(0, 80);
  switch (mode) {
    case 'direct':
      return [{ id: 'n1', label: `Direct answer: ${short}`, role: 'CORE', dependsOn: [], depth: 0, status: 'pending', retries: 0 }];
    case 'debate':
      return [
        { id: 'pro', label: 'Proponent argument', role: 'ADVOCATE', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'con', label: 'Counter-argument & risks', role: 'SKEPTIC', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'judge', label: 'Synthesize balanced verdict', role: 'JUDGE', dependsOn: ['pro', 'con'], depth: 1, status: 'pending', retries: 0 },
      ];
    case 'council':
      return [
        { id: 'arch', label: 'Architecture advisor', role: 'ARCHITECT', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'sec', label: 'Security advisor', role: 'SECURITY', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'perf', label: 'Performance advisor', role: 'PERFORMANCE', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'chair', label: 'Council consensus', role: 'CHAIR', dependsOn: ['arch', 'sec', 'perf'], depth: 1, status: 'pending', retries: 0 },
      ];
    case 'swarm':
      return [
        { id: 'w1', label: 'Swarm shard 1', role: 'WORKER_1', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'w2', label: 'Swarm shard 2', role: 'WORKER_2', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'w3', label: 'Swarm shard 3', role: 'WORKER_3', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'agg', label: 'Merge swarm outputs', role: 'AGGREGATOR', dependsOn: ['w1', 'w2', 'w3'], depth: 1, status: 'pending', retries: 0 },
      ];
    case 'collaboration':
      return [
        { id: 'research', label: 'Gather context', role: 'RESEARCHER', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'draft', label: 'Draft solution', role: 'BUILDER', dependsOn: ['research'], depth: 1, status: 'pending', retries: 0 },
        { id: 'polish', label: 'Collaborative polish', role: 'EDITOR', dependsOn: ['draft'], depth: 2, status: 'pending', retries: 0 },
      ];
    case 'sequential':
      return [
        { id: 'step1', label: 'Stage 1: Parse goal', role: 'STAGE_1', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'step2', label: 'Stage 2: Execute plan', role: 'STAGE_2', dependsOn: ['step1'], depth: 1, status: 'pending', retries: 0 },
        { id: 'step3', label: 'Stage 3: Verify output', role: 'STAGE_3', dependsOn: ['step2'], depth: 2, status: 'pending', retries: 0 },
      ];
    case 'deep_research':
      return [
        { id: 'plan', label: 'Plan sub-queries', role: 'PLANNER', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'gather', label: 'Retrieve sources', role: 'RESEARCHER', dependsOn: ['plan'], depth: 1, status: 'pending', retries: 0 },
        { id: 'verify', label: 'Cross-source contradiction check', role: 'VERIFIER', dependsOn: ['gather'], depth: 2, status: 'pending', retries: 0 },
        { id: 'report', label: 'Cite & summarize', role: 'REPORTER', dependsOn: ['verify'], depth: 3, status: 'pending', retries: 0 },
      ];
    case 'architect':
      return [
        { id: 'reqs', label: 'Analyze boundaries & constraints', role: 'ANALYST', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'design', label: 'Design component interfaces', role: 'ARCHITECT', dependsOn: ['reqs'], depth: 1, status: 'pending', retries: 0 },
        { id: 'risks', label: 'Failure mode review', role: 'CRITIC', dependsOn: ['design'], depth: 2, status: 'pending', retries: 0 },
      ];
    case 'critic':
    case 'review':
      return [
        { id: 'inspect', label: 'Inspect implementation/plan', role: 'REVIEWER', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'findings', label: 'Produce severity-ranked findings', role: 'CRITIC', dependsOn: ['inspect'], depth: 1, status: 'pending', retries: 0 },
      ];
    case 'simulation':
      return [
        { id: 'setup', label: 'Define scenario assumptions', role: 'MODELER', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'sim_a', label: 'Baseline simulation', role: 'SIM_A', dependsOn: ['setup'], depth: 1, status: 'pending', retries: 0 },
        { id: 'sim_b', label: 'Stress scenario', role: 'SIM_B', dependsOn: ['setup'], depth: 1, status: 'pending', retries: 0 },
        { id: 'compare', label: 'Compare outcomes', role: 'ANALYST', dependsOn: ['sim_a', 'sim_b'], depth: 2, status: 'pending', retries: 0 },
      ];
    case 'autonomous':
    default:
      return [
        { id: 'plan', label: 'Decompose goal into DAG', role: 'PLANNER', dependsOn: [], depth: 0, status: 'pending', retries: 0 },
        { id: 'exec', label: 'Execute primary tasks', role: 'EXECUTOR', dependsOn: ['plan'], depth: 1, status: 'pending', retries: 0 },
        { id: 'critic', label: 'Critic verification gate', role: 'CRITIC', dependsOn: ['exec'], depth: 2, status: 'pending', retries: 0 },
      ];
  }
}

export function validateDagCeilings(nodes: readonly PrimeDagNode[]): { ok: boolean; reason?: string } {
  if (nodes.length > PRIME_MAX_TASKS) {
    return { ok: false, reason: `DAG task count ${nodes.length} exceeds PRIME_MAX_TASKS (${PRIME_MAX_TASKS}).` };
  }
  for (const n of nodes) {
    if (n.depth > PRIME_MAX_DEPTH) {
      return { ok: false, reason: `Node "${n.id}" depth ${n.depth} exceeds PRIME_MAX_DEPTH (${PRIME_MAX_DEPTH}).` };
    }
  }
  // Cycle detection via Kahn's algorithm
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    children.set(n.id, []);
  }
  for (const n of nodes) {
    for (const dep of n.dependsOn) {
      if (!byId.has(dep)) return { ok: false, reason: `Node "${n.id}" depends on unknown node "${dep}".` };
      inDegree.set(n.id, (inDegree.get(n.id) ?? 0) + 1);
      children.get(dep)!.push(n.id);
    }
  }
  const queue = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const ch of children.get(cur) ?? []) {
      const nextDeg = (inDegree.get(ch) ?? 0) - 1;
      inDegree.set(ch, nextDeg);
      if (nextDeg === 0) queue.push(ch);
    }
  }
  if (visited !== nodes.length) {
    return { ok: false, reason: 'DAG contains a dependency cycle.' };
  }
  return { ok: true };
}

export class PrimeDagOrchestrator {
  private readonly driver: SqliteDriver | undefined;
  private readonly executor: PrimeStepExecutor;
  private readonly now: () => Date;
  private readonly memWorkspaces = new Map<string, WorkspaceRecord>();
  private readonly memRuns = new Map<string, PrimeRunRecord>();
  private readonly memCheckpoints = new Map<string, PrimeCheckpoint[]>();
  private opened = false;

  constructor(options: PrimeDagOrchestratorOptions = {}) {
    this.driver = options.driver;
    this.now = options.now ?? (() => new Date());
    this.executor = options.executor ?? (async (node, run) => `[${node.role}] Completed "${node.label}" for "${run.goal.slice(0, 60)}"`);
  }

  open(): void {
    if (this.opened) return;
    if (this.driver) {
      this.driver.exec(`
        CREATE TABLE IF NOT EXISTS workspaces (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'desktop-user',
          name TEXT NOT NULL,
          root_path TEXT,
          privacy_mode TEXT NOT NULL DEFAULT 'hybrid',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS prime_jobs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          workspace_id TEXT,
          goal TEXT NOT NULL,
          mode TEXT NOT NULL,
          privacy_mode TEXT NOT NULL,
          status TEXT NOT NULL,
          nodes_json TEXT NOT NULL,
          error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_prime_jobs_user ON prime_jobs (user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS prime_checkpoints (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          status TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_prime_checkpoints_run ON prime_checkpoints (run_id, created_at ASC);
      `);
      // Migrate legacy workspaces table (M3 created workspaces without user_id column)
      const cols = this.driver.all<{ name: string }>(`PRAGMA table_info(workspaces)`);
      if (!cols.some((c) => c.name === 'user_id')) {
        this.driver.exec(`ALTER TABLE workspaces ADD COLUMN user_id TEXT NOT NULL DEFAULT 'desktop-user';`);
      }
    }
    this.opened = true;
  }

  close(): void {
    this.opened = false;
  }

  // ── Workspaces ───────────────────────────────────────────────────────────

  createWorkspace(
    userId: string,
    input: { name: string; rootPath?: string | null; privacyMode?: WorkspacePrivacyMode },
  ): WorkspaceRecord {
    this.open();
    const name = input.name.trim();
    if (!name) throw new Error('Workspace name is required.');
    const ts = this.now().toISOString();
    const ws: WorkspaceRecord = {
      id: randomUUID(),
      userId,
      name,
      rootPath: input.rootPath?.trim() || null,
      privacyMode: input.privacyMode ?? 'hybrid',
      createdAt: ts,
      updatedAt: ts,
    };
    if (this.driver) {
      this.driver.run(
        `INSERT INTO workspaces (id, user_id, name, root_path, privacy_mode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [ws.id, ws.userId, ws.name, ws.rootPath, ws.privacyMode, ws.createdAt, ws.updatedAt],
      );
    } else {
      this.memWorkspaces.set(ws.id, ws);
    }
    return ws;
  }

  listWorkspaces(userId: string): WorkspaceRecord[] {
    this.open();
    if (this.driver) {
      const rows = this.driver.all<Record<string, unknown>>(
        `SELECT * FROM workspaces WHERE user_id = ? ORDER BY updated_at DESC`,
        [userId],
      );
      return rows.map((r) => this.rowToWorkspace(r));
    }
    return Array.from(this.memWorkspaces.values()).filter((w) => w.userId === userId);
  }

  deleteWorkspace(userId: string, workspaceId: string): boolean {
    this.open();
    if (this.driver) {
      const info = this.driver.run(`DELETE FROM workspaces WHERE id = ? AND user_id = ?`, [workspaceId, userId]);
      return info.changes > 0;
    }
    const existing = this.memWorkspaces.get(workspaceId);
    if (!existing || existing.userId !== userId) return false;
    this.memWorkspaces.delete(workspaceId);
    return true;
  }

  // ── PRIME DAG Runs ───────────────────────────────────────────────────────

  async startRun(
    userId: string,
    input: {
      goal: string;
      mode?: PrimeMode;
      workspaceId?: string | null;
      privacyMode?: PrivacyMode;
      customNodes?: PrimeDagNode[];
      autoExecute?: boolean;
    },
  ): Promise<PrimeRunRecord> {
    this.open();
    const goal = input.goal.trim();
    if (!goal) throw new Error('Goal is required.');
    const mode: PrimeMode = input.mode && PRIME_MODES.includes(input.mode) ? input.mode : 'autonomous';
    const nodes: PrimeDagNode[] = input.customNodes
      ? input.customNodes.map((n) => ({ ...n, status: n.status ?? 'pending', retries: n.retries ?? 0 }))
      : buildDagTemplate(mode, goal);

    const ts = this.now().toISOString();
    const ceilingCheck = validateDagCeilings(nodes);
    const run: PrimeRunRecord = {
      id: randomUUID(),
      userId,
      workspaceId: input.workspaceId ?? null,
      goal,
      mode,
      privacyMode: input.privacyMode ?? 'hybrid',
      status: ceilingCheck.ok ? 'queued' : 'LOOP_LIMIT_EXCEEDED',
      nodes,
      ...(ceilingCheck.ok ? {} : { error: ceilingCheck.reason }),
      createdAt: ts,
      updatedAt: ts,
    };

    this.saveRun(run);
    if (!ceilingCheck.ok) return run;

    if (input.autoExecute !== false) {
      return this.executePendingNodes(run);
    }
    return run;
  }

  async executePendingNodes(run: PrimeRunRecord): Promise<PrimeRunRecord> {
    if (run.status === 'cancelled' || run.status === 'paused' || run.status === 'LOOP_LIMIT_EXCEEDED') {
      return run;
    }
    run.status = 'running';
    this.saveRun(run);

    const completedIds = new Set(run.nodes.filter((n) => n.status === 'completed').map((n) => n.id));
    let progressed = true;
    while (progressed) {
      progressed = false;
      const latest = this.getRun(run.userId, run.id)?.run;
      if (!latest || latest.status === 'paused' || latest.status === 'cancelled') {
        return latest ?? run;
      }

      for (const node of run.nodes) {
        if (node.status !== 'pending') continue;
        const depsReady = node.dependsOn.every((d) => completedIds.has(d));
        if (!depsReady) continue;

        progressed = true;
        node.status = 'running';
        this.saveRun(run);

        let done = false;
        while (!done && node.retries <= PRIME_MAX_RETRIES) {
          try {
            node.output = await this.executor(node, run);
            node.status = 'completed';
            completedIds.add(node.id);
            done = true;
          } catch (err) {
            node.retries += 1;
            if (node.retries > PRIME_MAX_RETRIES) {
              node.status = 'failed';
              node.error = err instanceof Error ? err.message : 'Node execution failed.';
              run.status = 'failed';
              run.error = node.error;
              this.recordCheckpoint(run.id, node);
              this.saveRun(run);
              return run;
            }
          }
        }
        this.recordCheckpoint(run.id, node);
        run.updatedAt = this.now().toISOString();
        this.saveRun(run);
      }
    }

    if (run.nodes.every((n) => n.status === 'completed')) {
      run.status = 'completed';
      run.updatedAt = this.now().toISOString();
      this.saveRun(run);
    }
    return run;
  }

  pauseRun(userId: string, runId: string): PrimeRunRecord | undefined {
    const found = this.getRun(userId, runId);
    if (!found) return undefined;
    if (found.run.status === 'running' || found.run.status === 'queued') {
      found.run.status = 'paused';
      found.run.updatedAt = this.now().toISOString();
      this.saveRun(found.run);
    }
    return found.run;
  }

  async resumeRun(userId: string, runId: string): Promise<PrimeRunRecord | undefined> {
    const found = this.getRun(userId, runId);
    if (!found) return undefined;
    if (found.run.status === 'paused' || found.run.status === 'queued') {
      found.run.status = 'running';
      found.run.updatedAt = this.now().toISOString();
      this.saveRun(found.run);
      return this.executePendingNodes(found.run);
    }
    return found.run;
  }

  cancelRun(userId: string, runId: string): PrimeRunRecord | undefined {
    const found = this.getRun(userId, runId);
    if (!found) return undefined;
    if (found.run.status !== 'completed' && found.run.status !== 'cancelled') {
      found.run.status = 'cancelled';
      for (const n of found.run.nodes) {
        if (n.status === 'pending' || n.status === 'running') n.status = 'cancelled';
      }
      found.run.updatedAt = this.now().toISOString();
      this.saveRun(found.run);
    }
    return found.run;
  }

  listRuns(userId: string): PrimeRunRecord[] {
    this.open();
    if (this.driver) {
      const rows = this.driver.all<Record<string, unknown>>(
        `SELECT * FROM prime_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 100`,
        [userId],
      );
      return rows.map((r) => this.rowToRun(r));
    }
    return Array.from(this.memRuns.values())
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getRun(userId: string, runId: string): { run: PrimeRunRecord; checkpoints: PrimeCheckpoint[] } | undefined {
    this.open();
    if (this.driver) {
      const row = this.driver.get<Record<string, unknown>>(
        `SELECT * FROM prime_jobs WHERE id = ? AND user_id = ? LIMIT 1`,
        [runId, userId],
      );
      if (!row) return undefined;
      const cpRows = this.driver.all<Record<string, unknown>>(
        `SELECT * FROM prime_checkpoints WHERE run_id = ? ORDER BY created_at ASC, rowid ASC`,
        [runId],
      );
      return {
        run: this.rowToRun(row),
        checkpoints: cpRows.map((c) => ({
          id: String(c.id),
          runId: String(c.run_id),
          nodeId: String(c.node_id),
          status: String(c.status) as PrimeNodeStatus,
          snapshotJson: String(c.snapshot_json),
          createdAt: String(c.created_at),
        })),
      };
    }
    const run = this.memRuns.get(runId);
    if (!run || run.userId !== userId) return undefined;
    return { run, checkpoints: [...(this.memCheckpoints.get(runId) ?? [])] };
  }

  private saveRun(run: PrimeRunRecord): void {
    if (this.driver) {
      this.driver.run(
        `INSERT INTO prime_jobs (id, user_id, workspace_id, goal, mode, privacy_mode, status, nodes_json, error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, nodes_json = excluded.nodes_json, error = excluded.error, updated_at = excluded.updated_at`,
        [run.id, run.userId, run.workspaceId, run.goal, run.mode, run.privacyMode, run.status, JSON.stringify(run.nodes), run.error ?? null, run.createdAt, run.updatedAt],
      );
    } else {
      this.memRuns.set(run.id, run);
    }
  }

  private recordCheckpoint(runId: string, node: PrimeDagNode): void {
    const cp: PrimeCheckpoint = {
      id: randomUUID(),
      runId,
      nodeId: node.id,
      status: node.status,
      snapshotJson: JSON.stringify({ id: node.id, status: node.status, output: node.output, error: node.error }),
      createdAt: this.now().toISOString(),
    };
    if (this.driver) {
      this.driver.run(
        `INSERT INTO prime_checkpoints (id, run_id, node_id, status, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [cp.id, cp.runId, cp.nodeId, cp.status, cp.snapshotJson, cp.createdAt],
      );
    } else {
      const list = this.memCheckpoints.get(runId) ?? [];
      list.push(cp);
      this.memCheckpoints.set(runId, list);
    }
  }

  private rowToWorkspace(row: Record<string, unknown>): WorkspaceRecord {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      name: String(row.name),
      rootPath: row.root_path ? String(row.root_path) : null,
      privacyMode: (row.privacy_mode as WorkspacePrivacyMode) || 'hybrid',
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private rowToRun(row: Record<string, unknown>): PrimeRunRecord {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      workspaceId: row.workspace_id ? String(row.workspace_id) : null,
      goal: String(row.goal),
      mode: String(row.mode) as PrimeMode,
      privacyMode: (row.privacy_mode as PrivacyMode) || 'hybrid',
      status: String(row.status) as PrimeRunStatus,
      nodes: JSON.parse(String(row.nodes_json ?? '[]')) as PrimeDagNode[],
      ...(row.error ? { error: String(row.error) } : {}),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}
