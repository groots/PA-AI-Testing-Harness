import fs from 'node:fs';
import path from 'node:path';
import { ProviderName } from '../agent/provider.js';
import { generateTextCompletion, TextGenerationResult } from '../agent/text-generator.js';
import { HarnessRunReport } from '../types.js';

export type DraftTestFramework = 'playwright' | 'vitest' | 'pytest';

export const VALID_DRAFT_FRAMEWORKS: readonly DraftTestFramework[] = [
  'playwright',
  'vitest',
  'pytest',
];

export function isDraftTestFramework(value: string): value is DraftTestFramework {
  return (VALID_DRAFT_FRAMEWORKS as readonly string[]).includes(value);
}

export interface DraftTestsOptions {
  framework?: DraftTestFramework;
  outDir?: string;
  templateOnly?: boolean;
  provider?: ProviderName;
  model?: string;
  baseUrl?: string;
  textGenerator?: (system: string, user: string) => Promise<TextGenerationResult>;
}

export interface DraftTestsResult {
  outDir: string;
  specFilePath: string;
  readmePath: string;
  framework: DraftTestFramework;
  mode: 'ai' | 'template';
  provider?: string;
  model?: string;
}

function safeFileSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'regression';
}

function stripMarkdownCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
  if (fenced) {
    return fenced[1].trim() + '\n';
  }
  return trimmed + '\n';
}

function escapeSingleQuoted(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
}

export function buildDeterministicDraftSpec(
  report: HarnessRunReport,
  framework: DraftTestFramework,
): string {
  const primaryUrl = report.services[0]?.url ?? 'http://localhost:3000';
  const findings = report.exploratory?.findings ?? [];
  const scenarios = report.exploratory?.testedScenarios ?? [];
  const recommendations = report.exploratory?.recommendedRegressionTests ?? [];

  const testCases: Array<{ title: string; notes: string[] }> = [];

  for (const f of findings) {
    const notes: string[] = [`[${f.severity.toUpperCase()} / ${f.category}] ${f.description}`];
    if (f.reproSteps.length > 0) {
      notes.push(`Repro: ${f.reproSteps.join(' -> ')}`);
    }
    if (f.evidence.length > 0) {
      notes.push(`Observed evidence: ${f.evidence.join(' | ')}`);
    }
    testCases.push({ title: `regression: ${f.title}`, notes });
  }

  for (const rec of recommendations) {
    testCases.push({
      title: rec,
      notes: ['Promoted from recommendedRegressionTests'],
    });
  }

  if (testCases.length === 0) {
    for (const sc of scenarios) {
      testCases.push({
        title: sc.name,
        notes: [sc.notes || `Verified scenario (${sc.outcome})`],
      });
    }
  }

  if (testCases.length === 0) {
    testCases.push({
      title: `${report.projectName} smoke check loads without errors`,
      notes: ['No exploratory findings or scenarios recorded; starter smoke scaffold.'],
    });
  }

  if (framework === 'pytest') {
    const lines: string[] = [
      `"""Draft regression tests generated from testing-harness run ${report.runId} (${report.projectName}).`,
      'Review assertions and copy into your target project test suite.',
      '"""',
      'import os',
      'import urllib.request',
      '',
      `BASE_URL = os.environ.get("APP_BASE_URL", "${primaryUrl}")`,
      '',
    ];
    testCases.forEach((tc, idx) => {
      const fnName = `test_${idx + 1}_${safeFileSlug(tc.title).replace(/-/g, '_')}`;
      const docTitle = tc.title.replace(/"""/g, "'''").replace(/\r?\n/g, ' ');
      lines.push(`def ${fnName}():`);
      lines.push(`    """${docTitle}"""`);
      for (const note of tc.notes) {
        lines.push(`    # ${note.replace(/\r?\n/g, ' ')}`);
      }
      lines.push('    with urllib.request.urlopen(BASE_URL, timeout=10) as resp:');
      lines.push('        assert resp.status < 400');
      lines.push('    # TODO: Tighten domain-specific assertions for this scenario before committing.');
      lines.push('');
    });
    return lines.join('\n');
  }

  if (framework === 'vitest') {
    const lines: string[] = [
      `// Draft regression tests generated from testing-harness run ${report.runId} (${report.projectName}).`,
      '// Review assertions and copy into your target project test suite.',
      "import { describe, expect, it } from 'vitest';",
      '',
      `const BASE_URL = process.env.APP_BASE_URL ?? '${escapeSingleQuoted(primaryUrl)}';`,
      '',
      `describe('${escapeSingleQuoted(report.projectName)} regression checks (${report.runId})', () => {`,
    ];
    for (const tc of testCases) {
      lines.push(`  it('${escapeSingleQuoted(tc.title)}', async () => {`);
      for (const note of tc.notes) {
        lines.push(`    // ${note.replace(/\r?\n/g, ' ')}`);
      }
      lines.push('    const res = await fetch(BASE_URL);');
      lines.push('    expect(res.status).toBeLessThan(400);');
      lines.push('    // TODO: Replace with exact API/domain assertions from the finding above.');
      lines.push('  });');
      lines.push('');
    }
    lines.push('});');
    lines.push('');
    return lines.join('\n');
  }

  // Default: Playwright
  const lines: string[] = [
    `// Draft Playwright regression tests generated from testing-harness run ${report.runId} (${report.projectName}).`,
    '// Review selectors/assertions and copy into your target project Playwright suite.',
    "import { expect, test } from '@playwright/test';",
    '',
    `const BASE_URL = process.env.APP_BASE_URL ?? '${escapeSingleQuoted(primaryUrl)}';`,
    '',
    `test.describe('${escapeSingleQuoted(report.projectName)} regression checks (${report.runId})', () => {`,
  ];
  for (const tc of testCases) {
    lines.push(`  test('${escapeSingleQuoted(tc.title)}', async ({ page }) => {`);
    for (const note of tc.notes) {
      lines.push(`    // ${note.replace(/\r?\n/g, ' ')}`);
    }
    lines.push('    const consoleErrors: string[] = [];');
    lines.push("    page.on('console', (msg) => {");
    lines.push("      if (msg.type() === 'error') consoleErrors.push(msg.text());");
    lines.push('    });');
    lines.push('    const response = await page.goto(BASE_URL);');
    lines.push('    expect(response?.status() ?? 500).toBeLessThan(400);');
    lines.push('    expect(consoleErrors).toEqual([]);');
    lines.push('    // TODO: Flesh out user steps and exact assertions for this scenario.');
    lines.push('  });');
    lines.push('');
  }
  lines.push('});');
  lines.push('');
  return lines.join('\n');
}

function buildAiDraftPrompt(report: HarnessRunReport, framework: DraftTestFramework): {
  system: string;
  user: string;
} {
  const system = [
    'You are a Principal Quality Engineer converting exploratory QA harness findings into clean, deterministic regression tests.',
    `Target test framework: ${framework}.`,
    'Rules:',
    '- Return ONLY valid, runnable source code for a single test file (no prose explanation outside code comments).',
    '- Use exact URLs, HTTP endpoints, status codes, payloads, and selectors observed in the run report and tool trace.',
    '- Never invent fake credentials or skip assertions; assert zero console/page errors for UI tests and exact 4xx/2xx codes for API tests.',
    '- Keep tests deterministic, self-contained, and clearly commented so an engineer can review and commit them directly.',
  ].join('\n');

  const compactReport = {
    projectName: report.projectName,
    runId: report.runId,
    services: report.services.map((s) => ({ name: s.name, url: s.url })),
    changedFiles: report.git.changedFiles.slice(0, 30),
    exploratory: report.exploratory,
    toolTrace: report.toolTrace.slice(0, 40),
  };

  const user = [
    `Generate a ${framework} regression test file for "${report.projectName}" based on this testing-harness run report:`,
    '',
    '```json',
    JSON.stringify(compactReport, null, 2),
    '```',
  ].join('\n');

  return { system, user };
}

function specFilenameForFramework(projectName: string, framework: DraftTestFramework): string {
  const slug = safeFileSlug(projectName);
  switch (framework) {
    case 'playwright':
      return `${slug}-regression.spec.ts`;
    case 'vitest':
      return `${slug}-regression.test.ts`;
    case 'pytest':
      return `test_${slug.replace(/-/g, '_')}_regression.py`;
  }
}

export async function draftRegressionTests(
  report: HarnessRunReport,
  options: DraftTestsOptions = {},
): Promise<DraftTestsResult> {
  const framework: DraftTestFramework = options.framework ?? 'playwright';
  const outDir = options.outDir ?? path.join(report.reportDir, 'draft-tests');
  fs.mkdirSync(outDir, { recursive: true });

  const specFilePath = path.join(outDir, specFilenameForFramework(report.projectName, framework));
  const readmePath = path.join(outDir, 'README.md');

  let specContent: string;
  let mode: 'ai' | 'template' = 'template';
  let provider: string | undefined;
  let model: string | undefined;

  if (options.templateOnly) {
    specContent = buildDeterministicDraftSpec(report, framework);
  } else {
    const { system, user } = buildAiDraftPrompt(report, framework);
    const genResult = options.textGenerator
      ? await options.textGenerator(system, user)
      : await generateTextCompletion(system, user, {
          provider: options.provider,
          model: options.model,
          baseUrl: options.baseUrl,
        });
    const cleaned = stripMarkdownCodeFences(genResult.text);
    specContent = cleaned.trim().length > 20 ? cleaned : buildDeterministicDraftSpec(report, framework);
    mode = 'ai';
    provider = genResult.provider;
    model = genResult.model;
  }

  fs.writeFileSync(specFilePath, specContent, 'utf8');

  const readmeLines = [
    `# Draft Regression Tests — ${report.projectName} (${report.runId})`,
    '',
    `- **Framework:** \`${framework}\``,
    `- **Generation Mode:** \`${mode}\`${provider ? ` (\`${provider}/${model}\`)` : ''}`,
    `- **Source Report:** \`${report.reportJsonPath}\``,
    `- **Generated Spec:** \`${path.basename(specFilePath)}\``,
    '',
    '## Human-in-the-Loop Promotion Checklist',
    '',
    'To preserve the strict read-only boundary on target repositories, drafted tests are saved here inside `reports/` rather than written directly into your project.',
    '',
    '1. Review the generated assertions, selectors, and test data in `' + path.basename(specFilePath) + '`.',
    '2. Copy the file into your target project test suite (e.g. `e2e/` or `tests/`).',
    '3. Run your deterministic suite (`npm test` / `npx playwright test` / `pytest`) to confirm it passes reliably.',
    '4. Commit the test so future changes catch this regression at zero LLM token cost.',
    '',
  ];
  fs.writeFileSync(readmePath, readmeLines.join('\n'), 'utf8');

  return {
    outDir,
    specFilePath,
    readmePath,
    framework,
    mode,
    provider,
    model,
  };
}
