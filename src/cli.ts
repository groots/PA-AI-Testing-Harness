#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import dotenv from 'dotenv';
import YAML from 'yaml';
import { isProviderName, VALID_PROVIDERS } from './agent/factory.js';
import { ProviderName } from './agent/provider.js';
import { listProjectConfigs, loadProjectConfig } from './config/loader.js';
import { ProjectManifest } from './config/schema.js';
import { hasPendingChanges } from './git/diff.js';
import { formatTerminalSummary } from './reporting/terminal.js';
import { runHarness } from './runner/orchestrator.js';

dotenv.config({ quiet: true } as dotenv.DotenvConfigOptions);

const harnessRoot = process.cwd();
const projectsDir = path.resolve(harnessRoot, 'projects');

function readSpecOption(specOpt?: string): string | undefined {
  if (!specOpt) return undefined;
  const candidatePath = path.resolve(process.cwd(), specOpt);
  if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
    return fs.readFileSync(candidatePath, 'utf8');
  }
  return specOpt;
}

function buildStarterManifest(targetPath: string, customName?: string): ProjectManifest {
  const absTarget = path.resolve(harnessRoot, targetPath);
  const relPath = path.relative(harnessRoot, absTarget) || '.';
  const name = (customName ?? path.basename(absTarget))
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-');

  const deterministic: ProjectManifest['deterministic'] = [];
  const services: ProjectManifest['services'] = [];

  const pkgPath = path.join(absTarget, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
      };
      const scripts = pkg.scripts ?? {};

      if (scripts.typecheck) {
        deterministic.push({ name: 'typecheck', command: 'npm run typecheck', timeoutMs: 60_000, env: {} });
      }
      if (scripts.lint) {
        deterministic.push({ name: 'lint', command: 'npm run lint', timeoutMs: 60_000, env: {} });
      }
      if (scripts.test) {
        deterministic.push({ name: 'test', command: 'npm test', timeoutMs: 120_000, env: {} });
      }
      if (scripts.build) {
        deterministic.push({ name: 'build', command: 'npm run build', timeoutMs: 120_000, env: {} });
      }

      if (scripts.dev) {
        services.push({
          name: 'app',
          command: 'npm run dev',
          url: 'http://localhost:3000',
          healthcheck: 'http://localhost:3000',
          startupTimeoutMs: 30_000,
          env: {},
        });
      } else if (scripts.start) {
        services.push({
          name: 'app',
          command: 'npm start',
          url: 'http://localhost:3000',
          healthcheck: 'http://localhost:3000',
          startupTimeoutMs: 30_000,
          env: {},
        });
      }
    } catch {
      // Fall back to empty skeleton if package.json cannot be parsed.
    }
  }

  return {
    name,
    path: relPath,
    baseBranch: 'main',
    preflight: [],
    deterministic,
    services,
    exploratory: {
      enabled: true,
      vision: true,
      maxSteps: 25,
      allowedOrigins: services.map((s) => s.url),
      journeys: [
        'Application home page loads without console or uncaught page errors',
        'Primary interactive user flow completes end-to-end',
      ],
    },
  };
}

const program = new Command();

program
  .name('harness')
  .description('Centralized, zero-touch AI testing harness for sibling repositories')
  .version('0.1.0');

program
  .command('list')
  .description('List all configured projects in projects/')
  .action(() => {
    const discovered = listProjectConfigs({ projectsDir, harnessRoot });
    if (discovered.length === 0) {
      console.log(`No project manifests found in ${projectsDir}`);
      console.log('Create one with: npm run harness -- init ../<sibling-project>');
      return;
    }

    for (const item of discovered) {
      const status = !item.valid
        ? `INVALID (${item.error})`
        : item.pathExists
          ? `OK -> ${item.resolvedProjectPath}`
          : `MISSING DIR -> ${item.resolvedProjectPath}`;
      console.log(`- ${item.name}: ${status}`);
    }
  });

program
  .command('validate [project]')
  .description('Validate one or all project manifests without running tests')
  .action((project?: string) => {
    if (project) {
      try {
        const cfg = loadProjectConfig(project, { projectsDir, harnessRoot });
        if (!fs.existsSync(cfg.resolvedProjectPath)) {
          console.error(`Manifest valid, but project path does not exist: ${cfg.resolvedProjectPath}`);
          process.exit(2);
        }
        console.log(`OK: ${cfg.manifest.name} (${cfg.manifestPath}) -> ${cfg.resolvedProjectPath}`);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(2);
      }
      return;
    }

    const discovered = listProjectConfigs({ projectsDir, harnessRoot });
    if (discovered.length === 0) {
      console.error(`No manifests found in ${projectsDir}`);
      process.exit(2);
    }

    let hasErrors = false;
    for (const item of discovered) {
      if (!item.valid || !item.pathExists) {
        hasErrors = true;
        console.error(
          `FAIL: ${item.name} — ${!item.valid ? item.error : `directory missing: ${item.resolvedProjectPath}`}`,
        );
      } else {
        console.log(`OK: ${item.name} -> ${item.resolvedProjectPath}`);
      }
    }
    if (hasErrors) {
      process.exit(2);
    }
  });

program
  .command('init <targetPath>')
  .description('Inspect a sibling project (read-only) and scaffold projects/<name>.yaml inside testing-harness')
  .option('--name <name>', 'Override manifest project name')
  .option('--force', 'Overwrite existing manifest if it already exists', false)
  .action((targetPath: string, opts: { name?: string; force?: boolean }) => {
    const absTarget = path.resolve(harnessRoot, targetPath);
    if (!fs.existsSync(absTarget) || !fs.statSync(absTarget).isDirectory()) {
      console.error(`Target project directory does not exist: ${absTarget}`);
      process.exit(2);
    }

    const manifest = buildStarterManifest(targetPath, opts.name);
    fs.mkdirSync(projectsDir, { recursive: true });
    const outPath = path.join(projectsDir, `${manifest.name}.yaml`);

    if (fs.existsSync(outPath) && !opts.force) {
      console.error(`Manifest already exists: ${outPath} (pass --force to overwrite)`);
      process.exit(2);
    }

    const yamlText =
      `# Generated by testing-harness init — adjust ports, healthchecks, and journeys as needed.\n` +
      YAML.stringify(manifest);
    fs.writeFileSync(outPath, yamlText, 'utf8');
    console.log(`Created project manifest: ${outPath}`);
    console.log(`Next: review ${outPath}, then run: npm run harness -- run ${manifest.name}`);
  });

program
  .command('run [project]')
  .description('Run hybrid verification (deterministic + AI exploratory testing) for one or all projects')
  .option('--all', 'Run all configured projects', false)
  .option('--changed-only', 'With --all, only run projects with uncommitted or unpushed branch changes', false)
  .option('--skip-preflight', 'Skip Phase 0 preflight prerequisite checks', false)
  .option('--skip-deterministic', 'Skip Phase 1 deterministic commands', false)
  .option('--skip-agent', 'Skip Phase 2 & 3 service boot and AI exploratory testing', false)
  .option('--force-agent', 'Run AI exploratory agent even if Phase 1 deterministic checks fail', false)
  .option('--continue-on-error', 'Run all deterministic steps even if an earlier step fails', false)
  .option('--spec <textOrFile>', 'Feature description or path to a spec file to focus agent verification')
  .option('--diff-ref <ref>', 'Override git diff comparison ref (e.g. main...HEAD or HEAD~1)')
  .option('--provider <provider>', `LLM provider (${VALID_PROVIDERS.join(' | ')})`)
  .option('--model <model>', 'Override LLM model name')
  .option('--base-url <url>', 'Override API base URL (e.g., OpenRouter or local Ollama http://localhost:11434/v1)')
  .option('--no-vision', 'Disable inline PNG screenshot attachments for text-only models (screenshots still save to reports/)')
  .option('--max-steps <n>', 'Override max agent tool-calling steps', (v) => Number.parseInt(v, 10))
  .option('--strict', 'Exit with code 1 on "warn" verdicts as well as "fail"', false)
  .option('--json', 'Output structured JSON report(s) to stdout', false)
  .action(
    async (
      project: string | undefined,
      opts: {
        all?: boolean;
        changedOnly?: boolean;
        skipPreflight?: boolean;
        skipDeterministic?: boolean;
        skipAgent?: boolean;
        forceAgent?: boolean;
        continueOnError?: boolean;
        spec?: string;
        diffRef?: string;
        provider?: string;
        model?: string;
        baseUrl?: string;
        vision?: boolean;
        maxSteps?: number;
        strict?: boolean;
        json?: boolean;
      },
    ) => {
      try {
        const targets = [];

        if (opts.all) {
          const discovered = listProjectConfigs({ projectsDir, harnessRoot });
          for (const item of discovered) {
            if (!item.valid || !item.config) {
              throw new Error(`Invalid manifest for "${item.name}": ${item.error}`);
            }
            if (!item.pathExists) {
              continue;
            }
            if (opts.changedOnly) {
              const changed = await hasPendingChanges(
                item.config.resolvedProjectPath,
                item.config.manifest.baseBranch,
                item.config.manifest.gitRepos,
              );
              if (!changed) continue;
            }
            targets.push(item.config);
          }
          if (targets.length === 0) {
            console.log(
              opts.changedOnly
                ? 'No configured projects have pending changes.'
                : 'No valid configured projects found to run.',
            );
            process.exit(0);
          }
        } else {
          if (!project) {
            console.error('Specify a project name (e.g., harness run sample-app) or pass --all.');
            process.exit(2);
          }
          targets.push(loadProjectConfig(project, { projectsDir, harnessRoot }));
        }

        let explicitProvider: ProviderName | undefined;
        if (opts.provider) {
          const normalized = opts.provider.trim().toLowerCase();
          if (!isProviderName(normalized)) {
            throw new Error(
              `Invalid --provider "${opts.provider}". Expected one of: ${VALID_PROVIDERS.join(', ')}.`,
            );
          }
          explicitProvider = normalized;
        }

        const specText = readSpecOption(opts.spec);
        const reports = [];
        let worstExitCode: 0 | 1 | 2 = 0;

        for (const config of targets) {
          const report = await runHarness(config, {
            harnessRoot,
            skipPreflight: opts.skipPreflight,
            skipDeterministic: opts.skipDeterministic,
            skipAgent: opts.skipAgent,
            forceAgent: opts.forceAgent,
            continueOnError: opts.continueOnError,
            specText,
            diffRef: opts.diffRef,
            provider: explicitProvider,
            model: opts.model,
            baseUrl: opts.baseUrl,
            vision: opts.vision === false ? false : undefined,
            maxSteps: opts.maxSteps,
            strict: opts.strict,
            onProgress: opts.json ? undefined : (msg) => console.error(`[harness] ${msg}`),
          });
          reports.push(report);
          if (report.exitCode > worstExitCode) {
            worstExitCode = report.exitCode;
          }
          if (!opts.json) {
            process.stdout.write(formatTerminalSummary(report));
          }
        }

        if (opts.json) {
          process.stdout.write(
            JSON.stringify(reports.length === 1 && !opts.all ? reports[0] : reports, null, 2) + '\n',
          );
        }

        process.exit(worstExitCode);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (opts.json) {
          process.stdout.write(JSON.stringify({ overallStatus: 'error', exitCode: 2, error: message }, null, 2) + '\n');
        } else {
          console.error(`[harness error] ${message}`);
        }
        process.exit(2);
      }
    },
  );

program.parseAsync(process.argv);
