import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverChildGitRepos, extractGitContext, hasPendingChanges } from '../git/diff.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(repoDir: string, initialFile: string, content: string): void {
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });
  fs.writeFileSync(path.join(repoDir, initialFile), content, 'utf8');
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('git diff extractor (single & split child repos)', () => {
  it('auto-discovers split child git repos (backend/ and frontend/) and aggregates diffs', async () => {
    const wrapper = makeTempDir('harness-split-git-');
    const backendDir = path.join(wrapper, 'backend');
    const frontendDir = path.join(wrapper, 'frontend');
    fs.mkdirSync(path.join(wrapper, 'docs'), { recursive: true });

    initGitRepo(backendDir, 'server.ts', 'export const port = 5000;\n');
    initGitRepo(frontendDir, 'App.tsx', 'export const title = "Old";\n');

    expect(discoverChildGitRepos(wrapper)).toEqual(['backend', 'frontend']);

    // Modify backend working tree and commit on a feature branch in frontend
    fs.writeFileSync(path.join(backendDir, 'server.ts'), 'export const port = 5001;\n', 'utf8');
    execFileSync('git', ['checkout', '-b', 'feat/map'], { cwd: frontendDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(frontendDir, 'App.tsx'), 'export const title = "MeetingSpot";\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: frontendDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'update title'], { cwd: frontendDir, stdio: 'ignore' });

    const ctx = await extractGitContext(wrapper, { baseBranch: 'main' });
    expect(ctx.isGitRepo).toBe(true);
    expect(ctx.dirty).toBe(true);
    expect(ctx.branch).toBe('backend:main, frontend:feat/map');
    expect(ctx.changedFiles).toContain('backend/server.ts');
    expect(ctx.changedFiles).toContain('frontend/App.tsx');
    expect(ctx.diff).toContain('=== Sub-repo: backend');
    expect(ctx.diff).toContain('=== Sub-repo: frontend');
    expect(ctx.diff).toContain('+export const port = 5001;');
    expect(ctx.diff).toContain('+export const title = "MeetingSpot";');

    expect(await hasPendingChanges(wrapper, 'main')).toBe(true);
  });

  it('supports explicit gitRepos subset in manifest options', async () => {
    const wrapper = makeTempDir('harness-explicit-git-');
    const backendDir = path.join(wrapper, 'backend');
    const frontendDir = path.join(wrapper, 'frontend');

    initGitRepo(backendDir, 'api.ts', 'export const v = 1;\n');
    initGitRepo(frontendDir, 'ui.ts', 'export const u = 1;\n');
    fs.writeFileSync(path.join(backendDir, 'api.ts'), 'export const v = 2;\n', 'utf8');
    fs.writeFileSync(path.join(frontendDir, 'ui.ts'), 'export const u = 2;\n', 'utf8');

    const ctx = await extractGitContext(wrapper, { baseBranch: 'main', gitRepos: ['backend'] });
    expect(ctx.isGitRepo).toBe(true);
    expect(ctx.branch).toBe('main');
    expect(ctx.changedFiles).toEqual(['backend/api.ts']);
  });
});
