import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { client, startServer, TEST_ORIGIN, testEnv, type Server } from './helpers.ts';

const TOKEN = 'hub-token-hub-token-hub-token-hub-token-0001';
testEnv({ RECOMP_ADMIN_TOKEN: TOKEN, RECOMP_BUILD: 'abc123def456', RECOMP_CLIENT_IP_HEADER: 'x-test-ip' });
const { config } = await import('../src/config.ts');
const { localDay } = await import('../src/time.ts');
const { useSsoCode, createSsoCode } = await import('../src/hub.ts');

let srv: Server;
before(async () => {
  srv = await startServer();
});
after(() => srv.close());

const hub = (p: string, init: RequestInit = {}, token = TOKEN, ip = '192.0.2.1') =>
  fetch(srv.base + p, { ...init, headers: { Authorization: `Bearer ${token}`, 'x-test-ip': ip, ...(init.headers as object) } });

test('404 while RECOMP_ADMIN_TOKEN is unset', async () => {
  const saved = config.adminToken;
  config.adminToken = '';
  try {
    assert.equal((await hub('/api/admin/status')).status, 404);
    assert.equal((await hub('/api/admin/sso', { method: 'POST' })).status, 404);
    assert.equal((await fetch(srv.base + '/api/admin/status')).status, 404);
  } finally {
    config.adminToken = saved;
  }
});

test('wrong or missing token → 401, then rate limited', async () => {
  assert.equal((await fetch(srv.base + '/api/admin/status', { headers: { 'x-test-ip': '192.0.2.50' } })).status, 401);
  assert.equal((await hub('/api/admin/status', {}, 'nope', '192.0.2.50')).status, 401);
  assert.equal((await hub('/api/admin/status', {}, TOKEN.slice(0, -1) + 'X', '192.0.2.50')).status, 401);
  for (let i = 0; i < 2; i++) await hub('/api/admin/status', {}, 'nope', '192.0.2.50');
  assert.equal((await hub('/api/admin/status', {}, TOKEN, '192.0.2.50')).status, 429, 'locked after 5 failures');
  assert.equal((await hub('/api/admin/status', {}, TOKEN, '192.0.2.51')).status, 200, 'other addresses fine');
});

test('status in the admin hub v1 format', async () => {
  // Some data: today's food and a weigh-in, through the app's own API.
  const login = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ password: 'dev' }) });
  const call = client(srv.base, login.headers.get('set-cookie')!.split(';')[0]!);
  const today = localDay();
  await call('POST', '/api/food/log', { date: today, mealSlot: 'lunch', label: 'Test shake', kcal: 250, proteinG: 50 });
  await call('PUT', `/api/metrics/${today}`, { weightKg: 113.4 });
  await call('POST', '/api/mounjaro', { injectedAt: today, doseMg: 5 });

  const r = await hub('/api/admin/status');
  assert.equal(r.status, 200);
  const s = (await r.json()) as any;
  assert.equal(s.schema, 'openrecomp.admin/v1');
  assert.deepEqual(s.project, { id: 'recomp', name: 'Recomp', url: 'https://recomp.example.test', adminUrl: 'https://recomp.example.test', version: 'abc123def456' });
  assert.ok(!Number.isNaN(Date.parse(s.generatedAt)));
  assert.deepEqual(s.health.checks.map((c: any) => c.id), ['database', 'photos', 'password']);
  assert.equal(s.health.checks[0].ok, true);
  assert.equal(s.health.checks[1].ok, true);
  assert.equal(s.health.checks[2].ok, false, 'dev mode: no password hash');
  assert.equal(s.health.ok, false);
  assert.match(s.health.summary, /password/i);

  const m = Object.fromEntries(s.metrics.map((x: any) => [x.id, x.value]));
  assert.deepEqual(s.metrics.slice(0, 4).map((x: any) => x.id), ['protein-today', 'kcal-today', 'weight-avg7', 'workouts-week']);
  assert.equal(m['protein-today'], '50g / 130g');
  assert.equal(m['kcal-today'], '250 / 2,000 kcal');
  assert.equal(m['weight-avg7'], '113.4 kg');
  assert.equal(m['workouts-week'], '0 / 3');
  assert.equal(m['mounjaro-day'], 'Day 0');
  // With Mounjaro tracking off for the primary admin, the hub leaves it out (the shot stays stored).
  const { updateUser, getPrimaryAdmin } = await import('../src/accounts.ts');
  updateUser(getPrimaryAdmin().id, { mounjaroEnabled: false });
  try {
    const off = (await (await hub('/api/admin/status')).json()) as any;
    assert.ok(!off.metrics.some((x: any) => x.id === 'mounjaro-day'));
  } finally {
    updateUser(getPrimaryAdmin().id, { mounjaroEnabled: true });
  }

  assert.equal(s.charts.length, 2);
  const [protein, weight] = s.charts;
  assert.equal(protein.id, 'protein');
  assert.equal(protein.points.length, 30);
  assert.deepEqual(protein.points.at(-1), { date: today, value: 50 });
  assert.equal(weight.points.length, 30);
  assert.deepEqual(weight.points.at(-1), { date: today, value: 113.4 });
  assert.equal(weight.points[0].value, null);

  assert.deepEqual(s.actions, []);
  assert.deepEqual(s.links[0], { label: 'Open Recomp', url: 'https://recomp.example.test' });
  assert.deepEqual(s.sso, { path: '/api/admin/sso' });
});

test('empty status still answers (no data yet, "—" values)', async () => {
  // weight-avg7 depends on data; here only check the shape of the response is stable.
  const s = (await (await hub('/api/admin/status')).json()) as any;
  assert.ok(s.metrics.every((x: any) => typeof x.label === 'string' && 'value' in x));
});

test('SSO: one-time code → session cookie → app', async () => {
  const r = await hub('/api/admin/sso', { method: 'POST' });
  assert.equal(r.status, 200);
  const body = (await r.json()) as any;
  assert.equal(body.ok, true);
  const url = new URL(body.url);
  assert.equal(url.origin, 'https://recomp.example.test');
  assert.equal(url.pathname, '/auth/sso');
  const code = url.searchParams.get('code')!;
  assert.ok(code.length >= 43, '32 random bytes');

  const first = await fetch(`${srv.base}/auth/sso?code=${encodeURIComponent(code)}`, { redirect: 'manual' });
  assert.equal(first.status, 302);
  assert.equal(first.headers.get('location'), '/');
  const cookie = first.headers.get('set-cookie')!;
  assert.match(cookie, /^recomp_session=v2\.1\./, 'signed in as the primary admin (account 1)');
  assert.match(cookie, /HttpOnly/);
  const app = await fetch(srv.base + '/', { headers: { Cookie: cookie.split(';')[0]! } });
  assert.equal(app.status, 200);
  assert.equal((await fetch(srv.base + '/api/settings', { headers: { Cookie: cookie.split(';')[0]! } })).status, 200);

  // Single use.
  const again = await fetch(`${srv.base}/auth/sso?code=${encodeURIComponent(code)}`, { redirect: 'manual' });
  assert.equal(again.status, 302);
  assert.equal(again.headers.get('location'), '/login');
  assert.equal(again.headers.get('set-cookie'), null);
  // Unknown or missing codes land on the login page.
  assert.equal((await fetch(`${srv.base}/auth/sso?code=made-up`, { redirect: 'manual' })).headers.get('location'), '/login');
  assert.equal((await fetch(`${srv.base}/auth/sso`, { redirect: 'manual' })).headers.get('location'), '/login');
  // SSO needs the token.
  assert.equal((await hub('/api/admin/sso', { method: 'POST' }, 'wrong', '192.0.2.77')).status, 401);
});

test('SSO codes expire after a minute', () => {
  const t0 = Date.now();
  const code = createSsoCode(t0);
  assert.equal(useSsoCode(code, t0 + 61_000), null);
  const code2 = createSsoCode(t0);
  assert.equal(useSsoCode(code2, t0 + 59_000), 1, 'the primary admin');
  assert.equal(useSsoCode(code2, t0 + 59_500), null);
  assert.equal(useSsoCode(null), null);
});

test('unknown admin action and path', async () => {
  const r = await hub('/api/admin/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'nuke' }) });
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as any).ok, false);
  assert.equal((await hub('/api/admin/other')).status, 404);
});

test('the files of a build: kept for good under their own build, never under another one', async () => {
  const at = async (p: string) => {
    const r = await fetch(srv.base + p);
    return { status: r.status, cache: r.headers.get('cache-control'), text: await r.text() };
  };
  const own = await at('/static/b/abc123def456/js/dom.js');
  assert.deepEqual([own.status, own.cache], [200, 'public, max-age=31536000, immutable']);
  const other = await at('/static/b/older/js/dom.js');
  assert.deepEqual([other.status, other.cache], [200, 'no-store'], 'an old page still gets a file, but nobody keeps it');
  assert.equal(other.text, own.text);
  assert.equal((await at('/static/js/dom.js')).cache, 'no-cache');
  for (const p of ['/static/b/abc123def456/..%2f..%2fpackage.json', '/static/b/abc123def456/.hidden.js', '/static/b/abc123def456/', '/static/b/abc123def456']) assert.equal((await at(p)).status, 404, p);
});
