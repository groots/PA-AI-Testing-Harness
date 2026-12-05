import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ServiceConfig } from '../config/schema.js';
import { ServiceBootSummary } from '../types.js';

const MAX_BUFFERED_LINES = 1000;

interface ManagedService {
  config: ServiceConfig;
  child: ChildProcess;
  logPath: string;
  logStream: fs.WriteStream;
  lines: string[];
  exited: boolean;
  exitCode: number | null;
}

function killGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    if (process.platform !== 'win32') {
      process.kill(-pid, signal);
    } else {
      process.kill(pid, signal);
    }
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already terminated.
    }
  }
}

async function waitForHealthcheck(
  service: ManagedService,
  healthUrl: string,
  timeoutMs: number,
): Promise<{ healthy: boolean; error?: string }> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'Timed out waiting for healthcheck';

  while (Date.now() < deadline) {
    if (service.exited) {
      const recentLogs = service.lines.slice(-15).join('\n');
      return {
        healthy: false,
        error: `Service "${service.config.name}" exited early with code ${service.exitCode}.\n${recentLogs}`,
      };
    }

    try {
      const controller = new AbortController();
      const reqTimer = setTimeout(() => controller.abort(), 2_000);
      const res = await fetch(healthUrl, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'manual',
      });
      clearTimeout(reqTimer);
      if (res.status >= 200 && res.status < 400) {
        return { healthy: true };
      }
      lastError = `Healthcheck returned HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }

    await new Promise((r) => setTimeout(r, 250));
  }

  return {
    healthy: false,
    error: `Service "${service.config.name}" failed healthcheck at ${healthUrl} after ${timeoutMs}ms: ${lastError}`,
  };
}

export class ServiceLifecycleManager {
  private services = new Map<string, ManagedService>();
  private signalHandler: (() => void) | null = null;

  async startAll(
    configs: ServiceConfig[],
    projectRoot: string,
    logsDir: string,
  ): Promise<ServiceBootSummary[]> {
    fs.mkdirSync(logsDir, { recursive: true });
    this.installSignalHandlers();

    const summaries: ServiceBootSummary[] = [];

    for (const config of configs) {
      const startedAt = Date.now();
      const cwd = config.cwd ? path.resolve(projectRoot, config.cwd) : projectRoot;
      const safeName = config.name.replace(/[^a-zA-Z0-9_-]/g, '_');
      const logPath = path.join(logsDir, `${safeName}.log`);
      const logStream = fs.createWriteStream(logPath, { flags: 'a' });

      const child = spawn(config.command, {
        cwd,
        shell: true,
        detached: process.platform !== 'win32',
        env: {
          ...process.env,
          ...config.env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const managed: ManagedService = {
        config,
        child,
        logPath,
        logStream,
        lines: [],
        exited: false,
        exitCode: null,
      };

      const recordChunk = (prefix: string, chunk: Buffer) => {
        const text = chunk.toString('utf8');
        logStream.write(text);
        for (const rawLine of text.split(/\r?\n/)) {
          if (!rawLine) continue;
          managed.lines.push(`[${prefix}] ${rawLine}`);
          if (managed.lines.length > MAX_BUFFERED_LINES) {
            managed.lines.shift();
          }
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => recordChunk('stdout', chunk));
      child.stderr?.on('data', (chunk: Buffer) => recordChunk('stderr', chunk));
      child.on('exit', (code) => {
        managed.exited = true;
        managed.exitCode = code;
      });
      child.on('error', (err) => {
        managed.exited = true;
        managed.lines.push(`[spawn-error] ${err.message}`);
      });

      this.services.set(config.name, managed);

      const healthUrl = config.healthcheck ?? config.url;
      const health = await waitForHealthcheck(managed, healthUrl, config.startupTimeoutMs);

      const summary: ServiceBootSummary = {
        name: config.name,
        url: config.url,
        healthcheck: healthUrl,
        healthy: health.healthy,
        startupDurationMs: Date.now() - startedAt,
        logPath,
        error: health.error,
      };
      summaries.push(summary);

      if (!health.healthy) {
        await this.stopAll();
        throw new Error(health.error ?? `Service "${config.name}" failed to become healthy`);
      }
    }

    return summaries;
  }

  listServiceNames(): string[] {
    return Array.from(this.services.keys());
  }

  getServiceLogs(serviceName: string, tailLines = 80): string {
    const svc = this.services.get(serviceName);
    if (!svc) {
      const available = this.listServiceNames().join(', ') || 'none';
      return `Unknown service "${serviceName}". Available services: ${available}`;
    }
    const count = Math.max(1, Math.min(tailLines, MAX_BUFFERED_LINES));
    const slice = svc.lines.slice(-count);
    if (slice.length === 0) {
      return `(no log output captured yet for "${serviceName}")`;
    }
    return slice.join('\n');
  }

  async stopAll(): Promise<void> {
    this.removeSignalHandlers();
    const entries = Array.from(this.services.values());
    this.services.clear();

    await Promise.all(
      entries.map(async (svc) => {
        if (!svc.exited && svc.child.pid) {
          killGroup(svc.child.pid, 'SIGTERM');
          await new Promise<void>((resolve) => {
            if (svc.exited) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              killGroup(svc.child.pid, 'SIGKILL');
              resolve();
            }, 4_000);
            svc.child.once('exit', () => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
        await new Promise<void>((resolve) => {
          svc.logStream.end(() => resolve());
        });
      }),
    );
  }

  private installSignalHandlers(): void {
    if (this.signalHandler) return;
    this.signalHandler = () => {
      for (const svc of this.services.values()) {
        if (!svc.exited && svc.child.pid) {
          killGroup(svc.child.pid, 'SIGTERM');
        }
      }
    };
    process.once('SIGINT', this.signalHandler);
    process.once('SIGTERM', this.signalHandler);
  }

  private removeSignalHandlers(): void {
    if (!this.signalHandler) return;
    process.removeListener('SIGINT', this.signalHandler);
    process.removeListener('SIGTERM', this.signalHandler);
    this.signalHandler = null;
  }
}
