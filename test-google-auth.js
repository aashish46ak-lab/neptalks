const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const APP_PORT = 3105;
const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
let appChild = null;
let mockServer = null;
const passes = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
  passes.push(message);
  console.log(`PASS ${message}`);
}
async function waitForHealth() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${APP_BASE}/api/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('App server did not become healthy');
}
function startMockGoogle() {
  return new Promise((resolve) => {
    mockServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/token') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          const params = new URLSearchParams(body);
          const ok = params.get('code') === 'test-code'
            && params.get('client_id') === 'test-client-id'
            && params.get('client_secret') === 'test-client-secret'
            && params.get('grant_type') === 'authorization_code'
            && (params.get('redirect_uri') || '').endsWith('/auth/google/callback');
          res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(ok ? { access_token: 'fake-access-token', token_type: 'Bearer' } : { error: 'invalid_grant' }));
        });
        return;
      }
      if (req.method === 'GET' && req.url === '/userinfo') {
        if (req.headers.authorization !== 'Bearer fake-access-token') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          sub: '123456789',
          email: 'alex@example.com',
          name: 'Alex Morgan',
          picture: 'https://lh3.googleusercontent.com/test-photo',
          email_verified: true,
        }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    mockServer.listen(0, '127.0.0.1', () => resolve(mockServer.address().port));
  });
}

(async () => {
  try {
    const mockPort = await startMockGoogle();
    appChild = spawn(process.execPath, ['server.js'], {
      cwd: path.join(__dirname),
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        HOST: '127.0.0.1',
        GOOGLE_CLIENT_ID: 'test-client-id',
        GOOGLE_CLIENT_SECRET: 'test-client-secret',
        SESSION_SECRET: 'test-session-secret',
        GOOGLE_TOKEN_URL: `http://127.0.0.1:${mockPort}/token`,
        GOOGLE_USERINFO_URL: `http://127.0.0.1:${mockPort}/userinfo`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let serverLog = '';
    appChild.stdout.on('data', (d) => { serverLog += d.toString(); });
    appChild.stderr.on('data', (d) => { serverLog += d.toString(); });
    await waitForHealth().catch((error) => { throw new Error(`${error.message}\n${serverLog}`); });

    let res = await fetch(`${APP_BASE}/auth/google/status`);
    let data = await res.json();
    assert(data.configured === true && data.user === null, 'status reports Google configured with no user');

    res = await fetch(`${APP_BASE}/auth/google?room=dev`, { redirect: 'manual' });
    assert(res.status === 302, 'auth start redirects');
    const location = res.headers.get('location') || '';
    const authUrl = new URL(location);
    assert(authUrl.origin === 'https://accounts.google.com', 'redirect goes to Google accounts');
    assert(authUrl.searchParams.get('client_id') === 'test-client-id', 'redirect includes client_id');
    assert(authUrl.searchParams.get('redirect_uri') === `${APP_BASE}/auth/google/callback`, 'redirect_uri is callback on this origin');
    assert((authUrl.searchParams.get('scope') || '').includes('openid'), 'redirect requests openid scope');
    const state = authUrl.searchParams.get('state');
    assert(Boolean(state), 'signed state present');

    res = await fetch(`${APP_BASE}/auth/google/callback?code=test-code&state=bad.bad`, { redirect: 'manual' });
    assert(res.status === 302 && (res.headers.get('location') || '').includes('authError=invalid_state'), 'tampered state rejected');

    res = await fetch(`${APP_BASE}/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
    assert(res.status === 302 && (res.headers.get('location') || '').includes('/r/dev?auth=google'), 'valid callback redirects back to room');
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
    const sessionCookie = setCookies.find((c) => c.startsWith('neptalks_session='));
    assert(Boolean(sessionCookie), 'session cookie set');
    assert(sessionCookie.includes('HttpOnly'), 'session cookie is HttpOnly');
    assert(sessionCookie.includes('SameSite=Lax'), 'session cookie SameSite=Lax');
    const cookieHeader = sessionCookie.split(';')[0];

    res = await fetch(`${APP_BASE}/auth/google/status`, { headers: { Cookie: cookieHeader } });
    data = await res.json();
    assert(data.user && data.user.email === 'alex@example.com', 'status returns Google email from session');
    assert(data.user.name === 'Alex Morgan', 'status returns Google name');
    assert(data.user.picture === 'https://lh3.googleusercontent.com/test-photo', 'status returns Google picture');

    res = await fetch(`${APP_BASE}/auth/google/logout`, { method: 'POST', headers: { Cookie: cookieHeader } });
    data = await res.json();
    const clearCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
    assert(data.ok === true && clearCookies.some((c) => c.includes('Max-Age=0')), 'logout clears session cookie');

    console.log('\nAll Google OAuth checks passed:');
    passes.forEach((line) => console.log(`- PASS ${line}`));
  } finally {
    if (appChild) appChild.kill('SIGTERM');
    if (mockServer) await new Promise((r) => mockServer.close(r));
  }
})().catch((error) => {
  console.error(`\nFAIL ${error.message}`);
  if (appChild) appChild.kill('SIGKILL');
  if (mockServer) mockServer.close();
  process.exit(1);
});
