/** Body measurements with a tape (arms, chest, thighs…). The waist is one of the daily biometrics (body.ts) and goes along here. */
import { changeSince } from './analytics.ts';
import { getMetric, putMetric } from './body.ts';
import { all, run, tx } from './db.ts';
import { badRequest, has, numOrNull } from './http.ts';
import { nowIso } from './time.ts';

/** Widest limits a real body can have, to catch a typing slip (cm). */
export const PARTS = {
  neck: [20, 80],
  shoulders: [70, 220],
  chest: [50, 220],
  upperArm: [15, 80],
  hips: [50, 250],
  thigh: [25, 130],
  calf: [15, 80],
} as const;
export type Part = keyof typeof PARTS;
const NAMES = Object.keys(PARTS) as Part[];

type Point = { date: string; value: number };
const points = (date: string) => {
  const out = Object.fromEntries(NAMES.map((p) => [p, [] as Point[]])) as Record<Part, Point[]>;
  for (const r of all<{ log_date: string; part: Part; value_cm: number }>('SELECT log_date, part, value_cm FROM body_measurements WHERE log_date <= ? ORDER BY log_date', date)) out[r.part]?.push({ date: r.log_date, value: r.value_cm });
  return out;
};

/** What was measured on a day (null: not), and per part the last time before it. */
export function tapeDay(date: string) {
  const mine = points(date);
  const waists = all<Point>('SELECT log_date AS date, waist_cm AS value FROM daily_metrics WHERE waist_cm IS NOT NULL AND log_date <= ? ORDER BY log_date', date);
  const every: [string, Point[]][] = [['waist', waists], ...NAMES.map((p): [string, Point[]] => [p, mine[p]])];
  return {
    date,
    values: Object.fromEntries(every.map(([part, list]) => [part, list.find((x) => x.date === date)?.value ?? null])),
    last: Object.fromEntries(every.map(([part, list]) => [part, list.filter((x) => x.date < date).at(-1) ?? null])),
  };
}

/** Partial upsert of a day: `{ chest: 104.5, waist: 91 }`; null takes one away. */
export function putTape(date: string, body: Record<string, unknown>) {
  const unknown = Object.keys(body).find((k) => k !== 'waist' && !(NAMES as string[]).includes(k));
  if (unknown) throw badRequest(`unknown measurement "${unknown.slice(0, 40)}"; use waist, ${NAMES.join(', ')}`);
  tx(() => {
    if (has(body, 'waist') && body.waist !== getMetric(date).waistCm) putMetric(date, { waistCm: body.waist });
    for (const part of NAMES) {
      if (!has(body, part)) continue;
      const [min, max] = PARTS[part];
      const v = numOrNull(body[part], part, { min, max });
      if (v == null) run('DELETE FROM body_measurements WHERE log_date = ? AND part = ?', date, part);
      else run('INSERT INTO body_measurements (log_date, part, value_cm, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (log_date, part) DO UPDATE SET value_cm = excluded.value_cm, updated_at = excluded.updated_at', date, part, v, nowIso());
    }
  });
  return tapeDay(date);
}

/** Every part measured so far: the last value, all of them, and the change since `from` (null with one measurement). */
export function tapeProgress(from: string, date: string) {
  const mine = points(date);
  return NAMES.filter((p) => mine[p].length).map((part) => {
    const c = changeSince(mine[part], from);
    return { part, last: mine[part].at(-1)!, points: mine[part], change: c && { from: c.from.date, cm: Math.round((c.to.value - c.from.value) * 10) / 10 } };
  });
}
