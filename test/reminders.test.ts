/** Reminders: what is due when, who gets woken, and that a push says nothing about anyone. No push service is contacted. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { client, login, startServer, testEnv, type Server } from './helpers.ts';

testEnv();
const at = (hhmm: string, day = '2026-12-10') => Date.parse(`${day}T${hhmm}:00+01:00`);
const PHONE = 'https://fcm.googleapis.com/fcm/send/phone-1';
let srv: Server;
let call: ReturnType<typeof client>;
let r: typeof import('../src/reminders.ts');
let accounts: typeof import('../src/accounts.ts');
let runWithUserDb: typeof import('../src/db.ts').runWithUserDb;
let creatine: any;
const sent: { url: string; headers: Record<string, string> }[] = [];
let answer = 201;
const push = async (url: string, init: { headers: Record<string, string> }) => (sent.push({ url, headers: init.headers }), { status: answer });
const owner = () => accounts.getPrimaryAdmin();

before(async () => {
  srv = await startServer();
  call = client(srv.base, await login(srv.base, 'dev'));
  r = await import('../src/reminders.ts');
  accounts = await import('../src/accounts.ts');
  ({ runWithUserDb } = await import('../src/db.ts'));
  for (const s of (await call('GET', '/api/supplements')).data.items) await call('POST', `/api/supplements/${s.id}/archive`);
  creatine = (await call('POST', '/api/supplements', { name: 'Creatine mono', doseAmount: 5, doseUnit: 'g', remindAfterHour: 18 })).data;
});
after(() => srv.close());

test('reminders: a phone is added, taken over by another account and removed; made-up addresses are refused', async () => {
  const { data } = await call('GET', '/api/reminders');
  assert.equal(Buffer.from(data.publicKey, 'base64url').length, 65);
  assert.equal(data.devices, 0);
  assert.deepEqual(data.planned, [{ what: 'Shot day', hour: 9 }, { what: 'Creatine mono', hour: 18 }]);
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x', 'https://a@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', '', null]) assert.equal((await call('POST', '/api/reminders/on', { endpoint })).status, 400, String(endpoint));
  assert.equal((await call('POST', '/api/reminders/on', { endpoint: PHONE })).data.devices, 1);
  assert.equal((await call('GET', `/api/reminders?endpoint=${encodeURIComponent(PHONE)}`)).data.on, true);
  assert.equal((await call('GET', '/api/reminders')).data.publicKey, data.publicKey, 'the key stays the same');
  const kim = accounts.createUser({ username: 'kim', displayName: 'Kim', password: 'long enough' } as any);
  r.addDevice(kim, PHONE);
  assert.equal((await call('GET', `/api/reminders?endpoint=${encodeURIComponent(PHONE)}`)).data.on, false);
  assert.equal((await call('POST', '/api/reminders/due', { endpoint: PHONE })).status, 409, 'never the reminders of whoever is signed in now');
  r.removeDevice(owner(), PHONE);
  assert.equal(r.status(kim, PHONE).on, true, 'someone else cannot switch it off');
  await call('POST', '/api/reminders/on', { endpoint: PHONE });
  assert.equal(r.status(kim, PHONE).on, false);
});

test('reminders: woken once, after the hour, and only when it is not ticked', async () => {
  assert.equal(await r.sendDue(push, at('17:59')), 0);
  assert.equal(await r.sendDue(push, at('18:00')), 1);
  assert.equal(await r.sendDue(push, at('18:01')), 0, 'once a day');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, PHONE);
  const shown = r.dueFor.bind(null, owner(), PHONE);
  const { date, reminders } = runWithUserDb(owner(), () => shown(at('18:00')));
  assert.equal(date, '2026-12-10');
  assert.deepEqual(reminders.map((x) => [x.title, x.body]), [['Not ticked yet: Creatine mono', 'Creatine mono 5 g']]);
  // "Taken" on the notification is the normal tick.
  await call('PUT', '/api/supplements/log', { date, ...reminders[0]!.slots[0], taken: true });
  assert.deepEqual(runWithUserDb(owner(), () => shown(at('18:05'))).reminders, []);
  assert.equal(await r.sendDue(push, at('18:00', '2026-12-11')), 1, 'the next day again');
  await call('PUT', '/api/supplements/log', { date: '2026-12-12', supplementId: creatine.id, taken: true });
  assert.equal(await r.sendDue(push, at('20:00', '2026-12-12')), 0, 'already ticked');
});

test('reminders: the push is empty and signed for that push service only', () => {
  const { headers } = sent[0]!;
  assert.equal(headers['Content-Length'], '0');
  const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.Authorization!)!;
  const [head, claims, signature] = t!.split('.') as [string, string, string];
  const raw = Buffer.from(k!, 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  const c = JSON.parse(Buffer.from(claims, 'base64url').toString());
  assert.equal(c.aud, 'https://fcm.googleapis.com');
  assert.ok(c.exp > at('18:00') / 1000 && c.exp <= at('18:00') / 1000 + 86_400);
  assert.ok(!JSON.stringify([headers, c]).toLowerCase().includes('creatine'));
});

test('reminders: a failed push is tried again later; a phone that is gone is forgotten', async () => {
  answer = 503;
  assert.equal(await r.sendDue(push, at('18:00', '2026-12-13')), 0);
  answer = 201;
  assert.equal(await r.sendDue(push, at('18:01', '2026-12-13')), 0, 'not every minute');
  assert.equal(await r.sendDue(push, at('18:06', '2026-12-13')), 1);
  answer = 410;
  assert.equal(await r.sendDue(push, at('18:00', '2026-12-14')), 0);
  assert.equal(r.status(owner(), PHONE).devices, 0);
  answer = 201;
});

test('reminders: shot day is announced in the morning of the seventh day, not every day after', async () => {
  await call('POST', '/api/reminders/on', { endpoint: PHONE });
  const shot = await call('POST', '/api/mounjaro', { injectedAt: '2026-12-15', doseMg: 5 });
  assert.equal(shot.status, 201);
  const titles = (t: number) => runWithUserDb(owner(), () => r.due(t)).reminders.map((x) => x.title);
  assert.deepEqual(titles(at('08:59', '2026-12-22')), []);
  assert.deepEqual(titles(at('09:00', '2026-12-22')), ['Shot day']);
  assert.deepEqual(titles(at('09:00', '2026-12-23')), []);
});

test('reminders: everyone picks the hour for shot day, or none; it is not there without Mounjaro', async () => {
  const day = '2026-12-22';
  const titles = (hhmm: string) => runWithUserDb(owner(), () => r.due(at(hhmm, day))).reminders.map((x) => x.title);
  assert.equal((await call('GET', '/api/reminders')).data.shotHour, 9);
  assert.deepEqual((await call('PATCH', '/api/reminders', { shotHour: 6 })).data, { shotHour: 6, proteinHour: null });
  assert.deepEqual([titles('05:59'), titles('06:00')], [[], ['Shot day']]);
  assert.deepEqual((await call('GET', '/api/reminders')).data.planned[0], { what: 'Shot day', hour: 6 });
  sent.length = 0;
  assert.equal(await r.sendDue(push, at('06:00', day)), 1);
  assert.equal(sent[0]!.headers.TTL, String(12 * 3600), 'a phone that is still off gets it later');
  assert.equal(await r.sendDue(push, at('09:00', day)), 0, 'once');
  assert.equal(await r.sendDue(push, at('18:00', day)), 1, 'creatine');
  assert.equal(sent[1]!.headers.TTL, String(3 * 3600));

  assert.equal((await call('PATCH', '/api/reminders', { shotHour: null })).data.shotHour, null);
  assert.deepEqual(titles('09:00'), []);
  assert.deepEqual((await call('GET', '/api/reminders')).data.planned.map((x: any) => x.what), ['Creatine mono']);
  for (const shotHour of [24, -1, 6.5, 'six', undefined]) assert.equal((await call('PATCH', '/api/reminders', { shotHour })).status, 400, String(shotHour));
  await call('PATCH', '/api/reminders', { shotHour: 0 });
  assert.deepEqual(titles('00:00'), ['Shot day']);
  assert.equal('shotHour' in (await call('GET', '/api/settings')).data || 'shotReminderHour' in (await call('GET', '/api/settings')).data, false);

  const kim = accounts.getUserByIdentifier('kim')!;
  runWithUserDb(kim, () => {
    assert.equal('shotHour' in r.status(kim, null), false);
    assert.throws(() => r.setHours({ shotHour: 6 }), /not enabled/);
  });
  accounts.updateUser(kim.id, { mounjaroEnabled: true });
  const withIt = accounts.getUserById(kim.id)!;
  assert.equal(runWithUserDb(withIt, () => r.status(withIt, null)).shotHour, 9, 'an hour of their own');
  await call('PATCH', '/api/reminders', { shotHour: 9 });
});

test('reminders: an existing account keeps 9:00 for shot day, the owner gets 6:00, and nothing else in the settings changes', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../src/db.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recomp-shot-'));
  fs.mkdirSync(path.join(dir, 'users'));
  const hour = (file: string) => {
    const d = new DatabaseSync(path.join(dir, file));
    migrate(d, 8);
    const cols = (d.prepare('PRAGMA table_info(settings)').all() as { name: string; notnull: number; dflt_value: unknown; type: string }[]).filter((c) => c.name === 'id' || (c.notnull && c.dflt_value == null));
    d.prepare(`INSERT INTO settings (${cols.map((c) => c.name).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => (c.name === 'creatine_mode' ? 'single_5g' : 1)));
    const old = d.prepare('SELECT * FROM settings').get()!;
    migrate(d);
    const { shot_reminder_hour, protein_reminder_hour, glp1_medication, ...rest } = d.prepare('SELECT * FROM settings').get()!;
    assert.equal(protein_reminder_hour, null);
    assert.equal(glp1_medication, 'Mounjaro');
    assert.deepEqual(rest, { ...old });
    d.close();
    return shot_reminder_hour;
  };
  assert.deepEqual([hour('recomp.db'), hour('users/2.db'), hour('users/13.db')], [6, 9, 9]);
  fs.rmSync(dir, { recursive: true });
});

test('reminders: an evening short of protein, only when asked for and only for someone who logs food', async () => {
  const day = '2026-12-28';
  const find = (hhmm: string, d = day) => runWithUserDb(owner(), () => r.due(at(hhmm, d))).reminders.find((x) => x.tag === 'protein');
  const { proteinMin } = (await call('GET', '/api/settings')).data;
  assert.equal((await call('GET', '/api/reminders')).data.proteinHour, null);
  const eat = async (proteinG: number, date = day) => (await call('POST', '/api/food/log', { date, mealSlot: 'lunch', label: `Skyr ${proteinG}`, kcal: 200, proteinG, servings: 1 })).data.id;
  const lunch = await eat(60);
  assert.equal(find('23:00'), undefined, 'not before you pick an hour');
  assert.equal((await call('PATCH', '/api/reminders', { proteinHour: 19 })).data.proteinHour, 19);
  assert.equal(find('18:59'), undefined);
  assert.equal(find('19:00')!.title, `${proteinMin - 60} g protein to go today`);
  assert.match(find('19:00')!.body, new RegExp(`^60 of at least ${proteinMin} g so far\\. Quick: .*Skyr 60 \\(`));
  assert.ok((await call('GET', '/api/reminders')).data.planned.some((x: any) => x.what === 'Protein' && x.hour === 19));
  const enough = await eat(proteinMin - 62);
  assert.equal(find('19:00'), undefined, 'two grams short is close enough');
  await call('DELETE', `/api/food/log/${enough}`);
  assert.match(find('19:00', '2026-12-30')!.body, /^0 of/, 'nothing logged today, but yesterday or the day before');
  assert.equal(find('19:00', '2026-12-31'), undefined, 'whoever stopped logging is left alone');
  await call('DELETE', `/api/food/log/${lunch}`);
  assert.equal((await call('PATCH', '/api/reminders', {})).status, 400);
  assert.equal((await call('PATCH', '/api/reminders', { proteinHour: null })).data.proteinHour, null);
});

test('reminders: a test shows one, once', async () => {
  const now = Date.now();
  assert.deepEqual(await r.sendTest(owner(), PHONE, push, now), { sent: true });
  const show = () => runWithUserDb(owner(), () => r.dueFor(owner(), PHONE, now + 1000)).reminders.filter((x) => x.tag === 'test').length;
  assert.deepEqual([show(), show()], [1, 0]);
});
