import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { GitContext } from '../types.js';

const execFileAsync = promisify(execFile);

const MAX_DIFF_BYTES = 40_000;
const IGNORED_CHILD_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'coverage',
  '.venv',
  'venv',
]);

const IGNORED_DIFF_PATHSPECS = [
  ':!package-lock.json',
  ':!pnpm-lock.yaml',
  ':!yarn.lock',
  ':!*.lock',
  ':!*.min.js',
  ':!*.min.css',
];

async function runGit(
  cwd: string,
  args: string[],
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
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

export function discoverChildGitRepos(projectPath: string): string[] {
  if (!fs.existsSync(projectPath)) return [];
  const entries = fs
    .readdirSync(projectPath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !IGNORED_CHILD_DIRS.has(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  const repos: string[] = [];
  for (const entry of entries) {
    const gitMarker = path.join(projectPath, entry.name, '.git');
    if (fs.existsSync(gitMarker)) {
      repos.push(entry.name);
    }
  }
  return repos;
}

async function extractSingleRepoContext(
  repoPath: string,
  options: { baseBranch: string; diffRef?: string; maxDiffBytes: number },
): Promise<GitContext> {
  const { baseBranch, maxDiffBytes } = options;
  const warnings: string[] = [];

  const insideCheck = await runGit(repoPath, ['rev-parse', '--is-inside-work-tree']);
  if (!insideCheck.ok || insideCheck.stdout.trim() !== 'true') {
    warnings.push(`Directory "${repoPath}" is not a git repository.`);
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

  const branchRes = await runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const headRes = await runGit(repoPath, ['rev-parse', 'HEAD']);
  const shortShaRes = await runGit(repoPath, ['rev-parse', '--short', 'HEAD']);
  const statusRes = await runGit(repoPath, ['status', '--porcelain']);

  const branch = branchRes.ok ? branchRes.stdout.trim() : 'HEAD';
  const headSha = headRes.ok ? headRes.stdout.trim() : 'unborn';
  const shortSha = shortShaRes.ok ? shortShaRes.stdout.trim() : 'unborn';
  const statusLines =
    statusRes.ok && statusRes.stdout ? statusRes.stdout.split('\n').filter(Boolean) : [];
  const dirty = statusLines.length > 0;

  let diffRef = options.diffRef;
  if (!diffRef) {
    const baseExists = await runGit(repoPath, ['rev-parse', '--verify', baseBranch]);
    if (baseExists.ok && branch !== baseBranch) {
      diffRef = `${baseBranch}...HEAD`;
    } else {
      const originBase = `origin/${baseBranch}`;
      const originExists = await runGit(repoPath, ['rev-parse', '--verify', originBase]);
      if (originExists.ok) {
        diffRef = `${originBase}...HEAD`;
      }
    }
  }

  const changedFileSet = new Set<string>();
  const diffParts: string[] = [];

  // 1. Committed branch diff vs base ref (if available)
  if (diffRef) {
    const namesRes = await runGit(repoPath, ['diff', '--name-only', diffRef]);
    if (namesRes.ok && namesRes.stdout) {
      for (const file of namesRes.stdout.split('\n').filter(Boolean)) {
        changedFileSet.add(file);
      }
    }
    const committedDiff = await runGit(repoPath, [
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
    const lastNames = await runGit(repoPath, [
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '-r',
      'HEAD',
    ]);
    if (lastNames.ok && lastNames.stdout) {
      for (const file of lastNames.stdout.split('\n').filter(Boolean)) {
        changedFileSet.add(file);
      }
    }
    const lastDiff = await runGit(repoPath, [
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
    const workingDiff = await runGit(repoPath, [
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

async function aggregateChildRepos(
  projectPath: string,
  subRepos: string[],
  options: { baseBranch: string; diffRef?: string; maxDiffBytes: number },
): Promise<GitContext> {
  const perRepoBudget = Math.max(4_000, Math.floor(options.maxDiffBytes / Math.max(1, subRepos.length)));
  const warnings: string[] = [];
  const changedFiles: string[] = [];
  const diffSections: string[] = [];
  const branches: Array<{ name: string; branch: string }> = [];
  const shortShas: string[] = [];
  const headShas: string[] = [];
  let anyDirty = false;
  let anyGitRepo = false;
  let anyTruncated = false;

  for (const sub of subRepos) {
    const subPath = path.resolve(projectPath, sub);
    if (!fs.existsSync(subPath)) {
      warnings.push(`Configured gitRepo "${sub}" does not exist at ${subPath}.`);
      continue;
    }

    const ctx = await extractSingleRepoContext(subPath, {
      baseBranch: options.baseBranch,
      diffRef: options.diffRef,
      maxDiffBytes: perRepoBudget,
    });

    warnings.push(...ctx.warnings);
    if (!ctx.isGitRepo) continue;

    anyGitRepo = true;
    if (ctx.dirty) anyDirty = true;
    if (ctx.diffTruncated) anyTruncated = true;

    branches.push({ name: sub, branch: ctx.branch });
    shortShas.push(ctx.shortSha);
    headShas.push(`${sub}:${ctx.headSha}`);

    for (const file of ctx.changedFiles) {
      changedFiles.push(`${sub}/${file}`);
    }

    if (ctx.diff.trim()) {
      diffSections.push(
        `=== Sub-repo: ${sub} (${ctx.branch}@${ctx.shortSha}${ctx.dirty ? ', dirty' : ''}) ===\n${ctx.diff}`,
      );
    }
  }

  if (!anyGitRepo) {
    warnings.push('Target directory and child directories are not git repositories; running without diff context.');
    return {
      isGitRepo: false,
      branch: 'unknown',
      headSha: 'nogit',
      shortSha: 'nogit',
      baseRef: options.diffRef ?? options.baseBranch,
      dirty: false,
      changedFiles: [],
      diff: '',
      diffTruncated: false,
      warnings,
    };
  }

  const uniqueBranches = new Set(branches.map((b) => b.branch));
  const branchSummary =
    uniqueBranches.size === 1
      ? branches[0].branch
      : branches.map((b) => `${b.name}:${b.branch}`).join(', ');
  const combinedShortSha = shortShas.slice(0, 2).join('-');

  let combinedDiff = diffSections.join('\n\n');
  let diffTruncated = anyTruncated;
  if (Buffer.byteLength(combinedDiff, 'utf8') > options.maxDiffBytes) {
    combinedDiff =
      combinedDiff.slice(0, options.maxDiffBytes) +
      `\n\n... [aggregated diff truncated at ${options.maxDiffBytes} chars; inspect full files via read_project_file]`;
    diffTruncated = true;
  }

  return {
    isGitRepo: true,
    branch: branchSummary,
    headSha: headShas.join(','),
    shortSha: combinedShortSha || 'multi',
    baseRef: options.diffRef ?? options.baseBranch,
    dirty: anyDirty,
    changedFiles: changedFiles.sort(),
    diff: combinedDiff,
    diffTruncated,
    warnings,
  };
}

export async function extractGitContext(
  projectPath: string,
  options: { baseBranch?: string; diffRef?: string; gitRepos?: string[]; maxDiffBytes?: number } = {},
): Promise<GitContext> {
  const baseBranch = options.baseBranch ?? 'main';
  const maxDiffBytes = options.maxDiffBytes ?? MAX_DIFF_BYTES;

  // Explicit split-repo configuration in manifest
  if (options.gitRepos && options.gitRepos.length > 0) {
    return aggregateChildRepos(projectPath, options.gitRepos, {
      baseBranch,
      diffRef: options.diffRef,
      maxDiffBytes,
    });
  }

  // Standard single-repo check
  const insideCheck = await runGit(projectPath, ['rev-parse', '--is-inside-work-tree']);
  if (insideCheck.ok && insideCheck.stdout.trim() === 'true') {
    return extractSingleRepoContext(projectPath, {
      baseBranch,
      diffRef: options.diffRef,
      maxDiffBytes,
    });
  }

  // Fallback: auto-discover child .git repos (e.g., backend/ and frontend/)
  const childRepos = discoverChildGitRepos(projectPath);
  if (childRepos.length > 0) {
    return aggregateChildRepos(projectPath, childRepos, {
      baseBranch,
      diffRef: options.diffRef,
      maxDiffBytes,
    });
  }

  return {
    isGitRepo: false,
    branch: 'unknown',
    headSha: 'nogit',
    shortSha: 'nogit',
    baseRef: options.diffRef ?? baseBranch,
    dirty: false,
    changedFiles: [],
    diff: '',
    diffTruncated: false,
    warnings: ['Target directory is not a git repository; running without diff context.'],
  };
}

export async function hasPendingChanges(
  projectPath: string,
  baseBranch = 'main',
  gitRepos?: string[],
): Promise<boolean> {
  const ctx = await extractGitContext(projectPath, {
    baseBranch,
    gitRepos,
    maxDiffBytes: 1024,
  });
  if (!ctx.isGitRepo) return false;
  return ctx.dirty || ctx.changedFiles.length > 0;
}
