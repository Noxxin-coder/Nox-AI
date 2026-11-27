import type { ChatMessage } from '../../providers/openaiCompatible.js';

export type InteractionMode =
  | 'normal'
  | 'expert'
  | 'research'
  | 'teacher'
  | 'creative'
  | 'developer'
  | 'analyst'
  | 'autonomous'
  | 'critical'
  | 'concise'
  | 'deep_think';

export const DEFAULT_INTERACTION_MODE = 'normal';

export interface InteractionModeConfig {
  readonly mode: InteractionMode;
  readonly label: string;
  readonly description: string;
  readonly systemPromptAdditions: readonly string[];
  readonly temperature: number;
  readonly maxTokens: number;
}

export const INTERACTION_MODE_CONFIGS: Record<InteractionMode, InteractionModeConfig> = {
  normal: {
    mode: 'normal',
    label: 'Normal',
    description: 'Standard conversational mode.',
    systemPromptAdditions: [],
    temperature: 0.7,
    maxTokens: 1024,
  },
  expert: {
    mode: 'expert',
    label: 'Expert',
    description: 'Deep reasoning with specialized domain guidance.',
    systemPromptAdditions: ['You are an expert in your field. Provide thorough, technical answers.'],
    temperature: 0.3,
    maxTokens: 2048,
  },
  research: {
    mode: 'research',
    label: 'Research',
    description: 'Multi-step investigation with source consideration.',
    systemPromptAdditions: [
      'Consider multiple perspectives and cite reasoning steps.',
      'Acknowledge uncertainty and unknowns.',
    ],
    temperature: 0.2,
    maxTokens: 4096,
  },
  teacher: {
    mode: 'teacher',
    label: 'Teacher',
    description: 'Educational guidance with explanations and examples.',
    systemPromptAdditions: [
      'Explain concepts step by step.',
      'Provide relevant examples and analogies.',
      'Test understanding with questions.',
    ],
    temperature: 0.5,
    maxTokens: 2048,
  },
  creative: {
    mode: 'creative',
    label: 'Creative',
    description: 'Idea generation and imaginative exploration.',
    systemPromptAdditions: [
      'Be imaginative and original.',
      'Explore unusual combinations.',
      'Provide conceptual ideas rather than implementation details unless asked.',
    ],
    temperature: 0.8,
    maxTokens: 2048,
  },
  developer: {
    mode: 'developer',
    label: 'Developer',
    description: 'Software engineering tasks with code examples.',
    systemPromptAdditions: [
      'Provide runnable code examples when possible.',
      'Explain trade-offs of different approaches.',
      'Follow best practices and style conventions.',
    ],
    temperature: 0.3,
    maxTokens: 2048,
  },
  analyst: {
    mode: 'analyst',
    label: 'Analyst',
    description: 'Data analysis and pattern recognition.',
    systemPromptAdditions: [
      'Break down complex problems into structured analysis.',
      'Identify patterns and trends.',
      'Present findings concisely.',
    ],
    temperature: 0.2,
    maxTokens: 2048,
  },
  autonomous: {
    mode: 'autonomous',
    label: 'Autonomous',
    description: 'Self-directed task execution with minimal prompting.',
    systemPromptAdditions: [
      'Take initiative to ask clarifying questions if needed.',
      'Structure outputs for downstream processing.',
      'Note assumptions and limitations.',
    ],
    temperature: 0.5,
    maxTokens: 2048,
  },
  critical: {
    mode: 'critical',
    label: 'Critical',
    description: 'High-stakes decision analysis with thorough risk assessment.',
    systemPromptAdditions: [
      'Perform thorough risk assessment.',
      'Identify all reasonable options with pros and cons.',
      'Flag assumptions and constraints explicitly.',
      'Do NOT provide legal, medical, or financial advice as fact; always include appropriate disclaimers.',
    ],
    temperature: 0.1,
    maxTokens: 2048,
  },
  concise: {
    mode: 'concise',
    label: 'Concise',
    description: 'Short, direct answers without unnecessary elaboration.',
    systemPromptAdditions: ['Provide the shortest accurate answer possible.'],
    temperature: 0.3,
    maxTokens: 512,
  },
  deep_think: {
    mode: 'deep_think',
    label: 'Deep Think',
    description: 'Extended reasoning with comprehensive analysis.',
    systemPromptAdditions: [
      'Chain-of-thought reasoning: think step by step before answering.',
      'Consider edge cases and potential pitfalls.',
      'Provide detailed reasoning trace with your final answer.',
    ],
    temperature: 0.1,
    maxTokens: 8192,
  },
};

export function resolveInteractionModeConfig(
  mode: InteractionMode
): InteractionModeConfig {
  const config = INTERACTION_MODE_CONFIGS[mode];
  if (config === undefined) {
    throw new Error(`Unknown interaction mode: "${mode}".`);
  }
  return config;
}

export function buildSystemPrompt(
  mode: InteractionMode,
  basePrompt?: string
): string {
  const config = resolveInteractionModeConfig(mode);
  const additions = config.systemPromptAdditions.join('\n');
  const parts = [''];
  if (basePrompt) {
    parts.unshift(basePrompt);
  }
  if (additions) {
    parts.push(additions);
  }
  return parts.join('\n\n');
}

export function isTrivialQuery(message: string): boolean {
  const trimmed = message.trim();
  if (trimmed.length < 20) {
    return true;
  }
  if (/^\?/.test(trimmed)) {
    return true;
  }
  return false;
}