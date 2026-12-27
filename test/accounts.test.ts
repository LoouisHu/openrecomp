/** Multi-user end to end (a first pass; Phase 5 expands it): isolation between accounts and the invite/reset/token flows. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { client, login, startServer, TEST_ORIGIN, testEnv, type Server } from './helpers.ts';

const SECRET = 'whsec_' + Buffer.from('s3cret-key-for-tests').toString('base64');
const dir = testEnv({ RECOMP_NIGHTMAIL_WEBHOOK_SECRET: SECRET, RECOMP_CLIENT_IP_HEADER: 'x-test-ip' });
let srv: Server;
before(async () => {
  srv = await startServer();
});
after(() => srv.close());

test('accounts: invite → own database, email login, password change, MCP token, admin guards, forgot password, Nightmail webhook', async () => {
  const admin = client(srv.base, await login(srv.base, 'dev'));
  const me = await admin('GET', '/api/me');
  assert.deepEqual(me.data, {
    id: 1,
    username: 'admin',
    email: null,
    displayName: 'admin',
    role: 'admin',
    timeZone: 'Europe/Amsterdam',
    features: { food: true, gym: true, body: true, health: true, hydration: true, mounjaro: true, shop: false },
  });
  await admin('POST', '/api/food/log', { date: '2026-12-01', mealSlot: 'lunch', label: 'Admin shake', kcal: 250, proteinG: 50 });

  const created = await admin('POST', '/api/admin/users', { username: 'jane', email: 'jane@example.test', displayName: 'Jane Doe' });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.mailSent, true);
  assert.ok(fs.readdirSync(path.join(dir, 'outbox')).some((f) => f.endsWith('.txt')));
  const url = new URL(created.data.inviteUrl);
  const page = await fetch(srv.base + url.pathname);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Set up your account, Jane Doe/);
  const r = await fetch(srv.base + '/auth/invite/' + url.pathname.split('/')[2], { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ password: 'janepass123', confirm: 'janepass123', heightCm: 168, weightKg: 64.5 }) });
  assert.equal(r.status, 200, await r.clone().text());
  const jane = client(srv.base, r.headers.get('set-cookie')!.split(';')[0]!);
  assert.equal((await jane('GET', '/api/me')).data.features.mounjaro, false);
  const s = (await jane('GET', '/api/settings')).data;
  assert.equal(s.heightCm, 168); assert.equal(s.baselineWeightKg, 64.5); assert.equal(s.proteinTarget, 130);
  const food = (await jane('GET', '/api/food?date=2026-12-01')).data;
  assert.ok(!JSON.stringify(food).includes('Admin shake'), 'isolated');
  assert.equal((await jane('GET', '/api/workouts')).status, 200);
  assert.equal((await jane('GET', '/api/admin/users')).status, 403);
  // used link
  assert.equal((await fetch(srv.base + url.pathname)).status, 410);
  // login by email
  const c2 = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ identifier: 'JANE@example.test', password: 'janepass123' }) });
  assert.equal(c2.status, 200);
  // password-only login refused now that there are 2 users
  const c3 = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ password: 'dev' }) });
  assert.equal(c3.status, 400);
  // password change ends old session
  assert.equal((await jane('POST', '/api/me/password', { currentPassword: 'janepass123', newPassword: 'janepass456' })).status, 200);
  assert.equal((await jane('GET', '/api/me')).status, 401);
  // MCP token
  const jc = client(srv.base, await (async () => { const x = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ identifier: 'jane', password: 'janepass456' }) }); return x.headers.get('set-cookie')!.split(';')[0]!; })());
  const tok = (await jc('POST', '/api/me/mcp-tokens', { label: 'Claude' })).data;
  const mcp = await fetch(srv.base + '/api/mcp', { method: 'POST', headers: { Authorization: `Bearer ${tok.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recomp_get_settings', arguments: {} } }) });
  const mj = await mcp.json() as any;
  assert.match(mj.result.content[0].text, /"heightCm": ?168/);
  assert.equal((await jc('GET', '/api/me/mcp-tokens')).data.tokens.length, 1);
  assert.equal((await jc('DELETE', `/api/me/mcp-tokens/${tok.id}`)).status, 200);
  // admin guards
  assert.equal((await admin('PATCH', '/api/admin/users/1', { role: 'user' })).status, 400);
  assert.equal((await admin('PATCH', '/api/admin/users/2', { mounjaroEnabled: true })).data.mounjaroEnabled, true);
  assert.equal((await admin('PATCH', '/api/admin/users/2', { active: false })).status, 200);
  assert.equal((await jc('GET', '/api/me')).status, 401, 'disabled');
  await admin('PATCH', '/api/admin/users/2', { active: true });
  const link = await admin('POST', '/api/admin/users/2/invite', { sendEmail: false });
  assert.equal(link.data.purpose, 'reset'); assert.equal(link.data.mailSent, false);
  // forgot
  const f = await fetch(srv.base + '/auth/forgot-password', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ identifier: 'nobody' }) });
  assert.equal(f.status, 200);
  assert.equal((await fetch(srv.base + '/forgot-password')).status, 200);
  // A real account gets a reset link (the outbox stands in for Nightmail here), with the same answer as an unknown name.
  const resetMails = () => fs.readdirSync(path.join(dir, 'outbox')).filter((n) => n.includes('-reset-') && n.endsWith('.txt')).sort();
  const resetsBefore = resetMails().length;
  const f2 = await fetch(srv.base + '/auth/forgot-password', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ identifier: 'jane@example.test' }) });
  assert.deepEqual(await f2.json(), await (await fetch(srv.base + '/auth/forgot-password', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ identifier: 'nobody2' }) })).json());
  const resets = resetMails();
  assert.equal(resets.length, resetsBefore + 1, 'one reset email, for jane only');
  const resetLink = /https:\/\/\S+\/invite\/[\w-]+/.exec(fs.readFileSync(path.join(dir, 'outbox', resets.at(-1)!), 'utf8'))![0];
  assert.equal((await fetch(srv.base + new URL(resetLink).pathname)).status, 200, 'the emailed reset link works');
  // webhook
  const raw = JSON.stringify({ type: 'email.delivered', data: { emailId: 'outbox-1' } });
  const id = 'msg_1', ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', Buffer.from(SECRET.slice(6), 'base64')).update(`${id}.${ts}.${raw}`).digest('base64');
  const w = await fetch(srv.base + '/webhooks/nightmail', { method: 'POST', headers: { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}`, 'Content-Type': 'application/json' }, body: raw });
  assert.deepEqual(await w.json(), { ok: true, result: 'ok' });
  const w2 = await fetch(srv.base + '/webhooks/nightmail', { method: 'POST', headers: { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` }, body: raw });
  assert.equal(((await w2.json()) as any).result, 'duplicate');
  const w3 = await fetch(srv.base + '/webhooks/nightmail', { method: 'POST', headers: { 'webhook-id': 'x', 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` }, body: raw });
  assert.equal(w3.status, 400);
  assert.equal((await fetch(srv.base + '/admin', { headers: { Cookie: '' }, redirect: 'manual' })).status, 302);
});

test('Mounjaro off for an account: API 403, dashboard/nudges without it, MCP tools/prompts without it; data kept', async () => {
  // Password-only login is refused once there are several accounts: sign in as admin by name.
  const signIn = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN, 'x-test-ip': '203.0.113.9' }, body: JSON.stringify({ identifier: 'admin', password: 'dev' }) });
  assert.equal(signIn.status, 200);
  const admin = client(srv.base, signIn.headers.get('set-cookie')!.split(';')[0]!);
  const made = await admin('POST', '/api/admin/users', { username: 'kim', displayName: 'Kim', mounjaroEnabled: true, sendEmail: false });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const token = new URL(made.data.inviteUrl).pathname.split('/')[2];
  const r = await fetch(srv.base + '/auth/invite/' + token, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ password: 'kimpass1234', confirm: 'kimpass1234' }) });
  assert.equal(r.status, 200, await r.clone().text());
  const kim = client(srv.base, r.headers.get('set-cookie')!.split(';')[0]!);
  const kimId = made.data.user?.id ?? (await admin('GET', '/api/admin/users')).data.users.find((u: any) => u.username === 'kim').id;
  const tok = (await kim('POST', '/api/me/mcp-tokens', { label: 'Claude' })).data.token;
  const mcp = async (method: string, params: unknown = {}) => {
    const x = await fetch(srv.base + '/api/mcp', { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return ((await x.json()) as any).result;
  };

  // On: a shot is logged; new accounts start with no supplements.
  assert.equal((await kim('POST', '/api/mounjaro', { injectedAt: '2026-12-01', doseMg: 2.5 })).status, 201);
  assert.deepEqual((await kim('GET', '/api/supplements')).data.items, []);
  assert.ok((await mcp('tools/list')).tools.some((t: any) => t.name === 'recomp_log_mounjaro'));

  // Off (only an admin can switch it; not a setting).
  assert.equal((await kim('PATCH', '/api/settings', { mounjaroEnabled: false })).data.mounjaroEnabled, undefined);
  assert.equal((await admin('PATCH', `/api/admin/users/${kimId}`, { mounjaroEnabled: false })).data.mounjaroEnabled, false);
  assert.equal((await kim('GET', '/api/me')).data.features.mounjaro, false);
  for (const [m, p, b] of [['GET', '/api/mounjaro'], ['POST', '/api/mounjaro', { doseMg: 5 }], ['PATCH', '/api/mounjaro/1', { doseMg: 5 }], ['DELETE', '/api/mounjaro/1']] as const) {
    const x = await kim(m, p, b);
    assert.equal(x.status, 403, `${m} ${p}`);
    assert.equal(x.data.error, 'Mounjaro tracking is not enabled for this account.');
  }
  const d = (await kim('GET', '/api/dashboard?date=2026-12-02&hour=21')).data;
  assert.equal(d.mounjaro, null);
  for (const n of d.nudges) assert.doesNotMatch(n.title + n.message, /Mounjaro/, n.id);
  assert.ok(d.nudges.some((n: any) => n.id === 'late-day-low-intake'), 'the calorie-safety nudge still fires, neutrally worded');

  const tools = (await mcp('tools/list')).tools;
  assert.ok(!tools.some((t: any) => /mounjaro/.test(t.name)));
  for (const t of tools) assert.doesNotMatch(t.description, /Mounjaro/, t.name);
  const refused = await mcp('tools/call', { name: 'recomp_get_mounjaro', arguments: {} });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not enabled/);
  const ctx = JSON.parse((await mcp('tools/call', { name: 'recomp_get_dinner_context', arguments: { date: '2026-12-02' } })).content[0].text);
  assert.equal(ctx.mounjaro, undefined);
  assert.deepEqual(ctx.supplements, []);
  assert.doesNotMatch((await mcp('initialize', { protocolVersion: '2025-03-26' })).instructions, /Mounjaro/);
  for (const name of ['plan-dinner', 'weekly-review', 'gym-progression-check']) {
    const p = await mcp('prompts/get', { name });
    assert.doesNotMatch(p.messages[0].content.text, /Mounjaro|recomp_get_mounjaro/, name);
  }

  // Back on: the shot logged earlier is still there.
  await admin('PATCH', `/api/admin/users/${kimId}`, { mounjaroEnabled: true });
  assert.equal((await kim('GET', '/api/mounjaro')).data.logs.length, 1);
  assert.match((await mcp('initialize', { protocolVersion: '2025-03-26' })).instructions, /Mounjaro/);
});

test('progress photos are per account: another account can neither list nor fetch, edit or delete them', async () => {
  const ip = { 'x-test-ip': '203.0.113.21' };
  const signIn = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN, ...ip }, body: JSON.stringify({ identifier: 'admin', password: 'dev' }) });
  assert.equal(signIn.status, 200);
  const admin = client(srv.base, signIn.headers.get('set-cookie')!.split(';')[0]!);
  /** A new account through its invite link → its API client and id. */
  const account = async (username: string) => {
    const made = await admin('POST', '/api/admin/users', { username, displayName: username, sendEmail: false });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const token = new URL(made.data.inviteUrl).pathname.split('/')[2];
    const r = await fetch(srv.base + '/auth/invite/' + token, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN, ...ip }, body: JSON.stringify({ password: `${username}pass1234`, confirm: `${username}pass1234` }) });
    assert.equal(r.status, 200, await r.clone().text());
    const call = client(srv.base, r.headers.get('set-cookie')!.split(';')[0]!);
    return { call, id: (await call('GET', '/api/me')).data.id as number };
  };
  const a = await account('photoa');
  const b = await account('photob');
  const jpeg = (tag: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`jpeg-of-${tag}`)]);

  const up = await a.call('POST', '/api/photos', { date: '2026-12-01', pose: 'front', data: jpeg('a').toString('base64') });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const photoId = up.data.id;
  assert.ok(fs.existsSync(path.join(dir, 'photos', String(a.id), up.data.filename)), "stored in the account's own photo folder");
  assert.equal((await a.call('GET', '/api/photos')).data.photos.length, 1);

  // B sees nothing and every address of A's photo answers 404.
  assert.deepEqual((await b.call('GET', '/api/photos')).data.photos, []);
  assert.equal((await b.call('GET', `/api/photos/${photoId}/file`)).status, 404);
  assert.equal((await b.call('PATCH', `/api/photos/${photoId}`, { notes: 'mine now' })).status, 404);
  assert.equal((await b.call('DELETE', `/api/photos/${photoId}`)).status, 404);
  // The owner (admin) doesn't see it either, even though the owner's photo folder is the parent folder.
  assert.ok(!(await admin('GET', '/api/photos')).data.photos.some((p: any) => p.filename === up.data.filename));

  // B's own first photo gets the same id in B's database, and each account gets its own bytes back.
  const upB = await b.call('POST', '/api/photos', { date: '2026-12-01', pose: 'front', data: jpeg('b').toString('base64') });
  assert.equal(upB.data.id, photoId);
  const fileOf = async (cookieCall: typeof a.call) => {
    const r = await cookieCall('GET', `/api/photos/${photoId}/file`);
    assert.equal(r.status, 200);
    return String(r.data);
  };
  assert.match(await fileOf(a.call), /jpeg-of-a/);
  assert.match(await fileOf(b.call), /jpeg-of-b/);
  // A's photo survived B's failed delete.
  assert.equal((await a.call('GET', '/api/photos')).data.photos[0].notes, '');

  // Same isolation over MCP: each account's personal token sees only its own photo bytes.
  const tokA = (await a.call('POST', '/api/me/mcp-tokens', { label: 'A' })).data.token;
  const tokB = (await b.call('POST', '/api/me/mcp-tokens', { label: 'B' })).data.token;
  const mcpPhoto = async (tok: string, id: number) => {
    const r = await fetch(srv.base + '/api/mcp', { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...ip }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recomp_get_photo', arguments: { id } } }) });
    return ((await r.json()) as any).result;
  };
  const resA = await mcpPhoto(tokA, photoId);
  const resB = await mcpPhoto(tokB, photoId);
  assert.match(Buffer.from(resA.content[1].data, 'base64').toString('utf8'), /jpeg-of-a/);
  assert.match(Buffer.from(resB.content[1].data, 'base64').toString('utf8'), /jpeg-of-b/);
});

test('photos on a shared phone: the same id in two accounts has its own address, and a kept copy never crosses over', async () => {
  const signIn = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN, 'x-test-ip': '203.0.113.10' }, body: JSON.stringify({ identifier: 'admin', password: 'dev' }) });
  const cookieA = signIn.headers.get('set-cookie')!.split(';')[0]!;
  const a = client(srv.base, cookieA);
  const made = await a('POST', '/api/admin/users', { username: 'lee', displayName: 'Lee', sendEmail: false });
  const token = new URL(made.data.inviteUrl).pathname.split('/')[2];
  const joined = await fetch(srv.base + '/auth/invite/' + token, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ password: 'leepass1234', confirm: 'leepass1234' }) });
  const cookieB = joined.headers.get('set-cookie')!.split(';')[0]!;
  const b = client(srv.base, cookieB);
  const jpeg = (fill: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, fill)]);
  const pa = (await a('POST', '/api/photos', { date: '2026-12-01', data: jpeg(1).toString('base64') })).data;
  const pb = (await b('POST', '/api/photos', { date: '2026-12-01', data: jpeg(2).toString('base64') })).data;
  assert.equal(pa.id, pb.id, 'ids count from 1 in both');
  assert.notEqual(pa.url, pb.url);
  const mine = await fetch(srv.base + pa.url, { headers: { Cookie: cookieA } });
  const etag = mine.headers.get('etag')!;
  assert.deepEqual(Buffer.from(await mine.arrayBuffer()), jpeg(1));
  // The other account asking with this copy in hand gets its own photo in full, not "unchanged".
  const other = await fetch(srv.base + pb.url, { headers: { Cookie: cookieB, 'If-None-Match': etag } });
  assert.equal(other.status, 200);
  assert.deepEqual(Buffer.from(await other.arrayBuffer()), jpeg(2));
  // A small copy made from A's photo, sent after B signed in on this phone: refused, B's photo has the same id.
  const v = new URL(pa.url, srv.base).searchParams.get('v');
  assert.equal((await b('PUT', `/api/photos/${pb.id}/preview`, { version: v, data: jpeg(1).toString('base64') })).status, 409);
  assert.equal((await b('GET', '/api/photos')).data.photos[0].previewUrl, null);
  await a('DELETE', `/api/photos/${pa.id}`);
  assert.equal((await fetch(srv.base + pa.url, { headers: { Cookie: cookieA, 'If-None-Match': etag } })).status, 404, 'deleted is gone');
});
