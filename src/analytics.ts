/**
 * The numbers behind the app, as pure functions (no database, no clock unless passed in), so they are easy to test:
 * rolling weight, body composition, Mounjaro-aware nudges, the protein-gap solver, progressive overload,
 * shot-day correlation and the weekly check-in.
 */
import { addDays, dayRange, daysBetween } from './time.ts';

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1] ?? 0;
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/* ================================================================================================================
 * Weight and body composition
 * ============================================================================================================== */

export type WeighIn = { date: string; weightKg: number | null; bodyFatPct?: number | null; waistCm?: number | null };
export type RollingPoint = { date: string; weightKg: number | null; avg7: number | null };

/**
 * One point per day from `from` to `to`: that day's weigh-in (or null) and the mean of all weigh-ins in [d-6, d].
 * Entries before `from` count towards the first averages.
 */
export function rollingWeights(entries: WeighIn[], from: string, to: string): RollingPoint[] {
  const byDate = new Map<string, number>();
  for (const e of entries) if (e.weightKg != null && Number.isFinite(e.weightKg)) byDate.set(e.date, e.weightKg);
  return dayRange(from, to).map((d) => {
    const window: number[] = [];
    for (let i = 6; i >= 0; i--) {
      const w = byDate.get(addDays(d, -i));
      if (w != null) window.push(w);
    }
    const avg = mean(window);
    return { date: d, weightKg: byDate.get(d) ?? null, avg7: avg == null ? null : round2(avg) };
  });
}

const PACE_DAYS = 28;

export type WeightPace = {
  /** Slope of the weigh-ins, kg a week (negative = losing). */
  kgPerWeek: number;
  /** Days between the first and the last weigh-in it is based on. */
  days: number;
  weighIns: number;
  /** From the 7-day average to the nearest edge of the target range; 0 inside it. */
  toGoKg: number;
  /** Weeks to that edge at this pace; null when it is not heading there, or more than a year away. */
  weeksToGo: number | null;
};

/**
 * How fast the weight moves: a straight line through the weigh-ins of the last four weeks, so one odd morning hardly
 * counts. Null without at least five weigh-ins over two weeks.
 */
export function weightPace(entries: WeighIn[], date: string, target: { min: number; max: number }): WeightPace | null {
  const line = weightLine(entries, date);
  if (!line) return null;
  const { pts, perDay, days } = line;
  const now = mean(pts.filter((p) => p.date > addDays(date, -7)).map((p) => p.kg)) ?? line.end;
  const toGo = now > target.max ? target.max - now : now < target.min ? target.min - now : 0;
  const weeks = toGo && toGo * perDay > 0 ? toGo / (perDay * 7) : null;
  return { kgPerWeek: round2(perDay * 7), days, weighIns: pts.length, toGoKg: round1(toGo), weeksToGo: weeks == null || weeks > 52 ? null : Math.max(1, Math.round(weeks)) };
}

/** The straight line through the weigh-ins of the last four weeks; `error`: the standard error of its slope. */
function weightLine(entries: WeighIn[], date: string) {
  const from = addDays(date, 1 - PACE_DAYS);
  const pts = entries.filter((e) => e.weightKg != null && e.date >= from && e.date <= date).map((e) => ({ x: daysBetween(from, e.date), date: e.date, kg: e.weightKg! }));
  if (pts.length < 5) return null;
  const xs = pts.map((p) => p.x);
  const first = Math.min(...xs);
  const last = Math.max(...xs);
  if (last - first < 13) return null;
  const mx = mean(xs)!;
  const my = mean(pts.map((p) => p.kg))!;
  const spread = xs.reduce((n, x) => n + (x - mx) ** 2, 0);
  const perDay = pts.reduce((n, p) => n + (p.x - mx) * (p.kg - my), 0) / spread;
  const off = pts.reduce((n, p) => n + (p.kg - my - perDay * (p.x - mx)) ** 2, 0) / (pts.length - 2);
  return { pts, perDay, days: last - first, from: addDays(from, first), to: addDays(from, last), end: my + perDay * (last - mx), error: Math.sqrt(off / spread) };
}

/** What a kilo of body weight stands for, on average: the usual rule of thumb. */
const KCAL_PER_KG = 7700;
const ENERGY_MIN_DAYS = 14;

export type EnergyUse = {
  /** Calories used a day, rounded to 50. */
  kcal: number;
  /** Give or take this much: how sure the slope of the weigh-ins is, rounded to 50. */
  margin: number;
  /** Average intake over the logged days it is based on. */
  avgKcal: number;
  kgPerWeek: number;
  daysLogged: number;
  weighIns: number;
  /** Days left out because they look half logged (under half of a usual day). */
  halfDays: number;
};

/**
 * How many calories a day someone uses, from their own log: what they ate, plus what the weight says they used of
 * themselves. Over the four weeks up to `date`; only days that are over count. Null when it would be a guess: with
 * few logged days, a hole in the log, or weigh-ins that jump around too much.
 */
export function energyUse(entries: WeighIn[], intake: { date: string; kcal: number }[], date: string, openDay: string): EnergyUse | null {
  const line = weightLine(entries, date);
  if (!line) return null;
  const eaten = intake.filter((d) => d.date >= line.from && d.date < line.to && d.date < openDay && d.kcal > 0);
  const usual = median(eaten.map((d) => d.kcal));
  const full = eaten.filter((d) => d.kcal >= usual / 2);
  if (full.length < ENERGY_MIN_DAYS || full.length < line.days * 0.7) return null;
  // Twice the error would do for noise that is new every day, but water stays for days: three times.
  const margin = Math.max(150, Math.ceil((3 * line.error * KCAL_PER_KG) / 50) * 50);
  if (margin > 500) return null;
  const avgKcal = mean(full.map((d) => d.kcal))!;
  return {
    kcal: Math.round((avgKcal - line.perDay * KCAL_PER_KG) / 50) * 50,
    margin,
    avgKcal: Math.round(avgKcal),
    kgPerWeek: round2(line.perDay * 7),
    daysLogged: full.length,
    weighIns: line.pts.length,
    halfDays: eaten.length - full.length,
  };
}

/** Lean and fat mass from weight and body fat %. */
export function composition(weightKg: number, bodyFatPct: number): { leanMassKg: number; fatMassKg: number } {
  return { leanMassKg: round2(weightKg * (1 - bodyFatPct / 100)), fatMassKg: round2(weightKg * (bodyFatPct / 100)) };
}

export type CompositionPoint = RollingPoint & {
  bodyFatPct: number | null;
  /** True when the body fat % is carried forward from an earlier measurement (or the baseline). */
  bodyFatEstimated: boolean;
  leanMassKg: number | null;
  fatMassKg: number | null;
  waistCm: number | null;
};

/**
 * Daily series for charts: weight, 7-day average, body fat % (measured, or the last known value), lean and fat
 * mass on weigh-in days, and waist. `initialBodyFatPct` is the last known value before the entries (the baseline).
 */
export function compositionSeries(entries: WeighIn[], from: string, to: string, initialBodyFatPct: number | null): CompositionPoint[] {
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map(sorted.map((e) => [e.date, e]));
  let lastBf = initialBodyFatPct;
  for (const e of sorted) if (e.date < from && e.bodyFatPct != null) lastBf = e.bodyFatPct;
  return rollingWeights(sorted, from, to).map((p) => {
    const e = byDate.get(p.date);
    let bf = lastBf;
    let estimated = true;
    if (e?.bodyFatPct != null) {
      bf = e.bodyFatPct;
      lastBf = bf;
      estimated = false;
    }
    const comp = p.weightKg != null && bf != null ? composition(p.weightKg, bf) : null;
    return { ...p, bodyFatPct: bf, bodyFatEstimated: estimated, leanMassKg: comp?.leanMassKg ?? null, fatMassKg: comp?.fatMassKg ?? null, waistCm: e?.waistCm ?? null };
  });
}

export type LatestComposition = {
  date: string | null;
  weightKg: number | null;
  avg7: number | null;
  bodyFatPct: number | null;
  bodyFatEstimated: boolean;
  leanMassKg: number | null;
  fatMassKg: number | null;
  waistCm: number | null;
  waistDate: string | null;
};

/** The latest weigh-in with its (measured or last known) body fat, lean and fat mass, and the latest waist. */
export function latestComposition(entries: WeighIn[], initialBodyFatPct: number | null): LatestComposition {
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  let lastBf = initialBodyFatPct;
  let bfDate: string | null = null;
  let last: WeighIn | null = null;
  let waist: WeighIn | null = null;
  for (const e of sorted) {
    if (e.bodyFatPct != null) {
      lastBf = e.bodyFatPct;
      bfDate = e.date;
    }
    if (e.weightKg != null) last = e;
    if (e.waistCm != null) waist = e;
  }
  const avg7 = last ? (rollingWeights(sorted, last.date, last.date)[0]?.avg7 ?? null) : null;
  const comp = last?.weightKg != null && lastBf != null ? composition(last.weightKg, lastBf) : null;
  return {
    date: last?.date ?? null,
    weightKg: last?.weightKg ?? null,
    avg7,
    bodyFatPct: lastBf,
    bodyFatEstimated: !last || bfDate !== last.date,
    leanMassKg: comp?.leanMassKg ?? null,
    fatMassKg: comp?.fatMassKg ?? null,
    waistCm: waist?.waistCm ?? null,
    waistDate: waist?.date ?? null,
  };
}

/** A day the body fat was really measured, split into fat and lean mass at the 7-day average weight of that day. */
export type BodyMeasure = { date: string; weightKg: number; bodyFatPct: number; fatMassKg: number; leanMassKg: number };

/**
 * The days with a measured body fat %. Days in between are left out on purpose: carrying an old percentage forward
 * would turn every lost kilo into mostly lost muscle. `start` is where someone says they began (from Settings).
 */
export function bodyMeasures(entries: WeighIn[], start: { date: string; weightKg: number; bodyFatPct: number } | null): BodyMeasure[] {
  const measure = (date: string, weightKg: number, bodyFatPct: number): BodyMeasure => ({ date, weightKg, bodyFatPct, ...composition(weightKg, bodyFatPct) });
  const measured = entries.filter((e) => e.bodyFatPct != null && e.date !== start?.date).flatMap((e) => {
    // The average is steadier than the day itself; without a weigh-in that week there is nothing to split.
    const weight = rollingWeights(entries, e.date, e.date)[0]!.avg7;
    return weight == null ? [] : [measure(e.date, weight, e.bodyFatPct!)];
  });
  return [...(start ? [measure(start.date, start.weightKg, start.bodyFatPct)] : []), ...measured].sort((a, b) => a.date.localeCompare(b.date));
}

/** What changed since `from`: against the last value before it when that is at most a month old, else the first one after. */
export function changeSince<T extends { date: string }>(points: T[], from: string): { from: T; to: T; points: T[] } | null {
  const before = points.filter((p) => p.date <= from).at(-1);
  const first = before && before.date >= addDays(from, -31) ? before : points.find((p) => p.date > from);
  const last = points.at(-1);
  if (!first || !last || first.date >= last.date) return null;
  return { from: first, to: last, points: points.filter((p) => p.date >= first.date) };
}

/** How far from `baseline` to `target` `current` has come (0–1, clamped); null without enough data. */
export function progressFraction(baseline: number | null, current: number | null, target: number): number | null {
  if (baseline == null || current == null || baseline === target) return null;
  return round2(Math.min(1, Math.max(0, (current - baseline) / (target - baseline))));
}

/* ================================================================================================================
 * Foods: preference scores and protein suggestions
 * ============================================================================================================== */

export type FoodLite = {
  id: number;
  name: string;
  servingLabel: string;
  kcal: number;
  proteinG: number;
  carbsG?: number;
  fatG?: number;
  useCount: number;
  lastUsedAt: string | null;
  isStaple?: boolean;
};

/** Grams of protein per 100 kcal (capped; a zero-calorie food with protein counts as very dense). */
export function proteinDensity(f: Pick<FoodLite, 'kcal' | 'proteinG'>): number {
  if (f.proteinG <= 0) return 0;
  if (f.kcal <= 0) return 30;
  return Math.min(30, (f.proteinG * 100) / f.kcal);
}

function frequencyScore(f: FoodLite): number {
  return Math.min(1, Math.log1p(Math.max(0, f.useCount)) / Math.log1p(30));
}

function recencyScore(f: FoodLite, now: number): number {
  if (!f.lastUsedAt) return 0;
  const days = Math.max(0, (now - Date.parse(f.lastUsedAt)) / 86_400_000);
  return Number.isFinite(days) ? Math.exp(-days / 14) : 0;
}

/** How well a food fits "something high-protein I actually eat": density first, then habit. 0–1. */
export function proteinFoodScore(f: FoodLite, now: number): number {
  return 0.5 * (proteinDensity(f) / 30) + 0.3 * frequencyScore(f) + 0.15 * recencyScore(f, now) + (f.isStaple ? 0.05 : 0);
}

/** Library order: what you eat often and recently first, protein density as tie-breaker. 0–1. */
export function libraryScore(f: FoodLite, now: number): number {
  return 0.45 * frequencyScore(f) + 0.35 * recencyScore(f, now) + 0.2 * (proteinDensity(f) / 30);
}

export function sortLibrary<T extends FoodLite>(foods: T[], now: number): (T & { score: number })[] {
  return foods
    .map((f) => ({ ...f, score: round2(libraryScore(f, now)) }))
    .sort((a, b) => b.score - a.score || b.proteinG - a.proteinG || a.name.localeCompare(b.name));
}

/** High-protein foods (at least 5 g and 8 g per 100 kcal per serving), best first. */
export function rankProteinFoods<T extends FoodLite>(foods: T[], now: number, limit = 8): T[] {
  return foods
    .filter((f) => f.proteinG >= 5 && proteinDensity(f) >= 8)
    .map((f) => ({ f, s: proteinFoodScore(f, now) }))
    .sort((a, b) => b.s - a.s || b.f.proteinG - a.f.proteinG)
    .slice(0, limit)
    .map((x) => x.f);
}

/** One saved-meal item (totals for the item, like saved_meal_items). */
export type MealItemLite = { foodId: number | null; label: string; servings: number; kcal: number; proteinG: number; carbsG: number; fatG: number };
/** A saved meal as the protein-gap solver and Today's quick add need it. */
export type MealLite = { id: number; name: string; useCount: number; lastUsedAt: string | null; items: MealItemLite[] };

/** foodId is null for a saved-meal item that isn't in the library (a custom ingredient). */
export type ComboItem = { foodId: number | null; name: string; servingLabel: string; servings: number; kcal: number; proteinG: number; carbsG: number; fatG: number };
export type Combo = {
  /** 'foods': log each item; 'saved_meal': log the saved meal (savedMealId) at `scale`. */
  kind: 'foods' | 'saved_meal';
  savedMealId?: number;
  scale?: number;
  items: ComboItem[];
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  /** Protein still missing after this combo (0 = gap closed). */
  proteinShortfallG: number;
  /** Calories above the remaining budget (0 = fits; up to the flexibility is still "fits"). */
  kcalOverBudget: number;
  fit: 'closes_gap' | 'close' | 'partial';
  label: string;
};

export type GapInput = {
  proteinGapG: number;
  kcalRemaining: number;
  foods: FoodLite[];
  /** Saved meals, considered whole at `mealScales` (default ½ and 1×) next to single foods and pairs. */
  savedMeals?: MealLite[];
  mealScales?: number[];
  now: number;
  /** Calories allowed above the remaining budget. */
  flexKcal?: number;
  maxResults?: number;
  servingOptions?: number[];
  candidates?: number;
};

function item(f: FoodLite, servings: number): ComboItem {
  return {
    foodId: f.id,
    name: f.name,
    servingLabel: f.servingLabel,
    servings,
    kcal: round1(f.kcal * servings),
    proteinG: round1(f.proteinG * servings),
    carbsG: round1((f.carbsG ?? 0) * servings),
    fatG: round1((f.fatG ?? 0) * servings),
  };
}

const servingText = (s: number) => (s === 1 ? '' : `${s}× `);

/** A saved meal's per-1× totals. */
export function mealTotals(m: Pick<MealLite, 'items'>) {
  const t = { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };
  for (const i of m.items) {
    t.kcal += i.kcal;
    t.proteinG += i.proteinG;
    t.carbsG += i.carbsG;
    t.fatG += i.fatG;
  }
  return { kcal: round1(t.kcal), proteinG: round1(t.proteinG), carbsG: round1(t.carbsG), fatG: round1(t.fatG) };
}

/** Like proteinFoodScore, for a whole saved meal. 0–1. */
export function savedMealScore(m: MealLite, now: number): number {
  const t = mealTotals(m);
  return proteinFoodScore({ id: m.id, name: m.name, servingLabel: '', kcal: t.kcal, proteinG: t.proteinG, useCount: m.useCount, lastUsedAt: m.lastUsedAt }, now);
}

/** High-protein saved meals (at least 10 g and 8 g per 100 kcal), best first: favourites, then protein density. */
export function rankSavedMeals<T extends MealLite>(meals: T[], now: number, limit = 4): T[] {
  return meals
    .filter((m) => {
      const t = mealTotals(m);
      return m.items.length > 0 && t.proteinG >= 10 && proteinDensity(t) >= 8;
    })
    .map((m) => ({ m, s: savedMealScore(m, now) }))
    .sort((a, b) => b.s - a.s || a.m.name.localeCompare(b.m.name))
    .slice(0, limit)
    .map((x) => x.m);
}

function mealItems(m: MealLite, scale: number): ComboItem[] {
  return m.items.map((i) => ({
    foodId: i.foodId,
    name: i.label,
    servingLabel: '',
    servings: round1(i.servings * scale),
    kcal: round1(i.kcal * scale),
    proteinG: round1(i.proteinG * scale),
    carbsG: round1(i.carbsG * scale),
    fatG: round1(i.fatG * scale),
  }));
}

/**
 * "Fill my protein gap": single foods and pairs from the library, at 0.5–2 servings, and high-protein saved meals
 * at ½ or 1×, that close the remaining protein while staying near the remaining calories (± flexKcal). Prefers
 * foods and meals you eat often, protein-dense ones, simple combos and whole servings.
 */
export function proteinGapCombos(input: GapInput): Combo[] {
  const { proteinGapG: gap, kcalRemaining, foods, now } = input;
  const flex = input.flexKcal ?? 150;
  const maxResults = input.maxResults ?? 5;
  const servingOptions = input.servingOptions ?? [0.5, 1, 1.5, 2];
  if (!(gap > 0)) return [];
  const pool = rankProteinFoods(foods, now, input.candidates ?? 12);
  const meals = rankSavedMeals(input.savedMeals ?? [], now, 6);
  if (!pool.length && !meals.length) return [];
  const pref = new Map(pool.map((f) => [f.id, proteinFoodScore(f, now)]));
  const budget = Math.max(0, kcalRemaining);

  type Scored = { items: ComboItem[]; key: string; penalty: number; meal?: { id: number; name: string; scale: number } };
  const scored: Scored[] = [];
  /** The shared part of the penalty: protein shortfall/overshoot and calories over the budget (and the flex). */
  const basePenalty = (items: ComboItem[]) => {
    const p = items.reduce((n, i) => n + i.proteinG, 0);
    const k = items.reduce((n, i) => n + i.kcal, 0);
    const shortfall = Math.max(0, gap - p);
    const overshoot = Math.max(0, p - gap);
    const overBudget = Math.max(0, k - budget);
    const overFlex = Math.max(0, k - budget - flex);
    return shortfall * 3 + (shortfall >= 0.5 ? 4 : 0) + overshoot * 0.25 + overBudget * 0.04 + overFlex * 0.6;
  };
  const evaluate = (parts: [FoodLite, number][]) => {
    const items = parts.map(([f, s]) => item(f, s));
    let penalty = basePenalty(items) + (items.length - 1) * 4;
    // Odd servings cost a little; the preference bonus is averaged so pairs don't get it twice.
    for (const [, s] of parts) penalty += s === 1 ? 0 : s === 2 || s === 0.5 ? 1 : 1.5;
    penalty -= (parts.reduce((n, [f]) => n + (pref.get(f.id) ?? 0), 0) / parts.length) * 12;
    scored.push({ items, key: parts.map(([f]) => f.id).sort((a, b) => a - b).join('+'), penalty });
  };
  for (const f of pool) for (const s of servingOptions) evaluate([[f, s]]);
  // A saved meal is one tap, however many items it has; half a meal costs like half a serving.
  for (const m of meals) {
    for (const scale of input.mealScales ?? [0.5, 1]) {
      const items = mealItems(m, scale);
      const penalty = basePenalty(items) + (scale === 1 ? 0 : 1) - savedMealScore(m, now) * 12;
      scored.push({ items, key: `meal:${m.id}`, penalty, meal: { id: m.id, name: m.name, scale } });
    }
  }
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      for (const s1 of servingOptions) for (const s2 of servingOptions) evaluate([[pool[i]!, s1], [pool[j]!, s2]]);
    }
  }
  scored.sort((a, b) => a.penalty - b.penalty);

  const results: Combo[] = [];
  const seenKeys = new Set<string>();
  const foodUses = new Map<number, number>();
  for (const s of scored) {
    if (results.length >= maxResults) break;
    if (seenKeys.has(s.key)) continue;
    if (!s.meal && s.items.some((i) => (foodUses.get(i.foodId!) ?? 0) >= 2)) continue;
    seenKeys.add(s.key);
    if (!s.meal) for (const i of s.items) foodUses.set(i.foodId!, (foodUses.get(i.foodId!) ?? 0) + 1);
    const p = round1(s.items.reduce((n, i) => n + i.proteinG, 0));
    const k = round1(s.items.reduce((n, i) => n + i.kcal, 0));
    const shortfall = round1(Math.max(0, gap - p));
    results.push({
      kind: s.meal ? 'saved_meal' : 'foods',
      ...(s.meal ? { savedMealId: s.meal.id, scale: s.meal.scale } : {}),
      items: s.items,
      kcal: k,
      proteinG: p,
      carbsG: round1(s.items.reduce((n, i) => n + i.carbsG, 0)),
      fatG: round1(s.items.reduce((n, i) => n + i.fatG, 0)),
      proteinShortfallG: shortfall,
      kcalOverBudget: round1(Math.max(0, k - budget)),
      fit: shortfall <= 0 ? 'closes_gap' : shortfall <= Math.max(5, gap * 0.15) ? 'close' : 'partial',
      label: s.meal ? `${servingText(s.meal.scale)}${s.meal.name}` : s.items.map((i) => `${servingText(i.servings)}${i.name}`).join(' + '),
    });
  }
  return results;
}

/* ================================================================================================================
 * Nudges (Mounjaro-aware)
 * ============================================================================================================== */

export type DayIntake = { date: string; kcal: number; proteinG: number; entries: number };
export type ProteinSuggestion = { foodId: number; name: string; servingLabel: string; servings: number; kcal: number; proteinG: number };
export type Nudge = {
  id: string;
  level: 'success' | 'info' | 'warn' | 'alert';
  title: string;
  message: string;
  suggestions?: ProteinSuggestion[];
};

export type SupplementReminderItem = {
  id: number;
  name: string;
  dose: string | null;
  active: boolean;
  slots: { id: number; label: string; remindAfterHour: number | null; taken: boolean }[];
};

/** Gentle reminders for slots not ticked yet once their reminder hour has come (id "supplement:<item>:<slot>"). */
export function supplementNudges(localHour: number | null, items: SupplementReminderItem[] | undefined): Nudge[] {
  if (localHour == null || !items?.length) return [];
  const out: Nudge[] = [];
  for (const item of items) {
    if (!item.active) continue;
    const multi = item.slots.length > 1;
    for (const slot of item.slots) {
      if (slot.remindAfterHour == null || localHour < slot.remindAfterHour || slot.taken) continue;
      const showSlot = multi || slot.label.toLowerCase() !== 'daily';
      const detail = [item.dose, showSlot ? slot.label : null].filter(Boolean).join(' · ');
      out.push({ id: `supplement:${item.id}:${slot.id}`, level: 'info', title: item.name, message: `${item.name}${detail ? ` (${detail})` : ''} not ticked yet today.` });
    }
  }
  return out;
}

export type NudgeInput = {
  date: string;
  /** The phone's local hour (0–23); null = unknown, so the late-day check is skipped. */
  localHour: number | null;
  totals: { kcal: number; proteinG: number };
  targets: { proteinMin: number; proteinTarget: number; kcalTarget: number; lowKcalThreshold: number };
  /** Intake on the days before `date` (any order); days with no entries are treated as not logged. */
  previousDays: DayIntake[];
  foods: FoodLite[];
  now: number;
  daysSinceLastShot?: number | null;
  /** Whether the account tracks Mounjaro / GLP-1 shots (default true). Off: no shot nudges, and the under-eating ones never mention it. */
  onMounjaro?: boolean;
  /** Name of the GLP-1 / weekly shot medication shown in nudges (default 'Mounjaro'). */
  glp1Name?: string;
  /** Whether the account tracks food/macros (default true). Off: skips calorie and protein nudges. */
  trackFood?: boolean;
  /** Whether the account tracks hydration (default true). Off: skips fluid reminders. */
  trackHydration?: boolean;
  /** The day's supplements & medications (supplements.ts daySupplements): a slot with a reminder hour nudges once that hour has come. */
  supplements?: SupplementReminderItem[];
  /** Fluids so far today against the daily goal (ml). */
  hydration?: { totalMl: number; goalMl: number };
};

/**
 * A gentle drink reminder, or null. From 16:00 when under half the goal; in the first days after a Mounjaro shot
 * (Day 0–2, when appetite and thirst are both muted and nausea is likelier) already from 12:00 when under a third.
 */
export function hydrationNudge(localHour: number | null, h: { totalMl: number; goalMl: number } | undefined, daysSinceLastShot?: number | null, glp1Name = 'Mounjaro'): Nudge | null {
  if (localHour == null || !h || h.goalMl <= 0) return null;
  const shotWindow = daysSinceLastShot != null && daysSinceLastShot >= 0 && daysSinceLastShot <= 2;
  const late = localHour >= 16 && h.totalMl < h.goalMl * 0.5;
  const shotLow = shotWindow && localHour >= 12 && h.totalMl < h.goalMl * (localHour >= 16 ? 0.5 : 1 / 3);
  if (!late && !shotLow) return null;
  const left = h.goalMl - h.totalMl;
  const litres = (ml: number) => `${round2(ml / 1000)} L`;
  return {
    id: 'hydration',
    level: 'info',
    title: `${litres(left)} to drink today`,
    message: shotWindow
      ? `${litres(h.totalMl)} of ${litres(h.goalMl)} so far. On ${glp1Name} day ${daysSinceLastShot} thirst is easy to miss and fluids help with nausea and constipation: keep a glass of water close.`
      : `${litres(h.totalMl)} of ${litres(h.goalMl)} so far. A glass of water now and one with dinner gets you most of the way.`,
  };
}

/** Under-eating on one day: below the low-calorie floor or the protein floor. */
export function underEatingDay(d: DayIntake, t: { proteinMin: number; lowKcalThreshold: number }): { lowKcal: boolean; lowProtein: boolean } {
  return { lowKcal: d.kcal < t.lowKcalThreshold, lowProtein: d.proteinG < t.proteinMin };
}

/** The last 3 days before `date` that have entries, checked against the floors. */
export function multiDayCheck(date: string, previousDays: DayIntake[], t: { proteinMin: number; lowKcalThreshold: number }) {
  const byDate = new Map(previousDays.map((d) => [d.date, d]));
  const days = [1, 2, 3].map((i) => byDate.get(addDays(date, -i))).filter((d): d is DayIntake => !!d && d.entries > 0);
  const flags = days.map((d) => ({ date: d.date, ...underEatingDay(d, t) }));
  const under = flags.filter((f) => f.lowKcal || f.lowProtein);
  return { checkedDays: days.length, underDays: under.length, lowKcalDays: flags.filter((f) => f.lowKcal).length, lowProteinDays: flags.filter((f) => f.lowProtein).length, flagged: under.length >= 2, days: flags };
}

export function quickProteinSuggestions(foods: FoodLite[], now: number, gapG: number, limit = 3): ProteinSuggestion[] {
  return rankProteinFoods(foods, now, limit).map((f) => {
    // One serving, or two if one serving covers less than a third of the gap and two still fit in it.
    const servings = f.proteinG * 3 < gapG && f.proteinG * 2 <= gapG ? 2 : 1;
    return { foodId: f.id, name: f.name, servingLabel: f.servingLabel, servings, kcal: round1(f.kcal * servings), proteinG: round1(f.proteinG * servings) };
  });
}

export function nudges(input: NudgeInput): Nudge[] {
  const { totals, targets: t, localHour } = input;
  const out: Nudge[] = [];
  const proteinLeft = Math.round(t.proteinTarget - totals.proteinG);

  const onMj = input.onMounjaro !== false;
  const glp1 = input.glp1Name?.trim() || 'Mounjaro';
  const trackFood = input.trackFood !== false;
  const trackHydration = input.trackHydration !== false;
  if (trackFood) {
    // 1. Several low days in a row (the strongest signal, shown first; on GLP-1 the usual cause).
    const multi = multiDayCheck(input.date, input.previousDays, t);
    if (multi.flagged) {
      const parts: string[] = [];
      if (multi.lowKcalDays) parts.push(`${multi.lowKcalDays} under ${fmt(t.lowKcalThreshold)} kcal`);
      if (multi.lowProteinDays) parts.push(`${multi.lowProteinDays} under ${t.proteinMin} g protein`);
      out.push({
        id: 'multi-day-under',
        level: 'alert',
        title: `${multi.underDays} of the last ${multi.checkedDays} days were low`,
        message: `${parts.join(', ')}. ${onMj ? `On ${glp1}, eating` : 'Eating'} this little for several days raises the risk of losing muscle along with fat. Today, put protein first and aim for at least ${fmt(t.lowKcalThreshold)} kcal.`,
      });
    }

    // 2. Late in the day and well behind.
    if (localHour != null && localHour >= 16) {
      const veryLowKcal = totals.kcal < t.lowKcalThreshold * 0.5;
      const lowProtein = totals.proteinG < t.proteinMin * 0.6;
      const eveningLowKcal = localHour >= 20 && totals.kcal < t.lowKcalThreshold;
      if (veryLowKcal || lowProtein || eveningLowKcal) {
        out.push({
          id: 'late-day-low-intake',
          level: veryLowKcal || lowProtein ? 'alert' : 'warn',
          title: 'Still a lot left to eat today',
          message: `You're at ${fmt(totals.kcal)} kcal and ${Math.round(totals.proteinG)} g protein. ${onMj ? `${glp1} can quiet your appetite, so go` : 'Go'} protein-first: an easy shake, skyr or quark gets you closer without feeling stuffed.`,
          suggestions: quickProteinSuggestions(input.foods, input.now, Math.max(0, proteinLeft)),
        });
      }
    }

    // 3. The protein gap itself, with one-tap ideas.
    if (proteinLeft > 0) {
      out.push({
        id: 'protein-gap',
        level: 'info',
        title: `${proteinLeft}g protein left today`,
        message: `${Math.round(totals.proteinG)} of ${t.proteinTarget} g so far. Protein is priority #1 for keeping muscle while losing fat.`,
        suggestions: quickProteinSuggestions(input.foods, input.now, proteinLeft),
      });
    } else {
      out.push({ id: 'protein-hit', level: 'success', title: 'Protein target hit', message: `${Math.round(totals.proteinG)} g of ${t.proteinTarget} g. Nice work.` });
    }
  }

  // 4. Shot timing: appetite is usually lowest in the first days after the injection.
  const d = onMj ? input.daysSinceLastShot : null;
  if (d != null && d >= 0 && d <= 2) {
    out.push({
      id: 'shot-window',
      level: 'info',
      title: `${glp1} day ${d}`,
      message: 'Appetite is often lowest in the first days after a shot. Plan easy, protein-dense foods (shakes, skyr, quark, eggs) and drink enough.',
    });
  }

  // 5. Supplements & medications, gently and only from each slot's reminder hour.
  out.push(...supplementNudges(localHour, input.supplements));

  // 6. Fluids, late in the day (earlier in the days after a shot).
  const water = trackHydration ? hydrationNudge(localHour, input.hydration, d, glp1) : null;
  if (water) out.push(water);
  return out;
}

/* ================================================================================================================
 * Progressive overload
 * ============================================================================================================== */

export type SetLite = { weightKg: number | null; reps: number | null; isWarmup: boolean; completed: boolean };
export type ExerciseTarget = { name: string; targetSets: number; repMin: number; repMax: number; incrementKg?: number | null };
export type Progression = {
  readyToProgress: boolean;
  incrementKg: number;
  topWeightKg: number | null;
  suggestedWeightKg: number | null;
  workingSets: number;
  hint: string;
};

const LOWER_COMPOUND = /\b(leg press|squat|deadlift|hack|hip thrust|lunge|romanian|rdl|calf)\b/i;

/** +5 kg for compound lower-body lifts (leg press, squats…), +2.5 kg for everything else, unless set per exercise. */
export function defaultIncrement(ex: ExerciseTarget, inc: { upperKg: number; lowerKg: number } = { upperKg: 2.5, lowerKg: 5 }): number {
  if (ex.incrementKg != null && ex.incrementKg > 0) return ex.incrementKg;
  return LOWER_COMPOUND.test(ex.name) ? inc.lowerKg : inc.upperKg;
}

/**
 * Compare the last session's working sets with the target: when at least `targetSets` working sets all reached
 * the top of the rep range, it's time to add weight.
 */
export function progression(ex: ExerciseTarget, previousSets: SetLite[] | null, inc?: { upperKg: number; lowerKg: number }): Progression {
  const incrementKg = defaultIncrement(ex, inc);
  const working = (previousSets ?? []).filter((s) => s.completed && !s.isWarmup && s.reps != null);
  if (!working.length) {
    return { readyToProgress: false, incrementKg, topWeightKg: null, suggestedWeightKg: null, workingSets: 0, hint: `First time: pick a weight you can do for ${ex.repMin}–${ex.repMax} reps.` };
  }
  const weights = working.map((s) => s.weightKg).filter((w): w is number => w != null);
  const top = weights.length ? Math.max(...weights) : null;
  const ready = working.length >= ex.targetSets && working.every((s) => (s.reps ?? 0) >= ex.repMax);
  const reps = working.map((s) => s.reps).join(', ');
  const at = top != null ? `${top} kg` : 'bodyweight';
  const suggested = top == null ? null : ready ? round2(top + incrementKg) : top;
  return {
    readyToProgress: ready,
    incrementKg,
    topWeightKg: top,
    suggestedWeightKg: suggested,
    workingSets: working.length,
    hint: ready
      ? `Hit ${working.length} × ${ex.repMax}+ at ${at} last time → try ${suggested != null ? `${suggested} kg (+${incrementKg})` : 'adding load'}`
      : `Last time: ${at} × ${reps}. Stay at ${at} and aim for ${ex.repMax} reps on every set.`,
  };
}

/* ================================================================================================================
 * Strength trends and personal records
 * ============================================================================================================== */

/** A logged set; `isWarmup`/`completed` default to a done working set when left out. */
export type SetPerf = { weightKg: number | null; reps: number | null; isWarmup?: boolean; completed?: boolean };
export type Bests = { bestWeightKg: number | null; bestE1rmKg: number | null };
export type SessionMetrics = Bests & { topWeightKg: number | null; volumeKg: number; workingSets: number };
export type PrResult = { isPr: boolean; weightPr: boolean; e1rmPr: boolean; e1rmKg: number | null };

/**
 * Estimated one-rep max (Epley): weight × (1 + reps / 30); a single is the weight itself. Null without a weight
 * (bodyweight) or without reps.
 */
export function e1rm(weightKg: number | null, reps: number | null): number | null {
  if (weightKg == null || reps == null || !Number.isFinite(weightKg) || !Number.isFinite(reps) || reps < 1 || weightKg <= 0) return null;
  return reps === 1 ? round2(weightKg) : round2(weightKg * (1 + reps / 30));
}

/** A done working set with reps (warm-ups and unchecked sets never count for trends or records). */
export function isWorkingSet(s: SetPerf): boolean {
  return s.completed !== false && !s.isWarmup && s.reps != null && s.reps > 0;
}

/** Top weight, best estimated 1RM and working volume (kg × reps) of one exercise in one session. */
export function sessionMetrics(sets: SetPerf[]): SessionMetrics {
  const working = sets.filter(isWorkingSet);
  const weights = working.map((s) => s.weightKg).filter((w): w is number => w != null && w > 0);
  const e1rms = working.map((s) => e1rm(s.weightKg, s.reps)).filter((x): x is number => x != null);
  const top = weights.length ? Math.max(...weights) : null;
  return {
    topWeightKg: top,
    bestWeightKg: top,
    bestE1rmKg: e1rms.length ? Math.max(...e1rms) : null,
    volumeKg: round1(working.reduce((n, s) => n + (s.weightKg ?? 0) * (s.reps ?? 0), 0)),
    workingSets: working.length,
  };
}

/** The best weight and estimated 1RM over many sets (any number of sessions). */
export function bests(sets: SetPerf[]): Bests {
  const m = sessionMetrics(sets);
  return { bestWeightKg: m.bestWeightKg, bestE1rmKg: m.bestE1rmKg };
}

/**
 * Does this set beat the earlier bests? A record needs history to beat: the first time an exercise is done
 * sets the baseline, it is not a PR. Ties are not records.
 */
export function prCheck(set: SetPerf, baseline: Bests | null): PrResult {
  const est = isWorkingSet(set) ? e1rm(set.weightKg, set.reps) : null;
  const none = { isPr: false, weightPr: false, e1rmPr: false, e1rmKg: est };
  if (!baseline || !isWorkingSet(set) || set.weightKg == null || set.weightKg <= 0) return none;
  const weightPr = baseline.bestWeightKg != null && set.weightKg > baseline.bestWeightKg + 1e-9;
  const e1rmPr = baseline.bestE1rmKg != null && est != null && est > baseline.bestE1rmKg + 1e-9;
  return { isPr: weightPr || e1rmPr, weightPr, e1rmPr, e1rmKg: est };
}

/** One exercise in one completed workout: its best estimated 1RM (null for bodyweight) and most reps in a set. */
export type LiftSession = { name: string; date: string; e1rmKg: number | null; reps: number };
export type LiftTrend = {
  name: string;
  /** What `value` counts: estimated 1RM in kg, or reps for a bodyweight exercise. */
  unit: 'kg' | 'reps';
  /** Every workout with it in the window, oldest first. */
  points: { date: string; value: number }[];
  /** The latest workouts against the first ones of the window; null with fewer than two. */
  change: { from: number; to: number; pct: number } | null;
  best: { value: number; date: string };
  /** The latest workout beat everything before it. */
  newBest: boolean;
  /** Workouts with this exercise since the best was first reached. */
  sinceBest: number;
};

/**
 * How every lift is doing. `sessions` is the whole history, oldest first; the trend covers the days from `from`.
 * The change compares the best of the last three workouts with the best of the first three (fewer when there are
 * less than six), so one bad day doesn't turn a rising line into a drop.
 */
export function liftTrends(sessions: LiftSession[], from: string): LiftTrend[] {
  const byName = new Map<string, LiftSession[]>();
  for (const s of sessions) {
    const key = s.name.toLowerCase();
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key)!.push(s);
  }
  return [...byName.values()].flatMap((all) => {
    const recent = all.filter((s) => s.date >= from);
    if (!recent.length) return [];
    const unit = recent.some((s) => s.e1rmKg != null) ? 'kg' : 'reps';
    const pick = (list: LiftSession[]) => list.filter((s) => unit === 'reps' || s.e1rmKg != null).map((s) => ({ date: s.date, value: unit === 'kg' ? s.e1rmKg! : s.reps }));
    const history = pick(unit === 'kg' ? all : all.filter((s) => s.e1rmKg == null));
    const points = pick(recent);
    const top = (list: { value: number }[]) => Math.max(...list.map((p) => p.value));
    const record = top(history);
    const bestAt = history.findIndex((p) => p.value === record);
    const k = Math.min(3, Math.floor(points.length / 2));
    const start = k ? top(points.slice(0, k)) : 0;
    const end = k ? top(points.slice(-k)) : 0;
    return [
      {
        name: recent.at(-1)!.name,
        unit,
        points,
        change: k ? { from: start, to: end, pct: Math.round((end / start - 1) * 100) } : null,
        best: history[bestAt]!,
        newBest: history.length > 1 && bestAt === history.length - 1,
        sinceBest: history.length - 1 - bestAt,
      },
    ];
  });
}


export type TemplateLite = { id: number; code: string; name: string; sortOrder: number; active: boolean };

/** The template after the last completed one (A → B → A …); the first one when there is no history. */
export function nextTemplate<T extends TemplateLite>(templates: T[], lastCompleted: { templateId: number | null; templateCode: string } | null): T | null {
  const active = templates.filter((t) => t.active).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  if (!active.length) return null;
  if (!lastCompleted) return active[0]!;
  let i = active.findIndex((t) => t.id === lastCompleted.templateId);
  if (i < 0) i = active.findIndex((t) => t.code.toLowerCase() === lastCompleted.templateCode.toLowerCase());
  return i < 0 ? active[0]! : active[(i + 1) % active.length]!;
}

/* ================================================================================================================
 * Mounjaro
 * ============================================================================================================== */

/** Days since the latest shot on or before `date` (0 = injection day); null when there is none. */
export function daysSinceShot(shotDates: string[], date: string): number | null {
  let latest: string | null = null;
  for (const d of shotDates) if (d <= date && (!latest || d > latest)) latest = d;
  return latest ? daysBetween(latest, date) : null;
}

export type ShotDayStat = { day: number; label: string; days: number; avgKcal: number | null; avgProteinG: number | null };

/** Average intake grouped by days since the shot (day 0–6), for logged days only. */
export function shotDayCorrelation(shotDates: string[], intake: DayIntake[]): ShotDayStat[] {
  const shots = [...shotDates].sort();
  const buckets = Array.from({ length: 7 }, () => ({ kcal: [] as number[], protein: [] as number[] }));
  for (const d of intake) {
    if (d.entries <= 0) continue;
    const since = daysSinceShot(shots, d.date);
    if (since == null || since > 6) continue;
    buckets[since]!.kcal.push(d.kcal);
    buckets[since]!.protein.push(d.proteinG);
  }
  return buckets.map((b, day) => {
    const k = mean(b.kcal);
    const p = mean(b.protein);
    return { day, label: `Day ${day}`, days: b.kcal.length, avgKcal: k == null ? null : Math.round(k), avgProteinG: p == null ? null : round1(p) };
  });
}

/* ================================================================================================================
 * Weekly check-in
 * ============================================================================================================== */

export type CheckinInput = {
  date: string;
  /** The day that isn't over yet: its food and steps stay out of the averages. */
  openDay?: string;
  metrics: { date: string; weightKg: number | null; waistCm: number | null; steps: number | null }[];
  intake: DayIntake[];
  /** Dates of completed workouts. */
  workoutDates: string[];
  proteinMin: number;
  workoutsPerWeek: number;
  baselineWaistCm: number | null;
};

export type WindowStats = {
  from: string;
  to: string;
  avgWeightKg: number | null;
  weighIns: number;
  avgKcal: number | null;
  avgProteinG: number | null;
  daysLogged: number;
  proteinFloorDays: number;
  workouts: number;
  workoutGoal: number;
  avgSteps: number | null;
  stepDays: number;
  latestWaistCm: number | null;
};

function windowStats(input: CheckinInput, from: string, to: string): WindowStats {
  const inWin = (d: string) => d >= from && d <= to;
  const m = input.metrics.filter((x) => inWin(x.date)).sort((a, b) => a.date.localeCompare(b.date));
  const weights = m.map((x) => x.weightKg).filter((w): w is number => w != null);
  const steps = m.filter((x) => x.date !== input.openDay).map((x) => x.steps).filter((s): s is number => s != null);
  const waists = m.filter((x) => x.waistCm != null);
  const logged = input.intake.filter((d) => inWin(d.date) && d.entries > 0 && d.date !== input.openDay);
  const avgW = mean(weights);
  const avgK = mean(logged.map((d) => d.kcal));
  const avgP = mean(logged.map((d) => d.proteinG));
  const avgS = mean(steps);
  return {
    from,
    to,
    avgWeightKg: avgW == null ? null : round2(avgW),
    weighIns: weights.length,
    avgKcal: avgK == null ? null : Math.round(avgK),
    avgProteinG: avgP == null ? null : round1(avgP),
    daysLogged: logged.length,
    proteinFloorDays: logged.filter((d) => d.proteinG >= input.proteinMin).length,
    workouts: input.workoutDates.filter(inWin).length,
    workoutGoal: input.workoutsPerWeek,
    avgSteps: avgS == null ? null : Math.round(avgS),
    stepDays: steps.length,
    latestWaistCm: waists.length ? waists[waists.length - 1]!.waistCm : null,
  };
}

const delta = (a: number | null, b: number | null, digits = 2) => (a == null || b == null ? null : Math.round((a - b) * 10 ** digits) / 10 ** digits);

const CHECKIN_WEEKS = 8;

/** The last day of each of the eight weeks to show next to the week ending on `date`: the newest ones, or the weeks around an older one. */
export function checkinWeekEnds(date: string, today: string): string[] {
  const later = Math.max(0, Math.floor(daysBetween(date, today) / 7));
  const last = addDays(date, 7 * (later <= CHECKIN_WEEKS - 2 ? later : 3));
  return Array.from({ length: CHECKIN_WEEKS }, (_, i) => addDays(last, -7 * (CHECKIN_WEEKS - 1 - i)));
}

/** The numbers of each week, oldest first. */
export const weeklyStats = (input: CheckinInput, ends: string[]): WindowStats[] => ends.map((to) => windowStats(input, addDays(to, -6), to));

/** "down 0.6 kg"; a change that rounds to nothing is "the same", not "down 0.0". */
const moved = (d: number, unit: string) => (Math.abs(d) < 0.05 ? 'the same' : `${d < 0 ? 'down' : 'up'} ${Math.abs(d).toFixed(1)} ${unit}`);

/** This week (the 7 days ending on `date`) against the 7 days before. */
export function weeklyCheckin(input: CheckinInput) {
  const current = windowStats(input, addDays(input.date, -6), input.date);
  const previous = windowStats(input, addDays(input.date, -13), addDays(input.date, -7));
  // Waist: the latest measurement up to `date` against the one before this week (or the baseline).
  const waists = input.metrics.filter((x) => x.waistCm != null && x.date <= input.date).sort((a, b) => a.date.localeCompare(b.date));
  const latestWaist = waists.length ? waists[waists.length - 1]!.waistCm : null;
  const priorWaists = waists.filter((x) => x.date < current.from);
  const priorWaist = priorWaists.length ? priorWaists[priorWaists.length - 1]!.waistCm : input.baselineWaistCm;
  const deltas = {
    avgWeightKg: delta(current.avgWeightKg, previous.avgWeightKg),
    avgKcal: delta(current.avgKcal, previous.avgKcal, 0),
    avgProteinG: delta(current.avgProteinG, previous.avgProteinG, 1),
    avgSteps: delta(current.avgSteps, previous.avgSteps, 0),
    workouts: current.workouts - previous.workouts,
    waistCm: current.latestWaistCm != null ? delta(current.latestWaistCm, priorWaist, 1) : null,
    waistVsBaselineCm: delta(latestWaist, input.baselineWaistCm, 1),
  };
  const highlights: string[] = [];
  if (deltas.avgWeightKg != null) highlights.push(`7-day average weight ${moved(deltas.avgWeightKg, 'kg')}`);
  if (current.daysLogged) highlights.push(`Protein floor hit on ${current.proteinFloorDays} of ${current.daysLogged} logged days`);
  highlights.push(`${current.workouts} / ${current.workoutGoal} workouts`);
  if (deltas.waistCm != null) highlights.push(`Waist ${moved(deltas.waistCm, 'cm')}`);
  if (current.avgSteps != null) highlights.push(`${fmt(current.avgSteps)} steps a day on average`);
  return { date: input.date, current, previous, deltas, highlights };
}
