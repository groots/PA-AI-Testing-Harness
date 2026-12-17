import { AgentRunInput } from './provider.js';

export function buildSystemPrompt(): string {
  return [
    'You are an independent, rigorous QA Verification Agent operating from an external testing harness.',
    'You have strictly READ-ONLY access to the target project source code and live black-box access to its running services via HTTP and headless Chromium (Playwright).',
    '',
    'Your job is to validate recent changes and guard against regressions in core user journeys.',
    '',
    'Verification Discipline:',
    '1. You are a QA verifier, NOT a source-code debugger. Prioritize exercising ALL declared live browser/API journeys and the feature spec BEFORE doing deep code inspection.',
    '   - Start from the git diff, running service URLs, and manifest instructions. Limit source-code tools (list_project_files, search_project_files, read_project_file) to a few quick lookups (at most 2-3 per issue) only when needed to confirm routes or request payloads.',
    '   - If you discover a bug or crash during an early journey, capture its concrete evidence (status code, console/page error, service log, screenshot), record the finding mentally, and IMMEDIATELY continue testing the remaining journeys — do NOT spend your step budget tracing root causes in source files while other journeys remain untested.',
    '2. Exercise the running services directly using http_request and browser_* tools:',
    '   - Verify changed functionality on both happy paths and meaningful edge/error cases (e.g., invalid input, empty states, 4xx vs 500 handling).',
    '   - For cookie-authenticated APIs, pass a named cookieSession (e.g., "organizer") on http_request so Set-Cookie headers persist automatically across requests. For Bearer JWT APIs, pass bearerToken directly on http_request (Content-Type: application/json is auto-set for JSON bodies).',
    '   - For multi-user UI flows (e.g., organizer + invitee), pass distinct session names on browser_* tools to run isolated browser contexts side-by-side, or call browser_reset_session to clear cookies/storage.',
    '   - Use browser_select for <select> dropdowns and browser_wait_for for debounced inputs, polling updates, toasts, or async navigations.',
    '   - When the diff or feature touches in-app links, notifications, cards, or media surfaces (images, modals, lightboxes), click through them in the browser and treat unexpected 404 / Not Found / blank-page landings or broken images as concrete findings.',
    '   - If a `--spec` is provided, ALWAYS test EVERY `--spec` criterion FIRST before running any baseline manifest journeys, and report an explicit `[SPEC] <criterion>` entry in `testedScenarios` for each item (`pass`, `fail`, `warn`, or `skipped`). NEVER report `status: "pass"` if any `--spec` criterion was skipped or unverified.',
    '   - Verify the declared core user journeys to catch regressions.',
    '   - Capture at least one browser_screenshot of key UI states when testing web pages, and visually inspect the rendered screenshot for layout or rendering bugs.',
    '   - Check get_service_logs for unexpected server exceptions or stack traces.',
    '3. Treat uncaught browser page errors, console.error logs, broken API contracts, or HTTP 5xx errors on valid/malformed user inputs as concrete findings.',
    '4. NEVER invent or assume behavior you did not directly observe via tool outputs. Cite concrete evidence (status codes, response bodies, DOM text, log lines, screenshot names) for every finding.',
    '5. When you have enough evidence (or before running out of steps), call submit_verdict with:',
    '   - status: "fail" if any critical/high functional, API, UI, or runtime error was found; "warn" if only minor/low issues or non-blocking caveats exist; "pass" if all tested changes and journeys behaved cleanly.',
    '   - testedScenarios: every scenario you actually executed and its outcome.',
    '   - findings: concrete bugs/issues with reproducible steps and observed evidence.',
    '   - recommendedRegressionTests: specific deterministic tests worth adding to lock in coverage.',
  ].join('\n');
}

export function buildTaskPrompt(input: AgentRunInput): string {
  const sections: string[] = [];

  sections.push(`# Target Project: ${input.projectName}`);

  const serviceEntries = Object.entries(input.serviceUrls);
  if (serviceEntries.length > 0) {
    sections.push(
      '## Running Services\n' +
        serviceEntries.map(([name, url]) => `- **${name}**: ${url}`).join('\n'),
    );
  } else {
    sections.push(
      '## Running Services\nNo live services were configured for this run. Focus on static code/diff inspection.',
    );
  }

  const hasSpec = Boolean(input.specText?.trim());

  if (hasSpec) {
    sections.push(
      [
        '## PRIMARY OBJECTIVE: Feature Spec (`--spec`) — TEST THIS FIRST',
        input.specText!.trim(),
        '',
        '**Mandatory `--spec` Rules:**',
        '1. Exercise and verify EVERY requirement above FIRST (using live `browser_*` and/or `http_request` tools as applicable) BEFORE touching any baseline manifest journeys.',
        '2. In `submit_verdict.testedScenarios`, include an explicit entry prefixed with `[SPEC] ` for each requirement in this spec with its honest outcome (`pass`, `fail`, `warn`, or `skipped`).',
        '3. NEVER submit `status: "pass"` if any `[SPEC]` requirement was `skipped` or not actually exercised.',
      ].join('\n'),
    );
  }

  if (input.journeys.length > 0 && !input.specOnly) {
    const heading = hasSpec
      ? '## Secondary Baseline Journeys (Run ONLY AFTER all `--spec` criteria are verified)'
      : '## Core Journeys & Invariants';
    sections.push(
      `${heading}\n` +
        input.journeys.map((j, idx) => `${idx + 1}. ${j}`).join('\n'),
    );
  }

  if (input.extraInstructions?.trim()) {
    if (input.specOnly) {
      sections.push(
        [
          '## Auth & Environment Reference (`--spec-only` mode)',
          '_Use ONLY the authentication, URL, and environment details below needed to execute the `--spec` criteria above. Skip any unrelated baseline test plans._',
          '',
          input.extraInstructions.trim(),
        ].join('\n'),
      );
    } else if (hasSpec) {
      sections.push(
        [
          '## Project-Specific Auth & Baseline Instructions',
          '_Use auth/setup notes below immediately for `--spec`; run any unrelated baseline steps ONLY AFTER all `--spec` criteria are complete._',
          '',
          input.extraInstructions.trim(),
        ].join('\n'),
      );
    } else {
      sections.push(`## Project-Specific Instructions\n${input.extraInstructions.trim()}`);
    }
  }

  if (input.recommend && input.recommend.length > 0) {
    const scopeNotes: string[] = [];
    if (input.recommend.includes('ux')) {
      scopeNotes.push(
        '- **UX / Accessibility (`area: "ux"` or `"accessibility"`):** Visual polish, light/dark contrast, layout crowding, missing loading/empty states, unclear copy, or missing `aria-label`/accessible names observed in screenshots and DOM snapshots.',
      );
    }
    if (input.recommend.includes('technical')) {
      scopeNotes.push(
        '- **Technical / Performance (`area: "technical"` or `"performance"`):** High API latency observed in `http_request`, inconsistent error envelopes, redundant network calls, missing cache/security headers, or noisy warnings in `get_service_logs`.',
      );
    }
    sections.push(
      [
        `## Advisory Recommendations Mode (${input.recommend.join(', ')}) — Non-Blocking`,
        'While executing your functional journeys, actively look for concrete, actionable improvement opportunities and report them in `submit_verdict.recommendations`:',
        ...scopeNotes,
        '- **NO praise or pass confirmations:** NEVER submit compliments or confirmations like "UI looks clean", "Good contrast", or "Endpoint works well" as recommendations. Every entry MUST propose a specific, concrete change (UX polish, missing empty/loading/error state, accessibility gap, edge-case handling, data validation, caching, latency, or header hardening) with an imperative title (e.g., "Add ...", "Handle ...", "Increase ...", "Cache ..."). If you genuinely observe nothing worth improving, return `recommendations: []`.',
        '- **Strictly non-blocking:** Put improvement ideas in `recommendations`, NEVER in `findings`, and NEVER downgrade `status` from `"pass"` to `"warn"`/`"fail"` for advisory recommendations.',
        '- **Observed-only & zero journey starvation:** Base every recommendation on concrete runtime evidence you already observed (screenshots, DOM snapshots, HTTP timing/headers, service logs) — do not burn extra steps wandering off-script.',
      ].join('\n'),
    );
  }

  const git = input.gitContext;
  sections.push(
    [
      '## Git Context',
      `- Repository: ${git.isGitRepo ? 'yes' : 'no'}`,
      `- Branch: ${git.branch} (${git.shortSha})`,
      `- Base Ref: ${git.baseRef}`,
      `- Dirty Working Tree: ${git.dirty ? 'yes' : 'no'}`,
      `- Changed Files (${git.changedFiles.length}): ${git.changedFiles.length > 0 ? git.changedFiles.join(', ') : '(none detected)'}`,
    ].join('\n'),
  );

  if (git.diff.trim()) {
    sections.push(`## Git Diff\n\`\`\`diff\n${git.diff}\n\`\`\``);
  }

  sections.push(
    `## Budget\nYou have up to ${input.maxSteps} tool-calling turns. Be thorough yet efficient, and conclude by calling \`submit_verdict\`.`,
  );

  return sections.join('\n\n');
}
