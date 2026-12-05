import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GitContext } from '../types.js';

const execFileAsync = promisify(execFile);

const MAX_DIFF_BYTES = 40_000;
const IGNORED_DIFF_PATHSPECS = [
  ':!package-lock.json',
  ':!pnpm-lock.yaml',
  ':!yarn.lock',
  ':!*.lock',
  ':!*.min.js',
  ':!*.min.css',
];

async function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
      timeout: 15_000,
    });
    return { ok: true, stdout: stdout.trimEnd(), stderr: stderr.trimEnd() };
  } catch (err) {
    const execErr = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (execErr.stdout ?? '').trimEnd(),
      stderr: (execErr.stderr ?? execErr.message ?? '').trimEnd(),
    };
  }
}

export async function extractGitContext(
  projectPath: string,
  options: { baseBranch?: string; diffRef?: string; maxDiffBytes?: number } = {},
): Promise<GitContext> {
  const baseBranch = options.baseBranch ?? 'main';
  const maxDiffBytes = options.maxDiffBytes ?? MAX_DIFF_BYTES;
  const warnings: string[] = [];

  const insideCheck = await runGit(projectPath, ['rev-parse', '--is-inside-work-tree']);
  if (!insideCheck.ok || insideCheck.stdout.trim() !== 'true') {
    warnings.push('Target directory is not a git repository; running without diff context.');
    return {
      isGitRepo: false,
      branch: 'unknown',
      headSha: 'nogit',
      shortSha: 'nogit',
      baseRef: baseBranch,
      dirty: false,
      changedFiles: [],
      diff: '',
      diffTruncated: false,
      warnings,
    };
  }

  const branchRes = await runGit(projectPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const headRes = await runGit(projectPath, ['rev-parse', 'HEAD']);
  const shortShaRes = await runGit(projectPath, ['rev-parse', '--short', 'HEAD']);
  const statusRes = await runGit(projectPath, ['status', '--porcelain']);

  const branch = branchRes.ok ? branchRes.stdout.trim() : 'HEAD';
  const headSha = headRes.ok ? headRes.stdout.trim() : 'unborn';
  const shortSha = shortShaRes.ok ? shortShaRes.stdout.trim() : 'unborn';
  const statusLines = statusRes.ok && statusRes.stdout ? statusRes.stdout.split('\n').filter(Boolean) : [];
  const dirty = statusLines.length > 0;

  let diffRef = options.diffRef;
  if (!diffRef) {
    const baseExists = await runGit(projectPath, ['rev-parse', '--verify', baseBranch]);
    if (baseExists.ok && branch !== baseBranch) {
      diffRef = `${baseBranch}...HEAD`;
    } else {
      const originBase = `origin/${baseBranch}`;
      const originExists = await runGit(projectPath, ['rev-parse', '--verify', originBase]);
      if (originExists.ok) {
        diffRef = `${originBase}...HEAD`;
      }
    }
  }

  const changedFileSet = new Set<string>();
  const diffParts: string[] = [];

  // 1. Committed branch diff vs base ref (if available)
  if (diffRef) {
    const namesRes = await runGit(projectPath, ['diff', '--name-only', diffRef]);
    if (namesRes.ok && namesRes.stdout) {
      for (const file of namesRes.stdout.split('\n').filter(Boolean)) {
        changedFileSet.add(file);
      }
    }
    const committedDiff = await runGit(projectPath, [
      'diff',
      '--no-color',
      diffRef,
      '--',
      '.',
      ...IGNORED_DIFF_PATHSPECS,
    ]);
    if (committedDiff.ok && committedDiff.stdout) {
      diffParts.push(`# Committed diff (${diffRef})\n${committedDiff.stdout}`);
    }
  } else if (headRes.ok && !dirty) {
    // Fallback on base branch with clean tree: show the latest commit diff
    const lastNames = await runGit(projectPath, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']);
    if (lastNames.ok && lastNames.stdout) {
      for (const file of lastNames.stdout.split('\n').filter(Boolean)) {
        changedFileSet.add(file);
      }
    }
    const lastDiff = await runGit(projectPath, [
      'show',
      '--no-color',
      '--format=medium',
      'HEAD',
      '--',
      '.',
      ...IGNORED_DIFF_PATHSPECS,
    ]);
    if (lastDiff.ok && lastDiff.stdout) {
      diffParts.push(`# Latest commit (HEAD)\n${lastDiff.stdout}`);
    }
  }

  // 2. Working tree (staged + unstaged) changes
  if (dirty) {
    for (const line of statusLines) {
      const filePart = line.slice(3).trim();
      if (filePart) changedFileSet.add(filePart);
    }
    const workingDiff = await runGit(projectPath, [
      'diff',
      '--no-color',
      'HEAD',
      '--',
      '.',
      ...IGNORED_DIFF_PATHSPECS,
    ]);
    if (workingDiff.ok && workingDiff.stdout) {
      diffParts.push(`# Working tree diff (HEAD -> working tree)\n${workingDiff.stdout}`);
    }
  }

  let combinedDiff = diffParts.join('\n\n');
  let diffTruncated = false;
  if (Buffer.byteLength(combinedDiff, 'utf8') > maxDiffBytes) {
    combinedDiff =
      combinedDiff.slice(0, maxDiffBytes) +
      `\n\n... [diff truncated at ${maxDiffBytes} chars; inspect full files via read_project_file]`;
    diffTruncated = true;
  }

  return {
    isGitRepo: true,
    branch,
    headSha,
    shortSha,
    baseRef: diffRef ?? baseBranch,
    dirty,
    changedFiles: Array.from(changedFileSet).sort(),
    diff: combinedDiff,
    diffTruncated,
    warnings,
  };
}

export async function hasPendingChanges(projectPath: string, baseBranch = 'main'): Promise<boolean> {
  const ctx = await extractGitContext(projectPath, { baseBranch, maxDiffBytes: 1024 });
  if (!ctx.isGitRepo) return false;
  return ctx.dirty || ctx.changedFiles.length > 0;
}
