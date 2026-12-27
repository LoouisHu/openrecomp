import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startServer, TEST_ORIGIN, testEnv, type Server } from './helpers.ts';

const TOKEN = 'mcp-token-mcp-token-mcp-token-mcp-token-00001';
testEnv({ RECOMP_MCP_TOKEN: TOKEN, RECOMP_BUILD: 'mcp123build', RECOMP_CLIENT_IP_HEADER: 'x-test-ip' });
const { config } = await import('../src/config.ts');
const { localDay, addDays } = await import('../src/time.ts');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY = '2026-12-10';

let srv: Server;
before(async () => {
  srv = await startServer();
});
after(() => srv.close());

let nextId = 1;
async function post(body: unknown, opts: { token?: string | null; ip?: string; headers?: Record<string, string> } = {}) {
  const token = opts.token === undefined ? TOKEN : opts.token;
  return fetch(srv.base + '/api/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'x-test-ip': opts.ip ?? '198.51.100.1',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...opts.headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function rpc(method: string, params?: unknown): Promise<any> {
  const r = await post({ jsonrpc: '2.0', id: nextId++, method, ...(params !== undefined ? { params } : {}) });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const data = (await r.json()) as any;
  assert.equal(data.jsonrpc, '2.0');
  return data;
}

/** tools/call → the parsed JSON of the text content (asserts no isError unless expected). */
async function call(name: string, args: Record<string, unknown> = {}, expectError = false): Promise<any> {
  const data = await rpc('tools/call', { name, arguments: args });
  assert.equal(data.error, undefined, JSON.stringify(data.error));
  assert.equal(data.result.content[0].type, 'text');
  assert.equal(!!data.result.isError, expectError, data.result.content[0].text);
  return JSON.parse(data.result.content[0].text);
}

/* ---------------- transport & auth ---------------- */

test('404 while RECOMP_MCP_TOKEN is unset', async () => {
  const saved = config.mcpToken;
  config.mcpToken = '';
  try {
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404);
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: null })).status, 404);
  } finally {
    config.mcpToken = saved;
  }
});

test('missing or wrong Bearer token → 401, then rate limited per address', async () => {
  const ip = '198.51.100.77';
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  const r = await post(ping, { token: null, ip });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('www-authenticate'), 'Bearer');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal((await post(ping, { token: 'nope', ip })).status, 401);
  assert.equal((await post(ping, { token: TOKEN.slice(0, -1) + 'X', ip })).status, 401);
  assert.equal((await post(ping, { token: TOKEN + 'X', ip })).status, 401);
  assert.equal((await post(ping, { ip, headers: { Authorization: `Basic ${TOKEN}` } })).status, 401);
  assert.equal((await post(ping, { token: TOKEN, ip })).status, 429, 'locked after 5 failures');
  assert.equal((await post(ping, { token: TOKEN, ip: '198.51.100.78' })).status, 200, 'other addresses fine');
});

test('a session cookie is not enough, and no Origin check applies to Bearer calls', async () => {
  const login = await fetch(srv.base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN }, body: JSON.stringify({ password: 'dev' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: null, ip: '198.51.100.90', headers: { Cookie: cookie, Origin: TEST_ORIGIN } })).status, 401);
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { headers: { Origin: 'https://elsewhere.example', 'Sec-Fetch-Site': 'cross-site' } })).status, 200);
});

test('GET and DELETE → 405 (stateless, POST only)', async () => {
  for (const method of ['GET', 'DELETE']) {
    const r = await fetch(srv.base + '/api/mcp', { method, headers: { Authorization: `Bearer ${TOKEN}` } });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'POST');
  }
});

test('initialize, notifications/initialized, ping, unknown method, bad JSON, batch', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.deepEqual(init.result.capabilities, { tools: {}, prompts: {} });
  assert.equal(init.result.serverInfo.name, 'recomp');
  assert.equal(init.result.serverInfo.version, 'mcp123build');
  assert.equal((await rpc('initialize', { protocolVersion: '2024-11-05' })).result.protocolVersion, '2024-11-05');
  assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-03-26');

  const n = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(n.status, 202);
  assert.equal(await n.text(), '');

  assert.deepEqual((await rpc('ping')).result, {});
  assert.equal((await rpc('nope/whatever')).error.code, -32601);

  const bad = await post('{not json');
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as any).error.code, -32700);

  const batch = await post([
    { jsonrpc: '2.0', id: 'a', method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 'b', method: 'tools/list' },
  ]);
  const answers = (await batch.json()) as any[];
  assert.deepEqual(
    answers.map((a) => a.id),
    ['a', 'b'],
  );
});

test('tools/list: 44 tools with schemas and annotations', async () => {
  const { result } = await rpc('tools/list');
  const names = result.tools.map((t: any) => t.name);
  assert.deepEqual(names, [
    'recomp_get_today',
    'recomp_get_dinner_context',
    'recomp_get_food_day',
    'recomp_list_foods',
    'recomp_list_saved_meals',
    'recomp_get_metrics',
    'recomp_get_workouts',
    'recomp_get_exercise_history',
    'recomp_get_mounjaro',
    'recomp_get_hydration',
    'recomp_get_shopping_list',
    'recomp_get_pantry',
    'recomp_get_weekly_checkin',
    'recomp_get_settings',
    'recomp_log_food',
    'recomp_log_saved_meal',
    'recomp_add_food',
    'recomp_create_saved_meal',
    'recomp_log_metrics',
    'recomp_log_mounjaro',
    'recomp_add_shopping_items',
    'recomp_toggle_shopping_item',
    'recomp_add_pantry_items',
    'recomp_use_pantry_item',
    'recomp_update_pantry_item',
    'recomp_update_settings',
    'recomp_update_exercise',
    'recomp_add_exercise',
    'recomp_update_food_log',
    'recomp_delete_food_log',
    'recomp_update_food',
    'recomp_update_saved_meal',
    'recomp_log_cardio',
    'recomp_generate_shopping_list',
    'recomp_log_hydration',
    'recomp_get_supplements',
    'recomp_log_supplement',
    'recomp_manage_supplement',
    'recomp_list_photos',
    'recomp_get_photo',
    'recomp_get_wearable',
    'recomp_list_workout_catalog',
    'recomp_apply_workout_schedule',
    'recomp_log_workout',
  ]);
  for (const t of result.tools) {
    assert.ok(t.description.length > 40, t.name);
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(typeof t.annotations.readOnlyHint, 'boolean');
    assert.equal(t.annotations.destructiveHint, t.name === 'recomp_delete_food_log', `${t.name}: only the delete tool is destructive`);
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
    assert.equal(t.annotations.readOnlyHint, t.name.startsWith('recomp_get_') || t.name.startsWith('recomp_list_'), t.name);
    assert.equal(t.run, undefined);
  }
  assert.deepEqual(result.tools.find((t: any) => t.name === 'recomp_log_food').inputSchema.required, ['mealSlot']);
  const del = result.tools.find((t: any) => t.name === 'recomp_delete_food_log').annotations;
  assert.deepEqual([del.readOnlyHint, del.destructiveHint, del.idempotentHint], [false, true, false]);
  for (const n of ['recomp_update_food_log', 'recomp_update_food', 'recomp_update_saved_meal', 'recomp_generate_shopping_list']) assert.equal(result.tools.find((t: any) => t.name === n).annotations.idempotentHint, true, n);
  assert.deepEqual(result.tools.find((t: any) => t.name === 'recomp_log_cardio').inputSchema.required, ['phase', 'modality', 'durationMin']);
  assert.deepEqual(result.tools.find((t: any) => t.name === 'recomp_get_exercise_history').inputSchema.required, ['exerciseName']);
  const us = result.tools.find((t: any) => t.name === 'recomp_update_settings').inputSchema.properties;
  assert.deepEqual(us.targetWeightKg, { type: 'number', minimum: 30, maximum: 300 });
  assert.deepEqual(us.kcalTarget, { type: 'integer', minimum: 800, maximum: 6000 });
  assert.equal(us.creatineMode, undefined, 'supplements are set up with recomp_manage_supplement');
  const lm = result.tools.find((t: any) => t.name === 'recomp_log_metrics').inputSchema.properties;
  for (const k of ['creatineAm', 'creatinePm', 'magnesium', 'electrolytes', 'vitaminD3']) assert.equal(lm[k], undefined, k);
  assert.deepEqual(result.tools.find((t: any) => t.name === 'recomp_manage_supplement').inputSchema.required, ['action']);
  assert.deepEqual(us.baselineWaistCm.type, ['number', 'null']);
  assert.equal(us.updatedAt, undefined, 'not settable');
});

test('tools/call: unknown tool → -32602; bad arguments → isError', async () => {
  assert.equal((await rpc('tools/call', { name: 'recomp_drop_tables', arguments: {} })).error.code, -32602);
  assert.equal((await rpc('tools/call', { name: 'recomp_get_today', arguments: [] })).error.code, -32602);
  assert.match((await call('recomp_get_today', { date: '13-12-2026' }, true)).error, /date/);
  assert.match((await call('recomp_get_today', { hour: 25 }, true)).error, /hour/);
  assert.match((await call('recomp_get_today', { colour: 'red' }, true)).error, /unknown argument/);
  assert.match((await call('recomp_log_food', { label: 'x', kcal: 1 }, true)).error, /mealSlot/);
  assert.match((await call('recomp_log_food', { mealSlot: 'brunch', label: 'x' }, true)).error, /mealSlot/);
  assert.match((await call('recomp_toggle_shopping_item', { id: 99999 }, true)).error, /no such/);
  assert.match((await call('recomp_get_metrics', { range: '7y' }, true)).error, /range/);
});

/* ---------------- read tools on a fresh database ---------------- */

test('read tools on an empty database', async () => {
  const s = await call('recomp_get_settings');
  assert.deepEqual([s.kcalMin, s.kcalTarget, s.kcalMax, s.proteinTarget, s.lowKcalThreshold], [1800, 2000, 2200, 130, 1500]);
  assert.equal(s.timeZone, 'Europe/Amsterdam');
  assert.deepEqual(s.baselineComposition, { leanMassKg: 60, fatMassKg: 20 });

  const t = await call('recomp_get_today');
  assert.equal(t.hydration.quick, undefined, 'the one-tap drinks are for the page only');
  assert.equal(t.date, localDay(), "defaults to today in the user's time zone");
  assert.ok(Number.isInteger(t.hour) && t.hour >= 0 && t.hour <= 23);
  assert.equal(t.body.series, undefined, 'chart series left out');

  const w = await call('recomp_get_workouts', { historyLimit: 3 });
  assert.equal(w.strength, undefined, 'the answer keeps its shape');
  assert.equal(w.next.code, 'A');
  assert.deepEqual(w.templates.map((x: any) => x.code), ['A', 'B']);
  assert.equal(w.templates[0].exercises[0].readyToProgress, false);
  assert.equal(w.activeSession, null);
  assert.deepEqual(w.history, []);

  assert.deepEqual(await call('recomp_get_shopping_list'), { remaining: 0, groups: [] });
  assert.deepEqual((await call('recomp_list_foods')).foods, []);
  assert.deepEqual((await call('recomp_list_saved_meals')).savedMeals, []);
});

/* ---------------- writes show up in reads ---------------- */

test('write tools mutate state and show up in the dinner context and dashboard', async () => {
  // Library and logging.
  const shake = (await call('recomp_add_food', { name: 'Whey shake', category: 'supplements', servingLabel: '1 scoop (30 g)', servingGrams: 30, kcal: 120, proteinG: 24, carbsG: 3, fatG: 1.5, isStaple: true })).food;
  assert.ok(shake.id > 0);
  assert.equal(shake.isStaple, true);
  assert.match((await call('recomp_add_food', { name: 'whey SHAKE', kcal: 1, proteinG: 1 }, true)).error, /already exists/);
  assert.match((await call('recomp_add_food', { name: 'No macros' }, true)).error, /kcal is required/);
  await call('recomp_add_food', { name: 'Chicken breast', category: 'meat_protein', servingLabel: '150 g', kcal: 165, proteinG: 35, carbsG: 0, fatG: 3 });
  await call('recomp_add_food', { name: 'Skyr', category: 'dairy', servingLabel: '1 cup (250 g)', kcal: 160, proteinG: 27, carbsG: 10, fatG: 0.5 });

  const logged = await call('recomp_log_food', { foodId: shake.id, mealSlot: 'breakfast', servings: 2, date: DAY });
  assert.equal(logged.entry.label, 'Whey shake');
  assert.equal(logged.entry.proteinG, 48);
  assert.equal(logged.entry.kcal, 240);
  assert.deepEqual(logged.day.totals, { kcal: 240, proteinG: 48, carbsG: 6, fatG: 3, entries: 1 });
  assert.equal(logged.day.remaining.proteinG, 130 - 48);

  const lunch = await call('recomp_log_food', { label: 'Tuna salad', mealSlot: 'lunch', kcal: 350, proteinG: 40, carbsG: 10, fatG: 15, date: DAY, category: 'meat_protein' });
  assert.equal(lunch.day.totals.proteinG, 88);
  const learned = await call('recomp_list_foods', { query: 'tuna' });
  assert.equal(learned.count, 1, 'new label learned into the library');
  assert.equal(learned.foods[0].category, 'meat_protein');
  await call('recomp_log_food', { label: 'One-off cake', mealSlot: 'snack', kcal: 300, proteinG: 4, date: DAY, saveToLibrary: false });
  assert.equal((await call('recomp_list_foods', { query: 'cake' })).count, 0);
  assert.equal((await call('recomp_list_foods', { staplesOnly: true })).foods.map((f: any) => f.name).join(), 'Whey shake');

  // Saved meals.
  const meal = (await call('recomp_create_saved_meal', { name: 'Chicken bowl', defaultSlot: 'dinner', notes: 'Rice + chicken + veg', items: [{ label: 'Chicken', servings: 1, kcal: 250, proteinG: 45, fatG: 5 }, { label: 'Rice', servings: 1, kcal: 200, proteinG: 4, carbsG: 44 }] })).savedMeal;
  assert.deepEqual(meal.totals, { kcal: 450, proteinG: 49, carbsG: 44, fatG: 5, entries: 2 });
  assert.equal((await call('recomp_list_saved_meals')).count, 1);

  // Metrics, Mounjaro, shopping.
  const m = (await call('recomp_log_metrics', { date: DAY, weightKg: 112.4, waistCm: 118, steps: 5200 })).metric;
  assert.deepEqual([m.weightKg, m.waistCm, m.steps], [112.4, 118, 5200]);
  const m2 = (await call('recomp_log_metrics', { date: DAY, notes: 'slept well' })).metric;
  assert.deepEqual([m2.weightKg, m2.notes], [112.4, 'slept well'], 'upsert keeps the other fields');
  assert.match((await call('recomp_log_metrics', { date: DAY, creatineAm: true }, true)).error, /unknown argument/);

  // Supplements & medications: set up, tick by name and slot label.
  const cre = (await call('recomp_manage_supplement', { action: 'create', name: 'Creatine', doseAmount: 5, doseUnit: 'g', schedule: 'am_pm', remindAfterHour: 18 })).supplement;
  assert.deepEqual(cre.slots.map((x: any) => x.label), ['AM', 'PM']);
  const mg = (await call('recomp_manage_supplement', { action: 'create', name: 'Magnesium', doseAmount: 300, doseUnit: 'mg' })).supplement;
  assert.match((await call('recomp_log_supplement', { date: DAY, name: 'creatine' }, true)).error, /say which one/);
  assert.match((await call('recomp_log_supplement', { date: DAY, name: 'creatine', slot: 'noon' }, true)).error, /no slot "noon"/);
  assert.match((await call('recomp_log_supplement', { date: DAY, name: 'Ashwagandha' }, true)).error, /known: Creatine, Magnesium/);
  const lg = await call('recomp_log_supplement', { date: DAY, name: 'creatine', slot: 'am' });
  assert.deepEqual(lg.item.slots.map((x: any) => x.taken), [true, false]);
  assert.equal((await call('recomp_log_supplement', { date: DAY, supplementId: mg.id })).item.slots[0].taken, true);
  assert.equal((await call('recomp_log_supplement', { date: DAY, supplementId: mg.id, taken: false })).item.slots[0].taken, false);
  const upd = (await call('recomp_manage_supplement', { action: 'update', name: 'magnesium', newName: 'Magnesium bisglycinate', doseAmount: 350 })).supplement;
  assert.deepEqual([upd.name, upd.dose], ['Magnesium bisglycinate', '350 mg']);
  assert.equal((await call('recomp_manage_supplement', { action: 'archive', supplementId: mg.id })).supplement.active, false);
  const gs = await call('recomp_get_supplements', { date: DAY, includeArchived: true });
  assert.deepEqual(gs.items.map((x: any) => x.name), ['Creatine']);
  assert.deepEqual(gs.archived.map((x: any) => x.name), ['Magnesium bisglycinate']);
  assert.equal(gs.presets.length, 6);
  assert.equal((await call('recomp_manage_supplement', { action: 'restore', supplementId: mg.id })).supplement.active, true);
  await call('recomp_manage_supplement', { action: 'archive', supplementId: mg.id });
  assert.match((await call('recomp_manage_supplement', { action: 'create' }, true)).error, /name is required/);

  const shot = await call('recomp_log_mounjaro', { injectedAt: addDays(DAY, -1), doseMg: 5, site: 'abdomen left', appetiteScore: 2 });
  assert.equal(shot.shot.doseMg, 5);
  assert.match((await call('recomp_log_mounjaro', { injectedAt: DAY }, true)).error, /doseMg/);

  const added = await call('recomp_add_shopping_items', { items: [{ name: 'Skyr', category: 'dairy', quantity: '4 tubs' }, { name: 'Spinach', category: 'produce' }, { name: 'Rice' }] });
  assert.equal(added.items.length, 3);
  assert.equal(added.remaining, 3);
  assert.equal(added.items[2].category, 'pantry');
  const again = await call('recomp_add_shopping_items', { items: [{ name: 'skyr', category: 'dairy' }] });
  assert.equal(again.items[0].id, added.items[0].id, 'same name reused, not duplicated');
  assert.equal(again.remaining, 3);
  assert.match((await call('recomp_add_shopping_items', { items: [{ name: 'Gold', category: 'jewellery' }] }, true)).error, /category/);

  const spinach = added.items.find((i: any) => i.name === 'Spinach');
  assert.equal((await call('recomp_toggle_shopping_item', { id: spinach.id })).item.checked, true);
  const list = await call('recomp_get_shopping_list');
  assert.equal(list.remaining, 2);
  assert.deepEqual(list.groups.flatMap((g: any) => g.items.map((i: any) => i.name)).sort(), ['Rice', 'Skyr']);
  assert.ok((await call('recomp_get_shopping_list', { includeChecked: true })).groups.some((g: any) => g.items.some((i: any) => i.name === 'Spinach')));

  // Saved meal logged as dinner.
  const dinner = await call('recomp_log_saved_meal', { savedMealId: meal.id, date: DAY });
  assert.equal(dinner.logs.length, 2);
  assert.equal(dinner.logs[0].mealSlot, 'dinner');
  assert.equal(dinner.day.totals.proteinG, 48 + 40 + 4 + 49);
  assert.match((await call('recomp_log_saved_meal', { savedMealId: 99999 }, true)).error, /no such saved meal/);

  // Dinner context for the next day: everything above is reflected.
  const next = addDays(DAY, 1);
  await call('recomp_log_food', { foodId: shake.id, mealSlot: 'breakfast', date: next });
  const ctx = await call('recomp_get_dinner_context', { date: next, hour: 18 });
  assert.equal(ctx.date, next);
  assert.equal(ctx.hour, 18);
  assert.deepEqual(ctx.budget.consumed, { kcal: 120, proteinG: 24, carbsG: 3, fatG: 1.5, entries: 1 });
  assert.equal(ctx.budget.remaining.proteinG, 106);
  assert.equal(ctx.budget.remaining.kcal, 1880);
  assert.equal(ctx.mounjaro.daysSinceLastShot, 2);
  assert.match(ctx.mounjaro.appetite, /day 2/);
  assert.equal(ctx.mounjaro.lastShot.appetiteScore, 2);
  assert.equal(ctx.loggedToday.find((s: any) => s.slot === 'breakfast').entries[0].label, 'Whey shake');
  assert.deepEqual(ctx.recentDinners, [{ date: DAY, items: ['Chicken', 'Rice'] }]);
  assert.deepEqual(ctx.staples.map((f: any) => f.name), ['Whey shake']);
  assert.ok(ctx.library.some((f: any) => f.name === 'Chicken breast'));
  assert.ok(ctx.highProteinFoods.some((f: any) => f.name === 'Skyr'));
  assert.equal(ctx.savedMeals[0].name, 'Chicken bowl');
  assert.equal(ctx.savedMeals[0].totals.proteinG, 49);
  assert.deepEqual(ctx.shoppingList.map((i: any) => i.name).sort(), ['Rice', 'Skyr']);
  assert.deepEqual(ctx.favoriteDinners.dishes.map((d: any) => [d.name, d.times]), [['Chicken bowl', 1]], 'a saved meal at dinner counts under its own name');
  assert.deepEqual(ctx.pantry, { useSoon: [], items: [] });
  assert.ok(ctx.proteinGapCombos.length > 0, 'protein-gap combos from the library');
  assert.ok(ctx.warnings.some((w: any) => w.id === 'late-day-low-intake'), '18:00 with 120 kcal eaten is flagged');

  // Dashboard and food day.
  const t = await call('recomp_get_today', { date: DAY, hour: 12 });
  assert.deepEqual(Object.keys(t.quickAdd[0]), ['foodId', 'name', 'servingLabel', 'kcal', 'proteinG'], 'per serving, as documented');
  assert.equal(t.date, DAY);
  assert.equal(t.today.totals.proteinG, 141);
  assert.equal(t.steps.today, 5200);
  assert.deepEqual(t.supplements.items.map((x: any) => [x.name, x.slots.map((s: any) => s.taken)]), [['Creatine', [true, false]]]);
  assert.equal(t.mounjaro.daysSinceLastShot, 1);
  assert.equal(t.body.latest.weightKg, 112.4);
  assert.equal(t.body.latest.avg7, 112.4);
  const fd = await call('recomp_get_food_day', { date: DAY });
  assert.equal(fd.totals.entries, 5);
  assert.equal(fd.slots.find((s: any) => s.slot === 'dinner').entries.length, 2);
  assert.equal(fd.library, undefined);

  // Metrics, Mounjaro, check-in.
  const metrics = await call('recomp_get_metrics', { date: DAY, range: '14d' });
  assert.equal(metrics.range, '14d');
  assert.equal(metrics.entries[0].weightKg, 112.4);
  const point = metrics.points.find((p: any) => p.date === DAY);
  assert.equal(point.avg7, 112.4);
  assert.ok(point.leanMassKg > 70, 'estimated lean mass per day');
  const mj = await call('recomp_get_mounjaro', { date: DAY });
  assert.equal(mj.logs.length, 1);
  assert.equal(mj.status.dayLabel, 'Day 1');
  assert.equal(mj.correlation.length, 7);
  const ci = await call('recomp_get_weekly_checkin', { date: DAY });
  assert.equal(ci.current.avgProteinG, 141);
  assert.equal(ci.current.workoutGoal, 3);
  assert.equal(ci.current.avgSteps, 5200);
});

/* ---------------- the stdio bridge, end to end ---------------- */

test('scripts/mcp-stdio.ts bridges stdio to the HTTP endpoint', async () => {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'scripts/mcp-stdio.ts')], {
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', RECOMP_URL: srv.base, RECOMP_MCP_TOKEN: TOKEN, RECOMP_SECRETS_FILE: path.join(ROOT, 'does-not-exist.env') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise<number | null>((r) => child.on('exit', r));

  try {
    const send = (m: unknown) => child.stdin.write(JSON.stringify(m) + '\n');
    const waitFor = async (id: number) => {
      for (let i = 0; i < 200; i++) {
        // Only whole lines: a long answer (tools/list) can arrive in more than one chunk.
        const msg = stdout
          .slice(0, stdout.lastIndexOf('\n') + 1)
          .split('\n')
          .slice(0, -1) // the last piece can be half an answer
          .filter(Boolean)
          .map((l) => JSON.parse(l))
          .find((m) => m.id === id);
        if (msg) return msg;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`no answer for id ${id}; stderr: ${stderr}`);
    };

    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'bridge-test', version: '1' } } });
    const init = await waitFor(1);
    assert.equal(init.result.serverInfo.name, 'recomp');
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal((await waitFor(2)).result.tools.length, 44);
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'recomp_get_today', arguments: { date: DAY } } });
    const today = await waitFor(3);
    assert.equal(JSON.parse(today.result.content[0].text).today.totals.proteinG, 141);
    child.stdin.write('this is not json\n');
    child.stdin.end();
    assert.equal(await exited, 0, 'exits cleanly when stdin closes');

    const lines = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual(
      lines.map((m) => m.id),
      [1, 2, 3, null],
      'one answer per request, nothing for the notification, a parse error for the bad line',
    );
    assert.equal(lines[3].error.code, -32700);
    assert.ok(!stdout.includes(TOKEN) && !stderr.includes(TOKEN), 'the token is never printed');
  } finally {
    // An assertion failure above must never leave the bridge running (it would keep `npm test` alive).
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

test('stdio bridge: a wrong token becomes a JSON-RPC error, not a hang', async () => {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'scripts/mcp-stdio.ts')], {
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', RECOMP_URL: srv.base, RECOMP_MCP_TOKEN: 'wrong-token-wrong-token-wrong-token-12345', RECOMP_SECRETS_FILE: path.join(ROOT, 'does-not-exist.env') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.on('data', (d) => (stdout += d));
  const exited = new Promise<number | null>((r) => child.on('exit', r));
  try {
    child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }) + '\n' + JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    assert.equal(await exited, 0);
    const lines = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].id, 7);
    assert.match(lines[0].error.message, /401/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

test('recomp_update_settings: changes only the given fields, validates, and warns about a target outside its range', async () => {
  const r = await call('recomp_update_settings', { targetWeightKg: 95, targetWeightMin: 94, targetWeightMax: 96 });
  assert.deepEqual(r.changed, { targetWeightKg: { from: 75, to: 95 }, targetWeightMin: { from: 73, to: 94 }, targetWeightMax: { from: 77, to: 96 } });
  assert.deepEqual(r.warnings, []);
  assert.equal(r.settings.kcalTarget, 2000, 'the rest is untouched');
  assert.ok(r.settings.baselineComposition.leanMassKg > 0);
  assert.equal((await call('recomp_get_settings')).targetWeightKg, 95);
  // Idempotent: the same call again changes nothing.
  assert.deepEqual((await call('recomp_update_settings', { targetWeightKg: 95 })).changed, {});
  // A target moved without its range is saved, with a warning.
  const w = await call('recomp_update_settings', { targetBodyFatPct: 15 });
  assert.equal(w.settings.targetBodyFatPct, 15);
  assert.match(w.warnings.join(' '), /targetBodyFatPct \(15\) is outside its range/);
  await call('recomp_update_settings', { targetBodyFatPct: 15, targetBodyFatMin: 14, targetBodyFatMax: 17 });
  // Bad input is refused and nothing changes.
  assert.match((await call('recomp_update_settings', {}, true)).error, /at least one/);
  assert.match((await call('recomp_update_settings', { targetWeightKg: 5 }, true)).error, /between 30 and 300/);
  assert.match((await call('recomp_update_settings', { kcalTarget: 2000.5 }, true)).error, /whole number/);
  assert.match((await call('recomp_update_settings', { creatineMode: 'lots' }, true)).error, /unknown argument/);
  assert.match((await call('recomp_update_settings', { updatedAt: 'now' }, true)).error, /unknown argument/);
  assert.match((await call('recomp_update_settings', { kcalMin: 2500 }, true)).error, /kcalMin must not be above kcalMax/);
  assert.equal((await call('recomp_get_settings')).kcalMin, 1800, 'rolled back');
});

test('recomp_update_exercise / recomp_add_exercise: swap an exercise mid-workout, add one, validate', async () => {
  const workouts = await import('../src/workouts.ts');
  const b = workouts.listTemplates().find((t) => t.code === 'B')!;
  const rdl = b.exercises.find((e) => e.name === 'Dumbbell Romanian Deadlift')!;
  const session = workouts.startSession({ templateCode: 'B', date: localDay() }).session;

  const r = await call('recomp_update_exercise', {
    exerciseId: rdl.id,
    name: '45° Back Extension',
    repMin: 10,
    repMax: 15,
    restSeconds: 90,
    notes: '',
    incrementKg: null,
    videoUrl: 'https://www.youtube.com/watch?v=KA2AuDQipSQ',
    howTo: ['Hip pad just below your hip bones.', '  ', 'Squeeze your glutes to come up.'],
  });
  assert.equal(r.exercise.name, '45° Back Extension');
  assert.deepEqual([r.exercise.repMin, r.exercise.repMax, r.exercise.restSeconds, r.exercise.incrementKg, r.exercise.notes], [10, 15, 90, null, '']);
  assert.equal(r.exercise.howTo, 'Hip pad just below your hip bones.\nSqueeze your glutes to come up.', 'steps joined, blanks dropped');
  assert.equal(r.exercise.videoEmbedUrl, 'https://www.youtube-nocookie.com/embed/KA2AuDQipSQ');
  assert.equal(r.template.code, 'B');
  assert.equal(r.template.exercises[1].name, '45° Back Extension', 'same place in the line-up');

  // The planned sets of the workout in progress follow the swap.
  const detail = workouts.sessionDetail(session.id);
  const swapped = detail.exercises.find((e) => e.templateExerciseId === rdl.id)!;
  assert.equal(swapped.name, '45° Back Extension');
  assert.ok(swapped.sets.length > 0 && swapped.sets.every((x) => x.exerciseName === '45° Back Extension'));
  assert.equal(detail.exercises.filter((e) => e.name === 'Dumbbell Romanian Deadlift').length, 0, 'no leftover row for the old name');

  const add = await call('recomp_add_exercise', { templateCode: 'b', name: 'Calf Raise', repMin: 12, repMax: 20, restSeconds: 45, howTo: 'One\nTwo' });
  assert.equal(add.exercise.templateId, b.id);
  assert.deepEqual([add.exercise.targetSets, add.exercise.repMin, add.exercise.repMax], [3, 12, 20]);
  assert.equal(add.template.exercises.at(-1).name, 'Calf Raise');

  assert.match((await call('recomp_update_exercise', { exerciseId: 99999, name: 'x' }, true)).error, /no such exercise/);
  assert.match((await call('recomp_update_exercise', { exerciseId: rdl.id, repMin: 20 }, true)).error, /repMin must not be above repMax/);
  assert.match((await call('recomp_update_exercise', { exerciseId: rdl.id, videoUrl: 'javascript:alert(1)' }, true)).error, /http/);
  assert.match((await call('recomp_add_exercise', { templateCode: 'Z', name: 'x' }, true)).error, /no template/);
  assert.match((await call('recomp_add_exercise', { name: 'x' }, true)).error, /templateCode/);

  workouts.deleteExercise(add.exercise.id);
  workouts.deleteSession(session.id);
});

/* ---------------- corrections: food log, library foods, saved meals ---------------- */

test('recomp_update_food_log / recomp_delete_food_log: correct, move and remove entries', async () => {
  const d = '2026-11-02';
  const e = (await call('recomp_log_food', { label: 'Greek yoghurt', mealSlot: 'snack', servings: 2, kcal: 100, proteinG: 10, carbsG: 4, fatG: 5, date: d, saveToLibrary: false })).entry;
  assert.equal(e.proteinG, 20);

  // Only servings: the entry rescales from its own per-serving macros.
  const s1 = await call('recomp_update_food_log', { id: e.id, servings: 3 });
  assert.deepEqual([s1.entry.servings, s1.entry.kcal, s1.entry.proteinG], [3, 300, 30]);
  assert.equal(s1.day.date, d);
  assert.deepEqual(s1.day.totals, { kcal: 300, proteinG: 30, carbsG: 12, fatG: 15, entries: 1 });
  assert.equal(s1.day.remaining.proteinG, 130 - 30);
  assert.equal(s1.previousDay, undefined);

  // Per-serving macros, label and slot.
  const s2 = await call('recomp_update_food_log', { id: e.id, proteinG: 15, label: 'Skyr bowl', mealSlot: 'breakfast' });
  assert.deepEqual([s2.entry.label, s2.entry.mealSlot, s2.entry.proteinG, s2.entry.kcal], ['Skyr bowl', 'breakfast', 45, 300]);

  // Move to another day: both days reported.
  const next = addDays(d, 1);
  const moved = await call('recomp_update_food_log', { id: e.id, date: next });
  assert.equal(moved.entry.logDate, next);
  assert.equal(moved.day.date, next);
  assert.equal(moved.day.totals.proteinG, 45);
  assert.deepEqual(moved.previousDay.totals, { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0, entries: 0 });

  // Errors leave the entry as it was.
  assert.match((await call('recomp_update_food_log', { id: e.id }, true)).error, /at least one field/);
  assert.match((await call('recomp_update_food_log', { id: 99999, servings: 1 }, true)).error, /no such log entry/);
  assert.match((await call('recomp_update_food_log', { id: e.id, servings: 0 }, true)).error, /servings/);
  assert.match((await call('recomp_update_food_log', { id: e.id, mealSlot: 'brunch' }, true)).error, /mealSlot/);
  assert.match((await call('recomp_update_food_log', { id: e.id, label: '' }, true)).error, /label/);
  assert.match((await call('recomp_update_food_log', { id: e.id, foodId: 3 }, true)).error, /unknown argument/);
  assert.equal((await call('recomp_get_food_day', { date: next })).totals.proteinG, 45);

  // Delete.
  const other = (await call('recomp_log_food', { label: 'Banana', mealSlot: 'snack', kcal: 105, proteinG: 1.3, date: next, saveToLibrary: false })).entry;
  const del = await call('recomp_delete_food_log', { id: e.id });
  assert.equal(del.deleted, true);
  assert.equal(del.id, e.id);
  assert.equal(del.entry.label, 'Skyr bowl');
  assert.equal(del.entry.logDate, next);
  assert.deepEqual(del.day.totals, { kcal: 105, proteinG: 1.3, carbsG: 0, fatG: 0, entries: 1 });
  assert.match((await call('recomp_delete_food_log', { id: e.id }, true)).error, /no such log entry/, 'already gone');
  assert.match((await call('recomp_delete_food_log', {}, true)).error, /id/);
  await call('recomp_delete_food_log', { id: other.id });
  assert.equal((await call('recomp_get_food_day', { date: next })).totals.entries, 0);
});

test('recomp_update_food / recomp_update_saved_meal: edit the library and recipes', async () => {
  const f = (await call('recomp_add_food', { name: 'Cottage cheese', category: 'dairy', servingLabel: '100 g', kcal: 98, proteinG: 11 })).food;
  const u = await call('recomp_update_food', { foodId: f.id, proteinG: 12.5, isStaple: true, servingGrams: 100 });
  assert.deepEqual([u.food.id, u.food.name, u.food.kcal, u.food.proteinG, u.food.isStaple, u.food.servingGrams, u.food.category], [f.id, 'Cottage cheese', 98, 12.5, true, 100, 'dairy']);
  assert.equal((await call('recomp_update_food', { foodId: f.id, name: 'Cottage cheese (light)', servingGrams: null })).food.servingGrams, null);
  assert.ok((await call('recomp_list_foods', { query: 'light' })).foods.some((x: any) => x.id === f.id));

  await call('recomp_add_food', { name: 'Egg', kcal: 70, proteinG: 6 });
  assert.match((await call('recomp_update_food', { foodId: f.id, name: 'EGG' }, true)).error, /already exists/);
  assert.match((await call('recomp_update_food', { foodId: f.id }, true)).error, /at least one field/);
  assert.match((await call('recomp_update_food', { foodId: 99999, kcal: 1 }, true)).error, /no such food/);
  assert.match((await call('recomp_update_food', { foodId: f.id, category: 'snacks' }, true)).error, /category/);
  assert.match((await call('recomp_update_food', { foodId: f.id, kcal: -5 }, true)).error, /kcal/);

  const meal = (await call('recomp_create_saved_meal', { name: 'Egg breakfast', defaultSlot: 'breakfast', items: [{ label: 'Eggs', servings: 3, kcal: 70, proteinG: 6 }] })).savedMeal;
  const m1 = await call('recomp_update_saved_meal', { savedMealId: meal.id, name: 'Big egg breakfast', notes: 'Scrambled', defaultSlot: 'lunch' });
  assert.deepEqual([m1.savedMeal.name, m1.savedMeal.notes, m1.savedMeal.defaultSlot, m1.savedMeal.items.length], ['Big egg breakfast', 'Scrambled', 'lunch', 1], 'items kept when not given');
  const m2 = await call('recomp_update_saved_meal', { savedMealId: meal.id, items: [{ foodId: f.id, servings: 2 }, { label: 'Toast', kcal: 80, proteinG: 3, carbsG: 15 }] });
  assert.deepEqual(m2.savedMeal.items.map((i: any) => i.label), ['Cottage cheese (light)', 'Toast'], 'items replaced');
  assert.equal(m2.savedMeal.totals.proteinG, 28);
  assert.match((await call('recomp_update_saved_meal', { savedMealId: meal.id }, true)).error, /at least one field/);
  assert.match((await call('recomp_update_saved_meal', { savedMealId: 99999, name: 'x' }, true)).error, /no such saved meal/);
  assert.match((await call('recomp_update_saved_meal', { savedMealId: meal.id, defaultSlot: 'brunch' }, true)).error, /defaultSlot/);
  assert.match((await call('recomp_update_saved_meal', { savedMealId: meal.id, items: [] }, true)).error, /item/);
  assert.equal((await call('recomp_list_saved_meals')).savedMeals.find((x: any) => x.id === meal.id).items.length, 2, 'a refused update changes nothing');
});

/* ---------------- workouts: exercise history, cardio ---------------- */

test('recomp_get_exercise_history: per-session top weight, Epley e1RM, volume, bests', async () => {
  const workouts = await import('../src/workouts.ts');
  const lift = async (date: string, sets: [number, number][], warmup?: [number, number]) => {
    const { session } = workouts.startSession({ empty: true, date });
    if (warmup) workouts.addSet(session.id, { exerciseName: 'Lateral Raise Zzz', weightKg: warmup[0], reps: warmup[1], isWarmup: true });
    for (const [w, r] of sets) workouts.addSet(session.id, { exerciseName: 'Lateral Raise Zzz', weightKg: w, reps: r });
    workouts.addSet(session.id, { exerciseName: 'Other lift', weightKg: 500, reps: 5 });
    workouts.updateSession(session.id, { completed: true });
    return session.id;
  };
  const s1 = await lift('2026-10-01', [[10, 12], [10, 10]], [20, 1]);
  const s2 = await lift('2026-10-05', [[12.5, 8], [12.5, 8]]);
  const s3 = await lift('2026-10-03', [[11, 1]]);

  const h = await call('recomp_get_exercise_history', { exerciseName: 'lateral raise zzz' });
  assert.equal(h.totalSessions, 3);
  assert.deepEqual(h.sessions.map((x: any) => x.sessionId), [s1, s3, s2], 'chronological by session date');
  const first = h.sessions[0];
  assert.equal(first.date, '2026-10-01');
  assert.equal(first.topWeightKg, 10, 'warm-up sets left out');
  assert.equal(first.bestE1rmKg, 14, '10 × (1 + 12/30)');
  assert.equal(first.volumeKg, 220);
  assert.deepEqual(first.sets.map((x: any) => [x.weightKg, x.reps]), [[10, 12], [10, 10]]);
  assert.equal(h.sessions[1].bestE1rmKg, 11, 'a single is its own 1RM');
  assert.equal(h.sessions[2].bestE1rmKg, 15.8, '12.5 × (1 + 8/30) = 15.83');
  assert.equal(h.bestWeightKg, 12.5);
  assert.equal(h.bestE1rmKg, 15.8);

  const last = await call('recomp_get_exercise_history', { exerciseName: 'Lateral Raise Zzz', limit: 1 });
  assert.deepEqual(last.sessions.map((x: any) => x.sessionId), [s2], 'limit keeps the latest');
  assert.equal(last.bestWeightKg, 12.5, 'bests are all-time');

  const none = await call('recomp_get_exercise_history', { exerciseName: 'Never Done' });
  assert.deepEqual([none.totalSessions, none.bestWeightKg, none.bestE1rmKg, none.sessions], [0, null, null, []]);
  assert.match((await call('recomp_get_exercise_history', {}, true)).error, /exerciseName/);
  assert.match((await call('recomp_get_exercise_history', { exerciseName: 'x', limit: 101 }, true)).error, /limit/);

  for (const id of [s1, s2, s3]) workouts.deleteSession(id);
});

test('recomp_log_cardio: attaches to the given, active or same-day session, or creates one when asked', async () => {
  const workouts = await import('../src/workouts.ts');
  const d = '2026-09-14';
  const base = { phase: 'post', modality: 'incline_treadmill', durationMin: 20, speedKmh: 5.5, inclinePct: 10 };

  // Nothing to attach to.
  assert.match((await call('recomp_log_cardio', { ...base, date: d }, true)).error, /no workout in progress and no workout session on 2026-09-14/);
  // A refused cardio entry does not leave a created session behind.
  assert.match((await call('recomp_log_cardio', { ...base, date: d, speedKmh: 99, createSession: true }, true)).error, /speedKmh/);
  assert.equal(workouts.latestSessionOn(d), null, 'rolled back');

  const created = await call('recomp_log_cardio', { ...base, date: d, createSession: true, notes: 'Zone 2' });
  assert.equal(created.attachedTo, 'created');
  assert.equal(created.session.date, d);
  assert.equal(created.session.completed, true);
  assert.deepEqual([created.cardio.phase, created.cardio.modality, created.cardio.durationMin, created.cardio.speedKmh, created.cardio.inclinePct, created.cardio.notes], ['post', 'incline_treadmill', 20, 5.5, 10, 'Zone 2']);
  assert.deepEqual(created.sessionCardio, { entries: 1, totalMin: 20 });

  const same = await call('recomp_log_cardio', { phase: 'warmup', modality: 'stationary_bike', durationMin: 5, resistance: 8, date: d });
  assert.equal(same.attachedTo, 'latest_on_date');
  assert.equal(same.session.id, created.session.id);
  assert.deepEqual(same.sessionCardio, { entries: 2, totalMin: 25 });

  // The workout in progress wins when no date is given.
  const active = workouts.startSession({ empty: true, date: localDay() }).session;
  const a = await call('recomp_log_cardio', { phase: 'warmup', modality: 'stationary_bike', durationMin: 5 });
  assert.equal(a.attachedTo, 'active');
  assert.equal(a.session.id, active.id);
  assert.equal(a.session.completed, false);
  // With another day and createSession while a workout is in progress elsewhere: refused, not a second session.
  assert.match((await call('recomp_log_cardio', { ...base, date: '2026-09-01', createSession: true }, true)).error, /in progress/);

  const given = await call('recomp_log_cardio', { ...base, sessionId: created.session.id });
  assert.equal(given.attachedTo, 'given');
  assert.equal(given.sessionCardio.entries, 3);

  assert.match((await call('recomp_log_cardio', { ...base, sessionId: 99999 }, true)).error, /no such session/);
  assert.match((await call('recomp_log_cardio', { ...base, modality: 'rowing' }, true)).error, /modality/);
  assert.match((await call('recomp_log_cardio', { ...base, phase: 'cooldown' }, true)).error, /phase/);
  assert.match((await call('recomp_log_cardio', { phase: 'post', modality: 'other' }, true)).error, /durationMin is required/);
  assert.match((await call('recomp_log_cardio', { ...base, durationMin: 400 }, true)).error, /durationMin/);

  workouts.deleteSession(active.id);
  workouts.deleteSession(created.session.id);
});

/* ---------------- shopping: generate ---------------- */

test('recomp_generate_shopping_list: staples, saved meals, validation', async () => {
  const shopping = await import('../src/shopping.ts');
  const before = shopping.listShopping().items.map((i) => i.id);
  await call('recomp_add_food', { name: 'Gen Turkey mince', category: 'meat_protein', kcal: 150, proteinG: 30, isStaple: true });
  const meal = (await call('recomp_create_saved_meal', { name: 'Gen chili', items: [{ label: 'Gen kidney beans', kcal: 100, proteinG: 7 }, { label: 'Gen tomatoes', kcal: 30, proteinG: 1 }] })).savedMeal;

  const r = await call('recomp_generate_shopping_list', { sources: ['staples', 'saved_meals'], savedMealIds: [meal.id] });
  const names = r.addedItems.map((i: any) => i.name);
  for (const n of ['Gen Turkey mince', 'Gen kidney beans', 'Gen tomatoes']) assert.ok(names.includes(n), n);
  assert.equal(r.added, r.addedItems.length);
  assert.equal(r.addedItems.find((i: any) => i.name === 'Gen Turkey mince').category, 'meat_protein');
  assert.ok(!names.includes('Chicken'), 'other saved meals left out');
  assert.equal(r.remaining, r.groups.reduce((t: number, g: any) => t + g.items.length, 0));
  assert.ok(r.groups.every((g: any) => g.items.every((i: any) => !i.checked)));

  const again = await call('recomp_generate_shopping_list', { sources: ['staples', 'saved_meals'], savedMealIds: [meal.id] });
  assert.equal(again.added, 0, 'names already on the list are reused');
  assert.equal(again.remaining, r.remaining);

  assert.match((await call('recomp_generate_shopping_list', { sources: [] }, true)).error, /sources/);
  assert.match((await call('recomp_generate_shopping_list', {}, true)).error, /sources/);
  assert.match((await call('recomp_generate_shopping_list', { sources: ['pantry_raid'] }, true)).error, /source/);
  assert.match((await call('recomp_generate_shopping_list', { sources: ['staples'], savedMealIds: [meal.id] }, true)).error, /saved_meals/);
  assert.match((await call('recomp_generate_shopping_list', { sources: ['saved_meals'], savedMealIds: [99999] }, true)).error, /no such saved meal/);
  assert.match((await call('recomp_generate_shopping_list', { sources: ['frequent'], limit: 0 }, true)).error, /limit/);

  for (const i of shopping.listShopping().items) if (!before.includes(i.id)) shopping.deleteItem(i.id);
});

/* ---------------- hydration ---------------- */

test('recomp_get_hydration / recomp_log_hydration: log drinks by type and read summary', async () => {
  const d = '2026-08-10';
  const r1 = await call('recomp_log_hydration', { date: d, drinkType: 'water', amountMl: 500 });
  const r2 = await call('recomp_log_hydration', { date: d, drinkType: 'coffee', amountMl: 200, label: 'Flat white' });
  const r3 = await call('recomp_log_hydration', { date: d, drinkType: 'coke_zero', amountMl: 330 });
  assert.equal(r1.entry.drinkType, 'water');
  assert.equal(r2.entry.label, 'Flat white');
  assert.equal(r3.day.totalMl, 1030);
  const page = await call('recomp_get_hydration', { date: d });
  assert.equal(page.totalMl, 1030);
  assert.deepEqual(
    page.byType.map((b: any) => [b.drinkType, b.totalMl]),
    [
      ['water', 500],
      ['coffee', 200],
      ['coke_zero', 330],
    ],
  );
  assert.match((await call('recomp_log_hydration', { date: d, drinkType: 'soda', amountMl: 330 }, true)).error, /drinkType/);
  assert.match((await call('recomp_log_hydration', { date: d, drinkType: 'water', amountMl: 0 }, true)).error, /amountMl/);
});

/* ---------------- prompts ---------------- */

test('prompts/list and prompts/get: the five coaching prompts', async () => {
  const { result } = await rpc('prompts/list');
  assert.deepEqual(
    result.prompts.map((p: any) => p.name),
    ['plan-dinner', 'weekly-review', 'gym-progression-check', 'prep-groceries', 'stock-pantry'],
  );
  for (const p of result.prompts) {
    assert.ok(p.title && p.description.length > 30, p.name);
    assert.ok(Array.isArray(p.arguments), p.name);
    assert.ok(p.arguments.every((a: any) => a.required === false), `${p.name}: no required arguments`);
    assert.equal(p.render, undefined);
  }
  assert.deepEqual(result.prompts.find((p: any) => p.name === 'gym-progression-check').arguments.map((a: any) => a.name), ['exerciseName']);
  assert.deepEqual(result.prompts.find((p: any) => p.name === 'prep-groceries').arguments, []);

  const text = async (name: string, args?: Record<string, unknown>) => {
    const r = await rpc('prompts/get', { name, ...(args ? { arguments: args } : {}) });
    assert.equal(r.error, undefined, JSON.stringify(r.error));
    assert.equal(r.result.messages.length, 1);
    assert.equal(r.result.messages[0].role, 'user');
    assert.equal(r.result.messages[0].content.type, 'text');
    assert.ok(r.result.description);
    return r.result.messages[0].content.text as string;
  };

  const dinner = await text('plan-dinner', { date: '2026-12-01' });
  assert.match(dinner, /recomp_get_dinner_context/);
  assert.match(dinner, /"date": "2026-12-01"/);
  assert.match(dinner, /2–3/);
  assert.match(dinner, /Mounjaro/);
  assert.match(await text('plan-dinner'), new RegExp(`Plan dinner for ${localDay()}`), "defaults to today in the user's time zone");

  const review = await text('weekly-review', { date: '2026-12-07' });
  for (const t of ['recomp_get_weekly_checkin', 'recomp_get_metrics', 'recomp_get_workouts', 'recomp_get_mounjaro', '2026-12-07']) assert.ok(review.includes(t), t);

  const gymAll = await text('gym-progression-check');
  assert.match(gymAll, /recomp_get_workouts/);
  assert.match(gymAll, /every exercise/);
  const gymOne = await text('gym-progression-check', { exerciseName: 'Leg Press "heavy"' });
  assert.ok(gymOne.includes('{ "exerciseName": "Leg Press \\"heavy\\"" }'), 'exercise name JSON-quoted in the tool call');
  assert.match(gymOne, /recomp_get_exercise_history/);

  for (const t of ['favoriteDinners', 'pantry.useSoon', 'recomp_use_pantry_item']) assert.ok(dinner.includes(t), t);
  const receipt = await text('stock-pantry');
  for (const t of ['recomp_add_pantry_items', 'statiegeld', 'expiresOn']) assert.ok(receipt.includes(t), t);

  const groceries = await text('prep-groceries');
  for (const t of ['recomp_list_foods', 'recomp_list_saved_meals', 'recomp_get_shopping_list', 'recomp_generate_shopping_list']) assert.ok(groceries.includes(t), t);

  assert.equal((await rpc('prompts/get', { name: 'nope' })).error.code, -32602);
  assert.equal((await rpc('prompts/get', {})).error.code, -32602);
  assert.equal((await rpc('prompts/get', { name: 'plan-dinner', arguments: { date: '01-12-2026' } })).error.code, -32602);
  assert.equal((await rpc('prompts/get', { name: 'plan-dinner', arguments: { hour: '18' } })).error.code, -32602);
  assert.equal((await rpc('prompts/get', { name: 'plan-dinner', arguments: { date: 20261201 } })).error.code, -32602);
  assert.equal((await rpc('prompts/get', { name: 'prep-groceries', arguments: ['x'] })).error.code, -32602);
});

/* ---------------- pantry ---------------- */

test('pantry: a receipt in one call, merging, use-soon, using up onto the shopping list, corrections', async () => {
  const today = localDay();
  const r = await call('recomp_add_pantry_items', {
    items: [
      { name: 'Kipfilet', count: 2, size: '300 g', category: 'meat_protein', expiresOn: addDays(today, 2) },
      { name: 'Skyr naturel', size: '450 g', category: 'dairy', expiresOn: addDays(today, 9) },
      { name: 'Spinazie', size: '450 g', location: 'freezer', category: 'produce' },
      { name: 'Zoete aardappel', size: '1 kg', category: 'produce', expiresOn: addDays(today, 7) },
      { name: 'Rijst', size: '1 kg' },
      { name: 'kipfilet', size: '300 G', category: 'meat_protein', expiresOn: addDays(today, 3) },
    ],
  });
  assert.equal(r.added, 5, 'the second kipfilet line tops up the first');
  assert.equal(r.total, 5);
  const kip = r.items.find((i: any) => i.name === 'Kipfilet');
  assert.equal(kip.count, 3);
  assert.equal(kip.expiresOn, addDays(today, 2), 'the earliest date is kept');
  assert.equal(kip.location, 'fridge', 'meat defaults to the fridge');
  assert.equal(r.items.find((i: any) => i.name === 'Rijst').location, 'cupboard');

  // A bad line rejects the whole receipt.
  assert.match((await call('recomp_add_pantry_items', { items: [{ name: 'Melk' }, { name: 'Kaas', location: 'garage' }] }, true)).error, /items\[1\]: location/);
  assert.match((await call('recomp_add_pantry_items', { items: [{ name: 'Melk', boughtOn: today, expiresOn: addDays(today, -1) }] }, true)).error, /before boughtOn/);
  assert.equal((await call('recomp_get_pantry')).total, 5);

  // Adding again later merges with what's there.
  const again = await call('recomp_add_pantry_items', { items: [{ name: 'Rijst', size: '1 kg' }] });
  assert.equal(again.merged, 1);
  assert.equal(again.items[0].count, 2);

  const p = await call('recomp_get_pantry');
  assert.deepEqual(p.groups.map((g: any) => g.location), ['fridge', 'freezer', 'cupboard']);
  assert.deepEqual(p.useSoon.map((i: any) => [i.name, i.daysLeft, i.status]), [['Kipfilet', 2, 'use_soon']]);
  assert.deepEqual(p.groups[0].items.map((i: any) => i.name), ['Kipfilet', 'Zoete aardappel', 'Skyr naturel'], 'soonest to expire first');
  assert.deepEqual((await call('recomp_get_pantry', { location: 'freezer' })).groups.map((g: any) => g.items.map((i: any) => i.name)), [['Spinazie']]);

  // Use: one off the count, then the rest, onto the shopping list.
  const one = await call('recomp_use_pantry_item', { id: kip.id });
  assert.equal(one.usedUp, false);
  assert.equal(one.item.count, 2);
  const rest = await call('recomp_use_pantry_item', { id: kip.id, amount: 5, addToShoppingList: true });
  assert.equal(rest.usedUp, true);
  assert.equal(rest.item, null);
  assert.equal(rest.shoppingItem.name, 'Kipfilet');
  assert.equal(rest.shoppingItem.category, 'meat_protein');
  assert.ok((await call('recomp_get_shopping_list')).groups.some((g: any) => g.items.some((i: any) => i.name === 'Kipfilet')));
  assert.match((await call('recomp_use_pantry_item', { id: kip.id }, true)).error, /no such pantry item/);

  // Corrections.
  const skyr = p.groups[0].items.find((i: any) => i.name === 'Skyr naturel');
  const fixed = await call('recomp_update_pantry_item', { id: skyr.id, expiresOn: null, count: 2 });
  assert.equal(fixed.item.status, 'no_date');
  assert.equal(fixed.item.count, 2);
  assert.match((await call('recomp_update_pantry_item', { id: skyr.id, count: 0 }, true)).error, /count/);

  // Favourite dinners and the pantry feed the dinner context.
  for (const [d, items] of [
    [-3, ['Beef mince', 'Sweet potato']],
    [-2, ['Chicken']],
    [-1, ['Sweet potato', 'Beef mince']],
  ] as const) {
    for (const label of items) await call('recomp_log_food', { mealSlot: 'dinner', label, kcal: 300, proteinG: 25, carbsG: 20, fatG: 10, date: addDays(today, d), saveToLibrary: false });
  }
  const ctx = await call('recomp_get_dinner_context', { date: today });
  assert.deepEqual(ctx.favoriteDinners.dishes[0], { name: 'Beef mince + Sweet potato', times: 2, lastEaten: addDays(today, -1), avgKcal: 600, avgProteinG: 50 });
  assert.ok(ctx.favoriteDinners.foods.slice(0, 2).every((f: any) => f.times === 2));
  assert.deepEqual(ctx.pantry.items.map((i: any) => i.name).sort(), ['Rijst', 'Skyr naturel', 'Spinazie', 'Zoete aardappel']);
  assert.equal(ctx.pantry.items[0].name, 'Zoete aardappel', 'dated items first');
  assert.deepEqual(ctx.pantry.useSoon, []);
});

/* ---------------- progress photos ---------------- */

test('recomp_list_photos / recomp_get_photo: metadata listing, filtering, image content block, errors', async () => {
  const bodyMod = await import('../src/body.ts');
  assert.deepEqual(await call('recomp_list_photos'), { count: 0, photos: [] });

  const jpegBytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('test-jpeg-photo-payload')]);
  const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('test-png-photo-payload')]);
  const p1 = bodyMod.savePhoto({ date: '2026-12-16', pose: 'front', notes: 'Day 1', data: jpegBytes });
  const p2 = bodyMod.savePhoto({ date: '2026-12-18', pose: 'side', notes: 'Side check', data: pngBytes });

  const all = await call('recomp_list_photos');
  assert.equal(all.count, 2);
  assert.deepEqual(
    all.photos.map((p: any) => [p.id, p.logDate, p.pose, p.mimeType, p.notes]),
    [
      [p2.id, '2026-12-18', 'side', 'image/png', 'Side check'],
      [p1.id, '2026-12-16', 'front', 'image/jpeg', 'Day 1'],
    ],
  );
  assert.equal(all.photos[0].filename, undefined, 'internal filename is not exposed');

  const fronts = await call('recomp_list_photos', { pose: 'front' });
  assert.deepEqual(fronts.photos.map((p: any) => p.id), [p1.id]);
  assert.equal((await call('recomp_list_photos', { limit: 1 })).photos.length, 1);

  const fetched = await rpc('tools/call', { name: 'recomp_get_photo', arguments: { id: p1.id } });
  assert.equal(fetched.error, undefined);
  assert.equal(fetched.result.isError, undefined);
  assert.equal(fetched.result.content.length, 2);
  assert.equal(fetched.result.content[0].type, 'text');
  const meta = JSON.parse(fetched.result.content[0].text);
  assert.deepEqual([meta.id, meta.logDate, meta.pose, meta.mimeType, meta.bytes], [p1.id, '2026-12-16', 'front', 'image/jpeg', jpegBytes.length]);
  assert.deepEqual(fetched.result.content[1], { type: 'image', data: jpegBytes.toString('base64'), mimeType: 'image/jpeg' });

  assert.match((await call('recomp_list_photos', { pose: 'upside_down' }, true)).error, /pose/);
  assert.match((await call('recomp_get_photo', { id: 99999 }, true)).error, /no such photo/);
  assert.match((await call('recomp_get_photo', {}, true)).error, /id/);

  bodyMod.deletePhoto(p1.id);
  bodyMod.deletePhoto(p2.id);
});

/* ---------------- workout catalog, apply schedule & log workout ---------------- */

test('recomp_list_workout_catalog, recomp_apply_workout_schedule, recomp_log_workout', async () => {
  const cat = await call('recomp_list_workout_catalog', { category: 'Chest', equipment: 'Dumbbell' });
  assert.ok(cat.exerciseCount >= 2);
  assert.ok(cat.exercises.every((e: any) => e.category === 'Chest' && e.equipment === 'Dumbbell'));
  assert.ok(cat.schedules.length >= 8);

  const applied = await call('recomp_apply_workout_schedule', { scheduleId: 'ppl-3', mode: 'replace', updateWeeklyGoal: true });
  assert.deepEqual(applied.templates.map((t: any) => t.code), ['PUSH', 'PULL', 'LEGS']);

  const logged = await call('recomp_log_workout', {
    date: '2026-12-22',
    templateCode: 'PUSH',
    notes: 'Solid push day',
    exercises: [
      {
        name: 'Incline Dumbbell Press',
        sets: [
          { weightKg: 20, reps: 10, isWarmup: true },
          { weightKg: 30, reps: 10 },
          { weightKg: 30, reps: 10 },
        ],
      },
    ],
  });
  assert.equal(logged.session.templateCode, 'PUSH');
  assert.ok(logged.session.completedAt);
  assert.equal(logged.summary.workingSets, 2);
  assert.equal(logged.summary.volumeKg, 600);
});
