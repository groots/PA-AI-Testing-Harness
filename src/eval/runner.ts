import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { resolveProviderName } from '../agent/factory.js';
import { AgentProvider, ProviderName } from '../agent/provider.js';
import { LoadedProjectConfig } from '../config/schema.js';
import { runHarness } from '../runner/orchestrator.js';
import { gradeEvalTrial } from './grader.js';
import { compareEvalReports, renderEvalMarkdown } from './reporter.js';
import { resolveEvalScenarios } from './scenarios.js';
import {
  EvalComparison,
  EvalRunReport,
  EvalScenario,
  EvalScenarioSummary,
  EvalTrialResult,
} from './types.js';

export interface EvalRunOptions {
  harnessRoot?: string;
  reportsRoot?: string;
  caseIds?: string[];
  trials?: number;
  minPassRate?: number;
  provider?: ProviderName;
  model?: string;
  baseUrl?: string;
  vision?: boolean;
  maxSteps?: number;
  agentProvider?: AgentProvider;
  agentProviderFactory?: (scenario: EvalScenario, trial: number) => AgentProvider;
  compareReport?: EvalRunReport;
  onProgress?: (message: string) => void;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to allocate free port for eval fixture'));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

function makeEvalRunId(provider: string, model: string): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
  const slug = `${provider}-${model}`
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return `${stamp}-${slug || 'eval'}`;
}

function buildEvalFixtureConfig(
  harnessRoot: string,
  port: number,
  scenario: EvalScenario,
  vision: boolean,
  maxStepsOverride?: number,
): LoadedProjectConfig {
  const fixtureRoot = path.resolve(harnessRoot, 'fixtures/sample-app');
  const url = `http://127.0.0.1:${port}`;
  const env: Record<string, string> = {
    PORT: String(port),
  };
  if (scenario.injectBugs.length > 0) {
    env.INJECT_BUGS = scenario.injectBugs.join(',');
  }

  return {
    manifestPath: path.resolve(harnessRoot, 'projects/sample-app.yaml'),
    resolvedProjectPath: fixtureRoot,
    effectiveAllowedOrigins: [url],
    manifest: {
      name: `eval-${scenario.id}`,
      path: './fixtures/sample-app',
      baseBranch: 'main',
      preflight: [],
      deterministic: [],
      services: [
        {
          name: 'web',
          command: 'node server.mjs',
          url,
          healthcheck: `${url}/health`,
          startupTimeoutMs: 15_000,
          env,
        },
      ],
      exploratory: {
        enabled: true,
        vision,
        maxSteps: maxStepsOverride ?? scenario.maxSteps,
        recommend: scenario.recommend,
        allowedOrigins: [url],
        journeys: scenario.journeys,
      },
    },
  };
}

export async function runEvalSuite(
  options: EvalRunOptions = {},
): Promise<{ report: EvalRunReport; comparison?: EvalComparison }> {
  const startedDate = new Date();
  const startedMs = startedDate.getTime();
  const harnessRoot = options.harnessRoot ?? process.cwd();
  const reportsRoot = options.reportsRoot ?? path.resolve(harnessRoot, 'reports', '_evals');
  const trials = options.trials ?? 1;
  const minPassRate = options.minPassRate ?? 1.0;
  const vision = options.vision ?? true;
  const progress = options.onProgress ?? (() => undefined);

  if (!Number.isInteger(trials) || trials < 1) {
    throw new Error(`Invalid --trials value "${trials}". Expected a positive integer.`);
  }
  if (Number.isNaN(minPassRate) || minPassRate < 0 || minPassRate > 1) {
    throw new Error(`Invalid --min-pass-rate value "${minPassRate}". Expected a number between 0 and 1.`);
  }

  const scenarios = resolveEvalScenarios(options.caseIds);
  const initialProviderLabel =
    options.agentProvider?.name ??
    (options.agentProviderFactory ? 'custom' : options.provider ?? resolveProviderName());
  const initialModelLabel = options.model ?? 'default';

  const evalRunId = makeEvalRunId(initialProviderLabel, initialModelLabel);
  const reportDir = path.join(reportsRoot, evalRunId);
  const trialsDir = path.join(reportDir, 'trials');
  fs.mkdirSync(trialsDir, { recursive: true });

  let observedProvider = initialProviderLabel;
  let observedModel = initialModelLabel;
  let observedProviderSet = false;

  const scenarioSummaries: EvalScenarioSummary[] = [];

  for (const scenario of scenarios) {
    const trialResults: EvalTrialResult[] = [];

    for (let trial = 1; trial <= trials; trial += 1) {
      progress(`[eval] Running ${scenario.id} (trial ${trial}/${trials})...`);
      const port = await getFreePort();
      const config = buildEvalFixtureConfig(
        harnessRoot,
        port,
        scenario,
        vision,
        options.maxSteps,
      );
      const trialReportsRoot = path.join(trialsDir, `${scenario.id}-trial-${trial}`);
      const providerInstance =
        options.agentProviderFactory?.(scenario, trial) ?? options.agentProvider;

      const harnessReport = await runHarness(config, {
        harnessRoot,
        reportsRoot: trialReportsRoot,
        skipPreflight: true,
        skipDeterministic: true,
        specText: scenario.specText,
        provider: options.provider,
        model: options.model,
        baseUrl: options.baseUrl,
        vision,
        recommend: scenario.recommend,
        maxSteps: options.maxSteps ?? scenario.maxSteps,
        agentProvider: providerInstance,
      });

      if (!observedProviderSet && harnessReport.exploratory?.metrics) {
        observedProvider = harnessReport.exploratory.metrics.provider;
        observedModel = harnessReport.exploratory.metrics.model;
        observedProviderSet = true;
      }

      const graded = gradeEvalTrial(scenario, harnessReport, trial);
      trialResults.push(graded);
      progress(
        `[eval] ${scenario.id} (trial ${trial}/${trials}): ${graded.passed ? 'PASS' : 'FAIL'} (${graded.stepsUsed} steps, ${(graded.durationMs / 1000).toFixed(2)}s)`,
      );
    }

    const passedTrials = trialResults.filter((t) => t.passed).length;
    const totalSteps = trialResults.reduce((acc, t) => acc + t.stepsUsed, 0);
    const totalDuration = trialResults.reduce((acc, t) => acc + t.durationMs, 0);
    const totalInputTokens = trialResults.reduce((acc, t) => acc + (t.inputTokens ?? 0), 0);
    const totalOutputTokens = trialResults.reduce((acc, t) => acc + (t.outputTokens ?? 0), 0);

    scenarioSummaries.push({
      scenarioId: scenario.id,
      description: scenario.description,
      trials,
      passedTrials,
      passRate: passedTrials / trials,
      passAll: passedTrials === trials,
      avgSteps: totalSteps / trials,
      avgDurationMs: totalDuration / trials,
      totalInputTokens,
      totalOutputTokens,
      trialResults,
    });
  }

  const finishedDate = new Date();
  const totalTrials = scenarioSummaries.reduce((acc, s) => acc + s.trials, 0);
  const passedTrials = scenarioSummaries.reduce((acc, s) => acc + s.passedTrials, 0);
  const overallPassRate = totalTrials > 0 ? passedTrials / totalTrials : 0;
  const totalInputTokens = scenarioSummaries.reduce((acc, s) => acc + s.totalInputTokens, 0);
  const totalOutputTokens = scenarioSummaries.reduce((acc, s) => acc + s.totalOutputTokens, 0);

  const reportMarkdownPath = path.join(reportDir, 'eval-report.md');
  const reportJsonPath = path.join(reportDir, 'eval-report.json');

  const report: EvalRunReport = {
    evalRunId,
    provider: observedProvider,
    model: observedModel,
    vision,
    trialsPerScenario: trials,
    minPassRate,
    startedAt: startedDate.toISOString(),
    finishedAt: finishedDate.toISOString(),
    durationMs: finishedDate.getTime() - startedMs,
    totalTrials,
    passedTrials,
    overallPassRate,
    passed: overallPassRate >= minPassRate,
    totalInputTokens,
    totalOutputTokens,
    scenarios: scenarioSummaries,
    reportDir,
    reportMarkdownPath,
    reportJsonPath,
  };

  const comparison = options.compareReport
    ? compareEvalReports(report, options.compareReport)
    : undefined;

  fs.writeFileSync(reportJsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.writeFileSync(reportMarkdownPath, renderEvalMarkdown(report, comparison) + '\n', 'utf8');

  return { report, comparison };
}
