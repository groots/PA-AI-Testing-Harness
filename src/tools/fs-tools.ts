import fs from 'node:fs';
import path from 'node:path';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'coverage',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
]);

const ALLOWED_ENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template']);
const MAX_READ_CHARS = 25_000;
const MAX_READ_LINES = 300;
const MAX_LIST_ENTRIES = 250;
const MAX_SEARCH_FILE_BYTES = 256 * 1024;

function isSecretEnvFile(filePath: string): boolean {
  const base = path.basename(filePath);
  if (ALLOWED_ENV_EXAMPLES.has(base)) return false;
  return base === '.env' || base.startsWith('.env.');
}

function looksBinary(buffer: Buffer): boolean {
  const sampleLen = Math.min(buffer.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

export class SandboxedFsTools {
  private readonly realRoot: string;

  constructor(projectRoot: string) {
    this.realRoot = fs.realpathSync(projectRoot);
  }

  resolveSafePath(relativePath = '.'): string {
    if (path.isAbsolute(relativePath)) {
      throw new Error(`Absolute paths are not allowed: "${relativePath}". Use paths relative to project root.`);
    }
    const candidate = path.resolve(this.realRoot, relativePath);
    const relFromRoot = path.relative(this.realRoot, candidate);
    if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
      throw new Error(`Path escapes project root: "${relativePath}"`);
    }
    if (isSecretEnvFile(candidate)) {
      throw new Error(`Access to secret environment file "${relativePath}" is blocked.`);
    }
    if (!fs.existsSync(candidate)) {
      throw new Error(`Path does not exist: "${relativePath}"`);
    }
    const realTarget = fs.realpathSync(candidate);
    if (realTarget !== this.realRoot && !realTarget.startsWith(this.realRoot + path.sep)) {
      throw new Error(`Symlink escapes project root: "${relativePath}"`);
    }
    return realTarget;
  }

  listFiles(dir = '.', maxDepth = 3): { dir: string; entries: string[]; truncated: boolean } {
    const startDir = this.resolveSafePath(dir);
    const stat = fs.statSync(startDir);
    if (!stat.isDirectory()) {
      throw new Error(`Not a directory: "${dir}"`);
    }

    const boundedDepth = Math.max(1, Math.min(maxDepth, 6));
    const entries: string[] = [];
    let truncated = false;

    const walk = (currentDir: string, depth: number) => {
      if (depth > boundedDepth || truncated) return;
      const items = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const item of items) {
        if (entries.length >= MAX_LIST_ENTRIES) {
          truncated = true;
          return;
        }
        if (IGNORED_DIRS.has(item.name)) continue;
        if (isSecretEnvFile(item.name)) continue;

        const full = path.join(currentDir, item.name);
        const rel = path.relative(this.realRoot, full).split(path.sep).join('/');
        if (item.isDirectory()) {
          entries.push(`${rel}/`);
          walk(full, depth + 1);
        } else if (item.isFile()) {
          entries.push(rel);
        }
      }
    };

    walk(startDir, 1);
    return { dir, entries, truncated };
  }

  readFile(
    relativePath: string,
    startLine = 1,
    endLine?: number,
  ): {
    path: string;
    totalLines: number;
    startLine: number;
    endLine: number;
    truncated: boolean;
    content: string;
  } {
    const target = this.resolveSafePath(relativePath);
    const stat = fs.statSync(target);
    if (!stat.isFile()) {
      throw new Error(`Not a file: "${relativePath}"`);
    }

    const buf = fs.readFileSync(target);
    if (looksBinary(buf)) {
      throw new Error(`Refusing to read binary file: "${relativePath}"`);
    }

    const allLines = buf.toString('utf8').split(/\r?\n/);
    const totalLines = allLines.length;
    const safeStart = Math.max(1, Math.min(startLine, totalLines));
    const requestedEnd = endLine ? Math.min(endLine, totalLines) : Math.min(safeStart + MAX_READ_LINES - 1, totalLines);
    const safeEnd = Math.max(safeStart, Math.min(requestedEnd, safeStart + MAX_READ_LINES - 1));

    const formatted: string[] = [];
    let charCount = 0;
    let actualEnd = safeStart - 1;
    let truncated = safeEnd < totalLines;

    for (let lineNo = safeStart; lineNo <= safeEnd; lineNo += 1) {
      const lineStr = `${lineNo}: ${allLines[lineNo - 1] ?? ''}`;
      if (charCount + lineStr.length + 1 > MAX_READ_CHARS) {
        truncated = true;
        break;
      }
      formatted.push(lineStr);
      charCount += lineStr.length + 1;
      actualEnd = lineNo;
    }

    return {
      path: relativePath,
      totalLines,
      startLine: safeStart,
      endLine: actualEnd,
      truncated,
      content: formatted.join('\n'),
    };
  }

  searchFiles(
    query: string,
    dir = '.',
    maxResults = 40,
  ): {
    query: string;
    matches: Array<{ file: string; line: number; text: string }>;
    truncated: boolean;
  } {
    if (!query || !query.trim()) {
      throw new Error('Search query must be a non-empty string.');
    }
    const startDir = this.resolveSafePath(dir);
    const needle = query.toLowerCase();
    const limit = Math.max(1, Math.min(maxResults, 100));
    const matches: Array<{ file: string; line: number; text: string }> = [];
    let truncated = false;

    const walk = (currentDir: string) => {
      if (truncated) return;
      const items = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const item of items) {
        if (truncated) return;
        if (IGNORED_DIRS.has(item.name)) continue;
        if (isSecretEnvFile(item.name)) continue;

        const full = path.join(currentDir, item.name);
        if (item.isDirectory()) {
          walk(full);
        } else if (item.isFile()) {
          const stat = fs.statSync(full);
          if (stat.size > MAX_SEARCH_FILE_BYTES) continue;
          const buf = fs.readFileSync(full);
          if (looksBinary(buf)) continue;

          const rel = path.relative(this.realRoot, full).split(path.sep).join('/');
          const lines = buf.toString('utf8').split(/\r?\n/);
          for (let idx = 0; idx < lines.length; idx += 1) {
            if (lines[idx].toLowerCase().includes(needle)) {
              matches.push({
                file: rel,
                line: idx + 1,
                text: lines[idx].trim().slice(0, 200),
              });
              if (matches.length >= limit) {
                truncated = true;
                return;
              }
            }
          }
        }
      }
    };

    const stat = fs.statSync(startDir);
    if (stat.isDirectory()) {
      walk(startDir);
    } else if (stat.isFile()) {
      const buf = fs.readFileSync(startDir);
      if (!looksBinary(buf)) {
        const rel = path.relative(this.realRoot, startDir).split(path.sep).join('/');
        const lines = buf.toString('utf8').split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx += 1) {
          if (lines[idx].toLowerCase().includes(needle)) {
            matches.push({ file: rel, line: idx + 1, text: lines[idx].trim().slice(0, 200) });
            if (matches.length >= limit) {
              truncated = true;
              break;
            }
          }
        }
      }
    }

    return { query, matches, truncated };
  }
}
