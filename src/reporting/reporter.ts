import fs from 'node:fs';
import path from 'node:path';
import { HarnessRunReport } from '../types.js';

function escapePipe(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function renderMarkdownReport(report: HarnessRunReport): string {
  const lines: string[] = [];

  lines.push(`# Testing Harness Report: ${report.projectName}`);
  lines.push('');
  lines.push(`- **Overall Status:** \`${report.overallStatus.toUpperCase()}\` (exit code \`${report.exitCode}\`)`);
  lines.push(`- **Run ID:** \`${report.runId}\``);
  lines.push(`- **Project Path:** \`${report.projectPath}\``);
  lines.push(`- **Git:** branch \`${report.git.branch}\` @ \`${report.git.shortSha}\`${report.git.dirty ? ' (dirty working tree)' : ''}`);
  lines.push(`- **Started:** ${report.startedAt}`);
  lines.push(`- **Duration:** ${(report.durationMs / 1000).toFixed(2)}s`);
  if (report.error) {
    lines.push(`- **Runtime Error:** ${report.error}`);
  }
  lines.push('');

  // Git changes
  lines.push('## Git Context');
  if (!report.git.isGitRepo) {
    lines.push('_Target directory is not a git repository._');
  } else if (report.git.changedFiles.length === 0) {
    lines.push('_No changed files detected relative to base ref._');
  } else {
    lines.push(`Base ref: \`${report.git.baseRef}\` — ${report.git.changedFiles.length} changed file(s):`);
    lines.push('');
    for (const file of report.git.changedFiles.slice(0, 50)) {
      lines.push(`- \`${file}\``);
    }
    if (report.git.changedFiles.length > 50) {
      lines.push(`- _...and ${report.git.changedFiles.length - 50} more_`);
    }
  }
  lines.push('');

  // Phase 0: Preflight (when configured)
  if (report.preflight) {
    lines.push('## Phase 0: Preflight Checks');
    if (report.preflight.skipped) {
      lines.push('_Skipped._');
    } else {
      lines.push('| Step | Command | Result | Exit Code | Duration |');
      lines.push('| :--- | :--- | :--- | :---: | :---: |');
      for (const step of report.preflight.steps) {
        const badge = step.passed ? 'PASS' : step.timedOut ? 'TIMEOUT' : 'FAIL';
        lines.push(
          `| ${escapePipe(step.name)} | \`${escapePipe(step.command)}\` | **${badge}** | ${step.exitCode ?? 'n/a'} | ${(step.durationMs / 1000).toFixed(2)}s |`,
        );
      }
      for (const failed of report.preflight.steps.filter((s) => !s.passed)) {
        lines.push('');
        lines.push(`### Failed Preflight Output: ${failed.name}`);
        if (failed.stderr.trim()) {
          lines.push('```text');
          lines.push(failed.stderr.trim().slice(-4000));
          lines.push('```');
        }
        if (failed.stdout.trim()) {
          lines.push('```text');
          lines.push(failed.stdout.trim().slice(-4000));
          lines.push('```');
        }
      }
    }
    lines.push('');
  }

  // Phase 1: Deterministic Gate
  lines.push('## Phase 1: Deterministic Checks');
  if (report.deterministic.skipped) {
    lines.push('_Skipped or none configured._');
  } else {
    lines.push('| Step | Command | Result | Exit Code | Duration |');
    lines.push('| :--- | :--- | :--- | :---: | :---: |');
    for (const step of report.deterministic.steps) {
      const badge = step.passed ? 'PASS' : step.timedOut ? 'TIMEOUT' : 'FAIL';
      lines.push(
        `| ${escapePipe(step.name)} | \`${escapePipe(step.command)}\` | **${badge}** | ${step.exitCode ?? 'n/a'} | ${(step.durationMs / 1000).toFixed(2)}s |`,
      );
    }

    const failedSteps = report.deterministic.steps.filter((s) => !s.passed);
    for (const failed of failedSteps) {
      lines.push('');
      lines.push(`### Failed Step Output: ${failed.name}`);
      if (failed.stderr.trim()) {
        lines.push('```text');
        lines.push(failed.stderr.trim().slice(-4000));
        lines.push('```');
      }
      if (failed.stdout.trim()) {
        lines.push('```text');
        lines.push(failed.stdout.trim().slice(-4000));
        lines.push('```');
      }
    }
  }
  lines.push('');

  // Phase 2: Services
  if (report.services.length > 0) {
    lines.push('## Phase 2: Services');
    lines.push('| Service | URL | Healthy | Startup | Log |');
    lines.push('| :--- | :--- | :---: | :---: | :--- |');
    for (const svc of report.services) {
      const relLog = path.relative(report.reportDir, svc.logPath).split(path.sep).join('/');
      lines.push(
        `| ${escapePipe(svc.name)} | ${escapePipe(svc.url)} | ${svc.healthy ? 'YES' : 'NO'} | ${(svc.startupDurationMs / 1000).toFixed(2)}s | [${path.basename(svc.logPath)}](./${relLog}) |`,
      );
    }
    lines.push('');
  }

  // Phase 3: Exploratory Agent
  lines.push('## Phase 3: AI Exploratory Verification');
  if (!report.exploratory) {
    lines.push('_Not executed for this run._');
  } else {
    const exp = report.exploratory;
    lines.push(`- **Verdict:** \`${exp.status.toUpperCase()}\``);
    lines.push(
      `- **Agent:** \`${exp.metrics.provider}\` / \`${exp.metrics.model}\` (${exp.metrics.stepsUsed} steps, ${(exp.metrics.durationMs / 1000).toFixed(2)}s${exp.metrics.inputTokens ? `, ${exp.metrics.inputTokens} in / ${exp.metrics.outputTokens ?? 0} out tokens` : ''})`,
    );
    lines.push('');
    lines.push(`**Summary:** ${exp.summary}`);
    lines.push('');

    if (exp.testedScenarios.length > 0) {
      lines.push('### Tested Scenarios');
      lines.push('| Scenario | Outcome | Notes |');
      lines.push('| :--- | :---: | :--- |');
      for (const sc of exp.testedScenarios) {
        lines.push(
          `| ${escapePipe(sc.name)} | **${sc.outcome.toUpperCase()}** | ${escapePipe(sc.notes)} |`,
        );
      }
      lines.push('');
    }

    lines.push('### Findings');
    if (exp.findings.length === 0) {
      lines.push('_No bugs or regressions found._');
    } else {
      for (const finding of exp.findings) {
        lines.push(`#### [${finding.severity.toUpperCase()}] (${finding.category}) ${finding.title}`);
        lines.push(finding.description);
        if (finding.reproSteps.length > 0) {
          lines.push('');
          lines.push('**Reproduction Steps:**');
          finding.reproSteps.forEach((step, idx) => {
            lines.push(`${idx + 1}. ${step}`);
          });
        }
        if (finding.evidence.length > 0) {
          lines.push('');
          lines.push('**Evidence:**');
          for (const ev of finding.evidence) {
            lines.push(`- ${ev}`);
          }
        }
        lines.push('');
      }
    }

    if (exp.recommendations && exp.recommendations.length > 0) {
      lines.push('### Advisory Recommendations (Non-Blocking)');
      for (const rec of exp.recommendations) {
        lines.push(`#### [${rec.impact.toUpperCase()} IMPACT] (${rec.area}) ${rec.title}`);
        lines.push(rec.rationale);
        if (rec.evidence.length > 0) {
          lines.push('');
          lines.push('**Observed Evidence:**');
          for (const ev of rec.evidence) {
            lines.push(`- ${ev}`);
          }
        }
        lines.push('');
      }
    }

    if (exp.recommendedRegressionTests.length > 0) {
      lines.push('### Recommended Deterministic Regression Tests');
      for (const testIdea of exp.recommendedRegressionTests) {
        lines.push(`- ${testIdea}`);
      }
      lines.push('');
    }
  }

  // Screenshots
  if (report.screenshots.length > 0) {
    lines.push('## Screenshots');
    for (const shot of report.screenshots) {
      const rel = path.relative(report.reportDir, shot.filePath).split(path.sep).join('/');
      lines.push(`### ${shot.name} (${shot.url})`);
      lines.push(`![${shot.name}](./${rel})`);
      lines.push('');
    }
  }

  // Tool Trace
  if (report.toolTrace.length > 0) {
    lines.push('## Tool Call Audit Trail');
    lines.push('| Step | Tool | OK | Duration | Summary |');
    lines.push('| :---: | :--- | :---: | :---: | :--- |');
    for (const trace of report.toolTrace) {
      lines.push(
        `| ${trace.step} | \`${trace.name}\` | ${trace.ok ? 'yes' : 'no'} | ${trace.durationMs}ms | ${escapePipe(trace.summary)} |`,
      );
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function writeReportFiles(report: HarnessRunReport): void {
  fs.mkdirSync(report.reportDir, { recursive: true });
  fs.writeFileSync(report.reportJsonPath, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(report.reportMarkdownPath, renderMarkdownReport(report), 'utf8');
}
