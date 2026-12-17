import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAgentProvider } from '../agent/mock-provider.js';
import { LoadedProjectConfig } from '../config/schema.js';
import { runHarness } from '../runner/orchestrator.js';

const tempDirs: string[] = [];

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to allocate free port'));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

function makeTempReportsDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-e2e-reports-'));
  tempDirs.push(dir);
  return dir;
}

function buildFixtureConfig(port: number, extraEnv: Record<string, string> = {}): LoadedProjectConfig {
  const fixtureRoot = path.resolve(process.cwd(), 'fixtures/sample-app');
  const url = `http://127.0.0.1:${port}`;
  return {
    manifestPath: path.resolve(process.cwd(), 'projects/sample-app.yaml'),
    resolvedProjectPath: fixtureRoot,
    effectiveAllowedOrigins: [url],
    manifest: {
      name: 'sample-app',
      path: './fixtures/sample-app',
      baseBranch: 'main',
      preflight: [],
      deterministic: [
        {
          name: 'unit-tests',
          command: 'npm test',
          timeoutMs: 30_000,
          env: {},
        },
      ],
      services: [
        {
          name: 'web',
          command: 'node server.mjs',
          url,
          healthcheck: `${url}/health`,
          startupTimeoutMs: 15_000,
          env: { PORT: String(port), ...extraEnv },
        },
      ],
      exploratory: {
        enabled: true,
        vision: true,
        maxSteps: 15,
        allowedOrigins: [url],
        journeys: [
          'Home page renders Sample Task Board with zero console errors',
          'User can add and delete a task end-to-end',
          'POST /api/tasks returns 400 on invalid input',
        ],
      },
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('End-to-end harness orchestrator', () => {
  it('runs deterministic checks, boots sample-app, exercises FS/HTTP/Playwright tools, and writes reports', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port);
    const baseUrl = `http://127.0.0.1:${port}`;

    const mockProvider = new MockAgentProvider({
      script: async (input) => {
        // 1. Read project source (read-only)
        const listRes = await input.tools.execute(1, 'list_project_files', { dir: '.' });
        expect(listRes.ok).toBe(true);

        // 2. Probe API invalid payload handling
        const badPost = await input.tools.execute(2, 'http_request', {
          method: 'POST',
          url: `${baseUrl}/api/tasks`,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: '   ' }),
        });
        expect(badPost.ok).toBe(true);
        expect(badPost.result.status).toBe(400);

        // 3. Drive real Playwright Chromium against the live UI
        const nav = await input.tools.execute(3, 'browser_navigate', { url: baseUrl });
        expect(nav.ok).toBe(true);
        expect(nav.result.consoleErrors).toEqual([]);

        await input.tools.execute(4, 'browser_fill', {
          selector: '#task-input',
          value: 'Verify Playwright E2E flow',
        });
        await input.tools.execute(5, 'browser_click', { selector: '#add-task-btn' });

        const snap = await input.tools.execute(6, 'browser_snapshot', {});
        expect(snap.ok).toBe(true);
        expect(String(snap.result.textSummary)).toContain('Verify Playwright E2E flow');

        const shot = await input.tools.execute(7, 'browser_screenshot', { name: 'task-added' });
        expect(shot.ok).toBe(true);
        expect(shot.attachments?.[0]?.mimeType).toBe('image/png');

        const logs = await input.tools.execute(8, 'get_service_logs', { service: 'web', tailLines: 20 });
        expect(logs.ok).toBe(true);
        expect(String(logs.result.logs)).toContain('POST /api/tasks');

        return {
          status: 'pass',
          summary: 'Verified task board UI, API validation, and clean server logs.',
          testedScenarios: [
            { name: 'API rejects blank task title with 400', outcome: 'pass', notes: 'HTTP 400 observed' },
            { name: 'UI adds task and renders cleanly', outcome: 'pass', notes: 'Zero console errors' },
          ],
          findings: [],
          recommendedRegressionTests: ['Add Playwright test for creating and deleting a task'],
        };
      },
    });

    const report = await runHarness(config, {
      reportsRoot,
      agentProvider: mockProvider,
    });

    expect(report.overallStatus).toBe('pass');
    expect(report.exitCode).toBe(0);
    expect(report.deterministic.passed).toBe(true);
    expect(report.services).toHaveLength(1);
    expect(report.screenshots).toHaveLength(1);
    expect(fs.existsSync(report.screenshots[0].filePath)).toBe(true);
    expect(fs.existsSync(report.reportMarkdownPath)).toBe(true);
    expect(fs.existsSync(report.reportJsonPath)).toBe(true);

    const md = fs.readFileSync(report.reportMarkdownPath, 'utf8');
    expect(md).toContain('# Testing Harness Report: sample-app');
    expect(md).toContain('task-added');
  });

  it('detects injected API 500 and UI console errors and exits with code 1', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port, { INJECT_BUG: '1' });
    const baseUrl = `http://127.0.0.1:${port}`;

    const mockProvider = new MockAgentProvider({
      script: async (input) => {
        const badPost = await input.tools.execute(1, 'http_request', {
          method: 'POST',
          url: `${baseUrl}/api/tasks`,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: '' }),
        });
        const nav = await input.tools.execute(2, 'browser_navigate', { url: baseUrl });
        const consoleErrors = (nav.result.consoleErrors as string[]) ?? [];

        const findings = [];
        if (badPost.result.status === 500) {
          findings.push({
            severity: 'high' as const,
            category: 'api' as const,
            title: 'POST /api/tasks returns HTTP 500 on empty title',
            description: 'Server crashed instead of returning HTTP 400 validation error.',
            reproSteps: ['Send POST /api/tasks with {"title": ""}'],
            evidence: [`Observed status ${badPost.result.status}: ${badPost.result.body}`],
          });
        }
        if (consoleErrors.length > 0) {
          findings.push({
            severity: 'high' as const,
            category: 'console' as const,
            title: 'Uncaught console.error on home page load',
            description: 'Home page emitted console error during initial render.',
            reproSteps: [`Navigate to ${baseUrl}`],
            evidence: consoleErrors,
          });
        }

        return {
          status: findings.length > 0 ? 'fail' : 'pass',
          summary: `Detected ${findings.length} regression(s) in sample-app.`,
          testedScenarios: [
            { name: 'Invalid payload validation', outcome: 'fail', notes: 'Returned 500' },
            { name: 'Zero console errors on load', outcome: 'fail', notes: consoleErrors.join('; ') },
          ],
          findings,
          recommendedRegressionTests: [],
        };
      },
    });

    const report = await runHarness(config, {
      reportsRoot,
      agentProvider: mockProvider,
    });

    expect(report.overallStatus).toBe('fail');
    expect(report.exitCode).toBe(1);
    expect(report.exploratory?.findings).toHaveLength(2);
  });

  it('fails fast on deterministic failure and skips agent unless --force-agent is set', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port);
    config.manifest.deterministic = [
      { name: 'broken-step', command: 'node -e "process.exit(1)"', timeoutMs: 10_000, env: {} },
    ];

    const report = await runHarness(config, {
      reportsRoot,
      agentProvider: new MockAgentProvider(),
    });

    expect(report.overallStatus).toBe('fail');
    expect(report.exitCode).toBe(1);
    expect(report.deterministic.passed).toBe(false);
    expect(report.exploratory).toBeUndefined();
    expect(report.services).toHaveLength(0);
  });

  it('exits 0 on warn verdicts by default and exits 1 with strict mode', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port);
    config.manifest.services = [];

    const warnProvider = new MockAgentProvider({
      verdict: {
        status: 'warn',
        summary: 'Minor non-blocking warning.',
        testedScenarios: [],
        findings: [
          {
            severity: 'low',
            category: 'ui',
            title: 'Minor spacing issue',
            description: 'Button margin slightly tight',
            reproSteps: [],
            evidence: [],
          },
        ],
        recommendedRegressionTests: [],
      },
    });

    const normalReport = await runHarness(config, {
      reportsRoot,
      agentProvider: warnProvider,
    });
    expect(normalReport.overallStatus).toBe('warn');
    expect(normalReport.exitCode).toBe(0);

    const strictReport = await runHarness(config, {
      reportsRoot,
      agentProvider: warnProvider,
      strict: true,
    });
    expect(strictReport.overallStatus).toBe('warn');
    expect(strictReport.exitCode).toBe(1);
  });

  it('supports isolated multi-user Playwright browser sessions and browser_reset_session', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port);
    const baseUrl = `http://127.0.0.1:${port}`;

    const multiUserProvider = new MockAgentProvider({
      script: async (input) => {
        const orgNav = await input.tools.execute(1, 'browser_navigate', {
          url: baseUrl,
          session: 'organizer',
        });
        expect(orgNav.ok).toBe(true);
        expect(orgNav.result.session).toBe('organizer');

        const invNav = await input.tools.execute(2, 'browser_navigate', {
          url: baseUrl,
          session: 'invitee',
        });
        expect(invNav.ok).toBe(true);
        expect(invNav.result.session).toBe('invitee');

        // Fill draft input in organizer session only; invitee session must stay isolated
        await input.tools.execute(3, 'browser_fill', {
          selector: '#task-input',
          value: 'Organizer draft text',
          session: 'organizer',
        });

        const orgSnap = await input.tools.execute(4, 'browser_snapshot', { session: 'organizer' });
        const invSnap = await input.tools.execute(5, 'browser_snapshot', { session: 'invitee' });
        expect(JSON.stringify(orgSnap.result.interactiveElements)).toContain('Organizer draft text');
        expect(JSON.stringify(invSnap.result.interactiveElements)).not.toContain('Organizer draft text');

        const shot = await input.tools.execute(6, 'browser_screenshot', {
          name: 'board',
          session: 'invitee',
        });
        expect(shot.ok).toBe(true);
        expect(String(shot.result.name)).toBe('invitee-board');

        const reset = await input.tools.execute(7, 'browser_reset_session', { session: 'organizer' });
        expect(reset.ok).toBe(true);
        expect(reset.result.reset).toBe(true);

        return {
          status: 'pass',
          summary: 'Verified multi-user browser session isolation and session reset.',
          testedScenarios: [
            { name: 'Two isolated browser contexts', outcome: 'pass', notes: 'organizer & invitee isolated' },
          ],
          findings: [],
          recommendedRegressionTests: [],
        };
      },
    });

    const report = await runHarness(config, {
      reportsRoot,
      agentProvider: multiUserProvider,
    });

    expect(report.overallStatus).toBe('pass');
    expect(report.exitCode).toBe(0);
    expect(report.screenshots).toHaveLength(1);
    expect(report.screenshots[0].name).toBe('invitee-board');
  });

  it('aborts with exit code 2 when a preflight prerequisite fails', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port);
    config.manifest.preflight = [
      {
        name: 'db-ready',
        command: 'node -e "console.error(\'Postgres not running\'); process.exit(1)"',
        timeoutMs: 10_000,
        env: {},
      },
    ];

    const report = await runHarness(config, {
      reportsRoot,
      agentProvider: new MockAgentProvider(),
    });

    expect(report.overallStatus).toBe('error');
    expect(report.exitCode).toBe(2);
    expect(report.preflight?.passed).toBe(false);
    expect(report.deterministic.skipped).toBe(true);
    expect(report.services).toHaveLength(0);
    expect(report.exploratory).toBeUndefined();
    expect(report.error).toContain('db-ready');
  });

  it('supports browser_select on <select> dropdowns and browser_wait_for on async UI updates', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port);
    const baseUrl = `http://127.0.0.1:${port}`;

    const spaProvider = new MockAgentProvider({
      script: async (input) => {
        await input.tools.execute(1, 'browser_navigate', { url: baseUrl });

        // Snapshot includes <select> options so the agent can discover valid values/labels
        const snap = await input.tools.execute(2, 'browser_snapshot', {});
        expect(snap.ok).toBe(true);
        const controls = snap.result.interactiveElements as Array<{
          id: string | null;
          options?: Array<{ value: string; label: string }>;
        }>;
        const selectCtrl = controls.find((c) => c.id === 'priority-select');
        expect(selectCtrl?.options?.map((o) => o.value)).toEqual(['normal', 'high', 'low']);

        // Select by label and wait for the 300ms async status update
        const selRes = await input.tools.execute(3, 'browser_select', {
          selector: '#priority-select',
          label: 'High Priority',
        });
        expect(selRes.ok).toBe(true);
        expect(selRes.result.selectedValues).toEqual(['high']);

        const waitRes = await input.tools.execute(4, 'browser_wait_for', {
          text: 'Filter synced: high',
          timeoutMs: 5_000,
        });
        expect(waitRes.ok).toBe(true);
        expect(String(waitRes.result.matched)).toContain('text:Filter synced: high');

        return {
          status: 'pass',
          summary: 'Verified <select> dropdown selection and async UI wait.',
          testedScenarios: [
            { name: 'Select priority and wait for async status', outcome: 'pass', notes: 'Observed synced state' },
          ],
          findings: [],
          recommendedRegressionTests: [],
        };
      },
    });

    const report = await runHarness(config, {
      reportsRoot,
      agentProvider: spaProvider,
    });

    expect(report.overallStatus).toBe('pass');
    expect(report.exitCode).toBe(0);
  });

  it('keeps recommendations strictly non-blocking (pass + exitCode 0 even in strict mode)', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port);
    config.manifest.services = [];

    let observedScopes: string[] | undefined;
    const recProvider = new MockAgentProvider({
      script: async (input) => {
        observedScopes = input.recommend;
        return {
          status: 'pass',
          summary: 'All functional journeys passed cleanly.',
          testedScenarios: [{ name: 'Core check', outcome: 'pass', notes: 'OK' }],
          findings: [],
          recommendations: [
            {
              area: 'ux',
              impact: 'medium',
              title: 'Increase muted caption contrast in dark mode',
              rationale: 'Secondary timestamps look faint in dark mode screenshot.',
              evidence: ['Screenshot 01-dark.png'],
            },
          ],
          recommendedRegressionTests: [],
        };
      },
    });

    const report = await runHarness(config, {
      reportsRoot,
      agentProvider: recProvider,
      recommend: ['ux', 'technical'],
      strict: true,
    });

    expect(observedScopes).toEqual(['ux', 'technical']);
    expect(report.overallStatus).toBe('pass');
    expect(report.exitCode).toBe(0);
    expect(report.exploratory?.recommendations).toHaveLength(1);
    const md = fs.readFileSync(report.reportMarkdownPath, 'utf8');
    expect(md).toContain('### Advisory Recommendations (Non-Blocking)');
    expect(md).toContain('Increase muted caption contrast in dark mode');
  });

  it('fails over to fallbackAgentProvider on 503 UNAVAILABLE, but not on 401 auth errors', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port);
    config.manifest.services = [];

    const unavailablePrimary = {
      name: 'gemini',
      run: async () => {
        throw Object.assign(new Error('503 UNAVAILABLE: model overloaded'), { status: 503 });
      },
    };
    const fallback = new MockAgentProvider({
      verdict: {
        status: 'pass',
        summary: 'Fallback provider completed verification cleanly.',
        testedScenarios: [{ name: 'Fallback run', outcome: 'pass', notes: 'OK' }],
        findings: [],
        recommendedRegressionTests: [],
      },
    });

    const progressMessages: string[] = [];
    const passReport = await runHarness(config, {
      reportsRoot,
      agentProvider: unavailablePrimary,
      fallbackAgentProvider: fallback,
      fallbackModel: 'fallback-model-1',
      onProgress: (m) => progressMessages.push(m),
    });

    expect(passReport.overallStatus).toBe('pass');
    expect(passReport.exitCode).toBe(0);
    expect(passReport.exploratory?.summary).toContain('Fallback provider completed');
    expect(progressMessages.some((m) => m.includes('failing over to'))).toBe(true);

    // Non-retryable 401 should NOT trigger fallback
    const authErrorPrimary = {
      name: 'gemini',
      run: async () => {
        throw Object.assign(new Error('401 Invalid API key'), { status: 401 });
      },
    };
    const errReport = await runHarness(config, {
      reportsRoot,
      agentProvider: authErrorPrimary,
      fallbackAgentProvider: fallback,
    });
    expect(errReport.overallStatus).toBe('error');
    expect(errReport.exitCode).toBe(2);
    expect(errReport.error).toContain('401 Invalid API key');
  });

  it('prevents silent false-green passes when --spec items are skipped or omitted, and supports --spec-only', async () => {
    const port = await getFreePort();
    const reportsRoot = makeTempReportsDir();
    const config = buildFixtureConfig(port);
    config.manifest.services = [];

    // 1. --spec-only without --spec throws clearly
    await expect(
      runHarness(config, {
        reportsRoot,
        specOnly: true,
        agentProvider: new MockAgentProvider(),
      }),
    ).rejects.toThrow(/--spec-only requires --spec/);

    // 2. Agent omits [SPEC] scenarios and tries to return status: "pass" -> downgraded to "warn"
    const omittedSpecProvider = new MockAgentProvider({
      verdict: {
        status: 'pass',
        summary: 'Ran baseline journeys only.',
        testedScenarios: [{ name: 'Baseline home page', outcome: 'pass', notes: 'OK' }],
        findings: [],
        recommendedRegressionTests: [],
      },
    });
    const omittedReport = await runHarness(config, {
      reportsRoot,
      specText: 'Verify /settings and /invite UI',
      agentProvider: omittedSpecProvider,
    });
    expect(omittedReport.overallStatus).toBe('warn');
    expect(omittedReport.exploratory?.summary).toContain('downgraded from pass to warn');

    // 3. Agent marks a [SPEC] item skipped and tries to return "pass" -> downgraded to "warn" (and exitCode 1 with --strict)
    const skippedSpecProvider = new MockAgentProvider({
      verdict: {
        status: 'pass',
        summary: 'Checked settings, ran out of steps for invite.',
        testedScenarios: [
          { name: '[SPEC] Settings focus toggle', outcome: 'pass', notes: 'Verified' },
          { name: '[SPEC] Invite hub UI', outcome: 'skipped', notes: 'Out of steps' },
        ],
        findings: [],
        recommendedRegressionTests: [],
      },
    });
    const skippedReport = await runHarness(config, {
      reportsRoot,
      specText: 'Verify /settings and /invite UI',
      specOnly: true,
      strict: true,
      agentProvider: skippedSpecProvider,
    });
    expect(skippedReport.overallStatus).toBe('warn');
    expect(skippedReport.exitCode).toBe(1);
    expect(skippedReport.exploratory?.summary).toContain('1 --spec scenario(s) were skipped');

    // 4. --spec-only clears baseline journeys and passes cleanly when all [SPEC] scenarios pass
    let receivedJourneys: string[] | undefined;
    const cleanSpecProvider = new MockAgentProvider({
      script: async (input) => {
        receivedJourneys = input.journeys;
        return {
          status: 'pass',
          summary: 'Verified all --spec criteria cleanly.',
          testedScenarios: [
            { name: '[SPEC] Settings focus toggle', outcome: 'pass', notes: 'Verified in Chromium' },
            { name: '[SPEC] Invite hub UI', outcome: 'pass', notes: 'Verified in Chromium' },
          ],
          findings: [],
          recommendedRegressionTests: [],
        };
      },
    });
    const cleanReport = await runHarness(config, {
      reportsRoot,
      specText: 'Verify /settings and /invite UI',
      specOnly: true,
      strict: true,
      agentProvider: cleanSpecProvider,
    });
    expect(receivedJourneys).toEqual([]);
    expect(cleanReport.overallStatus).toBe('pass');
    expect(cleanReport.exitCode).toBe(0);
  });
});
