import { EvalComparison, EvalRunReport, EvalScenarioDelta } from './types.js';

function formatPercent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatSignedPercentDelta(delta: number): string {
  const pct = Math.round(delta * 100);
  if (pct === 0) return '0%';
  return `${pct > 0 ? '+' : ''}${pct}%`;
}

function formatSignedNumber(n: number, decimals = 1): string {
  const fixed = decimals === 0 ? String(Math.round(n)) : n.toFixed(decimals);
  if (n > 0) return `+${fixed}`;
  return fixed;
}

export function compareEvalReports(
  current: EvalRunReport,
  baseline: EvalRunReport,
): EvalComparison {
  const baselineById = new Map(baseline.scenarios.map((s) => [s.scenarioId, s]));

  const scenarios: EvalScenarioDelta[] = current.scenarios.map((curr) => {
    const base = baselineById.get(curr.scenarioId);
    if (!base) {
      return {
        scenarioId: curr.scenarioId,
        currentPassRate: curr.passRate,
        currentAvgSteps: curr.avgSteps,
        currentAvgDurationMs: curr.avgDurationMs,
      };
    }

    return {
      scenarioId: curr.scenarioId,
      baselinePassRate: base.passRate,
      currentPassRate: curr.passRate,
      passRateDelta: curr.passRate - base.passRate,
      baselineAvgSteps: base.avgSteps,
      currentAvgSteps: curr.avgSteps,
      avgStepsDelta: curr.avgSteps - base.avgSteps,
      baselineAvgDurationMs: base.avgDurationMs,
      currentAvgDurationMs: curr.avgDurationMs,
      avgDurationMsDelta: curr.avgDurationMs - base.avgDurationMs,
    };
  });

  const currentTokens = current.totalInputTokens + current.totalOutputTokens;
  const baselineTokens = baseline.totalInputTokens + baseline.totalOutputTokens;

  return {
    baselineEvalRunId: baseline.evalRunId,
    baselineProvider: baseline.provider,
    baselineModel: baseline.model,
    overallPassRateDelta: current.overallPassRate - baseline.overallPassRate,
    totalTokensDelta: currentTokens - baselineTokens,
    durationMsDelta: current.durationMs - baseline.durationMs,
    scenarios,
  };
}

export function renderEvalMarkdown(
  report: EvalRunReport,
  comparison?: EvalComparison,
): string {
  const lines: string[] = [];
  const totalTokens = report.totalInputTokens + report.totalOutputTokens;

  lines.push(`# Testing Harness Agent Eval Report: ${report.evalRunId}`);
  lines.push('');
  lines.push(`- **Result:** ${report.passed ? 'PASS' : 'FAIL'} (${report.passedTrials}/${report.totalTrials} trials, ${formatPercent(report.overallPassRate)}, threshold ${formatPercent(report.minPassRate)})`);
  lines.push(`- **Provider / Model:** \`${report.provider}/${report.model}\` (vision: ${report.vision ? 'on' : 'off'})`);
  lines.push(`- **Trials per Scenario:** ${report.trialsPerScenario}`);
  lines.push(`- **Duration:** ${formatSeconds(report.durationMs)}`);
  lines.push(`- **Tokens:** ${totalTokens.toLocaleString()} total (${report.totalInputTokens.toLocaleString()} in / ${report.totalOutputTokens.toLocaleString()} out)`);
  lines.push('');

  lines.push('## Scenario Summary');
  lines.push('');
  lines.push('| Scenario | Passed | Pass Rate | Pass^k | Avg Steps | Avg Duration | Tokens (in/out) |');
  lines.push('| :--- | :---: | :---: | :---: | :---: | :---: | :---: |');

  for (const s of report.scenarios) {
    lines.push(
      `| \`${s.scenarioId}\` | ${s.passedTrials}/${s.trials} | ${formatPercent(s.passRate)} | ${s.passAll ? 'yes' : 'no'} | ${s.avgSteps.toFixed(1)} | ${formatSeconds(s.avgDurationMs)} | ${s.totalInputTokens}/${s.totalOutputTokens} |`,
    );
  }
  lines.push('');

  if (comparison) {
    lines.push('## Baseline Comparison');
    lines.push('');
    lines.push(
      `Comparing against \`${comparison.baselineEvalRunId}\` (\`${comparison.baselineProvider}/${comparison.baselineModel}\`):`,
    );
    lines.push(
      `- **Overall Pass Rate Delta:** ${formatSignedPercentDelta(comparison.overallPassRateDelta)}`,
    );
    lines.push(
      `- **Total Tokens Delta:** ${formatSignedNumber(comparison.totalTokensDelta, 0)}`,
    );
    lines.push(
      `- **Duration Delta:** ${formatSignedNumber(comparison.durationMsDelta / 1000, 2)}s`,
    );
    lines.push('');
    lines.push('| Scenario | Baseline | Current | Delta | Steps Delta | Duration Delta |');
    lines.push('| :--- | :---: | :---: | :---: | :---: | :---: |');
    for (const d of comparison.scenarios) {
      const baseStr = d.baselinePassRate !== undefined ? formatPercent(d.baselinePassRate) : 'n/a';
      const deltaStr =
        d.passRateDelta !== undefined ? formatSignedPercentDelta(d.passRateDelta) : 'new';
      const stepsStr =
        d.avgStepsDelta !== undefined ? formatSignedNumber(d.avgStepsDelta, 1) : 'n/a';
      const durStr =
        d.avgDurationMsDelta !== undefined
          ? `${formatSignedNumber(d.avgDurationMsDelta / 1000, 2)}s`
          : 'n/a';
      lines.push(
        `| \`${d.scenarioId}\` | ${baseStr} | ${formatPercent(d.currentPassRate)} | ${deltaStr} | ${stepsStr} | ${durStr} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Per-Trial Diagnostics');
  lines.push('');
  for (const s of report.scenarios) {
    lines.push(`### \`${s.scenarioId}\` — ${s.description}`);
    lines.push('');
    for (const t of s.trialResults) {
      const badge = t.passed ? 'PASS' : 'FAIL';
      lines.push(
        `- **Trial ${t.trial} [${badge}]:** status=\`${t.overallStatus}\` (expected \`${t.expectedStatus}\`), findings=${t.findingCount}, steps=${t.stepsUsed}, duration=${formatSeconds(t.durationMs)}`,
      );
      if (t.missingFindings.length > 0) {
        lines.push(`  - Missing required findings: ${t.missingFindings.join('; ')}`);
      }
      const failedChecks = t.behavioralChecks.filter((c) => !c.passed);
      for (const check of failedChecks) {
        lines.push(`  - Failed check \`${check.name}\`: ${check.detail}`);
      }
      if (t.error) {
        lines.push(`  - Error: ${t.error}`);
      }
      lines.push(`  - Trial report: \`${t.reportMarkdownPath}\``);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function formatEvalTerminalSummary(
  report: EvalRunReport,
  comparison?: EvalComparison,
): string {
  const lines: string[] = [];
  const badge = report.passed ? 'PASS' : 'FAIL';
  const totalTokens = report.totalInputTokens + report.totalOutputTokens;

  lines.push(
    `[EVAL ${badge}] ${report.provider}/${report.model} — ${report.passedTrials}/${report.totalTrials} trials (${formatPercent(report.overallPassRate)}, threshold ${formatPercent(report.minPassRate)}, ${formatSeconds(report.durationMs)})`,
  );

  for (const s of report.scenarios) {
    const icon = s.passAll ? '✓' : s.passedTrials > 0 ? '~' : '✗';
    lines.push(
      `  ${icon} ${s.scenarioId}: ${s.passedTrials}/${s.trials} (${formatPercent(s.passRate)}, avg ${s.avgSteps.toFixed(1)} steps, ${formatSeconds(s.avgDurationMs)})`,
    );
    for (const t of s.trialResults) {
      if (!t.passed) {
        const reasons: string[] = [];
        if (!t.statusMatches) {
          reasons.push(`status=${t.overallStatus} (expected ${t.expectedStatus})`);
        }
        if (t.missingFindings.length > 0) {
          reasons.push(`missing findings: ${t.missingFindings.join(', ')}`);
        }
        for (const c of t.behavioralChecks.filter((ch) => !ch.passed)) {
          reasons.push(`${c.name}: ${c.detail}`);
        }
        if (t.error) {
          reasons.push(`error: ${t.error}`);
        }
        lines.push(`      trial ${t.trial}: ${reasons.join(' | ')}`);
      }
    }
  }

  if (totalTokens > 0) {
    lines.push(
      `  Tokens: ${totalTokens.toLocaleString()} (${report.totalInputTokens.toLocaleString()} in / ${report.totalOutputTokens.toLocaleString()} out)`,
    );
  }

  if (comparison) {
    lines.push(
      `  vs ${comparison.baselineEvalRunId} (${comparison.baselineProvider}/${comparison.baselineModel}): passRate ${formatSignedPercentDelta(comparison.overallPassRateDelta)}, tokens ${formatSignedNumber(comparison.totalTokensDelta, 0)}, duration ${formatSignedNumber(comparison.durationMsDelta / 1000, 2)}s`,
    );
  }

  lines.push(`  Report: ${report.reportMarkdownPath}`);
  return lines.join('\n');
}
