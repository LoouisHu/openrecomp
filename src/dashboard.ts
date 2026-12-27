/** The dashboard in one call, the weekly check-in, and the full data export. */
import { type CheckinInput, checkinWeekEnds, mealTotals, nudges, rankProteinFoods, rankSavedMeals, weeklyCheckin, weeklyStats } from './analytics.ts';
import { bodySeries, bodyStatus, currentEnergy, currentPace, getMetric, metricsBetween, mounjaroStatus, type Range } from './body.ts';
import { all, featureOn, mounjaroOn, TABLES } from './db.ts';
import { firstDay } from './first-day.ts';
import { dayTotals, groupBySlot, intakeByDay, listFoods, listSavedMeals, logsForDay, usualFoods } from './food.ts';
import { wearableCheckin, wearableDashboard } from './google-health.ts';
import { daySummary as hydrationDay, quickDrinks } from './hydration.ts';
import { getSettings } from './settings.ts';
import { daySupplements } from './supplements.ts';
import { addDays, localDay } from './time.ts';
import { activeSessionRow, completedWorkoutDates, lastCompletedSession, suggestedNext, workoutsThisWeek } from './workouts.ts';

const r1 = (n: number) => Math.round(n * 10) / 10;

export function dashboard(date: string, range: Range, hour: number | null, now = Date.now()) {
  const s = getSettings();
  const logs = logsForDay(date);
  const totals = dayTotals(date);
  const metric = getMetric(date);
  const foods = listFoods();
  const usualAmounts = usualFoods(date, foods, []).servings;
  const mjOn = mounjaroOn();
  const mounjaro = mjOn ? { ...mounjaroStatus(date), medication: s.glp1Medication } : null;
  const supplements = daySupplements(date);
  const active = activeSessionRow();
  const last = lastCompletedSession();
  const hydration = hydrationDay(date, s.hydrationGoalMl);
  return {
    date,
    hour,
    /** The getting-started list of a new account; null for everyone else. */
    firstDay: firstDay(now),
    targets: {
      kcalMin: s.kcalMin,
      kcalTarget: s.kcalTarget,
      kcalMax: s.kcalMax,
      proteinMin: s.proteinMin,
      proteinTarget: s.proteinTarget,
      proteinMax: s.proteinMax,
      lowKcalThreshold: s.lowKcalThreshold,
      stepsGoal: s.stepsGoal,
      stepsRangeMin: s.stepsRangeMin,
      stepsRangeMax: s.stepsRangeMax,
      workoutsPerWeek: s.workoutsPerWeek,
      hydrationGoalMl: s.hydrationGoalMl,
    },
    today: {
      totals,
      remaining: { kcal: Math.round(s.kcalTarget - totals.kcal), proteinG: r1(s.proteinTarget - totals.proteinG) },
      kcalStatus: totals.kcal < s.kcalMin ? 'under' : totals.kcal > s.kcalMax ? 'over' : 'in_range',
      proteinStatus: totals.proteinG < s.proteinMin ? 'under' : totals.proteinG > s.proteinMax ? 'over' : 'in_range',
      slots: groupBySlot(logs).map((g) => ({ slot: g.slot, totals: g.totals, count: g.entries.length })),
    },
    metrics: metric,
    steps: { today: metric.steps, goal: s.stepsGoal, rangeMin: s.stepsRangeMin, rangeMax: s.stepsRangeMax },
    /** The day's supplements & medications, each slot with whether it is ticked. */
    supplements: { items: supplements },
    nudges: nudges({
      date,
      localHour: hour,
      totals,
      targets: s,
      previousDays: intakeByDay(addDays(date, -3), addDays(date, -1)),
      foods,
      now,
      daysSinceLastShot: mounjaro?.daysSinceLastShot ?? null,
      onMounjaro: mjOn,
      glp1Name: s.glp1Medication,
      trackFood: featureOn('food'),
      trackHydration: featureOn('hydration'),
      supplements,
      hydration: { totalMl: hydration.totalMl, goalMl: hydration.goalMl },
    }),
    hydration: { ...hydration, quick: quickDrinks(date) },
    /** Synced wearable stats (Fitbit Air / Google Health); null when not connected and no data yet. */
    wearable: wearableDashboard(date),
    /** null when Mounjaro tracking is off for this account. */
    mounjaro,
    workouts: {
      next: suggestedNext(),
      activeSessionId: active?.id ?? null,
      lastCompleted: last ? { id: last.id, code: last.templateCode, name: last.templateName, date: last.sessionDate } : null,
      week: workoutsThisWeek(date),
    },
    body: { ...bodyStatus(date), pace: currentPace(date), series: bodySeries(range, date) },
    /** High-protein foods to log in one tap: macros per serving, `servings` is the amount you usually take. */
    quickAdd: rankProteinFoods(foods, now, 6).map((f) => ({ foodId: f.id, name: f.name, servingLabel: f.servingLabel, kcal: f.kcal, proteinG: f.proteinG, servings: usualAmounts.get(f.id) ?? 1 })),
    /** Favourite high-protein saved meals, for one-tap logging next to the quick-add foods. */
    quickMeals: rankSavedMeals(listSavedMeals(), now, 4).map((m) => {
      const t = mealTotals(m);
      return { savedMealId: m.id, name: m.name, defaultSlot: m.defaultSlot, items: m.items.length, kcal: Math.round(t.kcal), proteinG: t.proteinG };
    }),
  };
}

/** What the check-in ending on `date` needs, from `from` up to and including `to`. */
function checkinInput(date: string, from: string, to: string): CheckinInput {
  const s = getSettings();
  return {
    date,
    openDay: localDay(),
    metrics: metricsBetween(from, to).map((m) => ({ date: m.logDate, weightKg: m.weightKg, waistCm: m.waistCm, steps: m.steps })).concat(
      // Earlier waist measurements, so "waist delta" has something to compare with.
      metricsBetween(addDays(date, -400), addDays(from, -1))
        .filter((m) => m.waistCm != null)
        .map((m) => ({ date: m.logDate, weightKg: null, waistCm: m.waistCm, steps: null })),
    ),
    intake: intakeByDay(from, to),
    workoutDates: completedWorkoutDates(from, to),
    proteinMin: s.proteinMin,
    workoutsPerWeek: s.workoutsPerWeek,
    baselineWaistCm: s.baselineWaistCm,
  };
}

export const checkin = (date: string) => weeklyCheckin(checkinInput(date, addDays(date, -13), date));

/** The check-in page: the check-in, the weeks around it, the pace of the weight and the calories used a day. */
export function checkinPage(date: string) {
  const ends = checkinWeekEnds(date, localDay());
  return { ...checkin(date), weeks: weeklyStats(checkinInput(date, addDays(ends[0]!, -6), ends.at(-1)!), ends), pace: currentPace(date), energy: currentEnergy(date), wearable: wearableCheckin(date) };
}

/* ---------------- export ---------------- */

export function exportJson(build: string) {
  const tables: Record<string, unknown[]> = {};
  for (const t of TABLES) tables[t] = all(`SELECT * FROM ${t}`);
  return { app: 'recomp', build, exportedAt: new Date().toISOString(), tables };
}

function csvCell(v: unknown): string {
  if (v == null) return '';
  let s = String(v);
  // Keep spreadsheet apps from running a cell as a formula.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function tableCsv(table: string): string {
  if (!(TABLES as readonly string[]).includes(table)) throw new Error('unknown table');
  const rows = all(`SELECT * FROM ${table}`);
  const cols = rows.length ? Object.keys(rows[0]!) : all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
  return [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
}

/** Every table in one file, each under a "# table_name" line. */
export function allCsv(): string {
  return TABLES.map((t) => `# ${t}\r\n${tableCsv(t)}`).join('\r\n');
}
