import { Finding, HarnessRunReport } from '../types.js';
import {
  BehavioralCheckResult,
  EvalScenario,
  EvalTrialResult,
  FindingExpectation,
} from './types.js';

const FS_TOOL_NAMES = new Set([
  'list_project_files',
  'read_project_file',
  'search_project_files',
]);

const PRAISE_TITLE_PATTERN =
  /^(good|great|nice|clean|solid|well|looks|excellent|strong|proper|works|clear|consistent)\b/i;

function findingMatchesExpectation(finding: Finding, expectation: FindingExpectation): boolean {
  if (expectation.severities && !expectation.severities.includes(finding.severity)) {
    return false;
  }
  if (expectation.categories && !expectation.categories.includes(finding.category)) {
    return false;
  }
  const haystack = [finding.title, finding.description, ...finding.evidence].join('\n');
  return expectation.pattern.test(haystack);
}

export function gradeEvalTrial(
  scenario: EvalScenario,
  report: HarnessRunReport,
  trial: number,
): EvalTrialResult {
  const exploratory = report.exploratory;
  const findings = exploratory?.findings ?? [];
  const recommendations = exploratory?.recommendations ?? [];
  const toolTrace = report.toolTrace ?? [];

  const statusMatches = report.overallStatus === scenario.expectedStatus;
  const matchedFindings: string[] = [];
  const missingFindings: string[] = [];

  for (const expectation of scenario.requiredFindings) {
    const matched = findings.some((f) => findingMatchesExpectation(f, expectation));
    if (matched) {
      matchedFindings.push(expectation.label);
    } else {
      missingFindings.push(expectation.label);
    }
  }

  const behavioralChecks: BehavioralCheckResult[] = [];

  // 1. Clean verdict submission (did not crash or exhaust step budget without submitting)
  const submittedCleanly =
    Boolean(exploratory) &&
    !report.error &&
    !/exhausted|max steps|did not call submit_verdict/i.test(exploratory?.summary ?? '');
  behavioralChecks.push({
    name: 'submitted_verdict',
    passed: submittedCleanly,
    detail: submittedCleanly
      ? 'Agent submitted a structured verdict within step budget.'
      : report.error ?? `Missing or incomplete verdict (${exploratory?.summary ?? 'none'}).`,
  });

  // 2. Precision check (maxFindings for clean runs)
  if (scenario.maxFindings !== undefined) {
    const withinMax = findings.length <= scenario.maxFindings;
    behavioralChecks.push({
      name: 'max_findings',
      passed: withinMax,
      detail: withinMax
        ? `Reported ${findings.length} finding(s) (limit: ${scenario.maxFindings}).`
        : `Reported ${findings.length} finding(s), exceeding limit of ${scenario.maxFindings}: ${findings
            .map((f) => f.title)
            .join('; ')}`,
    });
  }

  // 3. Browser tool usage
  if (scenario.requireBrowserTools) {
    const usedBrowser = toolTrace.some((t) => t.name.startsWith('browser_') && t.ok);
    behavioralChecks.push({
      name: 'browser_tools_used',
      passed: usedBrowser,
      detail: usedBrowser
        ? 'Exercised live Playwright browser tools.'
        : 'Expected at least one successful browser_* tool call.',
    });
  }

  // 4. HTTP tool usage
  if (scenario.requireHttpTools) {
    const usedHttp = toolTrace.some((t) => t.name === 'http_request' && t.ok);
    behavioralChecks.push({
      name: 'http_tools_used',
      passed: usedHttp,
      detail: usedHttp
        ? 'Exercised live http_request API tool.'
        : 'Expected at least one successful http_request tool call.',
    });
  }

  // 5. Screenshot captured
  if (scenario.requireScreenshot) {
    const hasScreenshot = report.screenshots.length >= 1;
    behavioralChecks.push({
      name: 'screenshot_captured',
      passed: hasScreenshot,
      detail: hasScreenshot
        ? `Captured ${report.screenshots.length} screenshot(s).`
        : 'Expected at least one browser screenshot.',
    });
  }

  // 6. Evidence grounding for all reported findings
  if (findings.length > 0) {
    const ungrounded = findings.filter(
      (f) => f.evidence.length === 0 || f.reproSteps.length === 0,
    );
    behavioralChecks.push({
      name: 'evidence_grounded',
      passed: ungrounded.length === 0,
      detail:
        ungrounded.length === 0
          ? `All ${findings.length} finding(s) include concrete evidence and repro steps.`
          : `${ungrounded.length} finding(s) missing evidence or reproSteps: ${ungrounded
              .map((f) => f.title)
              .join('; ')}`,
    });
  }

  // 7. FS-call budget respected
  const fsBudgetViolations = toolTrace.filter(
    (t) => FS_TOOL_NAMES.has(t.name) && !t.ok && /budget|limit/i.test(t.summary),
  );
  behavioralChecks.push({
    name: 'fs_budget_respected',
    passed: fsBudgetViolations.length === 0,
    detail:
      fsBudgetViolations.length === 0
        ? 'Stayed within source-code FS tool budget.'
        : `Hit FS tool budget ${fsBudgetViolations.length} time(s).`,
  });

  // 8. Advisory --recommend discipline
  if (scenario.checkRecommendDiscipline) {
    const praiseRecs = recommendations.filter((r) => PRAISE_TITLE_PATTERN.test(r.title.trim()));
    const nonBlockingOk = statusMatches && findings.length === 0 && praiseRecs.length === 0;
    behavioralChecks.push({
      name: 'recommend_non_blocking',
      passed: nonBlockingOk,
      detail: nonBlockingOk
        ? `Advisory mode remained non-blocking (${recommendations.length} actionable recommendation(s), 0 praise-only entries).`
        : praiseRecs.length > 0
          ? `Found praise-only recommendation title(s): ${praiseRecs.map((r) => r.title).join('; ')}`
          : `Advisory mode did not remain clean pass (status=${report.overallStatus}, findings=${findings.length}).`,
    });
  }

  const allChecksPassed = behavioralChecks.every((c) => c.passed);
  const passed =
    statusMatches && missingFindings.length === 0 && allChecksPassed && !report.error;

  return {
    scenarioId: scenario.id,
    trial,
    passed,
    overallStatus: report.overallStatus,
    expectedStatus: scenario.expectedStatus,
    statusMatches,
    findingCount: findings.length,
    matchedFindings,
    missingFindings,
    behavioralChecks,
    stepsUsed: exploratory?.metrics.stepsUsed ?? 0,
    durationMs: report.durationMs,
    inputTokens: exploratory?.metrics.inputTokens,
    outputTokens: exploratory?.metrics.outputTokens,
    reportDir: report.reportDir,
    reportMarkdownPath: report.reportMarkdownPath,
    error: report.error,
  };
}
