import fs from 'node:fs';
import path from 'node:path';
import { FindingSeverity, HarnessRunReport, OverallRunStatus } from '../types.js';

export interface RunHistoryEntry {
  runId: string;
  startedAt: string;
  branch: string;
  shortSha: string;
  overallStatus: OverallRunStatus;
  exitCode: 0 | 1 | 2;
  durationMs: number;
  deterministicPassed: boolean;
  provider?: string;
  model?: string;
  stepsUsed?: number;
  inputTokens: number;
  outputTokens: number;
  findingsTotal: number;
  findingsBySeverity: Record<FindingSeverity, number>;
  findingTitles: string[];
  reportJsonPath: string;
}

export interface ProjectHistorySummary {
  projectName: string;
  totalRuns: number;
  countsByStatus: Record<OverallRunStatus, number>;
  passRatePercent: number;
  avgDurationMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalFindingsBySeverity: Record<FindingSeverity, number>;
  latestDelta?: {
    previousRunId: string;
    latestRunId: string;
    newFindings: string[];
    resolvedFindings: string[];
  };
  runs: RunHistoryEntry[];
}

function emptySeverityCounts(): Record<FindingSeverity, number> {
  return { critical: 0, high: 0, medium: 0, low: 0 };
}

export function loadProjectHistory(
  projectName: string,
  reportsRoot: string,
  limit?: number,
): ProjectHistorySummary {
  const projectReportsDir = path.join(reportsRoot, projectName);
  if (!fs.existsSync(projectReportsDir)) {
    return {
      projectName,
      totalRuns: 0,
      countsByStatus: { pass: 0, warn: 0, fail: 0, error: 0 },
      passRatePercent: 0,
      avgDurationMs: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalFindingsBySeverity: emptySeverityCounts(),
      runs: [],
    };
  }

  const runDirs = fs
    .readdirSync(projectReportsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(projectReportsDir, entry.name, 'report.json'))
    .filter((jsonPath) => fs.existsSync(jsonPath));

  const parsedEntries: RunHistoryEntry[] = [];

  for (const jsonPath of runDirs) {
    try {
      const report = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as HarnessRunReport;
      const bySev = emptySeverityCounts();
      const findings = report.exploratory?.findings ?? [];
      for (const f of findings) {
        if (f.severity in bySev) {
          bySev[f.severity] += 1;
        }
      }
      parsedEntries.push({
        runId: report.runId,
        startedAt: report.startedAt,
        branch: report.git?.branch ?? 'unknown',
        shortSha: report.git?.shortSha ?? 'unknown',
        overallStatus: report.overallStatus,
        exitCode: report.exitCode,
        durationMs: report.durationMs ?? 0,
        deterministicPassed: report.deterministic?.passed ?? true,
        provider: report.exploratory?.metrics?.provider,
        model: report.exploratory?.metrics?.model,
        stepsUsed: report.exploratory?.metrics?.stepsUsed,
        inputTokens: report.exploratory?.metrics?.inputTokens ?? 0,
        outputTokens: report.exploratory?.metrics?.outputTokens ?? 0,
        findingsTotal: findings.length,
        findingsBySeverity: bySev,
        findingTitles: findings.map((f) => f.title),
        reportJsonPath: jsonPath,
      });
    } catch {
      // Skip malformed/partial report files.
    }
  }

  // Sort chronologically (oldest -> newest)
  parsedEntries.sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const countsByStatus: Record<OverallRunStatus, number> = {
    pass: 0,
    warn: 0,
    fail: 0,
    error: 0,
  };
  const totalFindingsBySeverity = emptySeverityCounts();
  let totalDuration = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  for (const entry of parsedEntries) {
    countsByStatus[entry.overallStatus] += 1;
    totalDuration += entry.durationMs;
    totalInputTokens += entry.inputTokens;
    totalOutputTokens += entry.outputTokens;
    totalFindingsBySeverity.critical += entry.findingsBySeverity.critical;
    totalFindingsBySeverity.high += entry.findingsBySeverity.high;
    totalFindingsBySeverity.medium += entry.findingsBySeverity.medium;
    totalFindingsBySeverity.low += entry.findingsBySeverity.low;
  }

  const totalRuns = parsedEntries.length;
  const passCount = countsByStatus.pass + countsByStatus.warn;
  const passRatePercent = totalRuns > 0 ? Math.round((passCount / totalRuns) * 1000) / 10 : 0;
  const avgDurationMs = totalRuns > 0 ? Math.round(totalDuration / totalRuns) : 0;

  let latestDelta: ProjectHistorySummary['latestDelta'];
  if (parsedEntries.length >= 2) {
    const prev = parsedEntries[parsedEntries.length - 2];
    const latest = parsedEntries[parsedEntries.length - 1];
    const prevSet = new Set(prev.findingTitles);
    const latestSet = new Set(latest.findingTitles);
    latestDelta = {
      previousRunId: prev.runId,
      latestRunId: latest.runId,
      newFindings: latest.findingTitles.filter((t) => !prevSet.has(t)),
      resolvedFindings: prev.findingTitles.filter((t) => !latestSet.has(t)),
    };
  }

  const displayedRuns =
    limit && limit > 0 ? parsedEntries.slice(-limit).reverse() : [...parsedEntries].reverse();

  return {
    projectName,
    totalRuns,
    countsByStatus,
    passRatePercent,
    avgDurationMs,
    totalInputTokens,
    totalOutputTokens,
    totalFindingsBySeverity,
    latestDelta,
    runs: displayedRuns,
  };
}

export function formatHistorySummary(summary: ProjectHistorySummary): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(`Quality Baseline & Run History: ${summary.projectName}`);
  lines.push('='.repeat(56));

  if (summary.totalRuns === 0) {
    lines.push('No saved runs found yet under reports/.');
    lines.push('');
    return lines.join('\n');
  }

  lines.push(
    `Runs: ${summary.totalRuns} total ` +
      `(pass: ${summary.countsByStatus.pass}, warn: ${summary.countsByStatus.warn}, ` +
      `fail: ${summary.countsByStatus.fail}, error: ${summary.countsByStatus.error})`,
  );
  lines.push(
    `Pass Rate (pass+warn): ${summary.passRatePercent}% | Avg Duration: ${(summary.avgDurationMs / 1000).toFixed(2)}s`,
  );
  lines.push(
    `Findings Logged: ${summary.totalFindingsBySeverity.critical} critical, ` +
      `${summary.totalFindingsBySeverity.high} high, ` +
      `${summary.totalFindingsBySeverity.medium} medium, ` +
      `${summary.totalFindingsBySeverity.low} low`,
  );
  if (summary.totalInputTokens > 0 || summary.totalOutputTokens > 0) {
    lines.push(
      `Total Tokens: ${summary.totalInputTokens.toLocaleString()} in / ${summary.totalOutputTokens.toLocaleString()} out`,
    );
  }

  if (summary.latestDelta) {
    const { previousRunId, latestRunId, newFindings, resolvedFindings } = summary.latestDelta;
    lines.push(
      `Latest Delta (${previousRunId} -> ${latestRunId}): ` +
        `+${newFindings.length} new finding(s), -${resolvedFindings.length} resolved`,
    );
    for (const title of newFindings) {
      lines.push(`  + NEW: ${title}`);
    }
    for (const title of resolvedFindings) {
      lines.push(`  - RESOLVED: ${title}`);
    }
  }

  lines.push('');
  lines.push('Recent Runs (newest first):');
  for (const run of summary.runs) {
    const status = run.overallStatus.toUpperCase().padEnd(5);
    const dur = `${(run.durationMs / 1000).toFixed(1)}s`.padStart(6);
    const agent = run.provider ? `${run.provider}/${run.model ?? 'default'}` : 'det-only';
    lines.push(
      `  [${status}] ${run.runId}  ${dur}  findings:${run.findingsTotal}  (${run.branch}@${run.shortSha}, ${agent})`,
    );
  }
  lines.push('');
  return lines.join('\n');
}
