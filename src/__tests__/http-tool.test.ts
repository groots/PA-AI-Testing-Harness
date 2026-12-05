import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { assertAllowedOrigin, executeHttpRequest, HttpClientSession } from '../tools/http-tool.js';

const openServers: http.Server[] = [];

async function startCookieTestServer(): Promise<{ url: string; server: http.Server }> {
  const server = http.createServer((req, res) => {
    if (req.url === '/login-organizer') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': [
          'access_token=org-secret; HttpOnly; Path=/',
          'role=organizer; Path=/',
        ],
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.url === '/login-invitee') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': ['access_token=inv-secret; HttpOnly; Path=/'],
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.url === '/logout') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': ['access_token=; Max-Age=0; Path=/'],
      });
      res.end(JSON.stringify({ loggedOut: true }));
      return;
    }

    if (req.url === '/whoami') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ cookieHeader: req.headers.cookie ?? '' }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  openServers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind test server');
  }
  return { url: `http://127.0.0.1:${addr.port}`, server };
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
});

describe('http-tool origin sandboxing', () => {
  it('allows URLs matching configured local origins', () => {
    const parsed = assertAllowedOrigin('http://localhost:5173/api/tasks', [
      'http://localhost:5173',
    ]);
    expect(parsed.pathname).toBe('/api/tasks');
  });

  it('rejects external origins and non-HTTP protocols', async () => {
    expect(() =>
      assertAllowedOrigin('https://example.com/secret', ['http://localhost:5173']),
    ).toThrow(/not in allowedOrigins/);

    expect(() =>
      assertAllowedOrigin('http://127.0.0.1:5173/api', ['http://localhost:5173']),
    ).toThrow(/not in allowedOrigins/);

    expect(() =>
      assertAllowedOrigin('file:///etc/passwd', ['http://localhost:5173']),
    ).toThrow(/Unsupported protocol/);

    await expect(
      executeHttpRequest({ url: 'https://example.com' }, ['http://localhost:5173']),
    ).rejects.toThrow(/not in allowedOrigins/);
  });
});

describe('HttpClientSession cookie jar', () => {
  it('persists httpOnly cookies per cookieSession, isolates sessions, and clears on Max-Age=0', async () => {
    const { url } = await startCookieTestServer();
    const client = new HttpClientSession([url]);

    // Organizer logs in and receives two Set-Cookie headers
    const orgLogin = await client.request({
      method: 'POST',
      url: `${url}/login-organizer`,
      cookieSession: 'organizer',
    });
    expect(orgLogin.status).toBe(200);
    expect(orgLogin.setCookies).toHaveLength(2);
    expect(client.getStoredCookieNames('organizer', url)).toEqual(['access_token', 'role']);

    // Invitee logs in under a separate cookieSession
    await client.request({
      method: 'POST',
      url: `${url}/login-invitee`,
      cookieSession: 'invitee',
    });

    // Each session sends its own isolated cookies
    const orgWho = await client.request({ url: `${url}/whoami`, cookieSession: 'organizer' });
    expect(JSON.parse(orgWho.body).cookieHeader).toContain('access_token=org-secret');
    expect(JSON.parse(orgWho.body).cookieHeader).toContain('role=organizer');

    const invWho = await client.request({ url: `${url}/whoami`, cookieSession: 'invitee' });
    expect(JSON.parse(invWho.body).cookieHeader).toBe('access_token=inv-secret');

    // Stateless request sends no stored cookies
    const anonWho = await client.request({ url: `${url}/whoami` });
    expect(JSON.parse(anonWho.body).cookieHeader).toBe('');

    // Logout with Max-Age=0 clears access_token from organizer jar
    await client.request({ method: 'POST', url: `${url}/logout`, cookieSession: 'organizer' });
    const orgAfterLogout = await client.request({ url: `${url}/whoami`, cookieSession: 'organizer' });
    expect(JSON.parse(orgAfterLogout.body).cookieHeader).not.toContain('access_token=');
    expect(JSON.parse(orgAfterLogout.body).cookieHeader).toContain('role=organizer');
  });
});
