import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSystemPrompt, buildTaskPrompt } from '../agent/prompts.js';
import { loadProjectConfig } from '../config/loader.js';
import { draftRegressionTests } from '../reporting/draft-tests.js';
import { formatHistorySummary, loadProjectHistory } from '../reporting/history.js';
import { renderPrComment } from '../reporting/pr-comment.js';
import { renderMarkdownReport } from '../reporting/reporter.js';
import { formatTerminalSummary } from '../reporting/terminal.js';
import { ServiceLifecycleManager } from '../runner/lifecycle.js';
import { ToolRegistry } from '../tools/registry.js';
import { HarnessRunReport } from '../types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSampleReport(overrides: Partial<HarnessRunReport> = {}): HarnessRunReport {
  const reportDir = overrides.reportDir ?? makeTempDir('harness-report-');
  return {
    runId: '20261212-111500-abc1234',
    projectName: 'demo-app',
    projectPath: '/tmp/demo-app',
    startedAt: '2026-12-12T16:15:00.000Z',
    finishedAt: '2026-12-12T16:15:14.000Z',
    durationMs: 14_000,
    overallStatus: 'fail',
    exitCode: 1,
    git: {
      isGitRepo: true,
      branch: 'feat/search',
      headSha: 'abc1234567890',
      shortSha: 'abc1234',
      baseRef: 'main...HEAD',
      dirty: false,
      changedFiles: ['src/routes.ts'],
      diff: '+app.get("/search", ...)',
      diffTruncated: false,
      warnings: [],
    },
    preflight: {
      skipped: false,
      passed: true,
      durationMs: 400,
      steps: [
        {
          name: 'db-ready',
          command: 'pg_isready',
          passed: true,
          exitCode: 0,
          timedOut: false,
          durationMs: 400,
          stdout: 'accepting connections',
          stderr: '',
        },
      ],
    },
    deterministic: {
      skipped: false,
      passed: true,
      durationMs: 2_500,
      steps: [
        {
          name: 'unit-tests',
          command: 'npm test',
          passed: true,
          exitCode: 0,
          timedOut: false,
          durationMs: 2_500,
          stdout: 'ok',
          stderr: '',
        },
      ],
    },
    services: [
      {
        name: 'api',
        url: 'http://localhost:4000',
        healthcheck: 'http://localhost:4000/health',
        healthy: true,
        startupDurationMs: 1_200,
        logPath: path.join(reportDir, 'logs', 'api.log'),
      },
    ],
    exploratory: {
      status: 'fail',
      summary: 'Caught a 500 error on empty search query and one minor layout spacing issue.',
      testedScenarios: [
        { name: 'Search empty query', outcome: 'fail', notes: 'HTTP 500 returned' },
        { name: 'Home page render', outcome: 'pass', notes: 'Zero console errors' },
      ],
      findings: [
        {
          severity: 'high',
          category: 'api',
          title: 'GET /api/search returns 500 on empty query',
          description: 'Server throws unhandled TypeError when q parameter is blank.',
          reproSteps: ['GET http://localhost:4000/api/search?q='],
          evidence: ['HTTP 500: {"error":"Cannot read properties of undefined"}'],
        },
        {
          severity: 'low',
          category: 'ui',
          title: 'Filter dropdown alignment slightly off',
          description: 'Minor 4px vertical offset next to search input.',
          reproSteps: ['Open http://localhost:4000'],
          evidence: ['Screenshot 01-home.png'],
        },
      ],
      recommendedRegressionTests: ['Assert GET /api/search?q= returns 400 or empty list'],
      recommendations: [
        {
          area: 'ux',
          impact: 'medium',
          title: 'Add empty-state guidance when search returns 0 matches',
          rationale: 'Blank whitespace makes it unclear whether search finished loading.',
          evidence: ['Screenshot 01-home.png'],
        },
        {
          area: 'performance',
          impact: 'high',
          title: 'Cache /api/search suggestions for repeated filter toggles',
          rationale: 'Observed 420ms repeated query latency on identical filter switches.',
          evidence: ['http_request GET /api/search took 420ms twice'],
        },
      ],
      metrics: {
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        stepsUsed: 9,
        durationMs: 9_800,
        inputTokens: 4_200,
        outputTokens: 650,
      },
    },
    toolTrace: [],
    screenshots: [],
    reportDir,
    reportMarkdownPath: path.join(reportDir, 'report.md'),
    reportJsonPath: path.join(reportDir, 'report.json'),
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('format-pr comment renderer', () => {
  it('renders sticky marker, gate table, blocking findings, and collapsible details', () => {
    const report = makeSampleReport();
    const md = renderPrComment(report);

    expect(md.startsWith('<!-- pa-ai-testing-harness: demo-app -->')).toBe(true);
    expect(md).toContain('❌ FAIL — Testing Harness: `demo-app`');
    expect(md).toContain('### Blocking Findings (1)');
    expect(md).toContain('GET /api/search returns 500 on empty query');
    expect(md).toContain('<summary>Additional Findings (1 medium/low)</summary>');
    expect(md).toContain('<summary>Tested Scenarios (2)</summary>');
    expect(md).toContain('<summary>Recommended Deterministic Regression Tests (1)</summary>');
    expect(md).toContain('<summary>Advisory Recommendations — Non-Blocking (2)</summary>');
    expect(md).toContain('Add empty-state guidance when search returns 0 matches');
    expect(md).toContain('`anthropic/claude-sonnet-4-5`');

    const fullMd = renderMarkdownReport(report);
    expect(fullMd).toContain('### Advisory Recommendations (Non-Blocking)');
    expect(fullMd).toContain('#### [HIGH IMPACT] (performance) Cache /api/search suggestions');

    const term = formatTerminalSummary(report);
    expect(term).toContain('Recommendations (non-blocking): 2 suggestion(s)');
  });
});

describe('quality baseline & run history', () => {
  it('aggregates pass rate, severities, tokens, and computes new vs. resolved finding deltas', () => {
    const reportsRoot = makeTempDir('harness-history-');

    const run1Dir = path.join(reportsRoot, 'demo-app', '20261211-100000-aaa1111');
    const run2Dir = path.join(reportsRoot, 'demo-app', '20261212-110000-bbb2222');
    fs.mkdirSync(run1Dir, { recursive: true });
    fs.mkdirSync(run2Dir, { recursive: true });

    const run1 = makeSampleReport({
      runId: '20261211-100000-aaa1111',
      startedAt: '2026-12-11T15:00:00.000Z',
      overallStatus: 'fail',
      exitCode: 1,
      reportDir: run1Dir,
      reportJsonPath: path.join(run1Dir, 'report.json'),
    });

    const run2 = makeSampleReport({
      runId: '20261212-110000-bbb2222',
      startedAt: '2026-12-12T16:00:00.000Z',
      overallStatus: 'pass',
      exitCode: 0,
      durationMs: 10_000,
      reportDir: run2Dir,
      reportJsonPath: path.join(run2Dir, 'report.json'),
      exploratory: {
        status: 'pass',
        summary: 'All issues fixed, one minor note added.',
        testedScenarios: [{ name: 'Search empty query', outcome: 'pass', notes: 'HTTP 400' }],
        findings: [
          {
            severity: 'low',
            category: 'ui',
            title: 'New minor tooltip overlap',
            description: 'Tooltip clips on narrow width.',
            reproSteps: [],
            evidence: [],
          },
        ],
        recommendedRegressionTests: [],
        recommendations: [],
        metrics: {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          stepsUsed: 7,
          durationMs: 7_000,
          inputTokens: 2_000,
          outputTokens: 300,
        },
      },
    });

    fs.writeFileSync(run1.reportJsonPath, JSON.stringify(run1, null, 2));
    fs.writeFileSync(run2.reportJsonPath, JSON.stringify(run2, null, 2));

    const summary = loadProjectHistory('demo-app', reportsRoot);
    expect(summary.totalRuns).toBe(2);
    expect(summary.passRatePercent).toBe(50);
    expect(summary.totalInputTokens).toBe(6_200);
    expect(summary.totalOutputTokens).toBe(950);
    expect(summary.totalFindingsBySeverity.high).toBe(1);
    expect(summary.totalFindingsBySeverity.low).toBe(2);
    expect(summary.latestDelta?.newFindings).toEqual(['New minor tooltip overlap']);
    expect(summary.latestDelta?.resolvedFindings).toEqual([
      'GET /api/search returns 500 on empty query',
      'Filter dropdown alignment slightly off',
    ]);

    const formatted = formatHistorySummary(summary);
    expect(formatted).toContain('Pass Rate (pass+warn): 50%');
    expect(formatted).toContain('+ NEW: New minor tooltip overlap');
    expect(formatted).toContain('- RESOLVED: GET /api/search returns 500 on empty query');
  });
});

describe('draft-tests exporter', () => {
  it('generates deterministic playwright, vitest, and pytest scaffolds with review README', async () => {
    const report = makeSampleReport();

    for (const framework of ['playwright', 'vitest', 'pytest'] as const) {
      const outDir = makeTempDir(`harness-draft-${framework}-`);
      const res = await draftRegressionTests(report, {
        framework,
        outDir,
        templateOnly: true,
      });

      expect(res.mode).toBe('template');
      expect(fs.existsSync(res.specFilePath)).toBe(true);
      expect(fs.existsSync(res.readmePath)).toBe(true);

      const code = fs.readFileSync(res.specFilePath, 'utf8');
      expect(code).toContain('GET /api/search returns 500 on empty query');
      if (framework === 'playwright') expect(code).toContain("@playwright/test");
      if (framework === 'vitest') expect(code).toContain("from 'vitest'");
      if (framework === 'pytest') expect(code).toContain('def test_1_');
    }
  });

  it('strips markdown code fences when generating tests via AI provider', async () => {
    const report = makeSampleReport();
    const outDir = makeTempDir('harness-draft-ai-');

    const res = await draftRegressionTests(report, {
      framework: 'playwright',
      outDir,
      textGenerator: async () => ({
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        text: "```ts\nimport { test, expect } from '@playwright/test';\ntest('search empty query', async ({ request }) => {\n  const r = await request.get('http://localhost:4000/api/search?q=');\n  expect(r.status()).toBe(400);\n});\n```",
      }),
    });

    expect(res.mode).toBe('ai');
    expect(res.provider).toBe('anthropic');
    const code = fs.readFileSync(res.specFilePath, 'utf8');
    expect(code.startsWith("import { test, expect } from '@playwright/test';")).toBe(true);
    expect(code).not.toContain('```');
  });
});

describe('examples/ manifests schema validation', () => {
  it('validates examples/data-pipeline-reconciliation.yaml and examples/fullstack-multiuser.yaml', () => {
    const dataCfg = loadProjectConfig('examples/data-pipeline-reconciliation.yaml');
    expect(dataCfg.manifest.name).toBe('analytics-platform');
    expect(dataCfg.manifest.exploratory.provider).toBe('anthropic');
    expect(dataCfg.manifest.deterministic.map((s) => s.name)).toContain('sql-reconciliation-suite');

    const webCfg = loadProjectConfig('examples/fullstack-multiuser.yaml');
    expect(webCfg.manifest.name).toBe('multiuser-webapp');
    expect(webCfg.manifest.gitRepos).toEqual(['backend', 'frontend']);
  });
});

describe('advisory recommendations prompt builder', () => {
  it('injects non-blocking UX/technical guidance only when recommend scopes are enabled', () => {
    const tmp = makeTempDir('harness-prompt-');
    const tools = new ToolRegistry({
      projectRoot: tmp,
      allowedOrigins: [],
      screenshotsDir: tmp,
      lifecycle: new ServiceLifecycleManager(),
    });
    const baseInput = {
      projectName: 'demo',
      projectRoot: tmp,
      gitContext: makeSampleReport().git,
      journeys: ['Home loads'],
      serviceUrls: { web: 'http://localhost:3000' },
      maxSteps: 10,
      tools,
    };

    const withoutRec = buildTaskPrompt(baseInput);
    expect(withoutRec).not.toContain('Advisory Recommendations Mode');

    const uxOnly = buildTaskPrompt({ ...baseInput, recommend: ['ux'] });
    expect(uxOnly).toContain('Advisory Recommendations Mode (ux) — Non-Blocking');
    expect(uxOnly).toContain('UX / Accessibility');
    expect(uxOnly).not.toContain('Technical / Performance');

    const both = buildTaskPrompt({ ...baseInput, recommend: ['ux', 'technical'] });
    expect(both).toContain('UX / Accessibility');
    expect(both).toContain('Technical / Performance');
    expect(both).toContain('NO praise or pass confirmations');
    expect(both).toContain('Strictly non-blocking');

    const sysPrompt = buildSystemPrompt();
    expect(sysPrompt).toContain('in-app links, notifications, cards, or media surfaces');
    expect(sysPrompt).toContain('404 / Not Found');
    expect(sysPrompt).toContain('[SPEC]');
  });

  it('prioritizes --spec before baseline journeys and omits baseline journeys in --spec-only mode', () => {
    const tmp = makeTempDir('harness-spec-prompt-');
    const tools = new ToolRegistry({
      projectRoot: tmp,
      allowedOrigins: [],
      screenshotsDir: tmp,
      lifecycle: new ServiceLifecycleManager(),
    });
    const baseInput = {
      projectName: 'demo',
      projectRoot: tmp,
      gitContext: makeSampleReport().git,
      journeys: ['Baseline journey 1', 'Baseline journey 2'],
      extraInstructions: 'Log in via POST /auth/login',
      serviceUrls: { web: 'http://localhost:3000' },
      maxSteps: 20,
      tools,
    };

    const withSpec = buildTaskPrompt({
      ...baseInput,
      specText: 'Verify /settings focus toggle and /invite hub',
    });
    expect(withSpec).toContain('## PRIMARY OBJECTIVE: Feature Spec (`--spec`) — TEST THIS FIRST');
    expect(withSpec).toContain('## Secondary Baseline Journeys');
    expect(withSpec.indexOf('PRIMARY OBJECTIVE')).toBeLessThan(
      withSpec.indexOf('Secondary Baseline Journeys'),
    );

    const specOnly = buildTaskPrompt({
      ...baseInput,
      specText: 'Verify /settings focus toggle and /invite hub',
      specOnly: true,
    });
    expect(specOnly).toContain('## PRIMARY OBJECTIVE: Feature Spec (`--spec`) — TEST THIS FIRST');
    expect(specOnly).not.toContain('Baseline journey 1');
    expect(specOnly).toContain('## Auth & Environment Reference (`--spec-only` mode)');
    expect(specOnly).toContain('Log in via POST /auth/login');
  });
});
