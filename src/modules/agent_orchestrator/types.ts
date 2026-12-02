import type { CompletionProviderAdapter } from '../core_router/router.js';
import type { PrivacyMode } from '../core_router/provider_types.js';
import type { LoadedSkill, SkillRegistry } from '../skill_registry/index.js';
import type { ToolGateway } from '../tool_gateway/index.js';
import type { PartitionedMemoryStore } from '../memory_system/types.js';

export type AgentRole = 'CORE' | 'PLANNER' | 'CRITIC' | string;

export interface AgentStep {
  readonly id: string;
  readonly role: AgentRole;
  readonly action: string;
  readonly skillId?: string;
  readonly toolCall?: string;
  readonly status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  readonly result?: string;
  readonly error?: string;
}

export interface AgentPlan {
  readonly planId: string;
  readonly rationale: string;
  readonly steps: AgentStep[];
}

export interface OrchestrationEvent {
  readonly status:
    | 'started'
    | 'routing'
    | 'planning'
    | 'executing'
    | 'critic'
    | 'completed'
    | 'failed'
    | 'budget_hit';
  readonly activeAgent?: string;
  readonly activeSkill?: string;
  readonly toolCall?: string;
  readonly citation?: string;
  readonly jobProgress?: number;
  readonly contentDelta?: string;
  readonly error?: string;
  readonly done?: boolean;
}

export interface AgentBudgets {
  readonly maxSteps: number;
  readonly maxParallelTasks: number;
  readonly maxToolCalls: number;
  readonly timeoutSeconds: number;
}

export interface AgentExecutionContext {
  readonly userId?: string;
  readonly mode: string;
  readonly skillRegistry?: SkillRegistry;
  readonly toolGateway?: ToolGateway;
  readonly memory?: PartitionedMemoryStore;
}

export interface AgentRequest {
  readonly message: string;
  readonly conversationId?: string;
  readonly userId?: string;
  readonly mode?: string;
  readonly forceComplex?: boolean;
  readonly privacyMode?: PrivacyMode;
}

export interface AgentResult {
  readonly ok: boolean;
  readonly content: string;
  readonly summary: string;
  readonly steps: AgentStep[];
  readonly plan?: AgentPlan;
  readonly events: OrchestrationEvent[];
  readonly budgetHit?: boolean;
  readonly error?: string;
}

export type PlannerFn = (
  request: AgentRequest,
  context: AgentExecutionContext,
  budgets: AgentBudgets
) => Promise<AgentPlan>;

export type CriticFn = (
  plan: AgentPlan,
  results: readonly AgentStep[],
  context: AgentExecutionContext
) => Promise<{ ok: boolean; feedback?: string }>;