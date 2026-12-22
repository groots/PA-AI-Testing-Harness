import {
  FindingCategory,
  FindingSeverity,
  OverallRunStatus,
  RecommendScope,
  VerdictStatus,
} from '../types.js';

export interface FindingExpectation {
  label: string;
  pattern: RegExp;
  severities?: FindingSeverity[];
  categories?: FindingCategory[];
}

export interface EvalScenario {
  id: string;
  description: string;
  injectBugs: string[];
  journeys: string[];
  specText?: string;
  recommend?: RecommendScope[];
  maxSteps: number;
  expectedStatus: VerdictStatus;
  maxFindings?: number;
  requiredFindings: FindingExpectation[];
  requireBrowserTools: boolean;
  requireHttpTools: boolean;
  requireScreenshot: boolean;
  checkRecommendDiscipline?: boolean;
}

export interface BehavioralCheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

export interface EvalTrialResult {
  scenarioId: string;
  trial: number;
  passed: boolean;
  overallStatus: OverallRunStatus;
  expectedStatus: VerdictStatus;
  statusMatches: boolean;
  findingCount: number;
  matchedFindings: string[];
  missingFindings: string[];
  behavioralChecks: BehavioralCheckResult[];
  stepsUsed: number;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  reportDir: string;
  reportMarkdownPath: string;
  error?: string;
}

export interface EvalScenarioSummary {
  scenarioId: string;
  description: string;
  trials: number;
  passedTrials: number;
  passRate: number;
  passAll: boolean;
  avgSteps: number;
  avgDurationMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  trialResults: EvalTrialResult[];
}

export interface EvalRunReport {
  evalRunId: string;
  provider: string;
  model: string;
  vision: boolean;
  trialsPerScenario: number;
  minPassRate: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  totalTrials: number;
  passedTrials: number;
  overallPassRate: number;
  passed: boolean;
  totalInputTokens: number;
  totalOutputTokens: number;
  scenarios: EvalScenarioSummary[];
  reportDir: string;
  reportMarkdownPath: string;
  reportJsonPath: string;
}

export interface EvalScenarioDelta {
  scenarioId: string;
  baselinePassRate?: number;
  currentPassRate: number;
  passRateDelta?: number;
  baselineAvgSteps?: number;
  currentAvgSteps: number;
  avgStepsDelta?: number;
  baselineAvgDurationMs?: number;
  currentAvgDurationMs: number;
  avgDurationMsDelta?: number;
}

export interface EvalComparison {
  baselineEvalRunId: string;
  baselineProvider: string;
  baselineModel: string;
  overallPassRateDelta: number;
  totalTokensDelta: number;
  durationMsDelta: number;
  scenarios: EvalScenarioDelta[];
}
