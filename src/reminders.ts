/**
 * Reminders as a real notification: a supplement or medication that is not ticked after its reminder hour, the day the
 * next Mounjaro shot is due, and an evening that is still short of protein (when asked for).
 *
 * Privacy: the push itself is empty. It goes through the push service of the phone's browser (Google, Mozilla, Apple or
 * Microsoft), which only learns "wake this phone". The service worker then asks this server what to show, with the
 * account's own session (dueFor), so a phone that was signed out or changed hands shows nothing of anyone.
 *
 * The keys that identify this server to the push services (VAPID, RFC 8292) are made once and live in users.db.
 */
import crypto from 'node:crypto';
import { quickProteinSuggestions } from './analytics.ts';
import { getUserById, metaGet, metaSetOnce, usersDb, type AccountUser } from './accounts.ts';
import { config } from './config.ts';
import { mounjaroStatus } from './body.ts';
import { dayTotals, listFoods } from './food.ts';
import { get, mounjaroOn, run, runWithUserDb } from './db.ts';
import { badRequest, forbidden, has, HttpError, int } from './http.ts';
import { getSettings } from './settings.ts';
import { daySupplements } from './supplements.ts';
import { addDays, localDay, localHour, nowIso } from './time.ts';

/** A few grams short is close enough. */
const PROTEIN_SLACK_G = 5;
const MAX_DEVICES = 10;
const TEST_MS = 2 * 60_000;

/** Where a browser may have us send to: never an address somebody made up. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)+notify\.windows\.com)$/;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS reminder_devices (
    endpoint TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    test_at TEXT
  );
  CREATE INDEX IF NOT EXISTS reminder_devices_user ON reminder_devices (user_id);
  CREATE TABLE IF NOT EXISTS reminders_sent (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    key TEXT NOT NULL,
    PRIMARY KEY (user_id, day, key)
  );
`;
/** After a failure: not again within five minutes. */
const retryAt = new Map<number, number>();
let ready: unknown;
function db() {
  const d = usersDb();
  if (ready !== d) d.exec(SCHEMA);
  ready = d;
  return d;
}

/* ---------------- what is due ---------------- */

type Hours = { proteinHour: number | null; shotHour?: number | null };

/** Inside runWithUserDb: from which hour shot day and a day short of protein are announced (null: not at all). `shotHour` is only there with Mounjaro on. */
function hours(): Hours {
  getSettings(); // makes sure the row exists
  const { proteinHour, shotHour } = get<{ proteinHour: number | null; shotHour: number | null }>('SELECT protein_reminder_hour AS proteinHour, shot_reminder_hour AS shotHour FROM settings WHERE id = 1')!;
  return { proteinHour, ...(mounjaroOn() && { shotHour }) };
}

export function setHours(body: Record<string, unknown>): Hours {
  const given = (['shotHour', 'proteinHour'] as const).filter((k) => has(body, k));
  if (!given.length) throw badRequest('give shotHour or proteinHour');
  if (given.includes('shotHour') && !mounjaroOn()) throw forbidden('Mounjaro tracking is not enabled for this account.');
  const values = given.map((k) => (body[k] === null ? null : int(body[k], k, { min: 0, max: 23 })));
  getSettings();
  given.forEach((k, i) => run(`UPDATE settings SET ${k === 'shotHour' ? 'shot_reminder_hour' : 'protein_reminder_hour'} = ? WHERE id = 1`, values[i]!));
  return hours();
}

/** What is missing to the lowest end of the protein range, and what fills it fast. Null when it is (almost) there, or for someone who logged no food in the last days. */
function proteinShort(date: string, now: number): Omit<Reminder, 'slots'> | null {
  const { proteinMin } = getSettings();
  const { proteinG } = dayTotals(date);
  const left = Math.round(proteinMin - proteinG);
  if (left < PROTEIN_SLACK_G || !get('SELECT 1 FROM food_logs WHERE log_date BETWEEN ? AND ? LIMIT 1', addDays(date, -2), date)) return null;
  const quick = quickProteinSuggestions(listFoods(), now, left, 2).map((f) => `${f.servings > 1 ? `${f.servings}× ` : ''}${f.name} (${Math.round(f.proteinG)} g)`);
  return { tag: 'protein', title: `${left} g protein to go today`, body: `${Math.round(proteinG)} of at least ${proteinMin} g so far.${quick.length ? ` Quick: ${quick.join(' or ')}.` : ''}`, url: '/food?tab=gap' };
}

export type Reminder = { tag: string; title: string; body: string; url: string; slots: { supplementId: number; slotId: number }[] };
type Due = { keys: string[]; reminders: Reminder[] };

/** Inside runWithUserDb: everything due now that is not done yet. */
export function due(now = Date.now()): Due {
  const date = localDay(now);
  const hour = localHour(now);
  const keys: string[] = [];
  const reminders: Reminder[] = [];
  const open = daySupplements(date)
    .filter((s) => s.active)
    .flatMap((s) => s.slots.filter((sl) => !sl.taken && sl.remindAfterHour != null && sl.remindAfterHour <= hour).map((sl) => ({ s, sl })));
  if (open.length) {
    keys.push(...open.map(({ sl }) => `slot:${sl.id}`));
    reminders.push({
      tag: 'supplements',
      title: open.length === 1 ? `Not ticked yet: ${open[0]!.s.name}` : `${open.length} not ticked yet`,
      body: open.map(({ s, sl }) => [s.name, s.slots.length > 1 ? sl.label : '', s.dose ?? ''].filter(Boolean).join(' ')).join(', '),
      url: '/',
      slots: open.map(({ s, sl }) => ({ supplementId: s.id, slotId: sl.id })),
    });
  }
  // Only on the day itself: whoever skips a week is not reminded every morning.
  const { shotHour, proteinHour } = hours();
  if (shotHour != null && hour >= shotHour && mounjaroStatus(date).nextShotDue === date) {
    keys.push('shot');
    reminders.push({ tag: 'shot', title: 'Shot day', body: 'Seven days since your last logged shot.', url: '/mounjaro', slots: [] });
  }
  const short = proteinHour != null && hour >= proteinHour ? proteinShort(date, now) : null;
  if (short) {
    keys.push('protein');
    reminders.push({ ...short, slots: [] });
  }
  return { keys, reminders };
}

/* ---------------- phones ---------------- */

function endpointOf(v: unknown): string {
  let url: URL | undefined;
  try {
    url = new URL(String(v));
  } catch {
    /* below */
  }
  if (!url || url.href.length > 1000 || url.protocol !== 'https:' || url.port || url.username || !PUSH_HOSTS.test(url.hostname)) throw badRequest('this browser cannot get reminders');
  return url.href;
}

/** Inside runWithUserDb: what there is to be reminded of, by hour. */
export function planned(): { what: string; hour: number }[] {
  const slots = daySupplements(localDay()).filter((s) => s.active).flatMap((s) => s.slots.map((sl) => ({ what: s.slots.length > 1 ? `${s.name} ${sl.label}` : s.name, hour: sl.remindAfterHour })));
  const { shotHour, proteinHour } = hours();
  return [...slots, { what: 'Shot day', hour: shotHour }, { what: 'Protein', hour: proteinHour }].filter((x): x is { what: string; hour: number } => x.hour != null).sort((a, b) => a.hour - b.hour);
}

/** `on`: whether the phone with this endpoint gets this account's reminders. `shotHour` is only there with Mounjaro on. */
export function status(user: AccountUser, endpoint: string | null) {
  const mine = devicesOf(user.id);
  return { publicKey: vapid().publicKey, on: mine.some((d) => d.endpoint === endpoint), devices: mine.length, planned: planned(), ...hours(), proteinMin: getSettings().proteinMin };
}
const devicesOf = (userId: number) => db().prepare('SELECT endpoint FROM reminder_devices WHERE user_id = ? ORDER BY created_at DESC').all(userId) as { endpoint: string }[];

/** This phone gets the reminders of `user` from now on (and no longer someone else's). */
export function addDevice(user: AccountUser, endpoint: unknown): { devices: number } {
  const e = endpointOf(endpoint);
  db().prepare('INSERT INTO reminder_devices (endpoint, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id').run(e, user.id, nowIso());
  for (const old of devicesOf(user.id).slice(MAX_DEVICES)) removeDevice(user, old.endpoint);
  return { devices: devicesOf(user.id).length };
}

export function removeDevice(user: AccountUser, endpoint: unknown): { devices: number } {
  db().prepare('DELETE FROM reminder_devices WHERE endpoint = ? AND user_id = ?').run(String(endpoint), user.id);
  return { devices: devicesOf(user.id).length };
}

/** For the service worker, after it was woken. 409: this phone does not belong to the account that is signed in. */
export function dueFor(user: AccountUser, endpoint: unknown, now = Date.now()): { date: string; reminders: Reminder[] } {
  const row = db().prepare('SELECT test_at FROM reminder_devices WHERE endpoint = ? AND user_id = ?').get(String(endpoint), user.id) as { test_at: string | null } | undefined;
  if (!row) throw new HttpError(409, 'reminders are not on for this account on this phone');
  const { reminders } = due(now);
  if (row.test_at && now - Date.parse(row.test_at) < TEST_MS) {
    db().prepare('UPDATE reminder_devices SET test_at = NULL WHERE endpoint = ?').run(String(endpoint));
    reminders.push({ tag: 'test', title: 'Reminders work', body: 'This is how a reminder looks on this phone.', url: '/settings', slots: [] });
  }
  return { date: localDay(now), reminders };
}

/* ---------------- sending ---------------- */

function vapid(): { publicKey: string; key: crypto.KeyObject } {
  let pem = metaGet('vapid_private_key');
  if (!pem) {
    const made = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    pem = metaSetOnce('vapid_private_key', made);
  }
  const key = crypto.createPrivateKey(pem);
  const jwk = crypto.createPublicKey(key).export({ format: 'jwk' }) as { x: string; y: string };
  const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
  return { publicKey, key };
}

/** The headers of an empty push: who sends it (signed), and that it is worthless after a few hours. */
export function pushHeaders(endpoint: string, now = Date.now(), hours = 3): Record<string, string> {
  const { publicKey, key } = vapid();
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: config.url })}`;
  const signature = crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return { Authorization: `vapid t=${unsigned}.${signature}, k=${publicKey}`, TTL: String(hours * 3600), Urgency: 'normal', 'Content-Length': '0' };
}

type Send = (url: string, init: { method: 'POST'; headers: Record<string, string>; signal: AbortSignal; redirect: 'error' }) => Promise<{ status: number }>;
const network: Send = (url, init) => fetch(url, init);

/** Wakes one phone. false: it did not arrive, try again later. A phone that no longer wants them is forgotten. */
async function wake(endpoint: string, send: Send, now: number, hours?: number): Promise<boolean> {
  try {
    const { status } = await send(endpoint, { method: 'POST', headers: pushHeaders(endpoint, now, hours), signal: AbortSignal.timeout(10_000), redirect: 'error' });
    if (status === 404 || status === 410) db().prepare('DELETE FROM reminder_devices WHERE endpoint = ?').run(endpoint);
    if (status >= 200 && status < 300) return true;
    console.warn(`[recomp] reminder not accepted by ${new URL(endpoint).hostname}: ${status}`);
  } catch (err) {
    console.warn(`[recomp] reminder not sent to ${new URL(endpoint).hostname}: ${(err as Error).name}`);
  }
  return false;
}

export async function sendTest(user: AccountUser, endpoint: unknown, send: Send = network, now = Date.now()): Promise<{ sent: boolean }> {
  const e = endpointOf(endpoint);
  const r = db().prepare('UPDATE reminder_devices SET test_at = ? WHERE endpoint = ? AND user_id = ?').run(nowIso(now), e, user.id);
  if (!Number(r.changes)) throw new HttpError(409, 'reminders are not on for this account on this phone');
  return { sent: await wake(e, send, now) };
}

/** Once a minute: wake the phones of everyone with something newly due. Each thing is announced once a day. */
export async function sendDue(send: Send = network, now = Date.now()): Promise<number> {
  let sent = 0;
  for (const { user_id } of db().prepare('SELECT DISTINCT user_id FROM reminder_devices').all() as { user_id: number }[]) {
    const user = getUserById(user_id);
    if (!user?.active || (retryAt.get(user_id) ?? 0) > now) continue;
    try {
      const { day, keys } = runWithUserDb(user, () => ({ day: localDay(now), keys: due(now).keys }));
      // Taking it first: two servers side by side (a deploy) don't both send it.
      const claimed = keys.filter((k) => Number(db().prepare('INSERT OR IGNORE INTO reminders_sent (user_id, day, key) VALUES (?, ?, ?)').run(user_id, day, k).changes));
      if (!claimed.length) continue;
      // Shot day can be early in the morning: a phone that is still off gets it later in the day.
      const keep = claimed.includes('shot') ? 12 : undefined;
      const arrived = await Promise.all(devicesOf(user_id).map((d) => wake(d.endpoint, send, now, keep)));
      if (arrived.some(Boolean)) sent++;
      else if (devicesOf(user_id).length) {
        for (const k of claimed) db().prepare('DELETE FROM reminders_sent WHERE user_id = ? AND day = ? AND key = ?').run(user_id, day, k);
        retryAt.set(user_id, now + 5 * 60_000);
      }
      db().prepare('DELETE FROM reminders_sent WHERE user_id = ? AND day < ?').run(user_id, localDay(now - 7 * 86_400_000));
    } catch (err) {
      console.error(`[recomp] reminders of account ${user_id} failed`, err);
    }
  }
  return sent;
}

export function startReminders(): void {
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    sendDue().catch((err) => console.error('[recomp] reminders failed', err)).finally(() => (busy = false));
  }, 60_000).unref();
}
