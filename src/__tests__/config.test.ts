import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listProjectConfigs, loadProjectConfig } from '../config/loader.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-config-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('config loader & schema', () => {
  it('loads projects/sample-app.yaml and computes effectiveAllowedOrigins', () => {
    const cfg = loadProjectConfig('sample-app');
    expect(cfg.manifest.name).toBe('sample-app');
    expect(cfg.resolvedProjectPath.endsWith(path.join('fixtures', 'sample-app'))).toBe(true);
    expect(cfg.effectiveAllowedOrigins).toContain('http://127.0.0.1:4173');
  });

  it('rejects invalid YAML manifest with actionable error messages', () => {
    const tmp = makeTempDir();
    const badPath = path.join(tmp, 'broken.yaml');
    fs.writeFileSync(badPath, 'name: ""\nservices:\n  - name: web\n    command: npm start\n    url: not-a-url\n');

    expect(() => loadProjectConfig(badPath, { harnessRoot: tmp })).toThrow(/Invalid manifest/);
  });

  it('lists valid and invalid projects cleanly', () => {
    const tmp = makeTempDir();
    const projectsDir = path.join(tmp, 'projects');
    fs.mkdirSync(projectsDir, { recursive: true });
    fs.mkdirSync(path.join(tmp, 'sibling-app'), { recursive: true });

    fs.writeFileSync(
      path.join(projectsDir, 'good.yaml'),
      'name: good\npath: ./sibling-app\n',
    );
    fs.writeFileSync(
      path.join(projectsDir, 'bad.yaml'),
      'name: ""\npath: ""\n',
    );

    const discovered = listProjectConfigs({ projectsDir, harnessRoot: tmp });
    expect(discovered).toHaveLength(2);
    expect(discovered.find((d) => d.name === 'good')?.valid).toBe(true);
    expect(discovered.find((d) => d.name === 'good')?.pathExists).toBe(true);
    expect(discovered.find((d) => d.name === 'bad')?.valid).toBe(false);
  });
});
