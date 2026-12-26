/**
 * The day on the phone: what Today, Food, the Body log and the Shop last got from the server is kept per account, so they
 * open without signal, and what you do there (log food, saved meals, drinks, supplements, steps, weight; tick off and
 * change the shopping list) counts right away and is sent later through the outbox. It sits between the screens and the server (api.js setKeeper), so a screen asks and
 * saves as always and gets the same kind of answer. Only today's data; the sign-in page removes it (static/login.js).
 *
 * The sums here mirror src/food.ts, src/hydration.ts and src/dashboard.ts; as soon as the server answers, its numbers win.
 */
import { addDays, api, ApiError, badSignal, noAnswer, setKeeper, today, unreachable } from './api.js';
import { answerTo, pending, send, sentPath, settled, tempId } from './outbox.js';

const SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'];
const DRINKS = [['water', 'Water'], ['coffee', 'Coffee'], ['coke_zero', 'Coke Zero'], ['tea', 'Tea'], ['sparkling_water', 'Sparkling water'], ['electrolytes', 'Electrolyte drink'], ['other', 'Other']];
/** Kept answers that are not about one day (/api/<name>). */
const UNDATED = ['settings', 'shopping', 'pantry'];
/** A copy this old says too little about today. */
const MAX_AGE_DAYS = 7;
const r1 = (n) => Math.round(n * 10) / 10;
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

let account = null;
let fromPhone = false;
const listeners = new Set();

/** Listen to whether the screens show what the phone last knew (true) or the server's answer (false). */
export function onDaySource(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function source(phone) {
  if (phone === fromPhone) return;
  fromPhone = phone;
  for (const fn of listeners) fn(phone);
}

/** How long a screen waits for the server when the phone has something to show. */
const PATIENCE = 800;
/** Counts what was saved: an answer that was asked for before that is older than what the phone knows. */
let edits = 0;
let instant = false;
let late = () => {};
/** `fn` is called when the server's answer came after the screen was already filled from the phone, and says something else. */
export const onLateAnswer = (fn) => (late = fn);
/** Runs `fn` (drawing a screen) with everything the phone has, without asking again. */
export async function withoutAsking(fn) {
  instant = true;
  try {
    await fn();
  } finally {
    instant = false;
  }
}
/** Whether two answers say the same (`score`: how foods are sorted, it moves with the clock). */
const text = (data) => JSON.stringify(data, (k, v) => (k === 'score' ? undefined : v));

/* ---------------------------------------------------------------- the kept answers */

const prefix = () => `recomp.day.${account}.`;

/** Which kept answer a GET is: { key, kind, date }, or null for everything that isn't kept. */
function kept(path) {
  const [p, query] = path.split('?');
  const params = new URLSearchParams(query);
  const range = params.get('range') ?? '';
  const date = params.get('date');
  if (UNDATED.includes(p.slice(5))) return { key: p.slice(5), kind: p.slice(5), date: today() };
  const oneDay = /^\/api\/metrics\/(\d{4}-\d{2}-\d{2})$/.exec(p);
  if (oneDay) return { key: 'metric', kind: 'metric', date: oneDay[1] };
  const kind = { '/api/dashboard': 'dashboard', '/api/food': 'food', '/api/hydration': 'hydration', '/api/supplements/day': 'supplements', '/api/metrics': 'metrics' }[p];
  if (!kind || !date || range === 'all' || range === '90d') return null;
  return { key: range ? `${kind}.${range}` : kind, kind, date };
}

function readKey(key) {
  try {
    return JSON.parse(localStorage.getItem(prefix() + key) ?? 'null');
  } catch {
    return null;
  }
}
function writeKey(key, value) {
  try {
    localStorage.setItem(prefix() + key, JSON.stringify(value));
  } catch {
    localStorage.removeItem(prefix() + key); // no room: better nothing than something old
  }
}

/** The kept answer for `date`; one from an earlier day is turned into the start of this one. */
function read({ key, kind }, date) {
  const doc = readKey(key);
  if (!doc) return null;
  if (doc.date === date) return doc.data;
  if (doc.date > date || addDays(doc.date, MAX_AGE_DAYS) < date) return null;
  return newDay(kind, doc.data, doc.date, date);
}

function newDay(kind, data, from, date) {
  if (kind === 'dashboard') {
    data.date = date;
    data.metrics = emptyMetric(date);
    data.steps.today = null;
    data.hydration = drinks({ ...data.hydration, date }, []);
    untick(data.supplements.items);
    data.nudges = data.nudges.filter((n) => n.id === 'protein-gap');
    eat(data, []);
  } else if (kind === 'food') {
    data.yesterday = { date: addDays(date, -1), totals: addDays(from, 1) === date ? data.totals : totalsOf([]) };
    data.date = date;
    for (const s of data.slots) s.entries = [];
    if (data.week) data.week = weekTo(date, data.week, data.targets.proteinMin);
    eatPage(data);
  } else if (kind === 'hydration') {
    data.date = date;
    drinks(data, []);
  } else if (kind === 'supplements') untick(data.items);
  else if (kind === 'metrics') data.today = emptyMetric(date);
  else if (kind === 'metric') return emptyMetric(date);
  return data;
}
/** The Food page's week, moved along to end on `date`; averages are over the logged days before it (as in src/food.ts). */
function weekTo(date, week, proteinMin) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(date, i - 6)).map((d) => week.days.find((x) => x.date === d) ?? { date: d, kcal: 0, proteinG: 0, entries: 0 });
  const over = days.filter((d) => d.entries && d.date < date);
  const mean = (k) => (over.length ? Math.round(over.reduce((n, d) => n + d[k], 0) / over.length) : null);
  return { from: days[0].date, to: date, days, daysLogged: over.length, avgProteinG: mean('proteinG'), avgKcal: mean('kcal'), proteinDays: over.filter((d) => d.proteinG >= proteinMin).length };
}
const emptyMetric = (logDate) => ({ logDate, weightKg: null, waistCm: null, bodyFatPct: null, steps: null, notes: '', updatedAt: null });
const untick = (items) => items.forEach((it) => it.slots.forEach((s) => ((s.taken = false), (s.takenAt = null))));

/** Change every kept answer of `date`: fn(kind, data). */
function change(date, fn) {
  const at = prefix();
  for (const full of Object.keys(localStorage).filter((k) => k.startsWith(at))) {
    const key = full.slice(at.length);
    const kind = key.split('.')[0];
    if (UNDATED.includes(kind) || kind === 'logs') continue;
    const data = read({ key, kind }, date);
    if (!data) continue;
    fn(kind, data);
    writeKey(key, { date, data });
  }
}

/* ---------------------------------------------------------------- food */

function totalsOf(logs) {
  const t = { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };
  for (const l of logs) for (const k of Object.keys(t)) t[k] += l[k];
  return { kcal: Math.round(t.kcal), proteinG: r1(t.proteinG), carbsG: r1(t.carbsG), fatG: r1(t.fatG), entries: logs.length };
}

/** The Food page's sums after its entries changed. */
function eatPage(data) {
  for (const s of data.slots) s.totals = totalsOf(s.entries);
  data.totals = totalsOf(data.slots.flatMap((s) => s.entries));
  const t = data.targets;
  data.remaining = { kcal: Math.round(t.kcalTarget - data.totals.kcal), proteinG: r1(t.proteinTarget - data.totals.proteinG) };
  if (data.proteinGap) Object.assign(data.proteinGap, { date: data.date, totals: data.totals, proteinRemainingG: Math.max(0, data.remaining.proteinG), kcalRemaining: data.remaining.kcal });
  const day = data.week?.days.find((d) => d.date === data.date);
  if (day) Object.assign(day, { kcal: data.totals.kcal, proteinG: data.totals.proteinG, entries: data.totals.entries });
}

/** The same on Today, which has only the sums: `logs` are all entries of the day. */
function eat(data, logs) {
  const t = data.targets;
  const totals = totalsOf(logs);
  data.today.totals = totals;
  data.today.remaining = { kcal: Math.round(t.kcalTarget - totals.kcal), proteinG: r1(t.proteinTarget - totals.proteinG) };
  data.today.kcalStatus = totals.kcal < t.kcalMin ? 'under' : totals.kcal > t.kcalMax ? 'over' : 'in_range';
  data.today.proteinStatus = totals.proteinG < t.proteinMin ? 'under' : totals.proteinG > t.proteinMax ? 'over' : 'in_range';
  data.today.slots = SLOTS.map((slot) => {
    const of = logs.filter((l) => l.mealSlot === slot);
    return { slot, totals: totalsOf(of), count: of.length };
  });
  const left = Math.round(t.proteinTarget - totals.proteinG);
  data.nudges = data.nudges.flatMap((n) => {
    if (n.id === 'late-day-low-intake') return totals.proteinG >= t.proteinMin * 0.6 && totals.kcal >= t.lowKcalThreshold * 0.5 ? [] : [{ ...n, message: n.message.replace(/^You're at .*? protein\./, `You're at ${Math.round(totals.kcal).toLocaleString('en-US')} kcal and ${Math.round(totals.proteinG)} g protein.`) }];
    if (n.id !== 'protein-gap' && n.id !== 'protein-hit') return [n];
    if (left <= 0) return [{ id: 'protein-hit', level: 'success', title: 'Protein target hit', message: `${Math.round(totals.proteinG)} g of ${t.proteinTarget} g. Nice work.` }];
    return [{ ...n, id: 'protein-gap', level: 'info', title: `${left}g protein left today`, message: `${Math.round(totals.proteinG)} of ${t.proteinTarget} g so far. Protein is priority #1 for keeping muscle while losing fat.` }];
  });
}

/** Today's entries as the phone knows them, whichever screen they came from. */
function entries(date) {
  const doc = readKey('logs');
  return doc?.date === date ? doc.data : null;
}
function setEntries(date, logs) {
  writeKey('logs', { date, data: logs });
  change(date, (kind, data) => {
    if (kind === 'food') {
      for (const s of data.slots) s.entries = logs.filter((l) => l.mealSlot === s.slot);
      eatPage(data);
    } else if (kind === 'dashboard') eat(data, logs);
  });
}
/** Entries as the Food page last had them, or none when the day has none yet; null when the phone can't know. */
function knownEntries(date) {
  const known = entries(date);
  if (known) return known;
  const food = read({ key: 'food', kind: 'food' }, date);
  if (food) return food.slots.flatMap((s) => s.entries);
  return null;
}

/** A log entry as the server would make it (macros in the body are per serving). */
function entryOf(body) {
  const page = read({ key: 'food', kind: 'food' }, body.date);
  const food = body.foodId == null ? null : page?.library.find((f) => f.id === Number(body.foodId));
  if (body.foodId != null && !food) return null;
  const servings = num(body.servings) ?? 1;
  const per = (k) => (num(body[k]) ?? food?.[k] ?? 0) * servings;
  return entry({ foodId: food?.id ?? null, label: body.label || food?.name || '', servings, kcal: per('kcal'), proteinG: per('proteinG'), carbsG: per('carbsG'), fatG: per('fatG') }, body.date, body.mealSlot ?? 'snack');
}
const entry = (e, logDate, mealSlot) => ({ id: tempId(), logDate, mealSlot, foodId: e.foodId ?? null, savedMealId: e.savedMealId ?? null, label: e.label, servings: e.servings, kcal: r1(e.kcal), proteinG: r1(e.proteinG), carbsG: r1(e.carbsG), fatG: r1(e.fatG), createdAt: new Date().toISOString() });

/* ---------------------------------------------------------------- drinks, supplements, measurements */

/** A day of drinks with these entries. */
function drinks(day, list) {
  const totalMl = list.reduce((n, e) => n + e.amountMl, 0);
  return Object.assign(day, {
    totalMl,
    progress: day.goalMl > 0 ? Math.round(Math.min(1, totalMl / day.goalMl) * 100) / 100 : 0,
    remainingMl: Math.max(0, day.goalMl - totalMl),
    byType: DRINKS.map(([drinkType, label]) => {
      const of = list.filter((e) => e.drinkType === drinkType);
      return { drinkType, label, totalMl: of.reduce((n, e) => n + e.amountMl, 0), count: of.length };
    }).filter((t) => t.count),
    entries: list,
  });
}
function setDrinks(date, fn) {
  change(date, (kind, data) => {
    const day = kind === 'hydration' ? data : kind === 'dashboard' ? data.hydration : null;
    if (!day) return;
    drinks(day, fn(day.entries));
    if (kind === 'dashboard' && day.totalMl >= day.goalMl / 2) data.nudges = data.nudges.filter((n) => n.id !== 'hydration');
  });
}

function setTick(date, { supplementId, slotId, taken }) {
  change(date, (kind, data) => {
    const items = kind === 'supplements' ? data.items : kind === 'dashboard' ? data.supplements.items : null;
    const slot = items?.find((i) => i.id === supplementId)?.slots.find((s) => s.id === slotId);
    if (!slot) return;
    slot.taken = taken;
    slot.takenAt = taken ? new Date().toISOString() : null;
    if (kind === 'dashboard' && taken) data.nudges = data.nudges.filter((n) => n.id !== `supplement:${supplementId}:${slotId}`);
  });
}

const MEASURES = ['weightKg', 'waistCm', 'bodyFatPct', 'steps', 'notes'];
const merge = (metric, body) => ({ ...metric, ...Object.fromEntries(MEASURES.filter((k) => k in body).map((k) => [k, k === 'notes' ? String(body[k] ?? '') : num(body[k])])), updatedAt: new Date().toISOString() });

function setMetric(date, metric) {
  change(date, (kind, data) => {
    if (kind === 'metric') Object.assign(data, metric);
    if (kind === 'metrics') {
      data.today = metric;
      data.entries = [metric, ...data.entries.filter((e) => e.logDate !== date)];
    }
    const points = kind === 'metrics' ? data.points : kind === 'dashboard' ? data.body.series.points : null;
    const status = kind === 'metrics' ? data.status : kind === 'dashboard' ? data.body : null;
    if (!points) return;
    if (kind === 'dashboard') {
      data.metrics = metric;
      data.steps.today = metric.steps;
    }
    let p = points.find((x) => x.date === date);
    if (!p) points.push((p = { ...points.at(-1), date }));
    p.weightKg = metric.weightKg;
    p.waistCm = metric.waistCm;
    const week = points.filter((x) => x.date > addDays(date, -7) && x.date <= date && x.weightKg != null).map((x) => x.weightKg);
    p.avg7 = week.length ? Math.round((week.reduce((a, b) => a + b, 0) / week.length) * 100) / 100 : null;
    if (metric.weightKg != null) Object.assign(status.latest, { date, weightKg: metric.weightKg, avg7: p.avg7 });
    if (metric.waistCm != null) Object.assign(status.latest, { waistCm: metric.waistCm, waistDate: date });
  });
}

/* ---------------------------------------------------------------- the shopping list */

const shopping = () => read({ key: 'shopping', kind: 'shopping' }, today());
const shoppingItem = (id) => shopping()?.items.find((i) => i.id === Number(id));
/** Change the kept list: fn(items) → the new items, sorted and grouped by aisle as the server does it. */
function setShopping(fn) {
  const data = shopping();
  if (!data) return;
  const labels = Object.fromEntries((data.groups ?? []).map((g) => [g.category, g.label]));
  data.items = fn(data.items).sort((a, b) => a.checked - b.checked || a.sortOrder - b.sortOrder);
  data.groups = [...new Set([...Object.keys(labels), ...data.items.map((i) => i.category)])].map((category) => ({ category, label: labels[category], items: data.items.filter((i) => i.category === category) })).filter((g) => g.label && g.items.length);
  data.remaining = data.items.filter((i) => !i.checked).length;
  writeKey('shopping', { date: today(), data });
}

/* ---------------------------------------------------------------- what can be saved without signal */

/**
 * The changes the phone can work out itself. `local(m, body)`: the answer the server would give (null when the phone
 * knows too little), `apply(m, body, answer)`: put it, or the server's own answer, into the kept day.
 */
const CHANGES = [
  {
    method: 'POST',
    path: /^\/api\/food\/log$/,
    local: (_, body) => entryOf(body),
    apply: (_, body, log) => addEntries(body.date, [log]),
    temps: (log) => log.id,
  },
  {
    method: 'POST',
    path: /^\/api\/saved-meals\/(\d+)\/log$/,
    local: ([, id], body) => {
      const meal = read({ key: 'food', kind: 'food' }, body.date)?.savedMeals.find((m) => m.id === Number(id));
      if (!meal) return null;
      const scale = body.scale ?? 1;
      const logs = meal.items.map((it) => entry({ ...it, savedMealId: meal.id, servings: Math.max(0.01, Math.round(it.servings * scale * 100) / 100), kcal: it.kcal * scale, proteinG: it.proteinG * scale, carbsG: it.carbsG * scale, fatG: it.fatG * scale }, body.date, body.mealSlot ?? meal.defaultSlot));
      return { logs, totals: totalsOf(logs) };
    },
    apply: (_, body, { logs }) => addEntries(body.date, logs),
    temps: ({ logs }) => logs.map((l) => l.id),
  },
  {
    // Copying a day needs that day: only the server can, except for a plate you usually eat. Its answer does belong in the kept day.
    method: 'POST',
    path: /^\/api\/food\/copy-day$/,
    local: (_, body) => {
      const slot = read({ key: 'food', kind: 'food' }, body.toDate)?.usual?.find((u) => u.slot === body.mealSlot);
      const plate = slot?.meals.find((m) => m.entries && m.fromDate === body.fromDate);
      return plate ? { logs: plate.entries.map((e) => entry(e, body.toDate, body.mealSlot)) } : null;
    },
    apply: (_, body, { logs }) => addEntries(body.toDate, logs),
    temps: ({ logs }) => logs.map((l) => l.id),
  },
  {
    method: 'PATCH',
    path: /^\/api\/food\/log\/(-?\d+)$/,
    local: ([, id], body) => {
      const cur = knownEntries(today())?.find((l) => l.id === Number(id));
      if (!cur) return null;
      const servings = num(body.servings) ?? cur.servings;
      const per = (k) => r1((num(body[k]) ?? cur[k] / cur.servings) * servings);
      return { ...cur, logDate: body.date ?? cur.logDate, mealSlot: body.mealSlot ?? cur.mealSlot, label: body.label ?? cur.label, servings, kcal: per('kcal'), proteinG: per('proteinG'), carbsG: per('carbsG'), fatG: per('fatG') };
    },
    apply: ([, id], _, log) => {
      const list = knownEntries(today());
      if (list) setEntries(today(), list.map((l) => (l.id === Number(id) ? { ...log, id: l.id } : l)).filter((l) => l.logDate === today()));
    },
  },
  {
    method: 'DELETE',
    path: /^\/api\/food\/log\/(-?\d+)$/,
    local: ([, id]) => (knownEntries(today())?.some((l) => l.id === Number(id)) ? { ok: true } : null),
    apply: ([, id]) => {
      const list = knownEntries(today());
      if (list) setEntries(today(), list.filter((l) => l.id !== Number(id)));
    },
  },
  {
    method: 'POST',
    path: /^\/api\/hydration$/,
    local: (_, body) => ({ id: tempId(), logDate: body.date, drinkType: body.drinkType, label: body.label ?? '', amountMl: Number(body.amountMl), createdAt: new Date().toISOString() }),
    apply: (_, body, drink) => setDrinks(body.date, (list) => [...list, drink]),
    temps: (drink) => drink.id,
  },
  {
    method: 'DELETE',
    path: /^\/api\/hydration\/(-?\d+)$/,
    local: () => ({ ok: true }),
    apply: ([, id]) => setDrinks(today(), (list) => list.filter((e) => e.id !== Number(id))),
  },
  {
    method: 'PUT',
    path: /^\/api\/supplements\/log$/,
    local: (_, body) => {
      const items = read({ key: 'supplements', kind: 'supplements' }, body.date)?.items ?? read({ key: dashboardKey(), kind: 'dashboard' }, body.date)?.supplements.items;
      const item = items?.find((i) => i.id === body.supplementId);
      const slot = item?.slots.find((s) => s.id === body.slotId);
      if (!slot) return null;
      slot.taken = body.taken;
      return { date: body.date, item, items };
    },
    apply: (_, body) => setTick(body.date, body),
  },
  {
    method: 'PUT',
    path: /^\/api\/metrics\/(\d{4}-\d{2}-\d{2})$/,
    local: ([, date], body) => {
      const cur = read({ key: 'metric', kind: 'metric' }, date) ?? read({ key: dashboardKey(), kind: 'dashboard' }, date)?.metrics;
      return cur ? merge(cur, body) : null;
    },
    apply: ([, date], _, metric) => setMetric(date, metric),
  },
  {
    method: 'PATCH',
    path: /^\/api\/shopping\/(-?\d+)$/,
    local: ([, id], body) => {
      const item = shoppingItem(id);
      return item ? { ...item, ...body } : null;
    },
    apply: ([, id], body) => setShopping((items) => items.map((i) => (i.id === Number(id) ? { ...i, ...body } : i))),
  },
  {
    // The same name again: the item that is there is unticked, as on the server.
    method: 'POST',
    path: /^\/api\/shopping$/,
    local: (_, body) => {
      const list = shopping()?.items;
      if (!list) return null;
      const name = String(body.name).trim();
      const there = list.find((i) => i.name.toLowerCase() === name.toLowerCase());
      if (there) return { ...there, checked: false, quantity: body.quantity || there.quantity };
      return { id: tempId(), name, category: body.category ?? 'pantry', quantity: body.quantity ?? '', checked: false, sourceFoodId: null, isDefaultStaple: false, sortOrder: Math.max(-1, ...list.map((i) => i.sortOrder)) + 1, createdAt: new Date().toISOString() };
    },
    apply: (_, body, item) => setShopping((items) => [...items.filter((i) => i.id !== item.id), item]),
    temps: (item) => (item.id < 0 ? item.id : undefined),
  },
  {
    method: 'DELETE',
    path: /^\/api\/shopping\/(-?\d+)$/,
    local: ([, id]) => (shoppingItem(id) ? { ok: true } : null),
    apply: ([, id]) => setShopping((items) => items.filter((i) => i.id !== Number(id))),
  },
  {
    method: 'POST',
    path: /^\/api\/shopping\/clear-checked$/,
    local: () => (shopping() ? { removed: shopping().items.filter((i) => i.checked).length } : null),
    apply: () => setShopping((items) => items.filter((i) => !i.checked)),
  },
];
const dashboardKey = () => `dashboard.${localStorage.getItem('recomp.range') || '30d'}`;

function addEntries(date, logs) {
  const list = knownEntries(date);
  if (list) setEntries(date, [...list, ...logs]);
}

const dateOf = (m, body) => body?.date ?? body?.toDate ?? (/^\d{4}-/.test(m[1] ?? '') ? m[1] : today());

/* ---------------------------------------------------------------- between the screens and the server */

const direct = (method, path, body, opts) => api(method, path, body, { ...opts, direct: true });

async function ask(path, opts, k) {
  const copy = read(k, k.date);
  if (instant && copy) return copy;
  // What is still on this phone goes first: until then the copy is newer than what the server knows.
  const sent = await settled(copy ? PATIENCE : 2500);
  if (!sent && copy) {
    source(true);
    return copy;
  }
  const seen = edits;
  const answer = direct('GET', path, undefined, { ...opts, ...(copy ? { timeout: 12_000 } : {}) }).then((data) => {
    if (seen === edits) {
      writeKey(k.key, { date: k.date, data });
      if (k.kind === 'food') writeKey('logs', { date: k.date, data: data.slots.flatMap((s) => s.entries) });
      if (k.kind === 'dashboard') checkEntries(data);
    }
    source(false);
    return data;
  });
  if (!copy) return answer;
  const before = text(copy);
  let timer;
  const wait = new Promise((r) => (timer = setTimeout(r, badSignal() ? 300 : PATIENCE)));
  const failed = (err) => {
    if (!unreachable(err)) throw err;
    source(true);
    return copy;
  };
  const inTime = await Promise.race([answer.catch(failed), wait]).finally(() => clearTimeout(timer));
  if (inTime) return inTime;
  noAnswer(); // until it comes after all: don't let the next tap wait long
  answer.then((data) => seen === edits && text(data) !== before && late(), failed).catch(() => {});
  return copy;
}

/**
 * Every change goes through the outbox, so it is on the phone before anything can go wrong and changes arrive in the
 * order they were made. The screen gets the server's answer, or the phone's own when that takes too long.
 */
async function save(c, m, method, path, body, opts) {
  edits++;
  const answer = c.local(m, body);
  if (/\/-\d+$/.test(path)) {
    // Something made on this phone has its real id once it was sent.
    const real = sentPath(path);
    if (real) {
      c.apply(m, body, answer ?? {}); // the kept day may still have it under its temporary id
      return save(c, c.path.exec(real), method, real, body, opts);
    }
    if (!answer) throw new ApiError(404, 'That was not saved.');
  }
  if (!answer) {
    // The phone doesn't know enough to keep this one. Changes that wait go first.
    if (pending() && !badSignal()) await settled(1500);
    const data = await direct(method, path, body, { ...opts, timeout: badSignal() ? 2500 : 6000, headers: { 'X-Recomp-Account': String(account) } });
    edits++;
    c.apply(m, body, data);
    return data;
  }
  const temp = c.temps?.(answer);
  const key = send(method, path, body, Array.isArray(temp) ? { temps: temp } : { temp });
  const heard = await answerTo(key, badSignal() ? 400 : 2500);
  if (heard?.error) throw heard.error;
  if (!heard) noAnswer(); // don't let the next tap wait as long
  edits++;
  // Another change may have been counted in the meantime: work it out again, unless it has ids that were sent along.
  const data = heard?.data ?? (temp == null ? c.local(m, body) : null) ?? answer;
  c.apply(m, body, data);
  return data;
}

/**
 * Today only has the sums. When the phone doesn't know the entries (and your foods) behind them, because Food wasn't
 * opened yet or something was logged elsewhere, it fetches the Food page quietly a moment later.
 */
let catchUp = 0;
function checkEntries({ date, today: { totals } }) {
  const known = readKey('food')?.date === date && entries(date);
  const mine = known && totalsOf(known);
  if (mine && mine.entries === totals.entries && mine.kcal === totals.kcal) return;
  clearTimeout(catchUp);
  const path = `/api/food?date=${date}`;
  catchUp = setTimeout(() => date === today() && ask(path, {}, kept(path)).catch(() => {}), 3000);
  catchUp?.unref?.();
}

/** Start for the signed-in account (its id). Undefined from the keeper: not ours, ask the server as usual. */
export function startDayStore(accountId) {
  account = accountId;
  setKeeper((method, path, body, opts) => {
    if (method === 'GET') {
      const k = kept(path);
      return k && k.date === today() ? ask(path, opts, k) : undefined;
    }
    for (const c of CHANGES) {
      const m = c.method === method && c.path.exec(path);
      if (m && dateOf(m, body) === today()) return save(c, m, method, path, body, opts);
    }
    return undefined;
  });
}
