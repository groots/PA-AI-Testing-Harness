import { spawn } from 'node:child_process';
import path from 'node:path';
import { DeterministicStepConfig } from '../config/schema.js';
import { DeterministicPhaseResult, DeterministicStepResult } from '../types.js';

const MAX_OUTPUT_CHARS = 100_000;

function appendCapped(current: string, chunk: string): string {
  if (current.length >= MAX_OUTPUT_CHARS) {
    return current;
  }
  const remaining = MAX_OUTPUT_CHARS - current.length;
  return current + chunk.slice(0, remaining);
}

function killProcessTree(pid: number | undefined, signal: NodeJS.Signals): void {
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
      // Process already exited.
    }
  }
}

export async function runDeterministicStep(
  step: DeterministicStepConfig,
  projectRoot: string,
): Promise<DeterministicStepResult> {
  const startedAt = Date.now();
  const cwd = step.cwd ? path.resolve(projectRoot, step.cwd) : projectRoot;

  return new Promise<DeterministicStepResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(step.command, {
      cwd,
      shell: true,
      detached: process.platform !== 'win32',
      env: {
        ...process.env,
        ...step.env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid, 'SIGTERM');
      setTimeout(() => killProcessTree(child.pid, 'SIGKILL'), 2_000).unref();
    }, step.timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = appendCapped(stdout, chunk.toString('utf8'));
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = appendCapped(stderr, chunk.toString('utf8'));
    });

    const finalize = (exitCode: number | null, errorMsg?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (errorMsg) {
        stderr = appendCapped(stderr, `\n${errorMsg}`);
      }
      resolve({
        name: step.name,
        command: step.command,
        passed: !timedOut && exitCode === 0,
        exitCode,
        timedOut,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr,
      });
    };

    child.on('error', (err) => {
      finalize(null, `Failed to spawn command: ${err.message}`);
    });

    child.on('close', (code) => {
      finalize(code);
    });
  });
}

export async function runDeterministicPhase(
  steps: DeterministicStepConfig[],
  projectRoot: string,
  options: { continueOnError?: boolean } = {},
): Promise<DeterministicPhaseResult> {
  const startedAt = Date.now();
  if (steps.length === 0) {
    return {
      skipped: true,
      passed: true,
      durationMs: 0,
      steps: [],
    };
  }

  const results: DeterministicStepResult[] = [];
  let allPassed = true;

  for (const step of steps) {
    const res = await runDeterministicStep(step, projectRoot);
    results.push(res);
    if (!res.passed) {
      allPassed = false;
      if (!options.continueOnError) {
        break;
      }
    }
  }

  return {
    skipped: false,
    passed: allPassed,
    durationMs: Date.now() - startedAt,
    steps: results,
  };
}
