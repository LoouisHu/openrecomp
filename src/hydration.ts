/** Hydration: drinks per day by type (water, coffee, Coke Zero, …) against a daily fluid goal. */
import { all, get, run, toApi } from './db.ts';
import { day, has, int, notFound, oneOf, str } from './http.ts';
import { getSettings } from './settings.ts';
import { addDays, dayRange, localDay, nowIso } from './time.ts';

export const DRINK_TYPES = ['water', 'coffee', 'coke_zero', 'tea', 'sparkling_water', 'electrolytes', 'other'] as const;
export type DrinkType = (typeof DRINK_TYPES)[number];

/** Labels and one-tap volumes (ml) per drink type, in the order the app shows them. */
export const DRINKS: { type: DrinkType; label: string; presets: number[] }[] = [
  { type: 'water', label: 'Water', presets: [250, 500] },
  { type: 'coffee', label: 'Coffee', presets: [200] },
  { type: 'coke_zero', label: 'Coke Zero', presets: [330] },
  { type: 'tea', label: 'Tea', presets: [250] },
  { type: 'sparkling_water', label: 'Sparkling water', presets: [330] },
  { type: 'electrolytes', label: 'Electrolyte drink', presets: [500] },
  { type: 'other', label: 'Other', presets: [250] },
];
const LABELS = Object.fromEntries(DRINKS.map((d) => [d.type, d.label])) as Record<DrinkType, string>;
export const drinkLabel = (t: string): string => LABELS[t as DrinkType] ?? 'Other';

export const MAX_DRINK_ML = 3000;

export type HydrationLog = { id: number; logDate: string; drinkType: DrinkType; label: string; amountMl: number; createdAt: string };
export type DrinkTotal = { drinkType: DrinkType; label: string; totalMl: number; count: number };
export type HydrationDay = { date: string; totalMl: number; count: number };

export function logsForDay(date: string): HydrationLog[] {
  return all('SELECT * FROM hydration_logs WHERE log_date = ? ORDER BY created_at, id', date).map((r) => toApi<HydrationLog>(r));
}

/** Per drink type (in DRINKS order), only the types drunk. */
export function totalsByType(entries: Pick<HydrationLog, 'drinkType' | 'amountMl'>[]): DrinkTotal[] {
  return DRINKS.map((d) => {
    const of = entries.filter((e) => e.drinkType === d.type);
    return { drinkType: d.type, label: d.label, totalMl: of.reduce((n, e) => n + e.amountMl, 0), count: of.length };
  }).filter((t) => t.count > 0);
}

/** One day: total, goal, progress (0–1, capped), the split per drink type and every entry. */
export function daySummary(date: string, goalMl = getSettings().hydrationGoalMl) {
  const entries = logsForDay(date);
  const totalMl = entries.reduce((n, e) => n + e.amountMl, 0);
  return {
    date,
    totalMl,
    goalMl,
    progress: goalMl > 0 ? Math.round(Math.min(1, totalMl / goalMl) * 100) / 100 : 0,
    remainingMl: Math.max(0, goalMl - totalMl),
    byType: totalsByType(entries),
    entries,
  };
}

/** Totals per day in [from, to] (days without drinks left out). */
export function hydrationByDay(from: string, to: string): HydrationDay[] {
  return all<{ d: string; ml: number; n: number }>('SELECT log_date AS d, SUM(amount_ml) AS ml, COUNT(*) AS n FROM hydration_logs WHERE log_date BETWEEN ? AND ? GROUP BY log_date ORDER BY log_date', from, to).map((r) => ({
    date: r.d,
    totalMl: Number(r.ml),
    count: Number(r.n),
  }));
}

/** GET /api/hydration: the day, the 7 days before it (average over the days logged) and the drink types. */
export function hydrationPage(date: string) {
  const goalMl = getSettings().hydrationGoalMl;
  const from = addDays(date, -7);
  const to = addDays(date, -1);
  const logged = hydrationByDay(from, to);
  const byDate = new Map(logged.map((d) => [d.date, d.totalMl]));
  return {
    ...daySummary(date, goalMl),
    week: {
      from,
      to,
      days: dayRange(from, to).map((d) => ({ date: d, totalMl: byDate.get(d) ?? 0 })),
      daysLogged: logged.length,
      avgMl: logged.length ? Math.round(logged.reduce((n, d) => n + d.totalMl, 0) / logged.length) : null,
      daysAtGoal: logged.filter((d) => d.totalMl >= goalMl).length,
    },
    drinkTypes: DRINKS,
  };
}

export type QuickDrink = { drinkType: DrinkType; label: string; amountMl: number };
const QUICK: QuickDrink[] = [
  { drinkType: 'water', label: '', amountMl: 250 },
  { drinkType: 'water', label: '', amountMl: 500 },
  { drinkType: 'coffee', label: '', amountMl: 200 },
  { drinkType: 'coke_zero', label: '', amountMl: 330 },
];

/**
 * The one-tap drinks: what you logged most in the 30 days before `date` (three times or more), filled up to four with
 * the usual glasses. In a fixed order (type, then size), so a button only moves when the drinks themselves change.
 */
export function quickDrinks(date: string): QuickDrink[] {
  const often = all<{ drinkType: DrinkType; label: string; amountMl: number }>(
    `SELECT drink_type AS drinkType, MAX(label) AS label, amount_ml AS amountMl FROM hydration_logs WHERE log_date BETWEEN ? AND ?
     GROUP BY drink_type, label COLLATE NOCASE, amount_ml HAVING COUNT(*) >= 3 ORDER BY COUNT(*) DESC, MAX(id) DESC LIMIT 4`,
    addDays(date, -30),
    addDays(date, -1),
  ).map((r) => ({ drinkType: r.drinkType, label: r.label, amountMl: Number(r.amountMl) }));
  const more = QUICK.filter((q) => !often.some((o) => o.drinkType === q.drinkType && o.label === q.label && o.amountMl === q.amountMl));
  const order = (d: QuickDrink) => DRINKS.findIndex((x) => x.type === d.drinkType);
  return [...often, ...more].slice(0, 4).sort((a, b) => order(a) - order(b) || a.amountMl - b.amountMl || a.label.localeCompare(b.label));
}

export function getDrink(id: number): HydrationLog {
  const r = get('SELECT * FROM hydration_logs WHERE id = ?', id);
  if (!r) throw notFound('no such drink');
  return toApi<HydrationLog>(r);
}

/** { date?, drinkType, amountMl, label? } → the new entry. */
export function logDrink(body: Record<string, unknown>): HydrationLog {
  const date = has(body, 'date') && body.date != null && body.date !== '' ? day(body.date) : localDay();
  const drinkType = oneOf(body.drinkType, 'drinkType', DRINK_TYPES);
  const amountMl = int(body.amountMl, 'amountMl', { min: 1, max: MAX_DRINK_ML });
  const label = str(body.label, 'label', 60);
  const { lastInsertRowid } = run('INSERT INTO hydration_logs (log_date, drink_type, label, amount_ml, created_at) VALUES (?, ?, ?, ?, ?)', date, drinkType, label, amountMl, nowIso());
  return getDrink(lastInsertRowid);
}

export function deleteDrink(id: number): void {
  if (!run('DELETE FROM hydration_logs WHERE id = ?', id).changes) throw notFound('no such drink');
}
