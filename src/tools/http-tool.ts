const MAX_RESPONSE_BODY_CHARS = 16_000;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 20_000;

export interface HttpRequestParams {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  jsonBody?: unknown;
  contentType?: string;
  bearerToken?: string;
  timeoutMs?: number;
  cookieSession?: string;
}

export interface HttpRequestResult {
  method: string;
  url: string;
  status: number;
  statusText: string;
  ok: boolean;
  durationMs: number;
  headers: Record<string, string>;
  setCookies: string[];
  cookieSession?: string;
  body: string;
  bodyTruncated: boolean;
}

export function assertAllowedOrigin(rawUrl: string, allowedOrigins: string[]): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol "${parsed.protocol}". Only http: and https: are allowed.`);
  }

  if (allowedOrigins.length === 0) {
    throw new Error(
      `Origin "${parsed.origin}" is blocked because no allowedOrigins or service URLs are configured.`,
    );
  }

  const normalizedAllowed = new Set(allowedOrigins.map((o) => new URL(o).origin));
  if (!normalizedAllowed.has(parsed.origin)) {
    throw new Error(
      `Origin "${parsed.origin}" is not in allowedOrigins (${Array.from(normalizedAllowed).join(', ')}).`,
    );
  }

  return parsed;
}

function parseSetCookie(rawCookie: string): { name: string; value: string; expired: boolean } | null {
  const parts = rawCookie.split(';').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  const eqIdx = parts[0].indexOf('=');
  if (eqIdx <= 0) return null;

  const name = parts[0].slice(0, eqIdx).trim();
  const value = parts[0].slice(eqIdx + 1).trim();
  if (!name) return null;

  let expired = false;
  for (const attr of parts.slice(1)) {
    const attrEq = attr.indexOf('=');
    const key = (attrEq === -1 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
    const attrVal = attrEq === -1 ? '' : attr.slice(attrEq + 1).trim();

    if (key === 'max-age') {
      const secs = Number(attrVal);
      if (!Number.isNaN(secs) && secs <= 0) {
        expired = true;
      }
    } else if (key === 'expires') {
      const parsedDate = Date.parse(attrVal);
      if (!Number.isNaN(parsedDate) && parsedDate <= Date.now()) {
        expired = true;
      }
    }
  }

  return { name, value, expired };
}

function extractSetCookies(headers: Headers): string[] {
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const fallback = headers.get('set-cookie');
  return fallback ? [fallback] : [];
}

function mergeCookieHeader(
  baseHeaders: Record<string, string> | undefined,
  storedCookies: Map<string, string>,
): Record<string, string> | undefined {
  if (storedCookies.size === 0) {
    return baseHeaders;
  }

  const merged: Record<string, string> = { ...(baseHeaders ?? {}) };
  let existingKey: string | undefined;
  for (const key of Object.keys(merged)) {
    if (key.toLowerCase() === 'cookie') {
      existingKey = key;
      break;
    }
  }

  const cookieMap = new Map<string, string>(storedCookies);
  if (existingKey && merged[existingKey]) {
    for (const pair of merged[existingKey].split(';')) {
      const idx = pair.indexOf('=');
      if (idx > 0) {
        cookieMap.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
      }
    }
  }

  const headerValue = Array.from(cookieMap.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  merged[existingKey ?? 'Cookie'] = headerValue;
  return merged;
}

function looksLikeJson(body: string): boolean {
  const trimmed = body.trim();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) {
    return false;
  }
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

const HEADER_KEY_ALIASES: Record<string, string> = {
  contenttype: 'Content-Type',
  content_type: 'Content-Type',
  'content-type': 'Content-Type',
  authorization: 'Authorization',
  accept: 'Accept',
};

export function normalizeRequestHeaders(
  rawHeaders: Record<string, string> | undefined,
  options: {
    body?: string;
    isJsonBody?: boolean;
    contentType?: string;
    bearerToken?: string;
  } = {},
): Record<string, string> | undefined {
  const normalized: Record<string, string> = {};

  if (rawHeaders) {
    for (const [rawKey, val] of Object.entries(rawHeaders)) {
      // Strip accidental surrounding quotes models sometimes emit around hyphenated keys
      const unquoted = rawKey.trim().replace(/^['"]+|['"]+$/g, '');
      if (!unquoted) continue;
      const canonical = HEADER_KEY_ALIASES[unquoted.toLowerCase()] ?? unquoted;
      normalized[canonical] = String(val);
    }
  }

  if (options.contentType?.trim()) {
    normalized['Content-Type'] = options.contentType.trim();
  }

  if (options.bearerToken?.trim()) {
    const token = options.bearerToken.trim().replace(/^Bearer\s+/i, '');
    normalized['Authorization'] = `Bearer ${token}`;
  }

  const hasContentType = Object.keys(normalized).some(
    (k) => k.toLowerCase() === 'content-type',
  );
  if (!hasContentType && (options.isJsonBody || (options.body && looksLikeJson(options.body)))) {
    normalized['Content-Type'] = 'application/json';
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export async function executeHttpRequest(
  params: HttpRequestParams,
  allowedOrigins: string[],
): Promise<HttpRequestResult> {
  const parsedUrl = assertAllowedOrigin(params.url, allowedOrigins);
  const method = (params.method ?? 'GET').toUpperCase();
  const timeoutMs = Math.max(500, Math.min(params.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS));

  const isJsonBody = params.jsonBody !== undefined;
  const serializedBody = isJsonBody ? JSON.stringify(params.jsonBody) : params.body;
  const sendBody = method === 'GET' || method === 'HEAD' ? undefined : serializedBody;
  const requestHeaders = normalizeRequestHeaders(params.headers, {
    body: sendBody,
    isJsonBody: isJsonBody && sendBody !== undefined,
    contentType: params.contentType,
    bearerToken: params.bearerToken,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    const res = await fetch(parsedUrl.toString(), {
      method,
      headers: requestHeaders,
      body: sendBody,
      signal: controller.signal,
    });

    const rawBody = await res.text();
    const bodyTruncated = rawBody.length > MAX_RESPONSE_BODY_CHARS;
    const body = bodyTruncated
      ? `${rawBody.slice(0, MAX_RESPONSE_BODY_CHARS)}\n... [truncated]`
      : rawBody;

    const setCookies = extractSetCookies(res.headers);
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key] = value;
    });

    return {
      method,
      url: res.url || parsedUrl.toString(),
      status: res.status,
      statusText: res.statusText,
      ok: res.ok,
      durationMs: Date.now() - startedAt,
      headers,
      setCookies,
      cookieSession: params.cookieSession,
      body,
      bodyTruncated,
    };
  } finally {
    clearTimeout(timer);
  }
}

export class HttpClientSession {
  // sessionName -> origin -> (cookieName -> cookieValue)
  private readonly jars = new Map<string, Map<string, Map<string, string>>>();

  constructor(private readonly allowedOrigins: string[]) {}

  async request(params: HttpRequestParams): Promise<HttpRequestResult> {
    const parsedUrl = assertAllowedOrigin(params.url, this.allowedOrigins);
    const sessionName = params.cookieSession?.trim() || undefined;

    let headers = params.headers;
    if (sessionName) {
      const originJar = this.getOriginJar(sessionName, parsedUrl.origin);
      headers = mergeCookieHeader(params.headers, originJar);
    }

    const result = await executeHttpRequest(
      { ...params, headers, cookieSession: sessionName },
      this.allowedOrigins,
    );

    if (sessionName && result.setCookies.length > 0) {
      const originJar = this.getOriginJar(sessionName, parsedUrl.origin);
      for (const rawCookie of result.setCookies) {
        const parsed = parseSetCookie(rawCookie);
        if (!parsed) continue;
        if (parsed.expired) {
          originJar.delete(parsed.name);
        } else {
          originJar.set(parsed.name, parsed.value);
        }
      }
    }

    return result;
  }

  getStoredCookieNames(sessionName: string, origin: string): string[] {
    const normalized = new URL(origin).origin;
    const originJar = this.jars.get(sessionName)?.get(normalized);
    return originJar ? Array.from(originJar.keys()) : [];
  }

  clearSession(sessionName: string): void {
    this.jars.delete(sessionName);
  }

  private getOriginJar(sessionName: string, origin: string): Map<string, string> {
    let sessionJars = this.jars.get(sessionName);
    if (!sessionJars) {
      sessionJars = new Map<string, Map<string, string>>();
      this.jars.set(sessionName, sessionJars);
    }
    let originJar = sessionJars.get(origin);
    if (!originJar) {
      originJar = new Map<string, string>();
      sessionJars.set(origin, originJar);
    }
    return originJar;
  }
}
