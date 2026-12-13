import { HarnessRunReport, OverallRunStatus } from '../types.js';

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;

const ANSI = {
  reset: useColor ? '\x1b[0m' : '',
  bold: useColor ? '\x1b[1m' : '',
  dim: useColor ? '\x1b[2m' : '',
  green: useColor ? '\x1b[32m' : '',
  red: useColor ? '\x1b[31m' : '',
  yellow: useColor ? '\x1b[33m' : '',
  cyan: useColor ? '\x1b[36m' : '',
};

function statusBadge(status: OverallRunStatus): string {
  switch (status) {
    case 'pass':
      return `${ANSI.bold}${ANSI.green}[PASS]${ANSI.reset}`;
    case 'warn':
      return `${ANSI.bold}${ANSI.yellow}[WARN]${ANSI.reset}`;
    case 'fail':
      return `${ANSI.bold}${ANSI.red}[FAIL]${ANSI.reset}`;
    case 'error':
      return `${ANSI.bold}${ANSI.red}[ERROR]${ANSI.reset}`;
  }
}

export function formatTerminalSummary(report: HarnessRunReport): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(
    `${statusBadge(report.overallStatus)} ${ANSI.bold}${report.projectName}${ANSI.reset} ` +
      `${ANSI.dim}(${report.git.branch}@${report.git.shortSha}, ${(report.durationMs / 1000).toFixed(2)}s)${ANSI.reset}`,
  );

  if (report.error) {
    lines.push(`  ${ANSI.red}Error:${ANSI.reset} ${report.error}`);
  }

  // Preflight phase (when configured)
  if (report.preflight && !report.preflight.skipped) {
    const passedCount = report.preflight.steps.filter((s) => s.passed).length;
    const totalCount = report.preflight.steps.length;
    const color = report.preflight.passed ? ANSI.green : ANSI.red;
    lines.push(
      `  Preflight: ${color}${passedCount}/${totalCount} passed${ANSI.reset} ` +
        `${ANSI.dim}(${(report.preflight.durationMs / 1000).toFixed(2)}s)${ANSI.reset}`,
    );
  }

  // Deterministic phase
  if (report.deterministic.skipped) {
    lines.push(`  Deterministic: ${ANSI.dim}skipped${ANSI.reset}`);
  } else {
    const passedCount = report.deterministic.steps.filter((s) => s.passed).length;
    const totalCount = report.deterministic.steps.length;
    const color = report.deterministic.passed ? ANSI.green : ANSI.red;
    lines.push(
      `  Deterministic: ${color}${passedCount}/${totalCount} passed${ANSI.reset} ` +
        `${ANSI.dim}(${(report.deterministic.durationMs / 1000).toFixed(2)}s)${ANSI.reset}`,
    );
    for (const step of report.deterministic.steps) {
      const icon = step.passed ? `${ANSI.green}✓${ANSI.reset}` : `${ANSI.red}✗${ANSI.reset}`;
      lines.push(
        `    ${icon} ${step.name} ${ANSI.dim}(${(step.durationMs / 1000).toFixed(2)}s)${ANSI.reset}`,
      );
    }
  }

  // Exploratory phase
  if (report.exploratory) {
    const exp = report.exploratory;
    lines.push(
      `  Exploratory (${exp.metrics.provider}/${exp.metrics.model}): ` +
        `${exp.status.toUpperCase()} ` +
        `${ANSI.dim}(${exp.metrics.stepsUsed} steps, ${exp.findings.length} finding(s), ${report.screenshots.length} screenshot(s))${ANSI.reset}`,
    );
    lines.push(`    ${exp.summary}`);
    for (const finding of exp.findings) {
      const sevColor =
        finding.severity === 'critical' || finding.severity === 'high' ? ANSI.red : ANSI.yellow;
      lines.push(`    - ${sevColor}[${finding.severity.toUpperCase()}]${ANSI.reset} ${finding.title}`);
    }
    if (exp.recommendations && exp.recommendations.length > 0) {
      lines.push(
        `  Recommendations (non-blocking): ${ANSI.cyan}${exp.recommendations.length} suggestion(s)${ANSI.reset}`,
      );
      for (const rec of exp.recommendations) {
        lines.push(
          `    - ${ANSI.cyan}[${rec.area}/${rec.impact}]${ANSI.reset} ${rec.title}`,
        );
      }
    }
  } else {
    lines.push(`  Exploratory: ${ANSI.dim}skipped${ANSI.reset}`);
  }

  lines.push(`  ${ANSI.cyan}Report:${ANSI.reset} ${report.reportMarkdownPath}`);
  lines.push('');
  return lines.join('\n');
}
