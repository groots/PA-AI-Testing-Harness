import fs from 'node:fs';
import path from 'node:path';
import {
  createAgentProvider,
  createFallbackAgentProvider,
  isProviderName,
} from '../agent/factory.js';
import { AgentProvider, ProviderName } from '../agent/provider.js';
import { isRetryableProviderError } from '../agent/retry.js';
import { LoadedProjectConfig } from '../config/schema.js';
import { extractGitContext } from '../git/diff.js';
import { writeReportFiles } from '../reporting/reporter.js';
import { ToolRegistry } from '../tools/registry.js';
import {
  DeterministicPhaseResult,
  ExploratoryVerdict,
  HarnessRunReport,
  OverallRunStatus,
  RecommendScope,
  ScreenshotRecord,
  ServiceBootSummary,
  ToolCallTrace,
} from '../types.js';
import { runDeterministicPhase } from './deterministic.js';
import { ServiceLifecycleManager } from './lifecycle.js';

export interface HarnessRunOptions {
  harnessRoot?: string;
  reportsRoot?: string;
  skipPreflight?: boolean;
  skipDeterministic?: boolean;
  skipAgent?: boolean;
  forceAgent?: boolean;
  continueOnError?: boolean;
  specText?: string;
  specOnly?: boolean;
  diffRef?: string;
  provider?: ProviderName;
  model?: string;
  fallbackProvider?: ProviderName;
  fallbackModel?: string;
  baseUrl?: string;
  vision?: boolean;
  recommend?: RecommendScope[];
  maxSteps?: number;
  strict?: boolean;
  agentProvider?: AgentProvider;
  fallbackAgentProvider?: AgentProvider;
  onProgress?: (message: string) => void;
}

function makeRunId(shortSha: string): string {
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
  const cleanSha = shortSha.replace(/[^a-zA-Z0-9_-]/g, '') || 'local';
  return `${stamp}-${cleanSha}`;
}

export async function runHarness(
  config: LoadedProjectConfig,
  options: HarnessRunOptions = {},
): Promise<HarnessRunReport> {
  const startedDate = new Date();
  const startedMs = startedDate.getTime();
  const harnessRoot = options.harnessRoot ?? process.cwd();
  const reportsRoot = options.reportsRoot ?? path.resolve(harnessRoot, 'reports');
  const progress = options.onProgress ?? (() => undefined);

  if (!fs.existsSync(config.resolvedProjectPath)) {
    throw new Error(
      `Project directory does not exist for "${config.manifest.name}": ${config.resolvedProjectPath}`,
    );
  }

  if (options.specOnly && !options.specText?.trim()) {
    throw new Error('--spec-only requires --spec <textOrFile> to be provided.');
  }

  progress(`Extracting git context from ${config.resolvedProjectPath}...`);
  const git = await extractGitContext(config.resolvedProjectPath, {
    baseBranch: config.manifest.baseBranch,
    diffRef: options.diffRef,
    gitRepos: config.manifest.gitRepos,
  });

  const runId = makeRunId(git.shortSha);
  const reportDir = path.join(reportsRoot, config.manifest.name, runId);
  const logsDir = path.join(reportDir, 'logs');
  const screenshotsDir = path.join(reportDir, 'screenshots');
  const reportMarkdownPath = path.join(reportDir, 'report.md');
  const reportJsonPath = path.join(reportDir, 'report.json');
  fs.mkdirSync(reportDir, { recursive: true });

  // Phase 0: Preflight Prerequisites (e.g., DB readiness / docker compose up -d)
  let preflight: DeterministicPhaseResult | undefined;
  let preflightError: string | undefined;
  if (config.manifest.preflight.length > 0 && !options.skipPreflight) {
    progress(
      `Running ${config.manifest.preflight.length} preflight check(s) for ${config.manifest.name}...`,
    );
    preflight = await runDeterministicPhase(
      config.manifest.preflight,
      config.resolvedProjectPath,
      { continueOnError: false },
    );
    if (!preflight.passed) {
      const failedStep = preflight.steps.find((s) => !s.passed);
      preflightError = failedStep
        ? `Preflight step "${failedStep.name}" failed (exit code ${failedStep.exitCode ?? 'n/a'}).`
        : 'Preflight checks failed.';
    }
  } else if (config.manifest.preflight.length > 0 && options.skipPreflight) {
    preflight = { skipped: true, passed: true, durationMs: 0, steps: [] };
  }

  // Phase 1: Deterministic Checks
  let deterministic: DeterministicPhaseResult;
  if (preflightError || options.skipDeterministic) {
    deterministic = { skipped: true, passed: true, durationMs: 0, steps: [] };
  } else {
    progress(
      `Running ${config.manifest.deterministic.length} deterministic check(s) for ${config.manifest.name}...`,
    );
    deterministic = await runDeterministicPhase(
      config.manifest.deterministic,
      config.resolvedProjectPath,
      { continueOnError: options.continueOnError },
    );
  }

  // Phase 2 & 3: Services + AI Exploratory Agent
  const shouldRunAgent =
    !preflightError &&
    !options.skipAgent &&
    config.manifest.exploratory.enabled &&
    (deterministic.passed || Boolean(options.forceAgent));

  let services: ServiceBootSummary[] = [];
  let exploratory: ExploratoryVerdict | undefined;
  let toolTrace: ToolCallTrace[] = [];
  let screenshots: ScreenshotRecord[] = [];
  let runtimeError: string | undefined = preflightError;

  if (shouldRunAgent) {
    const effectiveMaxSteps = options.maxSteps ?? config.manifest.exploratory.maxSteps;
    const hasLiveServices = config.manifest.services.length > 0;
    const maxFsCalls = hasLiveServices
      ? Math.max(4, Math.min(8, Math.floor(effectiveMaxSteps * 0.25)))
      : Number.POSITIVE_INFINITY;

    const hasSpec = Boolean(options.specText?.trim());
    const lifecycle = new ServiceLifecycleManager();
    const tools = new ToolRegistry({
      projectRoot: config.resolvedProjectPath,
      allowedOrigins: config.effectiveAllowedOrigins,
      screenshotsDir,
      lifecycle,
      maxFsCalls,
      hasSpec,
      specOnly: Boolean(options.specOnly),
    });

    try {
      const provider =
        options.agentProvider ??
        createAgentProvider({
          explicitProvider: options.provider,
          manifestProvider: config.manifest.exploratory.provider,
          model: options.model ?? config.manifest.exploratory.model,
          baseUrl: options.baseUrl ?? config.manifest.exploratory.baseUrl,
        });

      if (config.manifest.services.length > 0) {
        progress(`Booting ${config.manifest.services.length} service(s)...`);
        services = await lifecycle.startAll(
          config.manifest.services,
          config.resolvedProjectPath,
          logsDir,
        );
      }

      const serviceUrls: Record<string, string> = {};
      for (const svc of config.manifest.services) {
        serviceUrls[svc.name] = svc.url;
      }

      const baseRunInput = {
        projectName: config.manifest.name,
        projectRoot: config.resolvedProjectPath,
        gitContext: git,
        specText: options.specText,
        specOnly: Boolean(options.specOnly),
        journeys: options.specOnly ? [] : config.manifest.exploratory.journeys,
        extraInstructions: config.manifest.exploratory.instructions,
        serviceUrls,
        maxSteps: options.maxSteps ?? config.manifest.exploratory.maxSteps,
        vision: options.vision ?? config.manifest.exploratory.vision,
        recommend: options.recommend ?? config.manifest.exploratory.recommend,
        tools,
      };
      const primaryModel = options.model ?? config.manifest.exploratory.model;

      progress(`Running exploratory agent (${provider.name})...`);
      try {
        exploratory = await provider.run({
          ...baseRunInput,
          model: primaryModel,
        });
      } catch (primaryErr) {
        if (!isRetryableProviderError(primaryErr)) {
          throw primaryErr;
        }

        const primaryProviderName: ProviderName = isProviderName(provider.name)
          ? provider.name
          : 'gemini';

        const resolvedFallback = options.fallbackAgentProvider
          ? {
              provider: options.fallbackAgentProvider,
              providerName: options.fallbackAgentProvider.name,
              model: options.fallbackModel ?? config.manifest.exploratory.fallbackModel,
            }
          : createFallbackAgentProvider({
              primaryProviderName,
              primaryModel,
              explicitFallbackProvider: options.fallbackProvider,
              manifestFallbackProvider: config.manifest.exploratory.fallbackProvider,
              explicitFallbackModel: options.fallbackModel,
              manifestFallbackModel: config.manifest.exploratory.fallbackModel,
              baseUrl: options.baseUrl ?? config.manifest.exploratory.baseUrl,
            });

        if (!resolvedFallback) {
          throw primaryErr;
        }

        const errMsg = primaryErr instanceof Error ? primaryErr.message.slice(0, 140) : String(primaryErr);
        progress(
          `Primary provider "${provider.name}" unavailable (${errMsg}); failing over to "${resolvedFallback.providerName}"${resolvedFallback.model ? `/${resolvedFallback.model}` : ''}...`,
        );

        exploratory = await resolvedFallback.provider.run({
          ...baseRunInput,
          model: resolvedFallback.model,
        });
      }
    } catch (err) {
      runtimeError = err instanceof Error ? err.message : String(err);
    } finally {
      toolTrace = tools.getTraces();
      screenshots = tools.getScreenshots();
      await tools.dispose().catch(() => undefined);
      await lifecycle.stopAll().catch(() => undefined);
    }
  }

  let overallStatus: OverallRunStatus;
  let exitCode: 0 | 1 | 2;

  if (runtimeError) {
    overallStatus = 'error';
    exitCode = 2;
  } else if (!deterministic.passed) {
    overallStatus = 'fail';
    exitCode = 1;
  } else if (exploratory?.status === 'fail') {
    overallStatus = 'fail';
    exitCode = 1;
  } else if (exploratory?.status === 'warn') {
    overallStatus = 'warn';
    exitCode = options.strict ? 1 : 0;
  } else {
    overallStatus = 'pass';
    exitCode = 0;
  }

  const finishedDate = new Date();
  const report: HarnessRunReport = {
    runId,
    projectName: config.manifest.name,
    projectPath: config.resolvedProjectPath,
    startedAt: startedDate.toISOString(),
    finishedAt: finishedDate.toISOString(),
    durationMs: finishedDate.getTime() - startedMs,
    overallStatus,
    exitCode,
    git,
    preflight,
    deterministic,
    services,
    exploratory,
    toolTrace,
    screenshots,
    reportDir,
    reportMarkdownPath,
    reportJsonPath,
    error: runtimeError,
  };

  writeReportFiles(report);
  return report;
}
