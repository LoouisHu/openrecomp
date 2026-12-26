/** Progress over a longer time: how much of the change is fat and how much is lean mass, weight, waist, and every month. */
import { bodyMeasures, changeSince, rollingWeights, type WeighIn } from './analytics.ts';
import { bodyStatus, metricsBetween, rangeStart, type Range } from './body.ts';
import { all } from './db.ts';
import { tapeProgress } from './tape.ts';
import { getSettings, NEW_USER_SETTINGS, type Settings } from './settings.ts';

const round1 = (n: number) => Math.round(n * 10) / 10;

export type Month = {
  month: string;
  weightKg: number | null;
  /** Against the month before it with weigh-ins. */
  weightChangeKg: number | null;
  /** The last measurement of the month. */
  waistCm: number | null;
  bodyFatPct: number | null;
  stepsAvg: number | null;
  kcalAvg: number | null;
  proteinAvg: number | null;
  workouts: number;
};

/** Every month with something logged, newest first. Steps and food are averages over the logged days before today. */
export function months(date: string): Month[] {
  const out = new Map<string, Month>();
  const month = (m: string) => {
    if (!out.has(m)) out.set(m, { month: m, weightKg: null, weightChangeKg: null, waistCm: null, bodyFatPct: null, stepsAvg: null, kcalAvg: null, proteinAvg: null, workouts: 0 });
    return out.get(m)!;
  };
  for (const r of all<{ m: string; kg: number | null; steps: number | null }>(
    `SELECT substr(log_date, 1, 7) AS m, AVG(weight_kg) AS kg, AVG(CASE WHEN log_date < ? THEN steps END) AS steps
     FROM daily_metrics WHERE log_date <= ? GROUP BY m HAVING COUNT(weight_kg) + COUNT(steps) + COUNT(waist_cm) + COUNT(body_fat_pct) > 0`,
    date,
    date,
  )) {
    Object.assign(month(r.m), { weightKg: r.kg == null ? null : round1(r.kg), stepsAvg: r.steps == null ? null : Math.round(r.steps) });
  }
  for (const [column, key] of [['waist_cm', 'waistCm'], ['body_fat_pct', 'bodyFatPct']] as const) {
    // With a bare MAX(), SQLite takes the other columns from the row of the maximum: the last measurement.
    for (const r of all<{ m: string; v: number }>(`SELECT substr(log_date, 1, 7) AS m, MAX(log_date) AS d, ${column} AS v FROM daily_metrics WHERE ${column} IS NOT NULL AND log_date <= ? GROUP BY m`, date)) month(r.m)[key] = r.v;
  }
  for (const r of all<{ m: string; kcal: number; protein: number }>(
    `SELECT substr(d, 1, 7) AS m, AVG(kcal) AS kcal, AVG(protein) AS protein
     FROM (SELECT log_date AS d, SUM(kcal) AS kcal, SUM(protein_g) AS protein FROM food_logs WHERE log_date < ? GROUP BY log_date) GROUP BY m`,
    date,
  )) {
    Object.assign(month(r.m), { kcalAvg: Math.round(r.kcal), proteinAvg: Math.round(r.protein) });
  }
  for (const r of all<{ m: string; n: number }>('SELECT substr(session_date, 1, 7) AS m, COUNT(*) AS n FROM workout_sessions WHERE completed_at IS NOT NULL AND session_date <= ? GROUP BY m', date)) month(r.m).workouts = Number(r.n);

  const list = [...out.values()].sort((a, b) => a.month.localeCompare(b.month));
  let previous: number | null = null;
  for (const m of list) {
    if (m.weightKg == null) continue;
    if (previous != null) m.weightChangeKg = round1(m.weightKg - previous);
    previous = m.weightKg;
  }
  return list.reverse();
}

/** What Settings says about the start, without the example values a new account begins with. */
function startOf(s: Settings) {
  if (!s.baselineDate) return null;
  const weightKg = s.baselineWeightKg === NEW_USER_SETTINGS.baselineWeightKg ? null : s.baselineWeightKg;
  const bodyFatPct = s.baselineBodyFatPct === NEW_USER_SETTINGS.baselineBodyFatPct ? null : s.baselineBodyFatPct;
  return { date: s.baselineDate, weightKg, bodyFatPct, waistCm: s.baselineWaistCm };
}

const change = <T extends { date: string; value: number }>(points: T[], from: string) => {
  const c = changeSince(points, from);
  return c && { ...c, change: round1(c.to.value - c.from.value) };
};

/** The Progress tab: what changed in the range ("all" counts from the start in Settings) and every month. */
export function progressPage(range: Range, date: string) {
  const set = startOf(getSettings());
  const start = set && set.date <= date ? set : null;
  const from = range === 'all' && start ? start.date : rangeStart(range, date);
  const metrics = metricsBetween('0000-01-01', date);
  const entries: WeighIn[] = metrics.map((m) => ({ date: m.logDate, weightKg: m.weightKg, bodyFatPct: m.bodyFatPct, waistCm: m.waistCm }));
  const withStart = <T extends { date: string }>(points: T[], first: T | null) => (first ? [first, ...points.filter((p) => p.date !== first.date)].sort((a, b) => a.date.localeCompare(b.date)) : points);

  const first = entries.find((e) => e.weightKg != null)?.date;
  const averages = first ? rollingWeights(entries, first, date).flatMap((p) => (p.weightKg != null && p.avg7 != null ? [{ date: p.date, value: p.avg7 }] : [])) : [];
  const waists = entries.flatMap((e) => (e.waistCm != null ? [{ date: e.date, value: e.waistCm }] : []));
  const measures = bodyMeasures(entries, start?.weightKg != null && start.bodyFatPct != null ? { date: start.date, weightKg: start.weightKg, bodyFatPct: start.bodyFatPct } : null);
  const body = changeSince(measures, from);
  return {
    range,
    from,
    to: date,
    weight: change(withStart(averages, start?.weightKg != null ? { date: start.date, value: start.weightKg } : null), from),
    waist: change(withStart(waists, start?.waistCm != null ? { date: start.date, value: start.waistCm } : null), from),
    composition: body && {
      ...body,
      fatKg: round1(body.to.fatMassKg - body.from.fatMassKg),
      leanKg: round1(body.to.leanMassKg - body.from.leanMassKg),
      /** The first point is what Settings says, not a measurement logged here. */
      fromSettings: body.from.date === start?.date,
    },
    /** Days with a measured body fat %, to say how many are still missing. */
    measured: measures.length,
    status: bodyStatus(date),
    tape: tapeProgress(from, date),
    months: months(date),
  };
}

