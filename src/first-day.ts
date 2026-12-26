/**
 * The first days of an invited account: a short list on Today (your numbers, your foods, a first meal, a first
 * workout) that ticks itself off and goes away when it's done, hidden, or a month old. The owner never gets it.
 */
import { getMetric, putMetric } from './body.ts';
import { currentUser, get, OWNER_DB_FILE, run } from './db.ts';
import { badRequest, bool, has, num } from './http.ts';
import { getSettings, updateSettings, type Settings } from './settings.ts';
import { nowIso } from './time.ts';

const HIDDEN = 'first_day:hidden';
const NUMBERS = 'first_day:numbers';
const SHOW_DAYS = 30;

const isSet = (key: string) => !!get('SELECT 1 FROM meta WHERE key = ?', key);
const set = (key: string) => run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', key, nowIso());
const exists = (sql: string) => !!get(sql);
const r1 = (n: number) => Math.round(n * 10) / 10;

export type FirstDay = {
  numbers: boolean;
  foods: boolean;
  meal: boolean;
  workout: boolean;
  /** What the "Your numbers" form starts with. */
  start: { heightCm: number; weightKg: number | null; targetWeightKg: number; proteinTarget: number; kcalTarget: number };
};

/** The steps and which are done; null when there is nothing (left) to show. */
export function firstDay(now = Date.now()): FirstDay | null {
  const u = currentUser();
  if (!u || u.dbFile === OWNER_DB_FILE || now - Date.parse(u.createdAt) > SHOW_DAYS * 86_400_000 || isSet(HIDDEN)) return null;
  const done = {
    numbers: isSet(NUMBERS),
    foods: exists('SELECT 1 FROM foods LIMIT 1'),
    meal: exists('SELECT 1 FROM food_logs LIMIT 1'),
    workout: exists('SELECT 1 FROM workout_sessions LIMIT 1'),
  };
  if (Object.values(done).every(Boolean)) return null;
  const s = getSettings();
  // Height and weight may be there from the invite page; the targets are still the neutral placeholders.
  return { ...done, start: { heightCm: s.heightCm, weightKg: s.baselineDate ? s.baselineWeightKg : null, targetWeightKg: s.targetWeightKg, proteinTarget: s.proteinTarget, kcalTarget: s.kcalTarget } };
}

/**
 * Settings from the few numbers a person gives: their own weight, protein and calorie targets, each with a range
 * around it like the neutral defaults have. Body fat and lean mass follow by arithmetic: reach the target weight and
 * keep today's lean mass (or, for a higher target weight, keep the body fat %).
 */
export function settingsFromNumbers(n: { heightCm: number; weightKg: number; bodyFatPct: number; targetWeightKg: number; proteinTarget: number; kcalTarget: number }, date: string): Partial<Settings> {
  const lean = n.weightKg * (1 - n.bodyFatPct / 100);
  const gaining = n.targetWeightKg > n.weightKg;
  const targetLean = gaining ? n.targetWeightKg * (1 - n.bodyFatPct / 100) : Math.min(lean, n.targetWeightKg * 0.95);
  const targetFat = (1 - targetLean / n.targetWeightKg) * 100;
  const kcalMin = Math.max(800, n.kcalTarget - 200);
  return {
    heightCm: n.heightCm,
    baselineDate: date,
    baselineWeightKg: n.weightKg,
    baselineBodyFatPct: n.bodyFatPct,
    targetWeightKg: n.targetWeightKg,
    targetWeightMin: r1(Math.max(30, n.targetWeightKg - 2)),
    targetWeightMax: r1(Math.min(300, n.targetWeightKg + 2)),
    targetBodyFatPct: r1(targetFat),
    targetBodyFatMin: r1(Math.max(3, targetFat - 2)),
    targetBodyFatMax: r1(targetFat + 2),
    targetLeanMassKg: r1(targetLean),
    targetLeanMassMin: r1(Math.max(20, targetLean - 2)),
    targetLeanMassMax: r1(Math.min(200, targetLean + 2)),
    proteinTarget: n.proteinTarget,
    proteinMin: Math.max(30, n.proteinTarget - 20),
    proteinMax: Math.min(400, n.proteinTarget + 20),
    kcalTarget: n.kcalTarget,
    kcalMin,
    kcalMax: Math.min(6000, n.kcalTarget + 200),
    lowKcalThreshold: Math.min(getSettings().lowKcalThreshold, kcalMin),
  };
}

/** POST /api/first-day: { hide: true }, or the numbers (weight also becomes the day's weigh-in when there is none). */
export function saveFirstDay(body: Record<string, unknown>, date: string): { firstDay: FirstDay | null; settings?: Settings } {
  if (has(body, 'hide')) {
    if (bool(body.hide, 'hide')) set(HIDDEN);
    return { firstDay: firstDay() };
  }
  const cur = getSettings();
  const targetWeightKg = num(body.targetWeightKg, 'targetWeightKg', { min: 30, max: 300 });
  const numbers = {
    heightCm: has(body, 'heightCm') && body.heightCm != null ? num(body.heightCm, 'heightCm', { min: 100, max: 250 }) : cur.heightCm,
    weightKg: num(body.weightKg, 'weightKg', { min: 30, max: 300 }),
    bodyFatPct: has(body, 'bodyFatPct') && body.bodyFatPct != null ? num(body.bodyFatPct, 'bodyFatPct', { min: 3, max: 60 }) : cur.baselineBodyFatPct,
    targetWeightKg,
    // Not sure yet: the example they started with stays.
    proteinTarget: body.proteinTarget == null ? cur.proteinTarget : Math.round(num(body.proteinTarget, 'proteinTarget', { min: 30, max: 400 })),
    kcalTarget: body.kcalTarget == null ? cur.kcalTarget : Math.round(num(body.kcalTarget, 'kcalTarget', { min: 800, max: 6000 })),
  };
  if (numbers.weightKg * (1 - numbers.bodyFatPct / 100) < 20) throw badRequest('weight and body fat don’t go together: check both');
  updateSettings(settingsFromNumbers(numbers, date));
  const today = getMetric(date);
  const measured = has(body, 'bodyFatPct') && body.bodyFatPct != null;
  putMetric(date, { ...(today.weightKg == null ? { weightKg: numbers.weightKg } : {}), ...(measured && today.bodyFatPct == null ? { bodyFatPct: numbers.bodyFatPct } : {}) });
  set(NUMBERS);
  return { firstDay: firstDay(), settings: getSettings() };
}
