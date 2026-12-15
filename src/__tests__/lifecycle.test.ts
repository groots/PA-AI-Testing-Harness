import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServiceLifecycleManager } from '../runner/lifecycle.js';

const tempDirs: string[] = [];

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to allocate free port'));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ServiceLifecycleManager', () => {
  it('boots sample-app, passes healthcheck, captures logs, and tears down cleanly', async () => {
    const port = await getFreePort();
    const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-logs-'));
    tempDirs.push(logsDir);

    const manager = new ServiceLifecycleManager();
    const fixtureRoot = path.resolve(process.cwd(), 'fixtures/sample-app');
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const summaries = await manager.startAll(
        [
          {
            name: 'web',
            command: 'node server.mjs',
            url: baseUrl,
            healthcheck: `${baseUrl}/health`,
            startupTimeoutMs: 10_000,
            env: { PORT: String(port) },
          },
        ],
        fixtureRoot,
        logsDir,
      );

      expect(summaries).toHaveLength(1);
      expect(summaries[0].healthy).toBe(true);
      expect(fs.existsSync(summaries[0].logPath)).toBe(true);

      const res = await fetch(`${baseUrl}/api/tasks`);
      expect(res.status).toBe(200);
      await res.text();

      await vi.waitFor(
        () => {
          const logs = manager.getServiceLogs('web', 20);
          expect(logs).toContain('sample-app listening');
          expect(logs).toContain('GET /api/tasks');
        },
        { timeout: 2_000, interval: 25 },
      );
    } finally {
      await manager.stopAll();
    }

    // Verify server is actually down after stopAll()
    await expect(fetch(`${baseUrl}/health`)).rejects.toThrow();
  });
});
