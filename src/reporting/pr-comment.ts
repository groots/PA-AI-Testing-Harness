import { Finding, HarnessRunReport, OverallRunStatus } from '../types.js';

function statusEmoji(status: OverallRunStatus): string {
  switch (status) {
    case 'pass':
      return '✅ PASS';
    case 'warn':
      return '⚠️ WARN';
    case 'fail':
      return '❌ FAIL';
    case 'error':
      return '🚨 ERROR';
  }
}

function escapePipe(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatFindingBullet(finding: Finding): string {
  const parts: string[] = [
    `- **[${finding.severity.toUpperCase()}] (${finding.category}) ${finding.title}** — ${finding.description}`,
  ];
  if (finding.reproSteps.length > 0) {
    parts.push(`  - *Repro:* ${finding.reproSteps.join(' → ')}`);
  }
  if (finding.evidence.length > 0) {
    parts.push(`  - *Evidence:* ${finding.evidence.join('; ')}`);
  }
  return parts.join('\n');
}

export function renderPrComment(report: HarnessRunReport): string {
  const lines: string[] = [];

  // Sticky comment marker so CI bots can update in place rather than spamming PR threads.
  lines.push(`<!-- pa-ai-testing-harness: ${report.projectName} -->`);
  lines.push(`## ${statusEmoji(report.overallStatus)} — Testing Harness: \`${report.projectName}\``);
  lines.push('');
  lines.push(
    `> **Ref:** \`${report.git.branch}@${report.git.shortSha}\` | **Duration:** ${(report.durationMs / 1000).toFixed(1)}s | **Exit Code:** \`${report.exitCode}\` | **Run ID:** \`${report.runId}\``,
  );
  lines.push('');

  if (report.error) {
    lines.push(`> [!CAUTION]`);
    lines.push(`> **Runtime / Preflight Error:** ${report.error}`);
    lines.push('');
  }

  // Gate summary table
  lines.push('| Phase | Status | Details |');
  lines.push('| :--- | :---: | :--- |');

  if (report.preflight) {
    const prePassed = report.preflight.steps.filter((s) => s.passed).length;
    const preStatus = report.preflight.skipped
      ? 'Skipped'
      : report.preflight.passed
        ? '✅ Pass'
        : '❌ Fail';
    const preDetails = report.preflight.skipped
      ? 'Skipped via flag'
      : `${prePassed}/${report.preflight.steps.length} passed (${(report.preflight.durationMs / 1000).toFixed(1)}s)`;
    lines.push(`| Preflight | ${preStatus} | ${preDetails} |`);
  }

  if (report.deterministic.skipped) {
    lines.push('| Deterministic Gate | Skipped | None configured or skipped |');
  } else {
    const detPassed = report.deterministic.steps.filter((s) => s.passed).length;
    const detStatus = report.deterministic.passed ? '✅ Pass' : '❌ Fail';
    lines.push(
      `| Deterministic Gate | ${detStatus} | ${detPassed}/${report.deterministic.steps.length} checks passed (${(report.deterministic.durationMs / 1000).toFixed(1)}s) |`,
    );
  }

  if (!report.exploratory) {
    lines.push('| AI Exploratory QA | Skipped | Not executed for this run |');
  } else {
    const exp = report.exploratory;
    const expBadge =
      exp.status === 'pass' ? '✅ Pass' : exp.status === 'warn' ? '⚠️ Warn' : '❌ Fail';
    const tokens =
      exp.metrics.inputTokens !== undefined
        ? `, ${exp.metrics.inputTokens.toLocaleString()} in / ${(exp.metrics.outputTokens ?? 0).toLocaleString()} out tokens`
        : '';
    lines.push(
      `| AI Exploratory QA | ${expBadge} | \`${exp.metrics.provider}/${exp.metrics.model}\` — ${exp.metrics.stepsUsed} steps, ${exp.findings.length} finding(s), ${report.screenshots.length} screenshot(s)${tokens} |`,
    );
  }
  lines.push('');

  // Failed deterministic steps
  const failedDet = report.deterministic.steps.filter((s) => !s.passed);
  if (failedDet.length > 0) {
    lines.push('### Failed Deterministic Checks');
    for (const step of failedDet) {
      lines.push(`- **${step.name}** (\`${step.command}\`) — exit code \`${step.exitCode ?? 'timeout'}\``);
    }
    lines.push('');
  }

  // Exploratory summary & findings
  if (report.exploratory) {
    const exp = report.exploratory;
    lines.push(`**Summary:** ${exp.summary}`);
    lines.push('');

    const blockingFindings = exp.findings.filter(
      (f) => f.severity === 'critical' || f.severity === 'high',
    );
    const minorFindings = exp.findings.filter(
      (f) => f.severity === 'medium' || f.severity === 'low',
    );

    if (blockingFindings.length > 0) {
      lines.push(`### Blocking Findings (${blockingFindings.length})`);
      for (const finding of blockingFindings) {
        lines.push(formatFindingBullet(finding));
      }
      lines.push('');
    }

    if (minorFindings.length > 0) {
      lines.push(`<details>`);
      lines.push(`<summary>Additional Findings (${minorFindings.length} medium/low)</summary>`);
      lines.push('');
      for (const finding of minorFindings) {
        lines.push(formatFindingBullet(finding));
      }
      lines.push('');
      lines.push(`</details>`);
      lines.push('');
    }

    if (exp.testedScenarios.length > 0) {
      lines.push('<details>');
      lines.push(`<summary>Tested Scenarios (${exp.testedScenarios.length})</summary>`);
      lines.push('');
      lines.push('| Scenario | Outcome | Notes |');
      lines.push('| :--- | :---: | :--- |');
      for (const sc of exp.testedScenarios) {
        lines.push(
          `| ${escapePipe(sc.name)} | **${sc.outcome.toUpperCase()}** | ${escapePipe(sc.notes)} |`,
        );
      }
      lines.push('');
      lines.push('</details>');
      lines.push('');
    }

    if (exp.recommendations && exp.recommendations.length > 0) {
      lines.push('<details>');
      lines.push(
        `<summary>Advisory Recommendations — Non-Blocking (${exp.recommendations.length})</summary>`,
      );
      lines.push('');
      for (const rec of exp.recommendations) {
        lines.push(`- **[${rec.area.toUpperCase()} / ${rec.impact} impact] ${rec.title}** — ${rec.rationale}`);
        if (rec.evidence.length > 0) {
          lines.push(`  - *Evidence:* ${rec.evidence.join('; ')}`);
        }
      }
      lines.push('');
      lines.push('</details>');
      lines.push('');
    }

    if (exp.recommendedRegressionTests.length > 0) {
      lines.push('<details>');
      lines.push(
        `<summary>Recommended Deterministic Regression Tests (${exp.recommendedRegressionTests.length})</summary>`,
      );
      lines.push('');
      for (const idea of exp.recommendedRegressionTests) {
        lines.push(`- ${idea}`);
      }
      lines.push('');
      lines.push('</details>');
      lines.push('');
    }
  }

  return lines.join('\n');
}
