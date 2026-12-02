import { isTrivialQuery, type CoreRouter } from '../core_router/index.js';
import type { SkillRegistry } from '../skill_registry/index.js';
import type { ToolGateway } from '../tool_gateway/index.js';
import type { PartitionedMemoryStore } from '../memory_system/types.js';
import type {
  AgentBudgets,
  AgentExecutionContext,
  AgentPlan,
  AgentRequest,
  AgentResult,
  AgentStep,
  CriticFn,
  OrchestrationEvent,
  PlannerFn,
} from './types.js';

export interface NoxAgentOrchestratorOptions {
  readonly coreRouter: CoreRouter;
  readonly skillRegistry: SkillRegistry;
  readonly toolGateway?: ToolGateway;
  readonly memory?: PartitionedMemoryStore;
  readonly planner?: PlannerFn;
  readonly critic?: CriticFn;
  readonly budgets: AgentBudgets;
  readonly criticEnabled?: boolean;
}

export class NoxAgentOrchestrator {
  private readonly coreRouter: CoreRouter;
  private readonly skillRegistry: SkillRegistry;
  private readonly toolGateway?: ToolGateway;
  private readonly memory?: PartitionedMemoryStore;
  private readonly planner?: PlannerFn;
  private readonly critic?: CriticFn;
  private readonly budgets: AgentBudgets;
  private readonly criticEnabled: boolean;
  private stepCounter = 0;
  private toolCallCounter = 0;

  constructor(options: NoxAgentOrchestratorOptions) {
    this.coreRouter = options.coreRouter;
    this.skillRegistry = options.skillRegistry;
    this.toolGateway = options.toolGateway;
    this.memory = options.memory;
    this.planner = options.planner;
    this.critic = options.critic;
    this.budgets = options.budgets;
    this.criticEnabled = options.criticEnabled ?? true;
  }

  private makeStep(role: string, action: string, skillId?: string, toolCall?: string): AgentStep {
    return {
      id: `step-${++this.stepCounter}`,
      role,
      action,
      skillId,
      toolCall,
      status: 'pending',
    };
  }

  private async executeStep(
    step: AgentStep,
    request: AgentRequest,
    events: OrchestrationEvent[],
    steps: AgentStep[],
    deadline: number,
    seen: Set<string>
  ): Promise<void> {
    if (Date.now() > deadline) {
      throw new Error(`Timeout after ${this.budgets.timeoutSeconds}s.`);
    }
    const stepKey = `${step.role}:${step.action}`;
    if (seen.has(stepKey)) {
      steps.push({ ...step, status: 'skipped' });
      return;
    }
    seen.add(stepKey);

    steps.push({ ...step, status: 'running' });
    this.stepCounter += 1;

    try {
      if (step.toolCall) {
        this.toolCallCounter += 1;
        if (this.toolCallCounter > this.budgets.maxToolCalls) {
          throw new Error(`Max tool calls (${this.budgets.maxToolCalls}) exceeded.`);
        }
        events.push({ status: 'executing', activeAgent: step.role, toolCall: step.toolCall });
        const toolResult = await this.toolGateway?.execute(step.toolCall, {}, { userId: request.userId });
        steps[steps.length - 1] = { ...steps[steps.length - 1], status: 'completed', result: JSON.stringify(toolResult) };
      } else if (step.skillId) {
        const skill = this.skillRegistry.getSkill(step.skillId);
        if (!skill) {
          throw new Error(`Skill "${step.skillId}" not found.`);
        }
        events.push({ status: 'executing', activeAgent: step.role, activeSkill: skill.manifest.id });
        const result = await this.coreRouter.complete({
          messages: [{ role: 'system', content: skill.instructions }, { role: 'user', content: request.message }],
          capability: 'chat',
          mode: skill.manifest.recommendedMode,
          ...(request.privacyMode ? { privacyMode: request.privacyMode } : {}),
        });
        steps[steps.length - 1] = { ...steps[steps.length - 1], status: 'completed', result: result.content };
      } else {
        throw new Error(`Step ${step.id} has neither toolCall nor skillId.`);
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'PrivacyPolicyViolationError') {
        throw error;
      }
      steps[steps.length - 1] = { ...steps[steps.length - 1], status: 'failed', error: error instanceof Error ? error.message : String(error) };
    }
  }

  async run(request: AgentRequest): Promise<AgentResult> {
    const events: OrchestrationEvent[] = [];
    const steps: AgentStep[] = [];
    const startTime = Date.now();
    const deadline = startTime + this.budgets.timeoutSeconds * 1000;
    const seen = new Set<string>();

    events.push({ status: 'started', activeAgent: 'CORE' });

    const simple = !request.forceComplex && isTrivialQuery(request.message);

    if (simple) {
      events.push({ status: 'routing', activeAgent: 'CORE' });
      try {
        const result = await this.coreRouter.complete({
          messages: [{ role: 'user', content: request.message }],
          capability: 'chat',
          mode: request.mode ?? 'normal',
          ...(request.privacyMode ? { privacyMode: request.privacyMode } : {}),
        });
        steps.push({
          id: `step-${++this.stepCounter}`,
          role: 'CORE',
          action: 'chat',
          status: 'completed',
          result: result.content,
        });
        events.push({ status: 'completed', activeAgent: 'CORE', contentDelta: result.content, done: true });
        return { ok: true, content: result.content, summary: `Fast path: ${result.content}`, steps, events };
      } catch (error) {
        if (error instanceof Error && error.name === 'PrivacyPolicyViolationError') {
          throw error;
        }
        events.push({ status: 'failed', error: error instanceof Error ? error.message : String(error) });
        return { ok: false, content: '', summary: '', steps, events, error: error instanceof Error ? error.message : String(error) };
      }
    }

    events.push({ status: 'planning', activeAgent: 'PLANNER' });

    let plan: AgentPlan | undefined;
    try {
      plan = await this.planner?.(request, { userId: request.userId, mode: request.mode ?? 'normal', skillRegistry: this.skillRegistry, toolGateway: this.toolGateway, memory: this.memory }, this.budgets);
    } catch (error) {
      events.push({ status: 'failed', error: error instanceof Error ? error.message : String(error) });
      return { ok: false, content: '', summary: '', steps, events, error: error instanceof Error ? error.message : String(error) };
    }

    if (!plan) {
      events.push({ status: 'failed', error: 'Planner did not produce a plan.' });
      return { ok: false, content: '', summary: '', steps, events, error: 'Planner did not produce a plan.' };
    }

    events.push({ status: 'executing', activeAgent: 'PLANNER', activeSkill: plan.steps[0]?.skillId });

    for (const step of plan.steps) {
      if (Date.now() > deadline) {
        events.push({ status: 'budget_hit', activeAgent: 'CORE', error: `Timeout after ${this.budgets.timeoutSeconds}s.` });
        return { ok: false, content: '', summary: 'Budget hit: timeout.', steps, events, budgetHit: true, error: 'timeout' };
      }
      if (this.stepCounter >= this.budgets.maxSteps) {
        events.push({ status: 'budget_hit', activeAgent: 'CORE', error: `Max steps (${this.budgets.maxSteps}) exceeded.` });
        return { ok: false, content: '', summary: 'Budget hit: max steps.', steps, events, budgetHit: true, error: 'max_steps' };
      }
      if (this.toolCallCounter >= this.budgets.maxToolCalls) {
        events.push({ status: 'budget_hit', activeAgent: 'CORE', error: `Max tool calls (${this.budgets.maxToolCalls}) exceeded.` });
        return { ok: false, content: '', summary: 'Budget hit: max tool calls.', steps, events, budgetHit: true, error: 'max_tool_calls' };
      }
      await this.executeStep(step, request, events, steps, deadline, seen);
    }

    if (this.criticEnabled && this.critic) {
      events.push({ status: 'critic', activeAgent: 'CRITIC' });
      const verdict = await this.critic(plan, steps, { userId: request.userId, mode: request.mode ?? 'normal' });
      if (!verdict.ok) {
        events.push({ status: 'failed', error: verdict.feedback ?? 'Critic rejected.' });
        return { ok: false, content: '', summary: `Critic rejected: ${verdict.feedback ?? 'no feedback'}`, steps, events, error: verdict.feedback };
      }
    }

    const content = steps.filter(s => s.status === 'completed').map(s => s.result ?? '').join('\n');
    events.push({ status: 'completed', activeAgent: 'CORE', contentDelta: content, done: true });
    return { ok: true, content, summary: content, steps, events, plan };
  }
}