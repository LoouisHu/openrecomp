/** The day kept on the phone (static/js/day-store.js) against a real server: what it works out itself must be what the server says later. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { client, login, startServer, TEST_ORIGIN, testEnv, type Server } from './helpers.ts';

testEnv();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let srv: Server;
let call: ReturnType<typeof client>;
let api: any;
let outbox: any;
let day = '';
/** 'ok'; 'down': nothing leaves the phone; 'mute': the server does the work but its answer is lost. */
let signal: 'ok' | 'down' | 'mute' = 'ok';
let fromPhone = false;
const store = new Map<string, string>();
const foods: Record<string, number> = {};
let mealId = 0;

before(async () => {
  srv = await startServer();
  const cookie = await login(srv.base, 'dev');
  call = client(srv.base, cookie);
  const realFetch = globalThis.fetch;
  const g = globalThis as Record<string, unknown>;
  g.localStorage = new Proxy({} as Record<string, unknown>, {
    get: (_, k) => (k === 'getItem' ? (n: string) => store.get(n) ?? null : k === 'setItem' ? (n: string, v: string) => void store.set(n, String(v)) : k === 'removeItem' ? (n: string) => void store.delete(n) : store.get(String(k))),
    ownKeys: () => [...store.keys()],
    getOwnPropertyDescriptor: (_, k) => (store.has(String(k)) ? { enumerable: true, configurable: true, value: store.get(String(k)) } : undefined),
  });
  const tab = new Map<string, string>();
  Object.defineProperty(g, 'sessionStorage', { configurable: true, value: { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => void tab.set(k, v) } });
  g.fetch = async (url: string, init: RequestInit) => {
    if (!url.startsWith('/')) return realFetch(url, init);
    if (signal === 'down') throw new TypeError('Failed to fetch');
    const r = await realFetch(srv.base + url, { ...init, headers: { ...(init.headers as Record<string, string>), Cookie: cookie, Origin: TEST_ORIGIN } });
    if (signal === 'mute' && init.method !== 'GET') {
      await r.arrayBuffer();
      throw new TypeError('Failed to fetch');
    }
    return r;
  };
  api = await import(path.join(ROOT, 'static/js/api.js'));
  outbox = await import(path.join(ROOT, 'static/js/outbox.js'));
  const days = await import(path.join(ROOT, 'static/js/day-store.js'));
  day = api.today();
  for (const [name, kcal, proteinG] of [['Skyr', 62.5, 11.1], ['Oats', 187, 6.7], ['Chicken', 165, 31]] as const) foods[name] = (await call('POST', '/api/foods', { name, servingLabel: '100 g', servingGrams: 100, kcal, proteinG, carbsG: 3.3, fatG: 1.2 })).data.id;
  mealId = (await call('POST', '/api/saved-meals', { name: 'Breakfast bowl', items: [{ foodId: foods.Skyr, servings: 2.5 }, { foodId: foods.Oats, servings: 0.5 }] })).data.id;
  await call('POST', '/api/supplements', { name: 'Creatine', kind: 'supplement', doseAmount: 5, doseUnit: 'g' });
  await call('PUT', `/api/metrics/${api.addDays(day, -1)}`, { weightKg: 88.4 });
  outbox.startOutbox(1);
  days.startDayStore(1);
  days.onDaySource((v: boolean) => (fromPhone = v));
});
after(() => srv.close());

const pages = () => [`/api/dashboard?date=${day}&hour=13&range=30d`, `/api/food?date=${day}`, `/api/hydration?date=${day}`, `/api/metrics/${day}`, `/api/metrics?range=14d&date=${day}`, `/api/supplements/day?date=${day}`];
const openAll = async () => Object.fromEntries(await Promise.all(pages().map(async (p) => [p.split('?')[0]!, await api.get(p)])));
/** What the screens show, without the parts only the server works out. */
const shown = (d: any) => ({
  food: d['/api/food'].slots.map((s: any) => [s.slot, s.totals, s.entries.map((e: any) => [e.label, e.servings, e.kcal, e.proteinG, e.carbsG, e.fatG, e.foodId, e.savedMealId])]),
  totals: d['/api/food'].totals,
  remaining: d['/api/food'].remaining,
  today: d['/api/dashboard'].today,
  water: [d['/api/dashboard'].hydration, d['/api/hydration']].map((h: any) => [h.totalMl, h.progress, h.remainingMl, h.byType, h.entries.map((e: any) => [e.drinkType, e.amountMl, e.label])]),
  ticks: [d['/api/dashboard'].supplements.items, d['/api/supplements/day'].items].map((l: any) => l.map((i: any) => i.slots.map((s: any) => s.taken))),
  measures: [d['/api/dashboard'].metrics, d['/api/metrics'].today, d[`/api/metrics/${day}`]].map((m: any) => [m.weightKg, m.steps, m.waistCm]),
  weight: [d['/api/dashboard'].body.latest.weightKg, d['/api/dashboard'].body.latest.avg7, d['/api/metrics'].status.latest.avg7],
  nudges: d['/api/dashboard'].nudges.filter((n: any) => /^protein/.test(n.id)).map((n: any) => [n.id, n.title, n.message]),
});
const sync = async () => {
  signal = 'ok';
  outbox.startOutbox(1);
  // A try that began without signal may still be ending.
  for (let i = 0; i < 20 && !(await outbox.settled(1000)); i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(outbox.pending(), 0);
};
beforeEach(() => {
  signal = 'ok';
});

test('a day without signal: every screen counts it right away, and the server agrees afterwards', async () => {
  await openAll();
  assert.equal(fromPhone, false);
  const supp = (await call('GET', `/api/supplements/day?date=${day}`)).data.items[0];
  signal = 'down';
  const skyr = await api.post('/api/food/log', { date: day, mealSlot: 'breakfast', foodId: foods.Skyr, servings: 2.5 });
  assert.ok(skyr.id < 0);
  assert.deepEqual([skyr.label, skyr.kcal, skyr.proteinG], ['Skyr', 156.3, 27.8]);
  const meal = await api.post(`/api/saved-meals/${mealId}/log`, { date: day, mealSlot: 'breakfast' });
  assert.equal(meal.logs.length, 2);
  await api.post('/api/food/log', { date: day, mealSlot: 'snack', label: 'Vending bar', kcal: 210, proteinG: 20, saveToLibrary: false });
  const wrong = await api.post('/api/food/log', { date: day, mealSlot: 'lunch', foodId: foods.Oats });
  await api.del(`/api/food/log/${wrong.id}`);
  await api.del(`/api/food/log/${meal.logs[1].id}`);
  await api.patch(`/api/food/log/${skyr.id}`, { servings: 3 });
  const water = await api.post('/api/hydration', { date: day, drinkType: 'water', amountMl: 500 });
  await api.post('/api/hydration', { date: day, drinkType: 'coffee', amountMl: 200, label: 'Flat white' });
  await api.del(`/api/hydration/${water.id}`);
  const tick = await api.put('/api/supplements/log', { date: day, supplementId: supp.id, slotId: supp.slots[0].id, taken: true });
  assert.equal(tick.item.slots[0].taken, true);
  await api.put(`/api/metrics/${day}`, { steps: 4000 });
  await api.put(`/api/metrics/${day}`, { weightKg: 87.9 });
  const phone = shown(await openAll());
  assert.equal(fromPhone, true);
  assert.equal(phone.today.totals.entries, 3);
  assert.equal((await call('GET', `/api/food?date=${day}`)).data.totals.entries, 0, 'nothing arrived yet');

  await sync();
  const server = shown(await openAll());
  assert.equal(fromPhone, false);
  assert.deepEqual(phone, server);
});

test('the shopping list in a shop without signal: tick, add, change, remove, clear', async () => {
  for (const [name, category] of [['Skyr', 'dairy'], ['Broccoli', 'produce'], ['Rice', 'pantry'], ['Eggs', 'dairy']]) await call('POST', '/api/shopping', { name, category });
  const list = async () => {
    const d = await api.get('/api/shopping');
    return { items: d.items.map((i: any) => [i.name, i.category, i.quantity, i.checked]), groups: d.groups.map((g: any) => [g.label, g.items.length]).sort(), remaining: d.remaining };
  };
  const ids = Object.fromEntries((await api.get('/api/shopping')).items.map((i: any) => [i.name, i.id]));
  signal = 'down';
  await api.patch(`/api/shopping/${ids.Skyr}`, { checked: true });
  await api.patch(`/api/shopping/${ids.Broccoli}`, { checked: true });
  await api.patch(`/api/shopping/${ids.Broccoli}`, { checked: false });
  await api.patch(`/api/shopping/${ids.Rice}`, { quantity: '2 kg' });
  await api.del(`/api/shopping/${ids.Eggs}`);
  const milk = await api.post('/api/shopping', { name: 'Milk', category: 'dairy', quantity: '' });
  await api.patch(`/api/shopping/${milk.id}`, { checked: true });
  assert.equal((await api.post('/api/shopping', { name: 'skyr', category: 'dairy', quantity: '3' })).id, ids.Skyr, 'the same item, unticked again');
  assert.deepEqual(await api.post('/api/shopping/clear-checked'), { removed: 1 });
  const phone = await list();
  assert.deepEqual(phone.items.map((i: any) => i[0]).sort(), ['Broccoli', 'Rice', 'Skyr']);
  await sync();
  assert.deepEqual(await list(), phone);
});

test('an answer that got lost: nothing is added twice', async () => {
  const before = (await openAll())['/api/food'].totals.entries;
  signal = 'mute';
  const log = await api.post('/api/food/log', { date: day, mealSlot: 'dinner', foodId: foods.Chicken, servings: 2 });
  assert.ok(log.id < 0);
  await api.post(`/api/saved-meals/${mealId}/log`, { date: day, mealSlot: 'dinner' });
  await sync();
  assert.equal((await openAll())['/api/food'].totals.entries, before + 3);
  // Its temporary id keeps working after it was sent (Undo in a toast that is still open).
  await api.del(`/api/food/log/${log.id}`);
  assert.equal(await outbox.settled(3000), true);
  assert.equal((await call('GET', `/api/food?date=${day}`)).data.totals.entries, before + 2);
});

test('what only the server can do, tried again after its answer got lost: done once', async () => {
  const yesterday = api.addDays(day, -1);
  await call('POST', '/api/food/log', { date: yesterday, mealSlot: 'snack', foodId: foods.Skyr, servings: 1 });
  const count = async () => (await call('GET', `/api/food?date=${day}`)).data.totals.entries;
  const before = await count();
  const copy = () => api.post('/api/food/copy-day', { fromDate: yesterday, toDate: day, mealSlot: 'snack' });
  signal = 'mute';
  await assert.rejects(copy(), /reach the server/);
  await assert.rejects(copy(), /reach the server/);
  signal = 'ok';
  assert.equal((await copy()).logs.length, 1);
  assert.equal(await count(), before + 1);
  await copy();
  assert.equal(await count(), before + 2, 'after an answer, doing it again is doing it again');

  // The pantry adds up what you put in it twice.
  const eggs = { name: 'Eggs', count: 6 };
  signal = 'mute';
  await assert.rejects(api.post('/api/pantry', eggs), /reach the server/);
  signal = 'ok';
  assert.equal((await api.post('/api/pantry', eggs)).count, 6);
  assert.equal((await api.post('/api/pantry', eggs)).count, 12);
  await sync();
});

test('a plate you usually eat, without signal', async () => {
  for (const n of [3, 4, 5]) for (const [food, servings] of [[foods.Oats, 1], [foods.Chicken, 1.5]]) await call('POST', '/api/food/log', { date: api.addDays(day, -n), mealSlot: 'lunch', foodId: food, servings });
  const page = (await openAll())['/api/food'];
  const plate = page.usual.find((u: any) => u.slot === 'lunch').meals.find((m: any) => m.foodIds.length === 2);
  const before = page.totals.entries;
  signal = 'down';
  const { logs } = await api.post('/api/food/copy-day', { fromDate: plate.fromDate, toDate: day, mealSlot: 'lunch' });
  assert.deepEqual(logs.map((l: any) => [l.label, l.servings, l.kcal]), [['Oats', 1, 187], ['Chicken', 1.5, 247.5]]);
  const phone = await openAll();
  assert.equal(phone['/api/food'].totals.entries, before + 2);
  await api.del(`/api/food/log/${logs[0].id}`); // Undo of one of them
  await sync();
  const server = await openAll();
  assert.equal(server['/api/food'].totals.entries, before + 1);
  assert.equal(server['/api/food'].slots.find((s: any) => s.slot === 'lunch').entries.at(-1).label, 'Chicken');
});

test('with signal the server answers, and the kept day follows', async () => {
  await openAll();
  const log = await api.post('/api/food/log', { date: day, mealSlot: 'lunch', foodId: foods.Chicken });
  assert.ok(log.id > 0);
  await assert.rejects(api.post('/api/food/log', { date: day, mealSlot: 'lunch', foodId: 999_999 }), (e: any) => e.status === 404);
  assert.equal(outbox.pending(), 0, 'a refusal is told, not kept');
  signal = 'down';
  const kept = (await openAll())['/api/food'];
  assert.ok(kept.slots.find((s: any) => s.slot === 'lunch').entries.some((e: any) => e.id === log.id));
  await assert.rejects(api.get(`/api/food?date=${api.addDays(day, -1)}`), (e: any) => e.status === 0, 'another day is not kept');
  await assert.rejects(api.post('/api/food/copy-day', { toDate: day }), (e: any) => e.status === 0, 'only the server can copy a day');
  await sync();
});

test('the next morning without signal: a fresh day with your own foods', async () => {
  await openAll();
  // Everything kept becomes yesterday's.
  for (const [k, v] of store) if (k.startsWith('recomp.day.')) store.set(k, JSON.stringify({ ...JSON.parse(v), date: api.addDays(day, -1) }));
  signal = 'down';
  const d = await openAll();
  assert.equal(d['/api/food'].totals.entries, 0);
  assert.ok(d['/api/food'].library.length >= 3);
  assert.ok(d['/api/food'].yesterday.totals.entries > 0);
  assert.equal(d['/api/food'].week.to, day, 'the week ends on the new day');
  assert.equal(d['/api/food'].week.days.at(-1).entries, 0);
  assert.equal(d['/api/dashboard'].today.totals.kcal, 0);
  assert.equal(d['/api/dashboard'].hydration.totalMl, 0);
  assert.equal(d['/api/dashboard'].metrics.weightKg, null);
  assert.ok(d['/api/dashboard'].supplements.items.every((i: any) => i.slots.every((s: any) => !s.taken)));
  const log = await api.post('/api/food/log', { date: day, mealSlot: 'breakfast', foodId: foods.Skyr });
  assert.equal((await api.get(pages()[0]!)).today.totals.entries, 1);
  await api.del(`/api/food/log/${log.id}`);
  await sync();
  // A copy of more than a week ago says nothing about today.
  for (const [k, v] of store) if (k.startsWith('recomp.day.')) store.set(k, JSON.stringify({ ...JSON.parse(v), date: api.addDays(day, -8) }));
  signal = 'down';
  await assert.rejects(api.get(pages()[1]!), (e: any) => e.status === 0);
});

test('a slow answer: the screen gets what the phone has, and hears about it when the answer is different', async () => {
  const days = await import(path.join(ROOT, 'static/js/day-store.js'));
  await sync();
  await openAll();
  let told = 0;
  days.onLateAnswer(() => told++);
  const quick = globalThis.fetch;
  globalThis.fetch = (async (u: any, i: any) => {
    const r = await quick(u, i);
    await new Promise((ok) => setTimeout(ok, 1100));
    return r;
  }) as typeof fetch;
  try {
    const url = `/api/hydration?date=${day}`;
    const same = await api.get(url);
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(told, 0, 'the same answer changes nothing');
    await call('POST', '/api/hydration', { date: day, drinkType: 'tea', amountMl: 250 }); // on another device
    assert.equal((await api.get(url)).totalMl, same.totalMl);
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(told, 1);
    await days.withoutAsking(async () => assert.equal((await api.get(url)).totalMl, same.totalMl + 250));
    // Logged while an older answer was still on its way: that answer no longer counts.
    const asked = api.get(url);
    const drink = api.post('/api/hydration', { date: day, drinkType: 'water', amountMl: 300 });
    await Promise.all([asked, drink]);
    await new Promise((r) => setTimeout(r, 600));
    await days.withoutAsking(async () => assert.equal((await api.get(url)).totalMl, same.totalMl + 550));
  } finally {
    globalThis.fetch = quick;
  }
});

test('quick taps on a slow connection: each one is on the phone at once, and they arrive in order', async () => {
  await sync();
  await openAll();
  const was = (await call('GET', `/api/hydration?date=${day}`)).data.totalMl;
  const quick = globalThis.fetch;
  // The first answer takes the longest, so without a queue the first number would win.
  let wait = 900;
  globalThis.fetch = (async (u: any, i: any) => {
    await new Promise((ok) => setTimeout(ok, (wait = wait / 3)));
    return quick(u, i);
  }) as typeof fetch;
  try {
    const taps = [500, 1000, 1500].map((steps) => api.put(`/api/metrics/${day}`, { steps }));
    const drinks = [1, 2].map(() => api.post('/api/hydration', { date: day, drinkType: 'water', amountMl: 250 }));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(outbox.pending(), 5, 'closing the app now loses nothing');
    assert.deepEqual((await Promise.all(taps)).map((m: any) => m.steps), [500, 1000, 1500]);
    await Promise.all(drinks);
  } finally {
    globalThis.fetch = quick;
  }
  assert.equal((await call('GET', `/api/metrics/${day}`)).data.steps, 1500);
  assert.equal((await call('GET', `/api/hydration?date=${day}`)).data.totalMl, was + 500);
  await assert.rejects(api.put(`/api/metrics/${day}`, { steps: -5 }), (e: any) => e.status === 400, 'a refusal still reaches the screen');
  assert.equal((await api.get(`/api/metrics/${day}`)).steps, 1500);
});

test('signing out forgets the kept day', async () => {
  const src = (await import('node:fs')).readFileSync(path.join(ROOT, 'static/login.js'), 'utf8');
  const re = new RegExp(/\/(\^recomp.+?)\/\.test\(k\)/.exec(src)![1]!);
  assert.ok(re.test('recomp.day.1.dashboard.30d') && re.test('recomp.gym.1.page'));
  assert.ok(!re.test('recomp.outbox.1'), 'changes not sent yet stay for their own account');
});
