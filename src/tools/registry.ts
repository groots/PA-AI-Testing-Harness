import {
  ExploratoryVerdictPayload,
  ExploratoryVerdictPayloadSchema,
  ScreenshotRecord,
  ToolCallTrace,
} from '../types.js';
import { ServiceLifecycleManager } from '../runner/lifecycle.js';
import { BrowserToolSession } from './browser-tools.js';
import { SandboxedFsTools } from './fs-tools.js';
import { HttpClientSession } from './http-tool.js';

export interface ToolDeclaration {
  name: string;
  description: string;
  parametersJsonSchema: Record<string, unknown>;
}

export interface ToolExecutionOutput {
  ok: boolean;
  result: Record<string, unknown>;
  attachments?: Array<{ mimeType: string; dataBase64: string; label?: string }>;
  verdict?: ExploratoryVerdictPayload;
}

const FS_TOOL_NAMES = new Set([
  'list_project_files',
  'read_project_file',
  'search_project_files',
]);

export class ToolRegistry {
  private readonly fsTools: SandboxedFsTools;
  private readonly httpClient: HttpClientSession;
  private readonly browser: BrowserToolSession;
  private readonly traces: ToolCallTrace[] = [];
  private readonly maxFsCalls: number;
  private readonly hasSpec: boolean;
  private readonly specOnly: boolean;
  private fsCallsUsed = 0;

  constructor(
    private readonly options: {
      projectRoot: string;
      allowedOrigins: string[];
      screenshotsDir: string;
      lifecycle: ServiceLifecycleManager;
      maxFsCalls?: number;
      hasSpec?: boolean;
      specOnly?: boolean;
    },
  ) {
    this.fsTools = new SandboxedFsTools(options.projectRoot);
    this.httpClient = new HttpClientSession(options.allowedOrigins);
    this.browser = new BrowserToolSession(options.allowedOrigins, options.screenshotsDir);
    this.maxFsCalls = options.maxFsCalls ?? Number.POSITIVE_INFINITY;
    this.hasSpec = Boolean(options.hasSpec);
    this.specOnly = Boolean(options.specOnly);
  }

  getDeclarations(): ToolDeclaration[] {
    return [
      {
        name: 'list_project_files',
        description: 'List files and directories inside the target project (read-only).',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            dir: { type: 'string', description: 'Relative directory path (defaults to ".")' },
            maxDepth: { type: 'integer', description: 'Maximum directory depth (1-6, default 3)' },
          },
        },
      },
      {
        name: 'read_project_file',
        description: 'Read a text file inside the target project with line numbers (read-only).',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative path to the file' },
            startLine: { type: 'integer', description: '1-based start line (default 1)' },
            endLine: { type: 'integer', description: '1-based end line (inclusive)' },
          },
          required: ['path'],
        },
      },
      {
        name: 'search_project_files',
        description: 'Case-insensitive text search across project source files (read-only).',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Substring to search for' },
            dir: { type: 'string', description: 'Optional relative subdirectory' },
            maxResults: { type: 'integer', description: 'Maximum matches to return (default 40)' },
          },
          required: ['query'],
        },
      },
      {
        name: 'get_service_logs',
        description: 'Inspect recent stdout/stderr logs from a running project service.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            service: { type: 'string', description: 'Service name from the manifest' },
            tailLines: { type: 'integer', description: 'Number of recent log lines (default 80)' },
          },
          required: ['service'],
        },
      },
      {
        name: 'http_request',
        description:
          'Send an HTTP request to an allowed local service URL to test API endpoints, status codes, and payloads. Content-Type: application/json is set automatically for JSON bodies. Pass bearerToken for Bearer auth or cookieSession (e.g., "organizer") to automatically store and send httpOnly/session cookies across requests.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            method: { type: 'string', description: 'HTTP method (GET, POST, PUT, PATCH, DELETE)' },
            url: { type: 'string', description: 'Full URL (must match an allowed origin)' },
            headers: {
              type: 'object',
              additionalProperties: { type: 'string' },
              description: 'Optional extra HTTP headers',
            },
            contentType: {
              type: 'string',
              description: 'Optional Content-Type header (auto-defaults to application/json when body is JSON)',
            },
            bearerToken: {
              type: 'string',
              description: 'Optional JWT/access token (automatically sent as Authorization: Bearer <token>)',
            },
            body: { type: 'string', description: 'Optional raw request body (e.g., JSON string)' },
            jsonBody: {
              type: 'object',
              description: 'Optional JSON object body (automatically serialized with Content-Type: application/json)',
            },
            cookieSession: {
              type: 'string',
              description:
                'Optional named cookie jar (e.g., "organizer", "invitee") to persist Set-Cookie headers across requests',
            },
          },
          required: ['url'],
        },
      },
      {
        name: 'browser_navigate',
        description:
          'Open a URL in headless Chromium (allowed origins only) and report status + console/page errors. Use session (e.g., "organizer", "invitee") to keep isolated multi-user browser contexts.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'Full URL to open' },
            session: {
              type: 'string',
              description: 'Optional browser session name (defaults to "default") for isolated cookies/storage',
            },
          },
          required: ['url'],
        },
      },
      {
        name: 'browser_snapshot',
        description:
          'Inspect the current browser page: visible text, interactive elements with selectors, console errors, and failed requests.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            session: { type: 'string', description: 'Optional browser session name (defaults to "default")' },
          },
        },
      },
      {
        name: 'browser_click',
        description: 'Click an element on the current browser page using a Playwright selector.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'Playwright selector (e.g., #submit, button:has-text("Save"))' },
            session: { type: 'string', description: 'Optional browser session name (defaults to "default")' },
          },
          required: ['selector'],
        },
      },
      {
        name: 'browser_fill',
        description: 'Fill a text input or textarea on the current browser page.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'Playwright selector for the input' },
            value: { type: 'string', description: 'Text to enter' },
            session: { type: 'string', description: 'Optional browser session name (defaults to "default")' },
          },
          required: ['selector', 'value'],
        },
      },
      {
        name: 'browser_press',
        description: 'Press a keyboard key in the current browser page (e.g., Enter, Escape, Tab).',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Key name (e.g., Enter)' },
            session: { type: 'string', description: 'Optional browser session name (defaults to "default")' },
          },
          required: ['key'],
        },
      },
      {
        name: 'browser_select',
        description: 'Select an option in an HTML <select> dropdown by value or visible label.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'Playwright selector for the <select> element' },
            value: { type: 'string', description: 'Option value attribute to select' },
            label: { type: 'string', description: 'Visible option label text to select (if value is not provided)' },
            session: { type: 'string', description: 'Optional browser session name (defaults to "default")' },
          },
          required: ['selector'],
        },
      },
      {
        name: 'browser_wait_for',
        description:
          'Wait for an async UI condition (a selector, visible text, URL substring, or a short debounce/polling delay) before inspecting the page.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'Wait until this selector reaches the requested state' },
            text: { type: 'string', description: 'Wait until visible text matching this string appears (or hides)' },
            urlContains: { type: 'string', description: 'Wait until the page URL contains this substring' },
            state: {
              type: 'string',
              enum: ['visible', 'hidden', 'attached', 'detached'],
              description: 'Target state for selector/text waits (defaults to "visible")',
            },
            timeoutMs: {
              type: 'integer',
              description: 'Timeout in ms (default 8000, max 20000; if no selector/text/urlContains is given, pauses up to 10000ms)',
            },
            session: { type: 'string', description: 'Optional browser session name (defaults to "default")' },
          },
        },
      },
      {
        name: 'browser_screenshot',
        description: 'Capture a full-page PNG screenshot of the current browser page for visual inspection and report evidence.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Short descriptive label for the screenshot' },
            session: { type: 'string', description: 'Optional browser session name (defaults to "default")' },
          },
          required: ['name'],
        },
      },
      {
        name: 'browser_reset_session',
        description:
          'Close and clear a browser session (wiping cookies, localStorage, and open page state) so the next navigation starts fresh.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            session: { type: 'string', description: 'Browser session name to reset (defaults to "default")' },
          },
        },
      },
      {
        name: 'submit_verdict',
        description:
          'Submit the final structured QA verdict once verification is complete. Always call this to conclude your run.',
        parametersJsonSchema: {
          type: 'object',
          properties: {
            status: {
              type: 'string',
              enum: ['pass', 'fail', 'warn'],
              description: 'Overall exploratory test verdict',
            },
            summary: { type: 'string', description: 'Concise summary of findings and verification coverage' },
            testedScenarios: {
              type: 'array',
              description:
                'Every scenario executed and its outcome. When a --spec is provided, include an explicit "[SPEC] <criterion>" entry for every spec requirement.',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  outcome: { type: 'string', enum: ['pass', 'fail', 'warn', 'skipped'] },
                  notes: { type: 'string' },
                },
                required: ['name', 'outcome'],
              },
            },
            findings: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
                  category: {
                    type: 'string',
                    enum: ['functional', 'api', 'ui', 'console', 'security', 'performance', 'other'],
                  },
                  title: { type: 'string' },
                  description: { type: 'string' },
                  reproSteps: { type: 'array', items: { type: 'string' } },
                  evidence: { type: 'array', items: { type: 'string' } },
                },
                required: ['severity', 'category', 'title', 'description'],
              },
            },
            recommendedRegressionTests: {
              type: 'array',
              items: { type: 'string' },
              description: 'Concrete deterministic tests worth adding to prevent future regressions',
            },
            recommendations: {
              type: 'array',
              description:
                'Optional non-blocking, ACTIONABLE UX or technical improvement proposals observed during live testing (only populate when requested; NEVER include praise or pass confirmations; leave empty if no concrete improvements are needed)',
              items: {
                type: 'object',
                properties: {
                  area: {
                    type: 'string',
                    enum: ['ux', 'technical', 'accessibility', 'performance'],
                  },
                  impact: { type: 'string', enum: ['high', 'medium', 'low'] },
                  title: {
                    type: 'string',
                    description:
                      'Imperative actionable change (e.g., "Add empty-state copy for zero results") — NEVER praise or confirmation text',
                  },
                  rationale: {
                    type: 'string',
                    description: 'Specific user, edge-case, data, or engineering benefit of making this change',
                  },
                  evidence: { type: 'array', items: { type: 'string' } },
                },
                required: ['area', 'impact', 'title', 'rationale'],
              },
            },
          },
          required: ['status', 'summary', 'testedScenarios', 'findings'],
        },
      },
    ];
  }

  async execute(
    step: number,
    name: string,
    rawArgs: Record<string, unknown>,
  ): Promise<ToolExecutionOutput> {
    const startedAt = Date.now();
    const args = rawArgs ?? {};

    try {
      const output = await this.dispatch(name, args);
      this.traces.push({
        step,
        name,
        args: this.redactArgsForTrace(args),
        durationMs: Date.now() - startedAt,
        ok: output.ok,
        summary: this.summarizeOutput(name, output),
      });
      return output;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.traces.push({
        step,
        name,
        args: this.redactArgsForTrace(args),
        durationMs: Date.now() - startedAt,
        ok: false,
        summary: `Error: ${message}`,
      });
      return {
        ok: false,
        result: { error: message },
      };
    }
  }

  private async dispatch(
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolExecutionOutput> {
    if (FS_TOOL_NAMES.has(name)) {
      if (this.fsCallsUsed >= this.maxFsCalls) {
        return {
          ok: false,
          result: {
            error:
              `Source-code inspection budget reached (${this.fsCallsUsed}/${this.maxFsCalls} calls) to preserve steps for live browser/API journeys. ` +
              'Record any findings from observed runtime evidence and continue exercising the remaining live journeys via browser_* and http_request, or call submit_verdict.',
          },
        };
      }
      this.fsCallsUsed += 1;
    }

    switch (name) {
      case 'list_project_files': {
        const dir = typeof args.dir === 'string' ? args.dir : '.';
        const maxDepth = typeof args.maxDepth === 'number' ? args.maxDepth : 3;
        return { ok: true, result: this.fsTools.listFiles(dir, maxDepth) };
      }
      case 'read_project_file': {
        const filePath = String(args.path ?? '');
        const startLine = typeof args.startLine === 'number' ? args.startLine : 1;
        const endLine = typeof args.endLine === 'number' ? args.endLine : undefined;
        return { ok: true, result: this.fsTools.readFile(filePath, startLine, endLine) };
      }
      case 'search_project_files': {
        const query = String(args.query ?? '');
        const dir = typeof args.dir === 'string' ? args.dir : '.';
        const maxResults = typeof args.maxResults === 'number' ? args.maxResults : 40;
        return { ok: true, result: this.fsTools.searchFiles(query, dir, maxResults) };
      }
      case 'get_service_logs': {
        const service = String(args.service ?? '');
        const tailLines = typeof args.tailLines === 'number' ? args.tailLines : 80;
        const logs = this.options.lifecycle.getServiceLogs(service, tailLines);
        return { ok: true, result: { service, logs } };
      }
      case 'http_request': {
        const bodyAsObject =
          args.jsonBody === undefined && args.body !== null && typeof args.body === 'object'
            ? args.body
            : undefined;
        const res = await this.httpClient.request({
          method: typeof args.method === 'string' ? args.method : 'GET',
          url: String(args.url ?? ''),
          headers:
            args.headers && typeof args.headers === 'object'
              ? (args.headers as Record<string, string>)
              : undefined,
          contentType: typeof args.contentType === 'string' ? args.contentType : undefined,
          bearerToken: typeof args.bearerToken === 'string' ? args.bearerToken : undefined,
          body: typeof args.body === 'string' ? args.body : undefined,
          jsonBody: args.jsonBody !== undefined ? args.jsonBody : bodyAsObject,
          cookieSession: typeof args.cookieSession === 'string' ? args.cookieSession : undefined,
        });
        return { ok: true, result: res as unknown as Record<string, unknown> };
      }
      case 'browser_navigate': {
        const url = String(args.url ?? '');
        const session = typeof args.session === 'string' ? args.session : undefined;
        const res = await this.browser.navigate(url, session);
        return { ok: true, result: res };
      }
      case 'browser_snapshot': {
        const session = typeof args.session === 'string' ? args.session : undefined;
        const res = await this.browser.snapshot(session);
        return { ok: true, result: res as unknown as Record<string, unknown> };
      }
      case 'browser_click': {
        const session = typeof args.session === 'string' ? args.session : undefined;
        const res = await this.browser.click(String(args.selector ?? ''), session);
        return { ok: true, result: res };
      }
      case 'browser_fill': {
        const session = typeof args.session === 'string' ? args.session : undefined;
        const res = await this.browser.fill(
          String(args.selector ?? ''),
          String(args.value ?? ''),
          session,
        );
        return { ok: true, result: res };
      }
      case 'browser_press': {
        const session = typeof args.session === 'string' ? args.session : undefined;
        const res = await this.browser.press(String(args.key ?? ''), session);
        return { ok: true, result: res };
      }
      case 'browser_select': {
        const session = typeof args.session === 'string' ? args.session : undefined;
        const value = typeof args.value === 'string' ? args.value : undefined;
        const label = typeof args.label === 'string' ? args.label : undefined;
        const res = await this.browser.select(String(args.selector ?? ''), { value, label }, session);
        return { ok: true, result: res };
      }
      case 'browser_wait_for': {
        const session = typeof args.session === 'string' ? args.session : undefined;
        const validStates = new Set(['visible', 'hidden', 'attached', 'detached']);
        const state =
          typeof args.state === 'string' && validStates.has(args.state)
            ? (args.state as 'visible' | 'hidden' | 'attached' | 'detached')
            : undefined;
        const res = await this.browser.waitFor(
          {
            selector: typeof args.selector === 'string' ? args.selector : undefined,
            text: typeof args.text === 'string' ? args.text : undefined,
            urlContains: typeof args.urlContains === 'string' ? args.urlContains : undefined,
            state,
            timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
          },
          session,
        );
        return { ok: true, result: res };
      }
      case 'browser_screenshot': {
        const session = typeof args.session === 'string' ? args.session : undefined;
        const shot = await this.browser.screenshot(String(args.name ?? 'capture'), session);
        return {
          ok: true,
          result: {
            session: shot.session,
            name: shot.name,
            filePath: shot.filePath,
            url: shot.url,
            note: 'Screenshot saved and attached for visual inspection.',
          },
          attachments: [
            {
              mimeType: 'image/png',
              dataBase64: shot.base64Png,
              label: `Screenshot "${shot.name}" (${shot.session}) at ${shot.url}`,
            },
          ],
        };
      }
      case 'browser_reset_session': {
        const session = typeof args.session === 'string' ? args.session : undefined;
        const res = await this.browser.resetSession(session);
        return { ok: true, result: res };
      }
      case 'submit_verdict': {
        const parsed = ExploratoryVerdictPayloadSchema.safeParse(args);
        if (!parsed.success) {
          return {
            ok: false,
            result: {
              error: 'Invalid verdict payload',
              issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
            },
          };
        }

        const verdict = { ...parsed.data };
        if (this.hasSpec && verdict.status === 'pass') {
          const specScenarios = verdict.testedScenarios.filter((s) =>
            /^\[SPEC\]/i.test(s.name.trim()),
          );
          const skippedSpec = specScenarios.filter((s) => s.outcome === 'skipped');
          const skippedAny = verdict.testedScenarios.filter((s) => s.outcome === 'skipped');

          if (skippedSpec.length > 0 || (this.specOnly && skippedAny.length > 0)) {
            const count = skippedSpec.length > 0 ? skippedSpec.length : skippedAny.length;
            verdict.status = 'warn';
            verdict.summary =
              `${verdict.summary} [Spec coverage warning: downgraded from pass to warn because ${count} --spec scenario(s) were skipped.]`;
          } else if (specScenarios.length === 0) {
            verdict.status = 'warn';
            verdict.summary =
              `${verdict.summary} [Spec coverage warning: downgraded from pass to warn because submit_verdict omitted explicit "[SPEC] ..." entries in testedScenarios.]`;
          }
        }

        return {
          ok: true,
          result: { accepted: true, status: verdict.status },
          verdict,
        };
      }
      default:
        return { ok: false, result: { error: `Unknown tool: "${name}"` } };
    }
  }

  private redactArgsForTrace(args: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) {
      if (typeof v === 'string' && v.length > 200) {
        out[k] = `${v.slice(0, 200)}...`;
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  private summarizeOutput(name: string, output: ToolExecutionOutput): string {
    if (!output.ok) {
      return `Failed: ${String(output.result.error ?? 'unknown error')}`;
    }
    switch (name) {
      case 'http_request':
        return `HTTP ${output.result.status} (${output.result.durationMs}ms)`;
      case 'browser_navigate':
        return `Navigated to ${output.result.url} (status ${output.result.status})`;
      case 'browser_snapshot':
        return `Snapshot of ${output.result.url} (${Array.isArray(output.result.interactiveElements) ? output.result.interactiveElements.length : 0} controls)`;
      case 'browser_screenshot':
        return `Saved screenshot ${output.result.filePath}`;
      case 'browser_select':
        return `Selected ${JSON.stringify(output.result.selectedValues)} in ${output.result.selector}`;
      case 'browser_wait_for':
        return `Waited for ${output.result.matched} (${output.result.durationMs}ms)`;
      case 'browser_reset_session':
        return `Reset browser session "${output.result.session}"`;
      case 'submit_verdict':
        return `Submitted verdict: ${output.result.status}`;
      default:
        return 'OK';
    }
  }

  getTraces(): ToolCallTrace[] {
    return [...this.traces];
  }

  getScreenshots(): ScreenshotRecord[] {
    return this.browser.getScreenshots();
  }

  async dispose(): Promise<void> {
    await this.browser.close();
  }
}
