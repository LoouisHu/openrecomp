/** The first days of an invited account: the getting-started list, the numbers form and the common foods. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { client, login, startServer, TEST_ORIGIN, testEnv, type Server } from './helpers.ts';

testEnv();
const { STARTER_FOODS } = await import('../src/starter-foods.ts');
let srv: Server;
let admin: ReturnType<typeof client>;
before(async () => {
  srv = await startServer();
  admin = client(srv.base, await login(srv.base, 'dev'));
});
after(() => srv.close());

async function invited(username: string, extra: Record<string, unknown> = {}) {
  const made = await admin('POST', '/api/admin/users', { username, displayName: username, sendEmail: false });
  const token = new URL(made.data.inviteUrl).pathname.split('/')[2];
  assert.doesNotMatch(await (await fetch(made.data.inviteUrl.replace(/^https?:\/\/[^/]+/, srv.base))).text(), /name="(heightCm|weightKg)"/, 'a password is all it asks');
  const r = await fetch(`${srv.base}/auth/invite/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ password: 'a-long-password', confirm: 'a-long-password', ...extra }) });
  assert.equal(r.status, 200, await r.clone().text());
  return { id: made.data.user?.id as number, call: client(srv.base, r.headers.get('set-cookie')!.split(';')[0]!) };
}
const DAY = '2026-12-13';
const listOf = async (call: ReturnType<typeof client>) => (await call('GET', `/api/dashboard?date=${DAY}`)).data.firstDay;

test('getting started: ticks itself off step by step and goes away', async () => {
  assert.equal(await listOf(admin), null, 'the owner never gets it');
  const { call } = await invited('robin', { heightCm: 174, weightKg: 78.5 });
  let f = await listOf(call);
  assert.deepEqual([f.numbers, f.foods, f.meal, f.workout], [false, false, false, false]);
  assert.deepEqual([f.start.heightCm, f.start.weightKg], [174, 78.5], 'from the invite page');

  const saved = await call('POST', '/api/first-day', { date: DAY, weightKg: 78, targetWeightKg: 74, proteinTarget: 125, kcalTarget: 2100, bodyFatPct: 24 });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.firstDay.numbers, true);
  const s = (await call('GET', '/api/settings')).data;
  assert.deepEqual([s.heightCm, s.baselineWeightKg, s.baselineDate, s.targetWeightMin, s.targetWeightKg, s.targetWeightMax], [174, 78, DAY, 72, 74, 76]);
  assert.deepEqual([s.proteinMin, s.proteinTarget, s.proteinMax, s.kcalMin, s.kcalTarget, s.kcalMax, s.lowKcalThreshold], [105, 125, 145, 1900, 2100, 2300, 1500]);
  assert.deepEqual([s.targetLeanMassKg, s.targetBodyFatPct], [59.3, 19.9], 'keep the lean mass, reach the weight');
  const m = (await call('GET', `/api/metrics/${DAY}`)).data;
  assert.deepEqual([m.weightKg, m.bodyFatPct], [78, 24], 'also the first weigh-in');

  assert.equal((await call('POST', '/api/foods/starter', { names: ['Skyr, plain', 'Eggs'] })).data.added.length, 2);
  const again = (await call('POST', '/api/foods/starter', { names: ['Eggs', 'Banana'] })).data.added.map((x: any) => x.name);
  assert.deepEqual(again, ['Banana'], 'what is there already is left alone');
  assert.equal((await call('GET', '/api/foods/starter')).data.foods.filter((x: any) => x.inLibrary).length, 3);
  assert.equal((await call('POST', '/api/foods/starter', { names: ['Moon cheese'] })).status, 400);
  assert.equal((await call('POST', '/api/foods/starter', { names: [] })).status, 400);
  assert.equal((await admin('GET', '/api/foods/starter')).data.foods.some((x: any) => x.inLibrary), false, 'accounts stay separate');

  const foodId = (await call('GET', '/api/foods')).data.foods[0].id;
  await call('POST', '/api/food/log', { date: DAY, mealSlot: 'lunch', foodId });
  f = await listOf(call);
  assert.deepEqual([f.numbers, f.foods, f.meal, f.workout], [true, true, true, false]);
  await call('POST', '/api/workouts/sessions', { date: DAY });
  assert.equal(await listOf(call), null, 'done');
});

test('getting started: hide, checks, a higher target weight, and an earlier weigh-in stays', async () => {
  const { call } = await invited('sam');
  assert.equal((await listOf(call)).start.weightKg, null);
  const ok = { date: DAY, weightKg: 60, targetWeightKg: 64, proteinTarget: 120, kcalTarget: 900 };
  for (const bad of [{ weightKg: 20 }, { targetWeightKg: undefined }, { proteinTarget: 5 }, { kcalTarget: 100 }, { bodyFatPct: 90 }, { heightCm: 20 }]) assert.equal((await call('POST', '/api/first-day', { ...ok, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await listOf(call)).numbers, false, 'nothing saved by a refused form');
  await call('PUT', `/api/metrics/${DAY}`, { weightKg: 60.4 });
  assert.equal((await call('POST', '/api/first-day', ok)).status, 200);
  const s = (await call('GET', '/api/settings')).data;
  assert.deepEqual([s.targetBodyFatPct, s.targetLeanMassKg], [25, 48], 'gaining keeps the body fat %');
  assert.deepEqual([s.kcalMin, s.lowKcalThreshold], [800, 800], 'the floor never sits above the range');
  assert.equal((await call('GET', `/api/metrics/${DAY}`)).data.weightKg, 60.4);
  const unsure = (await call('POST', '/api/first-day', { date: DAY, weightKg: 60, targetWeightKg: 60, proteinTarget: null, kcalTarget: 2200 })).data.settings;
  assert.deepEqual([unsure.proteinMin, unsure.proteinTarget, unsure.proteinMax, unsure.kcalMin, unsure.kcalMax], [100, 120, 140, 2000, 2400], 'not sure yet: what was there stays, the ranges are made');
  assert.equal((await call('POST', '/api/first-day', { hide: true })).data.firstDay, null);
  assert.equal(await listOf(call), null);
});

test('common foods: unique, and the calories fit the macros', () => {
  assert.equal(new Set(STARTER_FOODS.map((f) => f.name.toLowerCase())).size, STARTER_FOODS.length);
  for (const f of STARTER_FOODS) {
    const fromMacros = f.proteinG * 4 + f.carbsG * 4 + f.fatG * 9;
    assert.ok(Math.abs(fromMacros - f.kcal) <= Math.max(15, f.kcal * 0.15), `${f.name}: ${f.kcal} kcal, macros say ${Math.round(fromMacros)}`);
  }
});
