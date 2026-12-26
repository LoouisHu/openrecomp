/*
 * Recomp as seen by an external admin hub (configurable schema via RECOMP_HUB_SCHEMA).
 * Protected by RECOMP_ADMIN_TOKEN; without it, the addresses answer 404.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { countActiveUsers, getPrimaryAdmin } from './accounts.ts';
import { apkInfo } from './android.ts';
import { verifyPassword } from './auth.ts';
import { mounjaroStatus } from './body.ts';
import { config } from './config.ts';
import { all, getDb, photosDir, runWithUserDb } from './db.ts';
import { dayTotals, intakeByDay } from './food.ts';
import { getSettings } from './settings.ts';
import { addDays, dayRange, localDay } from './time.ts';
import { workoutsThisWeek } from './workouts.ts';

export const HUB_SCHEMA = 'openrecomp.admin/v1';

function check(id: string, label: string, fn: () => string): { id: string; label: string; ok: boolean; detail: string } {
  try {
    return { id, label, ok: true, detail: fn() };
  } catch (err) {
    return { id, label, ok: false, detail: err instanceof Error ? err.message.slice(0, 200) : 'failed' };
  }
}

/** The hub's view: the primary admin's numbers (their database and time zone), plus how many accounts are active. */
export function hubStatus(now = Date.now()) {
  return runWithUserDb(getPrimaryAdmin(), () => primaryStatus(now));
}

function primaryStatus(now: number) {
  const checks = [
    check('database', 'Database answers', () => {
      getDb().prepare('SELECT 1').get();
      return 'SQLite ok';
    }),
    check('photos', 'Photo folder is writable', () => {
      const dir = photosDir();
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return 'writable';
    }),
    check('password', 'Login password is set', () => {
      const owner = getPrimaryAdmin();
      if (!owner.passwordHash) throw new Error('the owner account has no password');
      if (!config.production && verifyPassword('dev', owner.passwordHash)) throw new Error('dev password in use');
      return 'scrypt hash configured';
    }),
  ];
  const ok = checks.every((c) => c.ok);
  const failing = checks.find((c) => !c.ok);

  const today = localDay(now);
  const fromDay = addDays(today, -29);
  let metrics: { id: string; label: string; value: string | number | null }[] = [];
  let charts: { id: string; label: string; points: { date: string; value: number | null }[] }[] = [];
  try {
    const s = getSettings();
    const t = dayTotals(today);
    const weights = all<{ d: string; w: number }>('SELECT log_date AS d, weight_kg AS w FROM daily_metrics WHERE weight_kg IS NOT NULL AND log_date BETWEEN ? AND ? ORDER BY log_date', fromDay, today);
    const last7 = weights.filter((x) => x.d >= addDays(today, -6));
    const avg7 = last7.length ? last7.reduce((n, x) => n + x.w, 0) / last7.length : null;
    const week = workoutsThisWeek(today);
    const mj = getPrimaryAdmin().mounjaroEnabled ? mounjaroStatus(today) : null;
    metrics = [
      { id: 'protein-today', label: "Today's protein", value: `${Math.round(t.proteinG)}g / ${s.proteinTarget}g` },
      { id: 'kcal-today', label: "Today's calories", value: `${t.kcal.toLocaleString('en-US')} / ${s.kcalTarget.toLocaleString('en-US')} kcal` },
      { id: 'weight-avg7', label: '7-day avg weight', value: avg7 == null ? '—' : `${avg7.toFixed(1)} kg` },
      { id: 'workouts-week', label: 'Workouts this week', value: `${week.done} / ${week.goal}` },
      ...(mj ? [{ id: 'mounjaro-day', label: 'Mounjaro day', value: mj.dayLabel ?? '—' }] : []),
      { id: 'users-active', label: 'Active accounts', value: countActiveUsers() },
      { id: 'build', label: 'Build', value: config.build },
    ];
    const intake = new Map(intakeByDay(fromDay, today).map((d) => [d.date, d]));
    const weightByDay = new Map(weights.map((x) => [x.d, x.w]));
    const days = dayRange(fromDay, today);
    charts = [
      { id: 'protein', label: 'Protein per day (g)', points: days.map((d) => ({ date: d, value: Math.round(intake.get(d)?.proteinG ?? 0) })) },
      { id: 'weight', label: 'Weight (kg)', points: days.map((d) => ({ date: d, value: weightByDay.get(d) ?? null })) },
    ];
  } catch (err) {
    console.error('[recomp] hub metrics failed', err);
  }

  const apk = apkInfo();
  return {
    schema: config.hubSchema || HUB_SCHEMA,
    project: { id: 'recomp', name: 'Recomp', url: config.url, adminUrl: config.url, version: config.build },
    generatedAt: new Date(now).toISOString(),
    health: { ok, summary: ok ? 'Running; database and photo storage ok' : `${failing!.label}: ${failing!.detail}`, checks },
    metrics,
    actions: [],
    links: [{ label: 'Open Recomp', url: config.url }, ...(apk ? [{ label: `Android app (APK ${apk.version})`, url: apk.latestUrl }] : [])],
    sso: { path: '/api/admin/sso' },
    charts,
  };
}

/* ---------------- one-click login ---------------- */

const SSO_TTL_MS = 60_000;
const ssoCodes = new Map<string, { expires: number; userId: number }>();

/** A one-minute, one-time code that signs in as the primary admin (or the given account). */
export function createSsoCode(now = Date.now(), userId = getPrimaryAdmin().id): string {
  for (const [code, v] of ssoCodes) if (v.expires <= now) ssoCodes.delete(code);
  const code = crypto.randomBytes(32).toString('base64url');
  ssoCodes.set(code, { expires: now + SSO_TTL_MS, userId });
  return code;
}

/** The account id once per code, within a minute of its creation; else null. */
export function useSsoCode(code: string | null, now = Date.now()): number | null {
  if (!code || code.length > 100) return null;
  const v = ssoCodes.get(code);
  ssoCodes.delete(code);
  return v && v.expires > now ? v.userId : null;
}
