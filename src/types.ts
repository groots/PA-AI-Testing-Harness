import { z } from 'zod';

export const VerdictStatusSchema = z.enum(['pass', 'fail', 'warn']);
export type VerdictStatus = z.infer<typeof VerdictStatusSchema>;

export const FindingSeveritySchema = z.enum(['critical', 'high', 'medium', 'low']);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

export const FindingCategorySchema = z.enum([
  'functional',
  'api',
  'ui',
  'console',
  'security',
  'performance',
  'other',
]);
export type FindingCategory = z.infer<typeof FindingCategorySchema>;

export const FindingSchema = z.object({
  severity: FindingSeveritySchema,
  category: FindingCategorySchema,
  title: z.string().min(1),
  description: z.string().min(1),
  reproSteps: z.array(z.string()).default([]),
  evidence: z.array(z.string()).default([]),
});
export type Finding = z.infer<typeof FindingSchema>;

export const TestedScenarioSchema = z.object({
  name: z.string().min(1),
  outcome: z.enum(['pass', 'fail', 'warn', 'skipped']),
  notes: z.string().default(''),
});
export type TestedScenario = z.infer<typeof TestedScenarioSchema>;

export const RecommendationAreaSchema = z.enum([
  'ux',
  'technical',
  'accessibility',
  'performance',
]);
export type RecommendationArea = z.infer<typeof RecommendationAreaSchema>;

export const RecommendationImpactSchema = z.enum(['high', 'medium', 'low']);
export type RecommendationImpact = z.infer<typeof RecommendationImpactSchema>;

export const RecommendationSchema = z.object({
  area: RecommendationAreaSchema,
  impact: RecommendationImpactSchema,
  title: z.string().min(1),
  rationale: z.string().min(1),
  evidence: z.array(z.string()).default([]),
});
export type Recommendation = z.infer<typeof RecommendationSchema>;

export const RecommendScopeSchema = z.enum(['ux', 'technical']);
export type RecommendScope = z.infer<typeof RecommendScopeSchema>;

export const ExploratoryVerdictPayloadSchema = z.object({
  status: VerdictStatusSchema,
  summary: z.string().min(1),
  testedScenarios: z.array(TestedScenarioSchema).default([]),
  findings: z.array(FindingSchema).default([]),
  recommendations: z.array(RecommendationSchema).default([]),
  recommendedRegressionTests: z.array(z.string()).default([]),
});
export type ExploratoryVerdictPayload = z.infer<typeof ExploratoryVerdictPayloadSchema>;
export type ExploratoryVerdictInput = z.input<typeof ExploratoryVerdictPayloadSchema>;

export interface AgentMetrics {
  provider: string;
  model: string;
  stepsUsed: number;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface ExploratoryVerdict extends ExploratoryVerdictPayload {
  metrics: AgentMetrics;
}

export interface GitContext {
  isGitRepo: boolean;
  branch: string;
  headSha: string;
  shortSha: string;
  baseRef: string;
  dirty: boolean;
  changedFiles: string[];
  diff: string;
  diffTruncated: boolean;
  warnings: string[];
}

export interface DeterministicStepResult {
  name: string;
  command: string;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export interface DeterministicPhaseResult {
  skipped: boolean;
  passed: boolean;
  durationMs: number;
  steps: DeterministicStepResult[];
}

export interface ServiceBootSummary {
  name: string;
  url: string;
  healthcheck: string;
  healthy: boolean;
  startupDurationMs: number;
  logPath: string;
  error?: string;
}

export interface ToolCallTrace {
  step: number;
  name: string;
  args: Record<string, unknown>;
  durationMs: number;
  ok: boolean;
  summary: string;
}

export interface ScreenshotRecord {
  name: string;
  filePath: string;
  url: string;
}

export type OverallRunStatus = 'pass' | 'fail' | 'warn' | 'error';

export interface HarnessRunReport {
  runId: string;
  projectName: string;
  projectPath: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  overallStatus: OverallRunStatus;
  exitCode: 0 | 1 | 2;
  git: GitContext;
  preflight?: DeterministicPhaseResult;
  deterministic: DeterministicPhaseResult;
  services: ServiceBootSummary[];
  exploratory?: ExploratoryVerdict;
  toolTrace: ToolCallTrace[];
  screenshots: ScreenshotRecord[];
  reportDir: string;
  reportMarkdownPath: string;
  reportJsonPath: string;
  error?: string;
}
