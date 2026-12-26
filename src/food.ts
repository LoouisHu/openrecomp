/** Food logging, the personal food library (which learns from what you log), saved meals and the protein gap. */
import { type DayIntake, type FoodLite, proteinGapCombos, sortLibrary } from './analytics.ts';
import { all, get, run, toApi, tx, type Param } from './db.ts';
import { config } from './config.ts';
import { badRequest, bool, day, has, HttpError, int, notFound, num, numOrNull, oneOf, str } from './http.ts';
import { getSettings } from './settings.ts';
import { addDays, localDay, nowIso } from './time.ts';

export const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];
export const FOOD_CATEGORIES = ['meat_protein', 'dairy', 'produce', 'pantry', 'supplements', 'other'] as const;

export type Food = FoodLite & {
  category: string;
  servingGrams: number | null;
  /** EAN/UPC digits, for a food added from a scanned barcode. */
  barcode: string | null;
  carbsG: number;
  fatG: number;
  isStaple: boolean;
  createdAt: string;
  updatedAt: string;
};
export type FoodLog = {
  id: number;
  logDate: string;
  mealSlot: MealSlot;
  foodId: number | null;
  savedMealId: number | null;
  label: string;
  servings: number;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  createdAt: string;
};
export type Totals = { kcal: number; proteinG: number; carbsG: number; fatG: number; entries: number };

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

/* ---------------- library ---------------- */

export function listFoods(q = ''): Food[] {
  const rows = q ? all('SELECT * FROM foods WHERE name LIKE ? ORDER BY name', `%${q.replace(/[%_]/g, '')}%`) : all('SELECT * FROM foods ORDER BY name');
  return rows.map((r) => toApi<Food>(r));
}

export function smartLibrary(now = Date.now(), q = '') {
  return sortLibrary(listFoods(q), now);
}

export function getFood(id: number): Food {
  const r = get('SELECT * FROM foods WHERE id = ?', id);
  if (!r) throw notFound('no such food');
  return toApi<Food>(r);
}

type FoodFields = { name: string; category: string; servingLabel: string; servingGrams: number | null; barcode: string | null; kcal: number; proteinG: number; carbsG: number; fatG: number; isStaple: boolean };

function foodFields(body: Record<string, unknown>, partial: boolean): Partial<FoodFields> {
  const out: Partial<FoodFields> = {};
  if (!partial || has(body, 'name')) out.name = str(body.name, 'name', 120, true);
  if (has(body, 'category')) out.category = oneOf(body.category, 'category', FOOD_CATEGORIES);
  else if (!partial) out.category = 'other';
  if (has(body, 'servingLabel')) out.servingLabel = str(body.servingLabel, 'servingLabel', 60) || '1 serving';
  else if (!partial) out.servingLabel = '1 serving';
  if (has(body, 'servingGrams')) out.servingGrams = numOrNull(body.servingGrams, 'servingGrams', { min: 0, max: 5000 });
  else if (!partial) out.servingGrams = null;
  if (has(body, 'barcode')) out.barcode = body.barcode == null || body.barcode === '' ? null : normalizeBarcode(body.barcode);
  else if (!partial) out.barcode = null;
  for (const k of ['kcal', 'proteinG', 'carbsG', 'fatG'] as const) {
    if (has(body, k)) out[k] = num(body[k], k, { min: 0, max: k === 'kcal' ? 10_000 : 1000 });
    else if (!partial) out[k] = 0;
  }
  if (has(body, 'isStaple')) out.isStaple = bool(body.isStaple, 'isStaple');
  else if (!partial) out.isStaple = false;
  return out;
}

export function createFood(body: Record<string, unknown>): Food {
  const f = foodFields(body, false) as FoodFields;
  if (get('SELECT id FROM foods WHERE name = ? COLLATE NOCASE', f.name)) throw badRequest(`a food called "${f.name}" already exists`);
  const now = nowIso();
  const { lastInsertRowid } = run(
    `INSERT INTO foods (name, category, serving_label, serving_grams, barcode, kcal, protein_g, carbs_g, fat_g, use_count, last_used_at, is_staple, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)`,
    f.name,
    f.category,
    f.servingLabel,
    f.servingGrams,
    f.barcode,
    f.kcal,
    f.proteinG,
    f.carbsG,
    f.fatG,
    f.isStaple ? 1 : 0,
    now,
    now,
  );
  return getFood(lastInsertRowid);
}

const FOOD_COLS: Record<keyof FoodFields, string> = {
  name: 'name',
  category: 'category',
  servingLabel: 'serving_label',
  servingGrams: 'serving_grams',
  barcode: 'barcode',
  kcal: 'kcal',
  proteinG: 'protein_g',
  carbsG: 'carbs_g',
  fatG: 'fat_g',
  isStaple: 'is_staple',
};

export function updateFood(id: number, body: Record<string, unknown>): Food {
  getFood(id);
  const f = foodFields(body, true);
  if (f.name && get('SELECT id FROM foods WHERE name = ? COLLATE NOCASE AND id != ?', f.name, id)) throw badRequest(`a food called "${f.name}" already exists`);
  const sets: string[] = [];
  const values: Param[] = [];
  for (const [k, v] of Object.entries(f) as [keyof FoodFields, unknown][]) {
    sets.push(`${FOOD_COLS[k]} = ?`);
    values.push(typeof v === 'boolean' ? (v ? 1 : 0) : (v as Param));
  }
  if (sets.length) run(`UPDATE foods SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, ...values, nowIso(), id);
  return getFood(id);
}

export function deleteFood(id: number): void {
  if (!run('DELETE FROM foods WHERE id = ?', id).changes) throw notFound('no such food');
}

function touchFood(id: number, now = nowIso()): void {
  run('UPDATE foods SET use_count = use_count + 1, last_used_at = ? WHERE id = ?', now, id);
}

/* ---------------- logs ---------------- */

export function getLog(id: number): FoodLog {
  const r = get('SELECT * FROM food_logs WHERE id = ?', id);
  if (!r) throw notFound('no such log entry');
  return toApi<FoodLog>(r);
}

export function logsForDay(date: string): FoodLog[] {
  return all('SELECT * FROM food_logs WHERE log_date = ? ORDER BY created_at, id', date).map((r) => toApi<FoodLog>(r));
}

export function totalsOf(logs: Pick<FoodLog, 'kcal' | 'proteinG' | 'carbsG' | 'fatG'>[]): Totals {
  const t = { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0, entries: logs.length };
  for (const l of logs) {
    t.kcal += l.kcal;
    t.proteinG += l.proteinG;
    t.carbsG += l.carbsG;
    t.fatG += l.fatG;
  }
  return { kcal: Math.round(t.kcal), proteinG: r1(t.proteinG), carbsG: r1(t.carbsG), fatG: r1(t.fatG), entries: t.entries };
}

export function dayTotals(date: string): Totals {
  const r = get<{ kcal: number | null; p: number | null; c: number | null; f: number | null; n: number }>(
    'SELECT SUM(kcal) AS kcal, SUM(protein_g) AS p, SUM(carbs_g) AS c, SUM(fat_g) AS f, COUNT(*) AS n FROM food_logs WHERE log_date = ?',
    date,
  )!;
  return { kcal: Math.round(r.kcal ?? 0), proteinG: r1(r.p ?? 0), carbsG: r1(r.c ?? 0), fatG: r1(r.f ?? 0), entries: Number(r.n) };
}

/** Totals per day for [from, to] (only days with entries). */
export function intakeByDay(from: string, to: string): DayIntake[] {
  return all<{ d: string; kcal: number; p: number; n: number }>(
    'SELECT log_date AS d, SUM(kcal) AS kcal, SUM(protein_g) AS p, COUNT(*) AS n FROM food_logs WHERE log_date BETWEEN ? AND ? GROUP BY log_date ORDER BY log_date',
    from,
    to,
  ).map((r) => ({ date: r.d, kcal: Math.round(r.kcal), proteinG: r1(r.p), entries: Number(r.n) }));
}

/**
 * The dinners you keep coming back to, from the dinner slot of the last `days` days (before `date`):
 * - dishes: the same set of foods on one evening (e.g. "Beef mince + Sweet potato"), most often eaten first;
 * - foods: the single foods that show up at dinner most.
 * A saved meal logged at dinner counts under its own name.
 */
export function favoriteDinners(date: string, days = 120, limit = 8) {
  const rows = all<{ d: string; label: string; saved: string | null; kcal: number; p: number }>(
    `SELECT l.log_date AS d, l.label, m.name AS saved, l.kcal, l.protein_g AS p
     FROM food_logs l LEFT JOIN saved_meals m ON m.id = l.saved_meal_id
     WHERE l.meal_slot = 'dinner' AND l.log_date >= ? AND l.log_date < ? ORDER BY l.log_date, l.id`,
    addDays(date, -days),
    date,
  );
  const evenings = new Map<string, { names: Map<string, string>; kcal: number; p: number }>();
  for (const r of rows) {
    const e = evenings.get(r.d) ?? { names: new Map(), kcal: 0, p: 0 };
    const name = (r.saved ?? r.label).trim();
    e.names.set(name.toLowerCase(), name);
    e.kcal += r.kcal;
    e.p += r.p;
    evenings.set(r.d, e);
  }
  type Agg = { name: string; times: number; lastEaten: string; kcal: number; p: number };
  const dishes = new Map<string, Agg>();
  const foods = new Map<string, Omit<Agg, 'kcal' | 'p'>>();
  for (const [d, e] of evenings) {
    const names = [...e.names.entries()].sort(([a], [b]) => a.localeCompare(b));
    const key = names.map(([k]) => k).join(' + ');
    const dish = dishes.get(key) ?? { name: names.map(([, n]) => n).join(' + '), times: 0, lastEaten: d, kcal: 0, p: 0 };
    dish.times++;
    dish.lastEaten = d;
    dish.kcal += e.kcal;
    dish.p += e.p;
    dishes.set(key, dish);
    for (const [k, n] of names) {
      const f = foods.get(k) ?? { name: n, times: 0, lastEaten: d };
      f.times++;
      f.lastEaten = d;
      foods.set(k, f);
    }
  }
  const rank = <T extends { times: number; lastEaten: string }>(a: T, b: T) => b.times - a.times || b.lastEaten.localeCompare(a.lastEaten);
  return {
    days,
    eveningsLogged: evenings.size,
    dishes: [...dishes.values()]
      .sort(rank)
      .slice(0, limit)
      .map((x) => ({ name: x.name, times: x.times, lastEaten: x.lastEaten, avgKcal: Math.round(x.kcal / x.times), avgProteinG: r1(x.p / x.times) })),
    foods: [...foods.values()].sort(rank).slice(0, limit + 4),
  };
}

/** A food you often log in a slot, at the amount you usually take: one tap logs { foodId, servings }. */
export type UsualFood = { foodId: number; name: string; servingLabel: string; servingGrams: number | null; servings: number; kcal: number; proteinG: number; times: number };
/** Foods you keep logging together in a slot. Log it again as the saved meal, or by copying the slot of `fromDate`. */
export type UsualMeal = { name: string; foodIds: number[]; items: number; savedMealId: number | null; fromDate: string; times: number; kcal: number; proteinG: number; /** What a copy will log, so the phone can do it without signal (day-store.js); not for a saved meal. */ entries?: Pick<FoodLog, 'foodId' | 'savedMealId' | 'label' | 'servings' | 'kcal' | 'proteinG' | 'carbsG' | 'fatG'>[] };

const USUAL_DAYS = 60;
/** Days after which a habit counts for a third (e^-1): last week's breakfast matters more than last month's. */
const USUAL_FADE_DAYS = 21;

const heaviest = <K>(weights: Map<K, number>): K | undefined => [...weights.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
const add = <K>(m: Map<K, number>, k: K, n: number) => m.set(k, (m.get(k) ?? 0) + n);

/**
 * What you usually eat per meal slot, from the `USUAL_DAYS` days up to `date`: foods with the amount you usually take
 * (recent days count more), topped up from the smart library order while a slot has little history, and up to two
 * whole meals eaten at least three times before `date`. `servings` is the usual amount per food over all slots.
 */
export function usualFoods(date: string, library: Food[], savedMeals: SavedMeal[], limit = 6) {
  const rows = all<{ d: string; slot: MealSlot; food: number | null; saved: number | null; servings: number; kcal: number; p: number }>(
    'SELECT log_date AS d, meal_slot AS slot, food_id AS food, saved_meal_id AS saved, servings, kcal, protein_g AS p FROM food_logs WHERE log_date > ? AND log_date <= ? ORDER BY log_date, id',
    addDays(date, -USUAL_DAYS),
    date,
  );
  const byId = new Map(library.map((f) => [f.id, f]));
  const weight = (d: string) => Math.exp(-Math.round((Date.parse(date) - Date.parse(d)) / 86_400_000) / USUAL_FADE_DAYS);
  type Habit = { times: number; score: number; amounts: Map<number, number> };
  const inSlot = new Map<MealSlot, Map<number, Habit>>(MEAL_SLOTS.map((s) => [s, new Map()]));
  const anywhere = new Map<number, Map<number, number>>();
  const plates = new Map<string, { d: string; slot: MealSlot; rows: typeof rows }>();
  for (const r of rows) {
    const w = weight(r.d);
    if (r.food != null && byId.has(r.food)) {
      const habits = inSlot.get(r.slot)!;
      const habit = habits.get(r.food) ?? { times: 0, score: 0, amounts: new Map() };
      habit.times++;
      habit.score += w;
      add(habit.amounts, r.servings, w);
      habits.set(r.food, habit);
      const amounts = anywhere.get(r.food) ?? new Map<number, number>();
      add(amounts, r.servings, w);
      anywhere.set(r.food, amounts);
    }
    if (r.d < date) {
      const plate = plates.get(`${r.d} ${r.slot}`) ?? { d: r.d, slot: r.slot, rows: [] };
      plate.rows.push(r);
      plates.set(`${r.d} ${r.slot}`, plate);
    }
  }
  const usual = (f: Food, servings: number, times: number): UsualFood => ({
    foodId: f.id,
    name: f.name,
    servingLabel: f.servingLabel,
    servingGrams: f.servingGrams,
    servings,
    kcal: Math.round(f.kcal * servings),
    proteinG: r1(f.proteinG * servings),
    times,
  });
  const servings = new Map([...anywhere].map(([food, amounts]) => [food, heaviest(amounts)!]));

  /* The same foods on one plate; a plate with a one-off entry can't be repeated from the library, so it is left out. */
  type Dish = { slot: MealSlot; foodIds: number[]; times: number; score: number; last: { d: string; rows: typeof rows } };
  const dishes = new Map<string, Dish>();
  for (const plate of plates.values()) {
    if (plate.rows.some((r) => r.food == null || !byId.has(r.food))) continue;
    const foodIds = [...new Set(plate.rows.map((r) => r.food!))].sort((a, b) => a - b);
    if (foodIds.length < 2) continue;
    const key = `${plate.slot} ${foodIds.join(' ')}`;
    const dish = dishes.get(key) ?? { slot: plate.slot, foodIds, times: 0, score: 0, last: plate };
    dish.times++;
    dish.score += weight(plate.d);
    dish.last = plate; // rows are in date order
    dishes.set(key, dish);
  }
  const meal = ({ slot, foodIds, times, last }: Dish): UsualMeal => {
    const savedId = last.rows[0]!.saved;
    const saved = savedId != null && last.rows.every((r) => r.saved === savedId) ? savedMeals.find((m) => m.id === savedId) : undefined;
    const names = [...new Set(last.rows.map((r) => byId.get(r.food!)!.name))];
    const totals = saved?.totals ?? { kcal: Math.round(last.rows.reduce((n, r) => n + r.kcal, 0)), proteinG: r1(last.rows.reduce((n, r) => n + r.p, 0)) };
    return { name: saved?.name ?? names.join(' + '), foodIds, items: saved?.items.length ?? last.rows.length, savedMealId: saved?.id ?? null, fromDate: last.d, times, kcal: totals.kcal, proteinG: totals.proteinG, ...(saved ? {} : { entries: logsForDay(last.d).filter((l) => l.mealSlot === slot).map(({ foodId, savedMealId, label, servings, kcal, proteinG, carbsG, fatG }) => ({ foodId, savedMealId, label, servings, kcal, proteinG, carbsG, fatG })) }) };
  };

  const slots = MEAL_SLOTS.map((slot) => {
    const habits = [...inSlot.get(slot)!].sort(([, a], [, b]) => b.score - a.score).slice(0, limit);
    const foods = habits.map(([food, h]) => usual(byId.get(food)!, heaviest(h.amounts)!, h.times));
    const have = new Set(foods.map((f) => f.foodId));
    for (const f of library) {
      if (foods.length >= limit) break;
      if (have.has(f.id) || f.category === 'supplements' || (!f.kcal && !f.proteinG)) continue;
      foods.push(usual(f, servings.get(f.id) ?? 1, 0));
    }
    const meals = [...dishes.values()]
      .filter((x) => x.slot === slot && x.times >= 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .map(meal);
    return { slot, foods, meals };
  });
  return { slots, servings };
}

/**
 * The seven days around `date` for the Food page: the last week when it holds `date`, else the week (counted back
 * from today) that does; a planned day ends its own week. Averages are over the logged days, without today: it isn't over.
 */
export function foodWeek(date: string, today = localDay(), proteinMin = getSettings().proteinMin) {
  const ago = Math.round((Date.parse(today) - Date.parse(date)) / 86_400_000);
  const to = ago < 0 ? date : addDays(today, -7 * Math.floor(ago / 7));
  const from = addDays(to, -6);
  const logged = new Map(intakeByDay(from, to).map((d) => [d.date, d]));
  const days: DayIntake[] = Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((d) => logged.get(d) ?? { date: d, kcal: 0, proteinG: 0, entries: 0 });
  const over = days.filter((d) => d.entries && d.date < today);
  const mean = (pick: (d: DayIntake) => number) => (over.length ? Math.round(over.reduce((n, d) => n + pick(d), 0) / over.length) : null);
  return { from, to, days, daysLogged: over.length, avgProteinG: mean((d) => d.proteinG), avgKcal: mean((d) => d.kcal), proteinDays: over.filter((d) => d.proteinG >= proteinMin).length };
}

export function groupBySlot(logs: FoodLog[]) {
  return MEAL_SLOTS.map((slot) => {
    const entries = logs.filter((l) => l.mealSlot === slot);
    return { slot, entries, totals: totalsOf(entries) };
  });
}

type Macros = { kcal: number; proteinG: number; carbsG: number; fatG: number };

/**
 * Log an entry. With `foodId`, macros come from the food (per serving × servings) unless given. Without it, `label`
 * and the per-serving macros are given, and the food is learned into the library (unless saveToLibrary is false).
 * Macros in the body are always per serving; the stored entry holds totals.
 */
export function logFood(body: Record<string, unknown>, now = nowIso()): FoodLog {
  const date = day(body.date);
  const slot = oneOf(body.mealSlot ?? 'snack', 'mealSlot', MEAL_SLOTS);
  const servings = has(body, 'servings') ? num(body.servings, 'servings', { min: 0.05, max: 50 }) : 1;
  const saveToLibrary = body.saveToLibrary !== false;
  return tx(() => {
    let food: Food | null = null;
    if (body.foodId != null) food = getFood(Number(body.foodId));
    const label = str(body.label, 'label', 120) || food?.name || '';
    if (!label) throw badRequest('label (or foodId) is required');
    const per: Macros = { kcal: food?.kcal ?? 0, proteinG: food?.proteinG ?? 0, carbsG: food?.carbsG ?? 0, fatG: food?.fatG ?? 0 };
    for (const k of ['kcal', 'proteinG', 'carbsG', 'fatG'] as const) {
      if (has(body, k)) per[k] = num(body[k], k, { min: 0, max: k === 'kcal' ? 10_000 : 1000 });
    }
    if (!food && saveToLibrary) {
      const existing = get('SELECT * FROM foods WHERE name = ? COLLATE NOCASE', label);
      if (existing) food = toApi<Food>(existing);
      else {
        food = createFood({
          name: label,
          category: has(body, 'category') ? body.category : 'other',
          servingLabel: body.servingLabel ?? '1 serving',
          servingGrams: body.servingGrams ?? null,
          barcode: body.barcode ?? null,
          ...per,
        });
      }
    }
    if (food) touchFood(food.id, now);
    const { lastInsertRowid } = run(
      'INSERT INTO food_logs (log_date, meal_slot, food_id, saved_meal_id, label, servings, kcal, protein_g, carbs_g, fat_g, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      date,
      slot,
      food?.id ?? null,
      null,
      label,
      servings,
      r1(per.kcal * servings),
      r1(per.proteinG * servings),
      r1(per.carbsG * servings),
      r1(per.fatG * servings),
      now,
    );
    return getLog(lastInsertRowid);
  });
}

/** Change an entry. Macros given are per serving; changing only `servings` rescales the totals. */
export function updateLog(id: number, body: Record<string, unknown>): FoodLog {
  const cur = getLog(id);
  const servings = has(body, 'servings') ? num(body.servings, 'servings', { min: 0.05, max: 50 }) : cur.servings;
  const per: Macros = { kcal: cur.kcal / cur.servings, proteinG: cur.proteinG / cur.servings, carbsG: cur.carbsG / cur.servings, fatG: cur.fatG / cur.servings };
  for (const k of ['kcal', 'proteinG', 'carbsG', 'fatG'] as const) {
    if (has(body, k)) per[k] = num(body[k], k, { min: 0, max: k === 'kcal' ? 10_000 : 1000 });
  }
  const date = has(body, 'date') ? day(body.date) : cur.logDate;
  const slot = has(body, 'mealSlot') ? oneOf(body.mealSlot, 'mealSlot', MEAL_SLOTS) : cur.mealSlot;
  const label = has(body, 'label') ? str(body.label, 'label', 120, true) : cur.label;
  run(
    'UPDATE food_logs SET log_date = ?, meal_slot = ?, label = ?, servings = ?, kcal = ?, protein_g = ?, carbs_g = ?, fat_g = ? WHERE id = ?',
    date,
    slot,
    label,
    servings,
    r1(per.kcal * servings),
    r1(per.proteinG * servings),
    r1(per.carbsG * servings),
    r1(per.fatG * servings),
    id,
  );
  return getLog(id);
}

export function deleteLog(id: number): void {
  if (!run('DELETE FROM food_logs WHERE id = ?', id).changes) throw notFound('no such log entry');
}

/** Copy a day's entries (or one meal slot's) to another day, optionally into a different slot. */
export function copyDay(body: Record<string, unknown>): { copied: number; logs: FoodLog[] } {
  const toDate = day(body.toDate, 'toDate');
  const fromDate = has(body, 'fromDate') ? day(body.fromDate, 'fromDate') : addDays(toDate, -1);
  const slot = has(body, 'mealSlot') && body.mealSlot !== null && body.mealSlot !== '' ? oneOf(body.mealSlot, 'mealSlot', MEAL_SLOTS) : null;
  const toSlot = has(body, 'toMealSlot') && body.toMealSlot ? oneOf(body.toMealSlot, 'toMealSlot', MEAL_SLOTS) : null;
  if (fromDate === toDate && !toSlot) throw badRequest('fromDate and toDate are the same day');
  const now = nowIso();
  return tx(() => {
    const src = slot ? all('SELECT * FROM food_logs WHERE log_date = ? AND meal_slot = ? ORDER BY id', fromDate, slot) : all('SELECT * FROM food_logs WHERE log_date = ? ORDER BY id', fromDate);
    const ids: number[] = [];
    for (const r of src) {
      ids.push(
        run(
          'INSERT INTO food_logs (log_date, meal_slot, food_id, saved_meal_id, label, servings, kcal, protein_g, carbs_g, fat_g, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          toDate,
          toSlot ?? (r.meal_slot as string),
          r.food_id as Param,
          r.saved_meal_id as Param,
          r.label as string,
          r.servings as number,
          r.kcal as number,
          r.protein_g as number,
          r.carbs_g as number,
          r.fat_g as number,
          now,
        ).lastInsertRowid,
      );
      if (r.food_id != null) touchFood(Number(r.food_id), now);
    }
    return { copied: ids.length, logs: ids.map(getLog) };
  });
}

/* ---------------- saved meals ---------------- */

export type SavedMealItem = { id: number; savedMealId: number; foodId: number | null; label: string; servings: number; kcal: number; proteinG: number; carbsG: number; fatG: number };
/** One portion: `items` and `totals`. A dish cooked for more says how many it makes, and what all of it weighed. */
export type SavedMeal = { id: number; name: string; defaultSlot: MealSlot; notes: string; portions: number; cookedG: number | null; useCount: number; lastUsedAt: string | null; createdAt: string; items: SavedMealItem[]; totals: Totals };

export function listSavedMeals(): SavedMeal[] {
  const meals = all('SELECT * FROM saved_meals ORDER BY use_count DESC, COALESCE(last_used_at, created_at) DESC, name');
  const items = all('SELECT * FROM saved_meal_items ORDER BY id').map((r) => toApi<SavedMealItem>(r));
  return meals.map((m) => {
    const meal = toApi<Omit<SavedMeal, 'items' | 'totals'>>(m);
    const its = items.filter((i) => i.savedMealId === meal.id);
    return { ...meal, items: its, totals: totalsOf(its) };
  });
}

export function getSavedMeal(id: number): SavedMeal {
  const m = listSavedMeals().find((x) => x.id === id);
  if (!m) throw notFound('no such saved meal');
  return m;
}

const PORTIONS = { min: 1, max: 24 };
/** The items of a body. With `portions` they are for the whole dish, and come back for one portion. */
function mealItemsFromBody(raw: unknown, portions = 1): Omit<SavedMealItem, 'id' | 'savedMealId'>[] {
  const part = (n: number) => (portions === 1 ? r1(n) : Math.round((n / portions) * 1000) / 1000);
  if (!Array.isArray(raw) || !raw.length) throw badRequest('items must be a non-empty list');
  if (raw.length > 50) throw badRequest('at most 50 items');
  return raw.map((x, i) => {
    if (!x || typeof x !== 'object') throw badRequest(`items[${i}] must be an object`);
    const b = x as Record<string, unknown>;
    const food = b.foodId != null ? getFood(Number(b.foodId)) : null;
    const servings = has(b, 'servings') ? num(b.servings, `items[${i}].servings`, { min: 0.05, max: 50 }) : 1;
    const label = str(b.label, `items[${i}].label`, 120) || food?.name || '';
    if (!label) throw badRequest(`items[${i}] needs a label or foodId`);
    const per: Macros = { kcal: food?.kcal ?? 0, proteinG: food?.proteinG ?? 0, carbsG: food?.carbsG ?? 0, fatG: food?.fatG ?? 0 };
    for (const k of ['kcal', 'proteinG', 'carbsG', 'fatG'] as const) if (has(b, k)) per[k] = num(b[k], `items[${i}].${k}`, { min: 0, max: 10_000 });
    return { foodId: food?.id ?? null, label, servings: Math.round((servings / portions) * 10_000) / 10_000, kcal: part(per.kcal * servings), proteinG: part(per.proteinG * servings), carbsG: part(per.carbsG * servings), fatG: part(per.fatG * servings) };
  });
}

function insertMealItems(mealId: number, items: Omit<SavedMealItem, 'id' | 'savedMealId'>[]): void {
  for (const it of items) {
    run(
      'INSERT INTO saved_meal_items (saved_meal_id, food_id, label, servings, kcal, protein_g, carbs_g, fat_g) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      mealId,
      it.foodId,
      it.label,
      it.servings,
      it.kcal,
      it.proteinG,
      it.carbsG,
      it.fatG,
    );
  }
}

/**
 * Save a meal from `items` (per-serving macros, like logging), or from what was logged in one slot of a day
 * (`fromDate` + `mealSlot`). With `portions`, the items are for the whole dish.
 */
export function createSavedMeal(body: Record<string, unknown>): SavedMeal {
  const name = str(body.name, 'name', 120, true);
  const portions = has(body, 'portions') ? int(body.portions, 'portions', PORTIONS) : 1;
  let items: Omit<SavedMealItem, 'id' | 'savedMealId'>[];
  let defaultSlot: MealSlot = has(body, 'defaultSlot') ? oneOf(body.defaultSlot, 'defaultSlot', MEAL_SLOTS) : 'snack';
  if (has(body, 'fromDate')) {
    const fromDate = day(body.fromDate, 'fromDate');
    const slot = oneOf(body.mealSlot, 'mealSlot', MEAL_SLOTS);
    if (!has(body, 'defaultSlot')) defaultSlot = slot;
    items = logsForDay(fromDate)
      .filter((l) => l.mealSlot === slot)
      .map((l) => ({ foodId: l.foodId, label: l.label, servings: l.servings, kcal: l.kcal, proteinG: l.proteinG, carbsG: l.carbsG, fatG: l.fatG }));
    if (!items.length) throw badRequest(`nothing logged for ${slot} on ${fromDate}`);
  } else {
    items = mealItemsFromBody(body.items, portions);
  }
  const id = tx(() => {
    const { lastInsertRowid } = run('INSERT INTO saved_meals (name, default_slot, notes, portions, use_count, last_used_at, created_at) VALUES (?, ?, ?, ?, 0, NULL, ?)', name, defaultSlot, str(body.notes, 'notes', 500), portions, nowIso());
    insertMealItems(lastInsertRowid, items);
    return lastInsertRowid;
  });
  return getSavedMeal(id);
}

export function updateSavedMeal(id: number, body: Record<string, unknown>): SavedMeal {
  getSavedMeal(id);
  tx(() => {
    if (has(body, 'name')) run('UPDATE saved_meals SET name = ? WHERE id = ?', str(body.name, 'name', 120, true), id);
    if (has(body, 'defaultSlot')) run('UPDATE saved_meals SET default_slot = ? WHERE id = ?', oneOf(body.defaultSlot, 'defaultSlot', MEAL_SLOTS), id);
    if (has(body, 'notes')) run('UPDATE saved_meals SET notes = ? WHERE id = ?', str(body.notes, 'notes', 500), id);
    if (has(body, 'portions')) run('UPDATE saved_meals SET portions = ? WHERE id = ?', int(body.portions, 'portions', PORTIONS), id);
    if (has(body, 'cookedG')) run('UPDATE saved_meals SET cooked_g = ? WHERE id = ?', body.cookedG == null ? null : int(body.cookedG, 'cookedG', { min: 1, max: 50_000 }), id);
    if (has(body, 'items')) {
      const items = mealItemsFromBody(body.items, has(body, 'portions') ? int(body.portions, 'portions', PORTIONS) : 1);
      run('DELETE FROM saved_meal_items WHERE saved_meal_id = ?', id);
      insertMealItems(id, items);
    }
  });
  return getSavedMeal(id);
}

export function deleteSavedMeal(id: number): void {
  if (!run('DELETE FROM saved_meals WHERE id = ?', id).changes) throw notFound('no such saved meal');
}

/** Log every item of a saved meal in one go (optionally scaled, e.g. 0.5 for half a portion). */
export function logSavedMeal(id: number, body: Record<string, unknown>): { logs: FoodLog[]; totals: Totals } {
  const meal = getSavedMeal(id);
  const date = day(body.date);
  const slot = has(body, 'mealSlot') ? oneOf(body.mealSlot, 'mealSlot', MEAL_SLOTS) : meal.defaultSlot;
  const scale = has(body, 'scale') ? num(body.scale, 'scale', { min: 0.02, max: 24 }) : 1;
  const now = nowIso();
  const logs = tx(() => {
    const ids = meal.items.map(
      (it) =>
        run(
          'INSERT INTO food_logs (log_date, meal_slot, food_id, saved_meal_id, label, servings, kcal, protein_g, carbs_g, fat_g, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          date,
          slot,
          it.foodId,
          meal.id,
          it.label,
          Math.max(0.01, r2(it.servings * scale)),
          r1(it.kcal * scale),
          r1(it.proteinG * scale),
          r1(it.carbsG * scale),
          r1(it.fatG * scale),
          now,
        ).lastInsertRowid,
    );
    for (const it of meal.items) if (it.foodId != null) touchFood(it.foodId, now);
    run('UPDATE saved_meals SET use_count = use_count + 1, last_used_at = ? WHERE id = ?', now, meal.id);
    return ids.map(getLog);
  });
  return { logs, totals: totalsOf(logs) };
}

/* ---------------- barcodes (Open Food Facts) ---------------- */

/** EAN-8, UPC-A (12), EAN-13 or GTIN-14 digits; spaces and dashes are ignored. Anything else is a 400. */
export function normalizeBarcode(raw: unknown): string {
  const code = String(raw ?? '').replace(/[\s-]/g, '');
  if (!/^\d{8,14}$/.test(code)) throw badRequest('barcode must be 8–14 digits (EAN/UPC)');
  return code;
}

export type BarcodeProduct = {
  barcode: string;
  name: string;
  brand: string;
  servingLabel: string;
  servingGrams: number | null;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  /** 'library': a food you already have (foodId set); 'openfoodfacts': looked up online; 'added': typed in from the label. */
  source: 'library' | 'openfoodfacts' | 'added';
  foodId?: number;
};

const OFF_FIELDS = 'product_name,brands,serving_size,serving_quantity,nutriments';
const OFF_TIMEOUT_MS = 6000;

const nonNeg = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/**
 * An Open Food Facts v2 product as per-serving macros: per serving when the product lists a serving weight and
 * per-serving energy or protein, else per 100 g. null when it has no usable nutrition facts.
 */
export function parseOffProduct(code: string, data: unknown): Omit<BarcodeProduct, 'source' | 'foodId'> | null {
  const product = (data as { product?: Record<string, unknown> } | null)?.product;
  if (!product || typeof product !== 'object') return null;
  const n = (product.nutriments ?? {}) as Record<string, unknown>;
  const kcalOf = (suffix: string) => nonNeg(n[`energy-kcal_${suffix}`]) ?? (nonNeg(n[`energy_${suffix}`]) != null ? nonNeg(n[`energy_${suffix}`])! / 4.184 : null);
  const macros = (suffix: string) => ({ kcal: kcalOf(suffix), proteinG: nonNeg(n[`proteins_${suffix}`]), carbsG: nonNeg(n[`carbohydrates_${suffix}`]), fatG: nonNeg(n[`fat_${suffix}`]) });
  const servingGrams = nonNeg(product.serving_quantity);
  const perServing = macros('serving');
  const per100 = macros('100g');
  let chosen: typeof perServing;
  let servingLabel: string;
  let grams: number | null;
  if (servingGrams && servingGrams > 0 && (perServing.kcal != null || perServing.proteinG != null)) {
    chosen = perServing;
    grams = r1(servingGrams);
    servingLabel = String(product.serving_size ?? '').trim().slice(0, 60) || `${fmtNum(grams)} g`;
  } else if (per100.kcal != null || per100.proteinG != null) {
    chosen = per100;
    grams = 100;
    servingLabel = '100 g';
  } else return null;
  const brand = String(product.brands ?? '').split(',')[0]!.trim().slice(0, 60);
  const name = String(product.product_name ?? '').trim().replace(/\s+/g, ' ').slice(0, 120) || (brand ? `${brand} product` : `Product ${code}`);
  return {
    barcode: code,
    name,
    brand,
    servingLabel,
    servingGrams: grams,
    kcal: Math.round(chosen.kcal ?? 0),
    proteinG: r1(chosen.proteinG ?? 0),
    carbsG: r1(chosen.carbsG ?? 0),
    fatG: r1(chosen.fatG ?? 0),
  };
}
const fmtNum = (n: number) => String(Math.round(n * 10) / 10);

/** The food in your library with this barcode. */
function ownProduct(code: string): BarcodeProduct | null {
  const local = get('SELECT * FROM foods WHERE barcode = ? ORDER BY use_count DESC, id LIMIT 1', code);
  if (!local) return null;
  const f = toApi<Food>(local);
  return { barcode: code, name: f.name, brand: '', servingLabel: f.servingLabel, servingGrams: f.servingGrams, kcal: f.kcal, proteinG: f.proteinG, carbsG: f.carbsG, fatG: f.fatG, source: 'library', foodId: f.id };
}

/**
 * A scanned barcode: your library first (a food saved with this barcode), else Open Food Facts, fetched here so
 * the browser's CSP can stay connect-src 'self'. 404 when the product (or its nutrition facts) is unknown, 502
 * when Open Food Facts can't be reached.
 */
export async function lookupBarcode(raw: unknown): Promise<BarcodeProduct> {
  const code = normalizeBarcode(raw);
  const own = ownProduct(code);
  if (own) return own;
  const data = await offGet(`${config.off.url}/api/v2/product/${code}.json?fields=${OFF_FIELDS}`);
  if (data === null || (data as { status?: unknown } | null)?.status === 0) throw unknownProduct(code);
  const product = parseOffProduct(code, data);
  if (!product) {
    const p = ((data as { product?: Record<string, unknown> }).product ?? {}) as Record<string, unknown>;
    throw new HttpError(404, `product ${code} has no nutrition facts on Open Food Facts yet`, {
      missing: 'nutrition',
      canShare: offCanShare(),
      name: String(p.product_name ?? '').trim().slice(0, 120),
      brand: String(p.brands ?? '').split(',')[0]!.trim().slice(0, 60),
    });
  }
  return { ...product, source: 'openfoodfacts' };
}

/** An answer from Open Food Facts; null for a 404, and a 502 with a readable message when it does not work. */
async function offGet(url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { headers: offHeaders(), signal: AbortSignal.timeout(OFF_TIMEOUT_MS) });
  } catch (err) {
    const timedOut = (err as Error)?.name === 'TimeoutError';
    throw new HttpError(502, timedOut ? 'Open Food Facts took too long to answer; try again or enter the macros by hand' : 'could not reach Open Food Facts; try again or enter the macros by hand');
  }
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status === 404) return null;
    throw new HttpError(502, res.status === 429 ? 'Open Food Facts is busy; try again in a minute' : `Open Food Facts answered ${res.status}; try again later`);
  }
  try {
    return await res.json();
  } catch {
    throw new HttpError(502, 'Open Food Facts sent an unreadable answer');
  }
}

/** A product as their search service gives it: brands as "xx:arla-protein", and nutrition only per 100 g. */
function parseOffHit(hit: Record<string, unknown>) {
  const barcode = String(hit.code ?? '');
  const n = (hit.nutriments ?? {}) as Record<string, unknown>;
  const per100 = (k: string) => nonNeg(n[`${k}_100g`]);
  const kj = per100('energy-kj');
  const kcal = per100('energy-kcal') ?? (kj == null ? null : kj / 4.184);
  // Entered by volunteers: leave out what has no name, no numbers, or numbers no food can have.
  if (!/^\d{8,14}$/.test(barcode) || !String(hit.product_name ?? '').trim() || per100('proteins') == null || kcal == null) return null;
  if (kcal > 950 || ['proteins', 'carbohydrates', 'fat'].reduce((sum, k) => sum + (per100(k) ?? 0), 0) > 105) return null;
  const words = String([hit.brands].flat()[0] ?? '').replace(/^[a-z]{2}:/, '');
  const brand = words === words.toLowerCase() ? words.replace(/-/g, ' ').replace(/(^|\s)\S/g, (c) => c.toUpperCase()) : words;
  const grams = nonNeg(hit.serving_quantity);
  const macros = { 'energy-kcal': kcal, proteins: per100('proteins'), carbohydrates: per100('carbohydrates'), fat: per100('fat') };
  const per = (suffix: string, g: number) => Object.fromEntries(Object.entries(macros).map(([k, v]) => [`${k}_${suffix}`, ((v ?? 0) * g) / 100]));
  // "40.0g" says no more than its weight, which is shown anyway; "1 bar (60 g)" does.
  const serving_size = /^[\d.,]+\s*g(r(am)?)?$/i.test(String(hit.serving_size ?? '').trim()) ? '' : hit.serving_size;
  return parseOffProduct(barcode, { product: { ...hit, serving_size, brands: brand, nutriments: { ...per('100g', 100), ...(grams && grams >= 5 && grams <= 1000 ? per('serving', grams) : {}) } } });
}

/**
 * Products by name, for one you can't scan (it is in the fridge at home, or the wrapper is gone). A product that is
 * already in your library comes back as that food.
 */
export async function searchProducts(raw: unknown): Promise<{ products: BarcodeProduct[] }> {
  // Their search has its own language (quotes, colons, AND/OR): send only words.
  const words = String(raw ?? '').slice(0, 80).toLowerCase().replace(/[^\p{L}\p{M}\p{N}%.,']+/gu, ' ').trim();
  if (words.length < 2) throw badRequest('type at least 2 letters of the product');
  const params = new URLSearchParams({ q: words, langs: [...new Set([config.off.lang, 'nl', 'en'])].join(','), page_size: '40', fields: `code,${OFF_FIELDS}` });
  const data = (await offGet(`${config.off.searchUrl}/search?${params}`)) as { hits?: unknown } | null;
  if (!Array.isArray(data?.hits)) throw new HttpError(502, 'Open Food Facts could not search for this; try other words');
  const products: BarcodeProduct[] = [];
  const seen = new Set<string>();
  for (const hit of data.hits as Record<string, unknown>[]) {
    const p = parseOffHit(hit ?? {});
    if (!p) continue;
    // The same product in another package size stands there more than once.
    const same = [p.name.toLowerCase(), p.brand.toLowerCase(), p.kcal, p.proteinG].join('|');
    if (seen.has(same)) continue;
    seen.add(same);
    products.push(ownProduct(p.barcode) ?? { ...p, source: 'openfoodfacts' });
    if (products.length === 15) break;
  }
  return { products };
}

/** The 404 for a barcode Open Food Facts doesn't know; the app then offers to add the product. */
const unknownProduct = (code: string) => new HttpError(404, `no product with barcode ${code} on Open Food Facts yet`, { missing: 'product', canShare: offCanShare() });

/** True when an Open Food Facts account is configured, so products you add are shared there too. */
export const offCanShare = () => !!(config.off.user && config.off.password);

function offHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': `Recomp/${config.build} (self-hosted nutrition tracker)`, Accept: 'application/json' };
  // Their test server sits behind a published HTTP login (off/off) that only keeps search engines out.
  if (new URL(config.off.url).hostname.endsWith('openfoodfacts.net')) headers.Authorization = `Basic ${Buffer.from('off:off').toString('base64')}`;
  return headers;
}

/** The account and app fields every Open Food Facts write carries. */
function offForm(code: string): FormData {
  const form = new FormData();
  form.set('code', code);
  form.set('user_id', config.off.user);
  form.set('password', config.off.password);
  form.set('app_name', 'Recomp');
  form.set('app_version', config.build);
  return form;
}

const OFF_WRITE_TIMEOUT_MS = 15000;

/** POST a form to Open Food Facts; the JSON answer, or an Error with a message fit for a toast. */
async function offPost(path: string, form: FormData): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(`${config.off.url}${path}`, { method: 'POST', body: form, headers: offHeaders(), signal: AbortSignal.timeout(OFF_WRITE_TIMEOUT_MS) });
  } catch (err) {
    throw new Error((err as Error)?.name === 'TimeoutError' ? 'Open Food Facts took too long to answer' : 'could not reach Open Food Facts');
  }
  const text = await res.text().catch(() => '');
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* their login errors can come back as a web page */
  }
  if (!res.ok || !data || typeof data !== 'object') {
    if (res.status === 401 || res.status === 403 || /incorrect|password/i.test(text.slice(0, 2000))) throw new Error('Open Food Facts refused the account: check RECOMP_OFF_USER and RECOMP_OFF_PASSWORD');
    throw new Error(`Open Food Facts answered ${res.status}`);
  }
  return data as Record<string, unknown>;
}

/** Per-100 g nutrition as on a European label. The four macros are required; the rest helps Open Food Facts' Nutri-Score. */
const LABEL_NUTRIENTS = [
  ['kcal', 'energy-kcal', 'kcal', 900, true],
  ['proteinG', 'proteins', 'g', 100, true],
  ['carbsG', 'carbohydrates', 'g', 100, true],
  ['fatG', 'fat', 'g', 100, true],
  ['sugarsG', 'sugars', 'g', 100, false],
  ['satFatG', 'saturated-fat', 'g', 100, false],
  ['fiberG', 'fiber', 'g', 100, false],
  ['saltG', 'salt', 'g', 100, false],
] as const;

export type AddedProduct = BarcodeProduct & {
  /** True when the product went to Open Food Facts; shareError says why it didn't when sharing was on. */
  shared: boolean;
  shareError?: string;
};

/**
 * A product a scan didn't find (or found without nutrition facts), typed in from its label per 100 g. With an Open
 * Food Facts account set (and share not false) it's added there, for you and everyone else; either way you get it
 * back as per-serving macros to log, like a scan result. existing: the product is on Open Food Facts already, so
 * only its nutrition facts (and an extra brand) are sent, never its name.
 */
export async function addBarcodeProduct(raw: unknown, body: Record<string, unknown>): Promise<AddedProduct> {
  const code = normalizeBarcode(raw);
  const name = str(body.name, 'name', 120, true).replace(/\s+/g, ' ');
  const brand = str(body.brand ?? '', 'brand', 60);
  const quantity = str(body.quantity ?? '', 'quantity', 40);
  const existing = has(body, 'existing') ? bool(body.existing, 'existing') : false;
  const share = (has(body, 'share') ? bool(body.share, 'share') : true) && offCanShare();
  const servingGrams = numOrNull(body.servingGrams === '' ? null : body.servingGrams, 'servingGrams', { min: 0.1, max: 5000 });
  const per100: Record<string, number | null> = {};
  for (const [key, , , max, required] of LABEL_NUTRIENTS) {
    const v = body[key];
    per100[key] = required ? num(v, key, { min: 0, max }) : numOrNull(v === '' ? null : v, key, { min: 0, max });
  }
  if (per100.proteinG! + per100.carbsG! + per100.fatG! > 101) throw badRequest('protein, carbs and fat add up to more than 100 g per 100 g: check the label');
  if ((per100.sugarsG ?? 0) > per100.carbsG! + 0.5) throw badRequest('sugars can’t be more than carbs');
  if ((per100.satFatG ?? 0) > per100.fatG! + 0.5) throw badRequest('saturated fat can’t be more than fat');

  const grams = servingGrams ? r1(servingGrams) : 100;
  const f = grams / 100;
  const product: BarcodeProduct = {
    barcode: code,
    name,
    brand,
    servingLabel: `${fmtNum(grams)} g`,
    servingGrams: grams,
    kcal: Math.round(per100.kcal! * f),
    proteinG: r1(per100.proteinG! * f),
    carbsG: r1(per100.carbsG! * f),
    fatG: r1(per100.fatG! * f),
    source: 'added',
  };
  if (!share) return { ...product, shared: false };

  const form = offForm(code);
  form.set('lc', config.off.lang);
  if (!existing) {
    form.set('product_name', name);
    if (quantity) form.set('quantity', quantity);
  }
  if (brand) form.set('add_brands', brand);
  form.set('nutrition_data_per', '100g');
  if (servingGrams) form.set('serving_size', `${fmtNum(grams)} g`);
  for (const [key, offKey, unit] of LABEL_NUTRIENTS) {
    const v = per100[key];
    if (v == null) continue;
    form.set(`nutriment_${offKey}`, String(v));
    form.set(`nutriment_${offKey}_unit`, unit);
  }
  form.set('comment', `Added with Recomp ${config.build} after a barcode scan found ${existing ? 'no nutrition facts' : 'nothing'}`);
  try {
    const data = await offPost('/cgi/product_jqm2.pl', form);
    if (Number(data.status) !== 1) throw new Error(`Open Food Facts didn't save it: ${String(data.status_verbose ?? 'no reason given').slice(0, 120)}`);
    return { ...product, shared: true };
  } catch (err) {
    console.warn(`[recomp] adding ${code} to Open Food Facts failed: ${(err as Error).message}`);
    return { ...product, shared: false, shareError: (err as Error).message };
  }
}

export const OFF_PHOTO_FIELDS = ['front', 'nutrition', 'ingredients'] as const;

/** A label photo for a product (front, nutrition table, ingredients) sent on to Open Food Facts; kept nowhere here. */
export async function addBarcodePhoto(raw: unknown, field: unknown, data: Buffer): Promise<{ ok: true; imageId: string | null }> {
  const code = normalizeBarcode(raw);
  const which = oneOf(field, 'field', OFF_PHOTO_FIELDS);
  if (!offCanShare()) throw new HttpError(409, 'no Open Food Facts account is set up on the server');
  if (!data.length) throw badRequest('the photo is empty');
  if (data.length > config.maxPhotoBytes) throw new HttpError(413, 'photo too large (max 10 MB)');
  const jpeg = data[0] === 0xff && data[1] === 0xd8;
  const png = data.subarray(0, 4).toString('hex') === '89504e47';
  if (!jpeg && !png) throw badRequest('send the photo as a JPEG or PNG');
  const imagefield = `${which}_${config.off.lang}`;
  const form = offForm(code);
  form.set('imagefield', imagefield);
  form.set(`imgupload_${imagefield}`, new Blob([new Uint8Array(data)], { type: jpeg ? 'image/jpeg' : 'image/png' }), `${which}.${jpeg ? 'jpg' : 'png'}`);
  let answer: Record<string, unknown>;
  try {
    answer = await offPost('/cgi/product_image_upload.pl', form);
  } catch (err) {
    throw new HttpError(502, (err as Error).message);
  }
  // A photo Open Food Facts already has comes back "not ok" with the existing image's id: that's fine too.
  const imageId = answer.imgid != null ? String(answer.imgid) : (answer.image as { imgid?: unknown } | undefined)?.imgid != null ? String((answer.image as { imgid: unknown }).imgid) : null;
  if (answer.status !== 'status ok' && !(/already/i.test(String(answer.error ?? answer.debug ?? '')) && imageId)) {
    throw new HttpError(502, `Open Food Facts didn't take the photo: ${String(answer.error ?? answer.debug ?? answer.status ?? 'no reason given').slice(0, 120)}`);
  }
  return { ok: true, imageId };
}

/* ---------------- protein gap ---------------- */

export function proteinGap(date: string, now = Date.now()) {
  const s = getSettings();
  const totals = dayTotals(date);
  const proteinRemainingG = r1(Math.max(0, s.proteinTarget - totals.proteinG));
  const kcalRemaining = Math.round(s.kcalTarget - totals.kcal);
  const combos = proteinGapCombos({ proteinGapG: proteinRemainingG, kcalRemaining, foods: listFoods(), savedMeals: listSavedMeals(), now });
  return { date, totals, proteinTargetG: s.proteinTarget, proteinRemainingG, kcalTarget: s.kcalTarget, kcalRemaining, flexKcal: 150, combos };
}

export function foodPage(date: string, now = Date.now()) {
  const s = getSettings();
  const logs = logsForDay(date);
  const totals = totalsOf(logs);
  const library = sortLibrary(listFoods(), now);
  const savedMeals = listSavedMeals();
  const usual = usualFoods(date, library, savedMeals);
  return {
    date,
    targets: { kcalMin: s.kcalMin, kcalTarget: s.kcalTarget, kcalMax: s.kcalMax, proteinMin: s.proteinMin, proteinTarget: s.proteinTarget, proteinMax: s.proteinMax },
    totals,
    remaining: { kcal: Math.round(s.kcalTarget - totals.kcal), proteinG: r1(s.proteinTarget - totals.proteinG) },
    week: foodWeek(date, localDay(now), s.proteinMin),
    slots: groupBySlot(logs),
    /** What you usually eat per slot, for one-tap logging. */
    usual: usual.slots,
    /** usualServings: the amount you usually log of this food (1 when it isn't in your recent log). */
    library: library.map((f) => ({ ...f, usualServings: usual.servings.get(f.id) ?? 1 })),
    savedMeals,
    proteinGap: proteinGap(date, now),
    yesterday: { date: addDays(date, -1), totals: dayTotals(addDays(date, -1)) },
  };
}

