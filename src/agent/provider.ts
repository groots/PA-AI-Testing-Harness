import { ExploratoryVerdict, GitContext, RecommendScope } from '../types.js';
import { ToolRegistry } from '../tools/registry.js';

export type ProviderName = 'gemini' | 'anthropic' | 'openai';

export interface AgentRunInput {
  projectName: string;
  projectRoot: string;
  gitContext: GitContext;
  specText?: string;
  specOnly?: boolean;
  journeys: string[];
  extraInstructions?: string;
  serviceUrls: Record<string, string>;
  maxSteps: number;
  model?: string;
  vision?: boolean;
  recommend?: RecommendScope[];
  tools: ToolRegistry;
}

export interface AgentProvider {
  readonly name: string;
  run(input: AgentRunInput): Promise<ExploratoryVerdict>;
}
