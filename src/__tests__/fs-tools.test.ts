import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SandboxedFsTools } from '../tools/fs-tools.js';

const tempDirs: string[] = [];

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-fs-test-'));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, 'index.ts'), 'export const hello = "world";\nconsole.log(hello);\n');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET_KEY=top-secret\n');
  fs.writeFileSync(path.join(dir, '.env.example'), 'SECRET_KEY=placeholder\n');
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SandboxedFsTools', () => {
  it('lists and reads files inside project root while excluding .env secrets', () => {
    const root = makeTempProject();
    const fsTools = new SandboxedFsTools(root);

    const listed = fsTools.listFiles('.');
    expect(listed.entries).toContain('index.ts');
    expect(listed.entries).toContain('.env.example');
    expect(listed.entries).not.toContain('.env');

    const read = fsTools.readFile('index.ts');
    expect(read.content).toContain('1: export const hello = "world";');

    const search = fsTools.searchFiles('world');
    expect(search.matches).toEqual([{ file: 'index.ts', line: 1, text: 'export const hello = "world";' }]);
  });

  it('blocks path traversal, absolute paths, and direct .env reads', () => {
    const root = makeTempProject();
    const fsTools = new SandboxedFsTools(root);

    expect(() => fsTools.readFile('../etc/passwd')).toThrow(/escapes project root/);
    expect(() => fsTools.readFile('/etc/passwd')).toThrow(/Absolute paths are not allowed/);
    expect(() => fsTools.readFile('.env')).toThrow(/secret environment file/);
  });

  it('blocks symlinks that escape project root', () => {
    const root = makeTempProject();
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-outside-'));
    tempDirs.push(outsideDir);
    const outsideFile = path.join(outsideDir, 'leak.txt');
    fs.writeFileSync(outsideFile, 'do not read');
    fs.symlinkSync(outsideFile, path.join(root, 'escape-link.txt'));

    const fsTools = new SandboxedFsTools(root);
    expect(() => fsTools.readFile('escape-link.txt')).toThrow(/Symlink escapes project root/);
  });
});
