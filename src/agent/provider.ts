import { ExploratoryVerdict, GitContext } from '../types.js';
import { ToolRegistry } from '../tools/registry.js';

export interface AgentRunInput {
  projectName: string;
  projectRoot: string;
  gitContext: GitContext;
  specText?: string;
  journeys: string[];
  extraInstructions?: string;
  serviceUrls: Record<string, string>;
  maxSteps: number;
  model?: string;
  tools: ToolRegistry;
}

export interface AgentProvider {
  readonly name: string;
  run(input: AgentRunInput): Promise<ExploratoryVerdict>;
}
