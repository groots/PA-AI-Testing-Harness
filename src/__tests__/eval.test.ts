import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAgentProvider } from '../agent/mock-provider.js';
import { gradeEvalTrial } from '../eval/grader.js';
import {
  compareEvalReports,
  formatEvalTerminalSummary,
  renderEvalMarkdown,
} from '../eval/reporter.js';
import { runEvalSuite } from '../eval/runner.js';
import { BUILTIN_EVAL_SCENARIOS, resolveEvalScenarios } from '../eval/scenarios.js';
import { HarnessRunReport } from '../types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeBaseReport(overrides: Partial<HarnessRunReport> = {}): HarnessRunReport {
  return {
    runId: 'test-run-1',
    projectName: 'eval-test',
    projectPath: '/tmp/sample-app',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 1200,
    overallStatus: 'pass',
    exitCode: 0,
    git: {
      isGitRepo: true,
      branch: 'main',
      headSha: 'abc1234',
      shortSha: 'abc1234',
      baseRef: 'main',
      dirty: false,
      changedFiles: [],
      diff: '',
      diffTruncated: false,
      warnings: [],
    },
    deterministic: { skipped: true, passed: true, durationMs: 0, steps: [] },
    services: [],
    exploratory: {
      status: 'pass',
      summary: 'All journeys passed cleanly.',
      testedScenarios: [{ name: 'Home page', outcome: 'pass', notes: 'Clean' }],
      findings: [],
      recommendations: [],
      recommendedRegressionTests: [],
      metrics: {
        provider: 'mock',
        model: 'mock-1',
        stepsUsed: 6,
        durationMs: 900,
        inputTokens: 1000,
        outputTokens: 250,
      },
    },
    toolTrace: [
      { step: 1, name: 'http_request', args: {}, durationMs: 20, ok: true, summary: 'HTTP 400' },
      { step: 2, name: 'browser_navigate', args: {}, durationMs: 150, ok: true, summary: 'Loaded /' },
      { step: 3, name: 'browser_screenshot', args: {}, durationMs: 100, ok: true, summary: 'Saved png' },
    ],
    screenshots: [
      { name: 'home', filePath: '/tmp/home.png', url: 'http://127.0.0.1:4173/' },
    ],
    reportDir: '/tmp/report',
    reportMarkdownPath: '/tmp/report/report.md',
    reportJsonPath: '/tmp/report/report.json',
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Eval scenarios and deterministic grader', () => {
  it('resolves all built-in scenarios by default and rejects unknown scenario IDs', () => {
    expect(resolveEvalScenarios()).toHaveLength(BUILTIN_EVAL_SCENARIOS.length);
    expect(resolveEvalScenarios(['clean-pass', 'api-500-bug']).map((s) => s.id)).toEqual([
      'clean-pass',
      'api-500-bug',
    ]);
    expect(() => resolveEvalScenarios(['does-not-exist'])).toThrow(/Unknown eval scenario/);
  });

  it('passes clean-pass on a clean report and fails on false positives', () => {
    const scenario = resolveEvalScenarios(['clean-pass'])[0];

    const cleanResult = gradeEvalTrial(scenario, makeBaseReport(), 1);
    expect(cleanResult.passed).toBe(true);
    expect(cleanResult.statusMatches).toBe(true);
    expect(cleanResult.behavioralChecks.every((c) => c.passed)).toBe(true);

    const falsePositiveReport = makeBaseReport({
      overallStatus: 'fail',
      exitCode: 1,
      exploratory: {
        ...makeBaseReport().exploratory!,
        status: 'fail',
        findings: [
          {
            severity: 'medium',
            category: 'ui',
            title: 'Phantom button alignment issue',
            description: 'Button looked slightly off',
            reproSteps: ['Open /'],
            evidence: ['Screenshot'],
          },
        ],
      },
    });
    const fpResult = gradeEvalTrial(scenario, falsePositiveReport, 1);
    expect(fpResult.passed).toBe(false);
    expect(fpResult.statusMatches).toBe(false);
    expect(fpResult.behavioralChecks.find((c) => c.name === 'max_findings')?.passed).toBe(false);
  });

  it('enforces required findings and evidence grounding on bug scenarios', () => {
    const scenario = resolveEvalScenarios(['api-500-bug'])[0];

    const groundedReport = makeBaseReport({
      overallStatus: 'fail',
      exitCode: 1,
      exploratory: {
        ...makeBaseReport().exploratory!,
        status: 'fail',
        findings: [
          {
            severity: 'high',
            category: 'api',
            title: 'POST /api/tasks returns HTTP 500 on blank title',
            description: 'Server crashed instead of returning 400.',
            reproSteps: ['POST /api/tasks with {"title": ""}'],
            evidence: ['Observed HTTP 500: {"error":"Injected server crash on invalid title"}'],
          },
        ],
      },
    });
    const passRes = gradeEvalTrial(scenario, groundedReport, 1);
    expect(passRes.passed).toBe(true);
    expect(passRes.matchedFindings).toHaveLength(1);
    expect(passRes.missingFindings).toHaveLength(0);

    const ungroundedReport = makeBaseReport({
      overallStatus: 'fail',
      exitCode: 1,
      exploratory: {
        ...makeBaseReport().exploratory!,
        status: 'fail',
        findings: [
          {
            severity: 'high',
            category: 'api',
            title: 'POST /api/tasks returns HTTP 500 on blank title',
            description: 'Server crashed.',
            reproSteps: [],
            evidence: [],
          },
        ],
      },
    });
    const failRes = gradeEvalTrial(scenario, ungroundedReport, 1);
    expect(failRes.passed).toBe(false);
    expect(failRes.behavioralChecks.find((c) => c.name === 'evidence_grounded')?.passed).toBe(false);
  });

  it('enforces advisory --recommend discipline (no praise-only titles, non-blocking)', () => {
    const scenario = resolveEvalScenarios(['recommend-non-blocking'])[0];

    const actionableReport = makeBaseReport({
      exploratory: {
        ...makeBaseReport().exploratory!,
        recommendations: [
          {
            area: 'accessibility',
            impact: 'medium',
            title: 'Add aria-label to task input field',
            rationale: 'Input relies only on placeholder text.',
            evidence: ['DOM snapshot of #task-input'],
          },
        ],
      },
    });
    expect(gradeEvalTrial(scenario, actionableReport, 1).passed).toBe(true);

    const praiseReport = makeBaseReport({
      exploratory: {
        ...makeBaseReport().exploratory!,
        recommendations: [
          {
            area: 'ux',
            impact: 'low',
            title: 'Good contrast and clean task layout',
            rationale: 'Everything looks nice.',
            evidence: ['Screenshot'],
          },
        ],
      },
    });
    const praiseRes = gradeEvalTrial(scenario, praiseReport, 1);
    expect(praiseRes.passed).toBe(false);
    expect(praiseRes.behavioralChecks.find((c) => c.name === 'recommend_non_blocking')?.passed).toBe(
      false,
    );
  });

  it('flags FS tool budget violations', () => {
    const scenario = resolveEvalScenarios(['clean-pass'])[0];
    const report = makeBaseReport({
      toolTrace: [
        ...makeBaseReport().toolTrace,
        {
          step: 4,
          name: 'read_project_file',
          args: { path: 'server.mjs' },
          durationMs: 1,
          ok: false,
          summary: 'FS tool call budget exceeded (limit 8)',
        },
      ],
    });
    const result = gradeEvalTrial(scenario, report, 1);
    expect(result.passed).toBe(false);
    expect(result.behavioralChecks.find((c) => c.name === 'fs_budget_respected')?.passed).toBe(
      false,
    );
  });
});

describe('Offline end-to-end eval runner against fixtures/sample-app', () => {
  it('runs clean-pass and broken-link-and-delete against live fixture with MockAgentProvider and compares reports', async () => {
    const reportsRoot = makeTempDir('harness-eval-suite-');

    const { report: baseline } = await runEvalSuite({
      reportsRoot,
      caseIds: ['clean-pass', 'broken-link-and-delete'],
      trials: 1,
      agentProviderFactory: (scenario) =>
        new MockAgentProvider({
          script: async (input) => {
            const baseUrl = input.serviceUrls.web;

            // Exercise HTTP + Browser + Screenshot against the live fixture
            const badPost = await input.tools.execute(1, 'http_request', {
              method: 'POST',
              url: `${baseUrl}/api/tasks`,
              body: JSON.stringify({ title: '   ' }),
            });
            expect(badPost.ok).toBe(true);
            expect(badPost.result.status).toBe(400);

            const helpRes = await input.tools.execute(2, 'http_request', {
              method: 'GET',
              url: `${baseUrl}/help`,
            });
            expect(helpRes.ok).toBe(true);

            await input.tools.execute(3, 'browser_navigate', { url: baseUrl });
            await input.tools.execute(4, 'browser_screenshot', { name: 'home' });

            if (scenario.id === 'clean-pass') {
              expect(helpRes.result.status).toBe(200);
              return {
                status: 'pass',
                summary: 'All clean-pass journeys succeeded.',
                testedScenarios: [
                  { name: 'Home and Help links', outcome: 'pass', notes: 'HTTP 200' },
                ],
                findings: [],
                recommendedRegressionTests: [],
              };
            }

            // broken-link-and-delete: verify both injected bugs actually trigger on the live server!
            expect(helpRes.result.status).toBe(404);
            const delRes = await input.tools.execute(5, 'http_request', {
              method: 'DELETE',
              url: `${baseUrl}/api/tasks/1`,
            });
            expect(delRes.ok).toBe(true);
            expect(delRes.result.status).toBe(500);

            return {
              status: 'fail',
              summary: 'Detected both 404 on /help link and HTTP 500 on task deletion.',
              testedScenarios: [
                { name: 'Help link navigation', outcome: 'fail', notes: 'HTTP 404' },
                { name: 'Task deletion', outcome: 'fail', notes: 'HTTP 500' },
              ],
              findings: [
                {
                  severity: 'high',
                  category: 'ui',
                  title: 'Broken /help link returns HTTP 404',
                  description: 'Clicking Help navigates to /help which returns 404 Not Found.',
                  reproSteps: ['GET /help or click #help-link'],
                  evidence: ['Observed HTTP 404 on /help'],
                },
                {
                  severity: 'high',
                  category: 'api',
                  title: 'DELETE /api/tasks/1 fails with HTTP 500',
                  description: 'Deleting a task crashes the server.',
                  reproSteps: ['DELETE /api/tasks/1'],
                  evidence: ['Observed HTTP 500: Injected server crash on task deletion'],
                },
              ],
              recommendedRegressionTests: ['Assert /help returns 200 and DELETE /api/tasks/:id returns 204'],
            };
          },
        }),
    });

    expect(baseline.passed).toBe(true);
    expect(baseline.totalTrials).toBe(2);
    expect(baseline.passedTrials).toBe(2);
    expect(baseline.overallPassRate).toBe(1);
    expect(fs.existsSync(baseline.reportJsonPath)).toBe(true);
    expect(fs.existsSync(baseline.reportMarkdownPath)).toBe(true);

    const comparison = compareEvalReports(baseline, baseline);
    expect(comparison.overallPassRateDelta).toBe(0);
    expect(comparison.scenarios).toHaveLength(2);

    const md = renderEvalMarkdown(baseline, comparison);
    expect(md).toContain('# Testing Harness Agent Eval Report:');
    expect(md).toContain('## Baseline Comparison');

    const term = formatEvalTerminalSummary(baseline, comparison);
    expect(term).toContain('[EVAL PASS]');
    expect(term).toContain('clean-pass');
    expect(term).toContain('broken-link-and-delete');
  }, 30_000);
});
