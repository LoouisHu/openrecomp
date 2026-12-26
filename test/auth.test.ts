import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { login, scryptHash, startServer, TEST_ORIGIN, testEnv, type Server } from './helpers.ts';

const PASSWORD = 'correct horse battery staple';
testEnv({ APP_PASSWORD_HASH: scryptHash(PASSWORD), RECOMP_SECRET: 'test-secret-test-secret-test-secret-0000', RECOMP_CLIENT_IP_HEADER: 'x-test-ip' });

const auth = await import('../src/auth.ts');
const { config } = await import('../src/config.ts');
const { getUserById } = await import('../src/accounts.ts');

let srv: Server;
before(async () => {
  srv = await startServer();
});
after(() => srv.close());

test('scrypt: hash and verify', () => {
  const h = auth.hashPassword('hunter2-hunter2', { N: 1024 });
  assert.match(h, /^scrypt\$1024\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.ok(auth.verifyPassword('hunter2-hunter2', h));
  assert.ok(!auth.verifyPassword('hunter2-hunter3', h));
  assert.ok(!auth.verifyPassword('hunter2-hunter2', h.replace(/.$/, (c) => (c === '0' ? '1' : '0'))));
  // ":" as separator works too (for env files that mangle "$").
  assert.ok(auth.verifyPassword('hunter2-hunter2', h.replaceAll('$', ':')));
  // Two hashes of one password differ (random salt).
  assert.notEqual(auth.hashPassword('x-password-x', { N: 1024 }), auth.hashPassword('x-password-x', { N: 1024 }));
  // The independently made hash in the environment verifies.
  assert.ok(auth.verifyPassword(PASSWORD, config.passwordHash));
  assert.ok(auth.checkPassword(PASSWORD));
  assert.ok(!auth.checkPassword('dev'), 'with a hash set, "dev" is not the password');
  assert.ok(!auth.checkPassword(undefined));
  assert.ok(!auth.checkPassword(''));
});

test('scrypt: refuses malformed or abusive hashes', () => {
  for (const bad of ['', 'plain', 'bcrypt$1$2$3$aa$bb', 'scrypt$1000$8$1$00112233445566778899$00', `scrypt$${2 ** 24}$8$1$0011223344556677$${'00'.repeat(32)}`, 'scrypt$16384$8$1$zz$zz']) {
    assert.equal(auth.verifyPassword('x', bad), false, bad);
  }
});

test('session cookie: signed, expires, bound to secret and password', () => {
  const now = Date.UTC(2026, 11, 13, 12);
  const s = auth.createSession(now, 'secret-a', 'hash-1');
  assert.match(s, /^v1\.\d+\.[\w-]+\.[\w-]+$/);
  assert.ok(auth.verifySession(s, now + 1000, 'secret-a', 'hash-1'));
  assert.ok(auth.verifySession(s, now + 29 * 86_400_000, 'secret-a', 'hash-1'));
  assert.ok(!auth.verifySession(s, now + 30 * 86_400_000 + 1, 'secret-a', 'hash-1'), 'expired after 30 days');
  assert.ok(!auth.verifySession(s, now, 'secret-b', 'hash-1'), 'other secret');
  assert.ok(!auth.verifySession(s, now, 'secret-a', 'hash-2'), 'password changed');
  const [v, exp, nonce, sig] = s.split('.');
  assert.ok(!auth.verifySession([v, String(Number(exp) + 86_400_000), nonce, sig].join('.'), now, 'secret-a', 'hash-1'), 'expiry tampered');
  assert.ok(!auth.verifySession(`${s}x`, now, 'secret-a', 'hash-1'));
  assert.ok(!auth.verifySession(undefined, now, 'secret-a', 'hash-1'));
  assert.ok(!auth.verifySession('v1.1.2', now, 'secret-a', 'hash-1'));

  const c = auth.sessionCookie('abc', true);
  for (const part of ['recomp_session=abc', 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Secure', `Max-Age=${30 * 86400}`]) assert.ok(c.includes(part), part);
  assert.ok(!auth.sessionCookie('abc', false).includes('Secure'));
  assert.equal(auth.readCookie('a=1; recomp_session=xyz; b=2', 'recomp_session'), 'xyz');
});

test('session: over a week old it is renewed when the app starts, so daily use never signs you out', async () => {
  const DAY = 86_400_000;
  const first = await login(srv.base, PASSWORD);
  const who = (cookie: string) => fetch(srv.base + '/api/me', { headers: { Cookie: cookie } });
  assert.equal((await who(first)).headers.get('set-cookie'), null, 'a fresh one is left alone');

  const user = getUserById(1)!;
  const made = (daysAgo: number, u = user) => `recomp_session=${auth.createUserSession(u, Date.now() - daysAgo * DAY)}`;
  assert.equal((await who(made(6))).headers.get('set-cookie'), null);
  const r = await who(made(29));
  assert.equal(r.status, 200);
  const renewed = r.headers.get('set-cookie')!.split(';')[0]!.slice('recomp_session='.length);
  assert.match(r.headers.get('set-cookie')!, /HttpOnly.*SameSite=Lax.*Max-Age=2592000/);
  assert.ok(auth.verifyUserSession(renewed, user, Date.now() + 29 * DAY), 'another 30 days');
  assert.ok(!auth.verifyUserSession(renewed, { ...user, passwordHash: 'other' }), 'still ends with a new password');

  for (const gone of [made(31), made(10, { ...user, passwordHash: 'old one' })]) {
    const no = await who(gone);
    assert.deepEqual([no.status, no.headers.get('set-cookie')], [401, null], 'an ended session does not come back');
  }
  assert.equal((await fetch(srv.base + '/api/dashboard', { headers: { Cookie: made(29) } })).headers.get('set-cookie'), null, 'only at the start of the app');
});

test('lockout: 5 wrong passwords lock for 10 minutes', () => {
  const t0 = 1_000_000;
  const key = 'unit:1.2.3.4';
  for (let i = 0; i < 4; i++) auth.recordFailure(key, t0 + i);
  assert.equal(auth.lockedFor(key, t0 + 10), 0);
  auth.recordFailure(key, t0 + 5);
  assert.ok(auth.lockedFor(key, t0 + 10) > 9 * 60_000);
  assert.equal(auth.lockedFor(key, t0 + 5 + 10 * 60_000), 0, 'free again after 10 minutes');
  auth.clearFailures(key);
});

test('same-origin check', () => {
  const site = 'https://openrecomp.example';
  assert.ok(auth.sameOrigin({ origin: site }, site));
  assert.ok(auth.sameOrigin({ origin: 'http://localhost:3070', host: 'localhost:3070' }, site));
  assert.ok(auth.sameOrigin({}, site), 'no Origin: a script, not a browser');
  assert.ok(auth.sameOrigin({ 'sec-fetch-site': 'same-origin', origin: 'https://evil.example' }, site));
  assert.ok(!auth.sameOrigin({ origin: 'https://evil.example', host: 'openrecomp.example' }, site));
  assert.ok(!auth.sameOrigin({ 'sec-fetch-site': 'cross-site' }, site));
  assert.ok(!auth.sameOrigin({ origin: 'null' }, site));
  assert.ok(!auth.sameOrigin({ referer: 'https://evil.example/page' }, site));
  assert.ok(auth.sameOrigin({ referer: `${site}/login` }, site));
});

test('open endpoints: health, robots, static; security headers', async () => {
  const h = await fetch(srv.base + '/api/health');
  assert.equal(h.status, 200);
  assert.deepEqual(await h.json(), { ok: true, build: 'dev' });
  const csp = h.headers.get('content-security-policy')!;
  for (const d of ["default-src 'self'", "img-src 'self' data: blob:", "style-src 'self'", "script-src 'self'", "connect-src 'self'", 'frame-src https://www.youtube-nocookie.com', "frame-ancestors 'none'", "base-uri 'self'"]) assert.ok(csp.includes(d), d);
  assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
  const robots = await fetch(srv.base + '/robots.txt');
  assert.equal(await robots.text(), 'User-agent: *\nDisallow: /\n');
  assert.equal((await fetch(srv.base + '/static/app.css')).status, 200);
  assert.equal((await fetch(srv.base + '/static/manifest.webmanifest')).status, 200);
  assert.equal((await fetch(srv.base + '/manifest.webmanifest')).status, 200);
  assert.equal((await fetch(srv.base + '/static/../src/config.ts')).status, 404);
  assert.equal((await fetch(srv.base + '/static/%2e%2e%2fpackage.json')).status, 404);
  assert.equal((await fetch(srv.base + '/static/%E0%A4%A')).status, 404);
});

test('unauthenticated: API 401, / shows starter landing page, app pages redirect to /login', async () => {
  assert.equal((await fetch(srv.base + '/api/dashboard')).status, 401);
  assert.equal((await fetch(srv.base + '/api/food', { headers: { Cookie: 'recomp_session=v1.9999999999999.x.y' } })).status, 401);
  const r = await fetch(srv.base + '/', { redirect: 'manual' });
  assert.equal(r.status, 200);
  const landingHtml = await r.text();
  assert.match(landingHtml, /Open Recomp/);
  assert.match(landingHtml, /href="\/login"/);
  assert.doesNotMatch(landingHtml, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline scripts on landing');
  assert.doesNotMatch(landingHtml, /\sstyle=/, 'no inline styles on landing');
  const rToday = await fetch(srv.base + '/today', { redirect: 'manual' });
  assert.equal(rToday.status, 302);
  assert.equal(rToday.headers.get('location'), '/login?next=%2Ftoday');
  const r2 = await fetch(srv.base + '/food', { redirect: 'manual' });
  assert.equal(r2.headers.get('location'), '/login?next=%2Ffood');
  const page = await fetch(srv.base + '/login');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<form[^>]+action="\/login"/);
});

test('login with the form: cookie, redirect, app shell; wrong password refused', async () => {
  const bad = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: TEST_ORIGIN, 'x-test-ip': '10.0.0.1' }, body: 'password=nope', redirect: 'manual' });
  assert.equal(bad.status, 401);
  assert.match(await bad.text(), /Wrong password/);

  const ok = await fetch(srv.base + '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: TEST_ORIGIN, 'x-test-ip': '10.0.0.1', 'x-forwarded-proto': 'https' },
    body: new URLSearchParams({ password: PASSWORD, next: '/workouts' }).toString(),
    redirect: 'manual',
  });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), '/workouts');
  const setCookie = ok.headers.get('set-cookie')!;
  assert.match(setCookie, /recomp_session=v2\.1\./);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Secure/, 'Secure behind an https proxy');
  const cookie = setCookie.split(';')[0]!;

  const shell = await fetch(srv.base + '/', { headers: { Cookie: cookie } });
  assert.equal(shell.status, 200);
  const html = await shell.text();
  assert.match(html, /\/static\/b\/[^/"]+\/app\.js/);
  assert.match(html, /\/static\/b\/[^/"]+\/app\.css/);
  assert.doesNotMatch(html, /<script>(?!<)/, 'no inline scripts');
  assert.equal((await fetch(srv.base + '/api/settings', { headers: { Cookie: cookie } })).status, 200);

  // An open redirect via ?next is not possible.
  const evil = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: TEST_ORIGIN }, body: `password=${encodeURIComponent(PASSWORD)}&next=//evil.example`, redirect: 'manual' });
  assert.equal(evil.headers.get('location'), '/');

  const out = await fetch(srv.base + '/logout', { method: 'POST', headers: { Cookie: cookie, Origin: TEST_ORIGIN }, redirect: 'manual' });
  assert.equal(out.status, 303);
  assert.match(out.headers.get('set-cookie')!, /Max-Age=0/);
});

test('login lockout over HTTP: 5 failures → 429 for that address only', async () => {
  const headers = { 'Content-Type': 'application/json', Origin: TEST_ORIGIN, 'x-test-ip': '203.0.113.9' };
  for (let i = 0; i < 5; i++) {
    const r = await fetch(srv.base + '/login', { method: 'POST', headers, body: JSON.stringify({ password: 'wrong' }) });
    assert.equal(r.status, 401);
  }
  const locked = await fetch(srv.base + '/login', { method: 'POST', headers, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(locked.status, 429, 'even the right password waits');
  assert.ok(Number(locked.headers.get('retry-after')) > 500);
  // Another address is unaffected.
  assert.ok(await login(srv.base, PASSWORD, { 'x-test-ip': '203.0.113.10' }));
});

test('CSRF: cross-site writes are refused', async () => {
  const cookie = await login(srv.base, PASSWORD, { 'x-test-ip': '198.51.100.1' });
  const r = await fetch(srv.base + '/api/settings', { method: 'PATCH', headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ proteinTarget: 50 }) });
  assert.equal(r.status, 403);
  const r2 = await fetch(srv.base + '/api/settings', { method: 'PATCH', headers: { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' }, body: JSON.stringify({ proteinTarget: 50 }) });
  assert.equal(r2.status, 403);
  const login2 = await fetch(srv.base + '/login', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(login2.status, 403, 'login CSRF refused too');
  const s = (await (await fetch(srv.base + '/api/settings', { headers: { Cookie: cookie } })).json()) as { proteinTarget: number };
  assert.equal(s.proteinTarget, 130);
});
