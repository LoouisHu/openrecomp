/** The Progress tab end to end: what changed since the start, fat against lean mass, and every month. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { client, login, startServer, testEnv, type Server } from './helpers.ts';

testEnv();
const TODAY = '2026-12-15';
let srv: Server;
let call: ReturnType<typeof client>;
before(async () => {
  srv = await startServer();
  call = client(srv.base, await login(srv.base, 'dev'));
});
after(() => srv.close());
const page = async (range = 'all') => (await call('GET', `/api/progress?range=${range}&date=${TODAY}`)).data;
const log = async (date: string, body: Record<string, unknown>) => assert.equal((await call('PUT', `/api/metrics/${date}`, body)).status, 200);

test('progress: empty at first, then weight, waist, fat and lean mass since the start', async () => {
  await call('PATCH', '/api/settings', { baselineDate: null });
  const empty = await page();
  assert.deepEqual([empty.weight, empty.waist, empty.composition, empty.measured, empty.months], [null, null, null, 0, []]);

  await call('PATCH', '/api/settings', { baselineDate: '2026-10-01', baselineWeightKg: 100, baselineBodyFatPct: 30, baselineWaistCm: 110 });
  assert.equal((await page()).measured, 1, 'the start in Settings counts');
  await log('2026-10-20', { weightKg: 98, waistCm: 108 });
  await log('2026-11-10', { weightKg: 96, bodyFatPct: 28.5, steps: 6000 });
  await log('2026-11-12', { weightKg: 95, steps: 8000 });
  await log('2026-12-10', { weightKg: 92, bodyFatPct: 25 });
  await log('2026-12-14', { weightKg: 91, waistCm: 101.5, steps: 5000 });
  await log(TODAY, { steps: 100 });
  const p = await page();
  assert.deepEqual([p.weight.from.value, p.weight.to.value, p.weight.change], [100, 91.5, -8.5]);
  assert.deepEqual([p.waist.from.value, p.waist.to.value, p.waist.change], [110, 101.5, -8.5]);
  // 100 kg at 30% → 92 kg at 25%: the lighter day after the last measurement does not count as lost muscle.
  assert.deepEqual([p.composition.from.date, p.composition.to.date, p.composition.fatKg, p.composition.leanKg, p.composition.fromSettings], ['2026-10-01', '2026-12-10', -7, -1, true]);

  const month = await page('30d');
  assert.deepEqual([month.composition.from.date, month.composition.fromSettings, month.weight.from.date], ['2026-11-10', false, '2026-11-12']);
});

test('progress: every month with averages, the last measurements and the change', async () => {
  await call('POST', '/api/food/log', { date: '2026-11-10', mealSlot: 'lunch', label: 'Rice', kcal: 1000, proteinG: 100 });
  await call('POST', '/api/food/log', { date: '2026-11-12', mealSlot: 'lunch', label: 'Rice', kcal: 2000, proteinG: 140 });
  await call('POST', '/api/food/log', { date: TODAY, mealSlot: 'lunch', label: 'Rice', kcal: 300, proteinG: 10 });
  const s = await call('POST', '/api/workouts/sessions', { date: '2026-11-12' });
  await call('PATCH', `/api/workouts/sessions/${s.data.session.id}`, { completed: true });
  const { months } = await page();
  assert.deepEqual(months, [
    { month: '2026-12', weightKg: 91.5, weightChangeKg: -4, waistCm: 101.5, bodyFatPct: 25, stepsAvg: 5000, kcalAvg: null, proteinAvg: null, workouts: 0 },
    { month: '2026-11', weightKg: 95.5, weightChangeKg: -2.5, waistCm: null, bodyFatPct: 28.5, stepsAvg: 7000, kcalAvg: 1500, proteinAvg: 120, workouts: 1 },
    { month: '2026-10', weightKg: 98, weightChangeKg: null, waistCm: 108, bodyFatPct: null, stepsAvg: null, kcalAvg: null, proteinAvg: null, workouts: 0 },
  ]);
});

test('progress: the example numbers of a new account are no measurement, and the page is served', async () => {
  await call('PATCH', '/api/settings', { baselineDate: '2026-10-01', baselineWeightKg: 100, baselineBodyFatPct: 25 });
  const p = await page();
  assert.deepEqual([p.measured, p.composition.from.date, p.weight.from.value], [2, '2026-11-10', 100]);
  assert.equal((await call('GET', '/progress')).status, 200);
});

test('tape measurements: any part on any day, corrected or taken away, with the change since the start', async () => {
  const put = (date: string, body: unknown) => call('PUT', `/api/measurements/${date}`, body);
  assert.deepEqual((await page()).tape, []);
  await call('PATCH', '/api/settings', { baselineDate: '2026-10-01' });
  assert.equal((await put('2026-10-03', { chest: 100, upperArm: 34.5, waist: 109 })).status, 200);
  await put('2026-11-14', { chest: 101.25, thigh: 58 });
  const day = (await put('2026-12-12', { chest: 102.5, upperArm: 36 })).data;
  assert.deepEqual([day.values.chest, day.values.thigh, day.last.chest, day.last.thigh, day.last.calf], [102.5, null, { date: '2026-11-14', value: 101.25 }, { date: '2026-11-14', value: 58 }, null]);

  // The waist is the one of the daily log.
  assert.equal((await call('GET', '/api/metrics/2026-10-03')).data.waistCm, 109);
  await log('2026-10-03', { weightKg: 99 });
  await put('2026-10-03', { waist: 108.5 });
  const m = (await call('GET', '/api/metrics/2026-10-03')).data;
  assert.deepEqual([m.waistCm, m.weightKg], [108.5, 99], 'and the weight of that day stays');

  let tape = (await page()).tape;
  assert.deepEqual(tape.map((t: any) => [t.part, t.last.value, t.change]), [
    ['chest', 102.5, { from: '2026-10-03', cm: 2.5 }],
    ['upperArm', 36, { from: '2026-10-03', cm: 1.5 }],
    ['thigh', 58, null],
  ]);
  tape = (await page('30d')).tape;
  assert.deepEqual(tape[0].change, { from: '2026-11-14', cm: 1.3 }, 'a shorter period counts from the last time before it');

  await put('2026-12-12', { chest: null });
  assert.equal((await page()).tape[0].last.value, 101.25);
  assert.match((await put('2026-12-12', { chest: 1025 })).data.error, /chest/);
  assert.match((await put('2026-12-12', { biceps: 36 })).data.error, /unknown measurement/);
  assert.match(await (await fetch(`${srv.base}/api/export?format=csv&table=body_measurements`, { headers: { Cookie: await login(srv.base, 'dev') } })).text(), /2026-10-03,upperArm,34.5/);
});
