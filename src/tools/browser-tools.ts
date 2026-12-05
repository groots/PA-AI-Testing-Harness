import fs from 'node:fs';
import path from 'node:path';
import { Browser, BrowserContext, Page, chromium } from 'playwright';
import { ScreenshotRecord } from '../types.js';
import { assertAllowedOrigin } from './http-tool.js';

const MAX_LOG_ENTRIES = 50;
const ACTION_TIMEOUT_MS = 8_000;
const DEFAULT_SESSION = 'default';

export interface BrowserSnapshot {
  session: string;
  url: string;
  title: string;
  textSummary: string;
  interactiveElements: Array<{
    tag: string;
    role: string | null;
    type: string | null;
    text: string;
    name: string | null;
    id: string | null;
    placeholder: string | null;
    ariaLabel: string | null;
    selectorHint: string;
    options?: Array<{ value: string; label: string; selected: boolean }>;
  }>;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
}

interface ManagedBrowserSession {
  name: string;
  context: BrowserContext;
  page: Page;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
}

function normalizeSessionName(raw?: string): string {
  const cleaned = (raw ?? DEFAULT_SESSION).trim();
  return cleaned || DEFAULT_SESSION;
}

export class BrowserToolSession {
  private browser: Browser | null = null;
  private readonly sessions = new Map<string, ManagedBrowserSession>();
  private readonly screenshots: ScreenshotRecord[] = [];
  private screenshotCounter = 0;

  constructor(
    private readonly allowedOrigins: string[],
    private readonly screenshotsDir: string,
  ) {}

  private async ensureBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = await chromium.launch({ headless: true });
    }
    return this.browser;
  }

  private async ensureSession(rawSession?: string): Promise<ManagedBrowserSession> {
    const name = normalizeSessionName(rawSession);
    const existing = this.sessions.get(name);
    if (existing) return existing;

    const browser = await this.ensureBrowser();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();

    const managed: ManagedBrowserSession = {
      name,
      context,
      page,
      consoleErrors: [],
      pageErrors: [],
      failedRequests: [],
    };

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        this.pushCapped(managed.consoleErrors, `[console.error] ${msg.text()}`);
      }
    });

    page.on('pageerror', (err) => {
      this.pushCapped(managed.pageErrors, `[pageerror] ${err.message}`);
    });

    page.on('requestfailed', (req) => {
      const reason = req.failure()?.errorText ?? 'failed';
      this.pushCapped(
        managed.failedRequests,
        `[requestfailed] ${req.method()} ${req.url()} (${reason})`,
      );
    });

    this.sessions.set(name, managed);
    return managed;
  }

  private pushCapped(arr: string[], entry: string): void {
    arr.push(entry);
    if (arr.length > MAX_LOG_ENTRIES) {
      arr.shift();
    }
  }

  async navigate(
    url: string,
    rawSession?: string,
  ): Promise<{
    session: string;
    url: string;
    title: string;
    status: number | null;
    consoleErrors: string[];
    pageErrors: string[];
    failedRequests: string[];
  }> {
    const parsed = assertAllowedOrigin(url, this.allowedOrigins);
    const s = await this.ensureSession(rawSession);

    const response = await s.page.goto(parsed.toString(), {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });
    await s.page.waitForLoadState('networkidle', { timeout: 1_500 }).catch(() => undefined);

    return {
      session: s.name,
      url: s.page.url(),
      title: await s.page.title(),
      status: response ? response.status() : null,
      consoleErrors: [...s.consoleErrors],
      pageErrors: [...s.pageErrors],
      failedRequests: [...s.failedRequests],
    };
  }

  async snapshot(rawSession?: string): Promise<BrowserSnapshot> {
    const s = await this.ensureSession(rawSession);
    const domData = await s.page.evaluate(() => {
      const bodyText = (document.body?.innerText ?? '').replace(/\s+\n/g, '\n').trim();
      const textSummary =
        bodyText.length > 4000 ? `${bodyText.slice(0, 4000)}\n... [truncated]` : bodyText;

      const nodes = Array.from(
        document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"]'),
      ).slice(0, 60);

      const interactiveElements = nodes.map((el) => {
        const htmlEl = el as HTMLElement;
        const inputEl = el as HTMLInputElement;
        const tag = el.tagName.toLowerCase();
        const id = el.getAttribute('id');
        const name = el.getAttribute('name');
        const testId = el.getAttribute('data-testid');
        const ariaLabel = el.getAttribute('aria-label');
        const text = (htmlEl.innerText || inputEl.value || '').trim().slice(0, 80);

        let selectorHint = tag;
        if (testId) {
          selectorHint = `[data-testid="${testId}"]`;
        } else if (id) {
          selectorHint = `#${id}`;
        } else if (name) {
          selectorHint = `${tag}[name="${name}"]`;
        } else if (ariaLabel) {
          selectorHint = `${tag}[aria-label="${ariaLabel}"]`;
        } else if (text && (tag === 'button' || tag === 'a')) {
          selectorHint = `${tag}:has-text("${text.replace(/"/g, '\\"')}")`;
        }

        let options: Array<{ value: string; label: string; selected: boolean }> | undefined;
        if (tag === 'select') {
          const selectEl = el as HTMLSelectElement;
          options = Array.from(selectEl.options)
            .slice(0, 20)
            .map((opt) => ({
              value: opt.value,
              label: (opt.label || opt.text || '').trim().slice(0, 80),
              selected: opt.selected,
            }));
        }

        return {
          tag,
          role: el.getAttribute('role'),
          type: el.getAttribute('type'),
          text,
          name,
          id,
          placeholder: el.getAttribute('placeholder'),
          ariaLabel,
          selectorHint,
          ...(options ? { options } : {}),
        };
      });

      return { textSummary, interactiveElements };
    });

    return {
      session: s.name,
      url: s.page.url(),
      title: await s.page.title(),
      textSummary: domData.textSummary,
      interactiveElements: domData.interactiveElements,
      consoleErrors: [...s.consoleErrors],
      pageErrors: [...s.pageErrors],
      failedRequests: [...s.failedRequests],
    };
  }

  async click(
    selector: string,
    rawSession?: string,
  ): Promise<{
    session: string;
    clicked: string;
    url: string;
    title: string;
    newConsoleErrors: string[];
    newPageErrors: string[];
  }> {
    const s = await this.ensureSession(rawSession);
    const beforeConsole = s.consoleErrors.length;
    const beforePageErr = s.pageErrors.length;

    await s.page.locator(selector).first().click({ timeout: ACTION_TIMEOUT_MS });
    await s.page.waitForTimeout(250);

    return {
      session: s.name,
      clicked: selector,
      url: s.page.url(),
      title: await s.page.title(),
      newConsoleErrors: s.consoleErrors.slice(beforeConsole),
      newPageErrors: s.pageErrors.slice(beforePageErr),
    };
  }

  async fill(
    selector: string,
    value: string,
    rawSession?: string,
  ): Promise<{ session: string; filled: string; url: string; newConsoleErrors: string[] }> {
    const s = await this.ensureSession(rawSession);
    const beforeConsole = s.consoleErrors.length;

    await s.page.locator(selector).first().fill(value, { timeout: ACTION_TIMEOUT_MS });
    await s.page.waitForTimeout(150);

    return {
      session: s.name,
      filled: selector,
      url: s.page.url(),
      newConsoleErrors: s.consoleErrors.slice(beforeConsole),
    };
  }

  async press(
    key: string,
    rawSession?: string,
  ): Promise<{ session: string; pressed: string; url: string; newConsoleErrors: string[] }> {
    const s = await this.ensureSession(rawSession);
    const beforeConsole = s.consoleErrors.length;

    await s.page.keyboard.press(key);
    await s.page.waitForTimeout(200);

    return {
      session: s.name,
      pressed: key,
      url: s.page.url(),
      newConsoleErrors: s.consoleErrors.slice(beforeConsole),
    };
  }

  async select(
    selector: string,
    option: { value?: string; label?: string },
    rawSession?: string,
  ): Promise<{
    session: string;
    selector: string;
    selectedValues: string[];
    url: string;
    newConsoleErrors: string[];
    newPageErrors: string[];
  }> {
    if (option.value === undefined && option.label === undefined) {
      throw new Error('browser_select requires either "value" or "label".');
    }
    const s = await this.ensureSession(rawSession);
    const beforeConsole = s.consoleErrors.length;
    const beforePageErr = s.pageErrors.length;

    const spec = option.value !== undefined ? { value: option.value } : { label: option.label! };
    const selectedValues = await s.page
      .locator(selector)
      .first()
      .selectOption(spec, { timeout: ACTION_TIMEOUT_MS });
    await s.page.waitForTimeout(150);

    return {
      session: s.name,
      selector,
      selectedValues,
      url: s.page.url(),
      newConsoleErrors: s.consoleErrors.slice(beforeConsole),
      newPageErrors: s.pageErrors.slice(beforePageErr),
    };
  }

  async waitFor(
    params: {
      selector?: string;
      text?: string;
      urlContains?: string;
      state?: 'visible' | 'hidden' | 'attached' | 'detached';
      timeoutMs?: number;
    },
    rawSession?: string,
  ): Promise<{
    session: string;
    matched: string;
    durationMs: number;
    url: string;
    title: string;
    newConsoleErrors: string[];
    newPageErrors: string[];
  }> {
    const s = await this.ensureSession(rawSession);
    const beforeConsole = s.consoleErrors.length;
    const beforePageErr = s.pageErrors.length;
    const startedAt = Date.now();
    const timeout = Math.max(250, Math.min(params.timeoutMs ?? ACTION_TIMEOUT_MS, 20_000));
    const state = params.state ?? 'visible';

    let matched: string;
    if (params.selector) {
      await s.page.locator(params.selector).first().waitFor({ state, timeout });
      matched = `selector:${params.selector} (${state})`;
    } else if (params.text) {
      await s.page.getByText(params.text).first().waitFor({ state, timeout });
      matched = `text:${params.text} (${state})`;
    } else if (params.urlContains) {
      const needle = params.urlContains;
      await s.page.waitForURL((u) => u.toString().includes(needle), { timeout });
      matched = `urlContains:${needle}`;
    } else {
      const pauseMs = Math.min(timeout, 10_000);
      await s.page.waitForTimeout(pauseMs);
      matched = `delay:${pauseMs}ms`;
    }

    return {
      session: s.name,
      matched,
      durationMs: Date.now() - startedAt,
      url: s.page.url(),
      title: await s.page.title(),
      newConsoleErrors: s.consoleErrors.slice(beforeConsole),
      newPageErrors: s.pageErrors.slice(beforePageErr),
    };
  }

  async screenshot(
    name: string,
    rawSession?: string,
  ): Promise<{
    session: string;
    name: string;
    filePath: string;
    url: string;
    base64Png: string;
  }> {
    const s = await this.ensureSession(rawSession);
    fs.mkdirSync(this.screenshotsDir, { recursive: true });
    this.screenshotCounter += 1;

    const cleanSession = s.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 24);
    const cleanName =
      name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || `capture-${this.screenshotCounter}`;
    const label = s.name === DEFAULT_SESSION ? cleanName : `${cleanSession}-${cleanName}`;
    const filename = `${String(this.screenshotCounter).padStart(2, '0')}-${label}.png`;
    const filePath = path.join(this.screenshotsDir, filename);

    const pngBuffer = await s.page.screenshot({ path: filePath, fullPage: true });
    const url = s.page.url();

    this.screenshots.push({ name: label, filePath, url });

    return {
      session: s.name,
      name: label,
      filePath,
      url,
      base64Png: pngBuffer.toString('base64'),
    };
  }

  async resetSession(rawSession?: string): Promise<{ session: string; reset: boolean }> {
    const name = normalizeSessionName(rawSession);
    const existing = this.sessions.get(name);
    if (existing) {
      this.sessions.delete(name);
      await existing.context.close().catch(() => undefined);
    }
    return { session: name, reset: true };
  }

  listSessions(): string[] {
    return Array.from(this.sessions.keys());
  }

  getScreenshots(): ScreenshotRecord[] {
    return [...this.screenshots];
  }

  async close(): Promise<void> {
    const contexts = Array.from(this.sessions.values());
    this.sessions.clear();
    for (const s of contexts) {
      await s.context.close().catch(() => undefined);
    }
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
  }
}
