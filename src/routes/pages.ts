/**
 * HTML pages and static files: sign-in/out, invite and password-reset links, forgot password, one-click login from
 * the hub, the app shell, /static/*.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addWaitlistEntry,
  checkNewPassword,
  consumeInviteToken,
  createInviteToken,
  getUserById,
  getUserByIdentifier,
  inviteUrl,
  listUsers,
  lookupInviteToken,
  setUserPassword,
  touchLastLogin,
  type AccountUser,
} from '../accounts.ts';
import { clearFailures, clearSessionCookie, createUserSession, lockedFor, rateLimit, recordFailure, sessionCookie, verifyPassword } from '../auth.ts';
import { useSsoCode } from '../hub.ts';
import { config } from '../config.ts';
import { runWithUserDb } from '../db.ts';
import { clientIp, HttpError, isSecure, json, readJson, redirect, SECURITY_HEADERS, send, type Req, type Res } from '../http.ts';
import { sendPasswordResetEmail } from '../mail.ts';
import { ensureUserInitialized } from '../seed.ts';
import { getSettings, updateSettings } from '../settings.ts';
import { localDay } from '../time.ts';
import { adPage } from '../views/ad.ts';
import { landingPage } from '../views/landing.ts';
import { appShell, FORGOT_SENT, forgotPage, inviteInvalidPage, invitePage, loginPage, privacyPage } from '../views/layout.ts';

export const STATIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'static');

/** First path segments the single-page app handles itself (all get the app shell). */
export const APP_SECTIONS = new Set(['', 'today', 'food', 'workouts', 'workout', 'body', 'metrics', 'progress', 'photos', 'mounjaro', 'health', 'shopping', 'pantry', 'checkin', 'settings', 'admin']);

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * A file under static/ (nested folders allowed, e.g. js/views/today.js), refusing anything that leaves the folder,
 * dot-files, or types not listed above. Versioned URLs (`?v=<build>`) are cached for a year; everything else is
 * revalidated with an ETag (304), so a deploy is picked up at once without re-downloading unchanged files.
 */
export function serveStatic(res: Res, rel: string, extra: Record<string, string> = {}, opts: { versioned?: boolean } = {}): boolean {
  if (!rel || rel.includes('\0') || rel.includes('\\') || rel.split('/').some((p) => p === '' || p === '..' || p.startsWith('.'))) return false;
  const file = path.resolve(STATIC_DIR, rel);
  if (!file.startsWith(STATIC_DIR + path.sep)) return false;
  const type = TYPES[path.extname(file).toLowerCase()];
  if (!type) return false;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
    if (!stat.isFile()) return false;
  } catch {
    return false;
  }
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const cache = opts.versioned && config.released ? 'public, max-age=31536000, immutable' : 'no-cache';
  const headers: Record<string, string> = { 'Cache-Control': cache, ETag: etag, 'Accept-Ranges': 'bytes', 'Content-Type': type, ...extra };
  const req = res.req;
  const inm = req?.headers['if-none-match'];
  if (inm && inm.split(',').some((t) => t.trim() === etag)) {
    res.writeHead(304, { ...SECURITY_HEADERS, ...headers });
    res.end();
    return true;
  }
  // Range requests (iOS Safari will not play <video> without them): a single "bytes=a-b", "bytes=a-" or "bytes=-n".
  let start = 0;
  let end = stat.size - 1;
  let status = 200;
  const range = req?.headers.range;
  const ifRange = req?.headers['if-range'];
  if (range && (!ifRange || ifRange === etag)) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] || m[2])) {
      if (m[1]) {
        start = Number(m[1]);
        if (m[2]) end = Math.min(Number(m[2]), stat.size - 1);
      } else {
        start = Math.max(0, stat.size - Number(m[2]));
      }
      if (start >= stat.size || start > end) {
        res.writeHead(416, { ...SECURITY_HEADERS, 'Cache-Control': 'no-cache', 'Content-Range': `bytes */${stat.size}`, 'Content-Length': '0' });
        res.end();
        return true;
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    }
  }
  const length = stat.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers, 'Content-Length': String(length) });
  if (req?.method === 'HEAD' || length === 0) {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
  return true;
}

/** Only local paths ("/food"), never "//evil.example" or "https://…". */
export function safeNext(v: unknown): string {
  return typeof v === 'string' && /^\/(?![/\\])[\w\-/?=&%.]*$/.test(v) && v.length < 200 ? v : '/';
}

export function getLogin(res: Res, url: URL): void {
  send(res, 200, loginPage({ next: safeNext(url.searchParams.get('next')) }));
}

const JSON_TYPE = 'application/json; charset=utf-8';
const wantsJsonReq = (req: Req) => String(req.headers['content-type'] ?? '').startsWith('application/json');

/** A scrypt verification against a throwaway hash, so an unknown name takes as long as a wrong password. */
let dummyHash = '';
function burnPasswordCheck(given: string): void {
  dummyHash ||= `scrypt$16384$8$1$${'00'.repeat(16)}$${'00'.repeat(64)}`;
  verifyPassword(given, dummyHash);
}

/** Signs in and remembers when. */
function signIn(req: Req, user: AccountUser): string {
  touchLastLogin(user.id);
  return sessionCookie(createUserSession(user), isSecure(req));
}

/**
 * POST /login with { identifier (username or email), password, next }; `username` or `email` work as the name too.
 * With only a password (older clients) it signs in to the single account, while there is only one.
 * Wrong tries lock out per address and per name.
 */
export async function postLogin(req: Req, res: Res): Promise<void> {
  const ip = clientIp(req);
  const ipKey = 'login:' + ip;
  const wantsJson = wantsJsonReq(req);
  const fail = (status: number, msg: string, extra: Record<string, string> = {}, identifier = '', next = '/') => {
    if (wantsJson) return send(res, status, JSON.stringify({ error: msg }), JSON_TYPE, extra);
    return send(res, status, loginPage({ error: msg, next, identifier }), 'text/html; charset=utf-8', extra);
  };
  const locked = (wait: number) => {
    const minutes = Math.ceil(wait / 60_000);
    return fail(429, `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`, { 'Retry-After': String(Math.ceil(wait / 1000)) });
  };
  const ipWait = lockedFor(ipKey);
  if (ipWait > 0) return locked(ipWait);

  const body = await readJson(req, 16 * 1024);
  const next = safeNext(body.next);
  const rawId = [body.identifier, body.username, body.email].find((v) => typeof v === 'string' && v.trim());
  const identifier = typeof rawId === 'string' ? rawId.trim().slice(0, 254) : '';
  const password = typeof body.password === 'string' && body.password.length <= 1024 ? body.password : '';

  let user: AccountUser | undefined;
  let wrongMsg = 'Wrong username or password.';
  if (identifier) {
    const idKey = 'login-id:' + identifier.toLowerCase();
    const idWait = lockedFor(idKey);
    if (idWait > 0) return locked(idWait);
    user = getUserByIdentifier(identifier);
  } else {
    const users = listUsers().filter((u) => u.active && u.passwordHash);
    if (users.length !== 1) return fail(400, 'Enter your username or email.', {}, '', next);
    user = users[0];
    wrongMsg = 'Wrong password.';
  }

  const ok = !!password && !!user && user.active && !!user.passwordHash && verifyPassword(password, user.passwordHash);
  if (!ok) {
    // An unknown, pending or disabled account costs the same scrypt check as a wrong password (no timing oracle).
    if (password && (!user?.passwordHash || !user.active)) burnPasswordCheck(password);
    recordFailure(ipKey);
    if (identifier) recordFailure('login-id:' + identifier.toLowerCase());
    console.warn(`[recomp] failed sign-in from ${ip}`);
    return fail(401, wrongMsg, {}, identifier, next);
  }
  clearFailures(ipKey);
  if (identifier) clearFailures('login-id:' + identifier.toLowerCase());
  const cookie = signIn(req, user!);
  if (wantsJson) return send(res, 200, JSON.stringify({ ok: true, next }), JSON_TYPE, { 'Set-Cookie': cookie });
  redirect(res, next, 303, { 'Set-Cookie': cookie });
}

export function postLogout(req: Req, res: Res): void {
  redirect(res, '/login', 303, { 'Set-Cookie': clearSessionCookie(isSecure(req)) });
}

/** The hub's one-click login: a valid code signs in (once) as the primary admin; anything else lands on the normal login. */
export function getSso(req: Req, res: Res, url: URL): void {
  const userId = useSsoCode(url.searchParams.get('code'));
  const user = userId ? getUserById(userId) : undefined;
  if (!user?.active) return redirect(res, '/login');
  redirect(res, '/', 302, { 'Set-Cookie': signIn(req, user) });
}

/* ---------------- invite and reset links ---------------- */

export function getInvite(res: Res, token: string): void {
  const inv = lookupInviteToken(token);
  if (!inv) return send(res, 410, inviteInvalidPage(), 'text/html; charset=utf-8', { 'Referrer-Policy': 'no-referrer' });
  send(res, 200, invitePage({ token, purpose: inv.purpose, username: inv.user.username, displayName: inv.user.displayName }), 'text/html; charset=utf-8', { 'Referrer-Policy': 'no-referrer' });
}

/**
 * POST /auth/invite/<token> with { password, confirm, heightCm?, weightKg? }: sets the password, uses up the link,
 * and signs in. On a first invite, height and weight (optional) become the starting point in the account's settings.
 */
export async function postInvite(req: Req, res: Res, token: string): Promise<void> {
  const wantsJson = wantsJsonReq(req);
  const inv = lookupInviteToken(token);
  if (!inv) {
    if (wantsJson) return json(res, 410, { error: 'this link was already used or has expired' });
    return send(res, 410, inviteInvalidPage());
  }
  const body = await readJson(req, 16 * 1024);
  const fail = (msg: string) => {
    if (wantsJson) return json(res, 400, { error: msg });
    send(res, 400, invitePage({ token, purpose: inv.purpose, username: inv.user.username, displayName: inv.user.displayName, error: msg }));
  };
  let password: string;
  try {
    password = checkNewPassword(body.password);
  } catch (err) {
    return fail(err instanceof HttpError ? err.message : 'choose another password');
  }
  if (body.confirm !== undefined && body.confirm !== password) return fail('the two passwords are not the same');

  // Optional quick start (first invite only): validated by the settings rules, applied in the account's own database.
  const quick: Record<string, unknown> = {};
  if (inv.purpose === 'invite') {
    const n = (v: unknown) => (v == null || v === '' ? undefined : Number(String(v).replace(',', '.')));
    const height = n(body.heightCm);
    const weight = n(body.weightKg);
    if (height !== undefined) quick.heightCm = height;
    if (weight !== undefined) {
      quick.baselineWeightKg = weight;
      quick.baselineDate = localDay(Date.now(), inv.user.timeZone);
    }
  }
  if (Object.keys(quick).length) {
    try {
      ensureUserInitialized(inv.user, { isOwner: false });
      runWithUserDb(inv.user, () => {
        getSettings();
        updateSettings(quick);
      });
    } catch (err) {
      if (err instanceof HttpError) return fail(err.message.replace('baselineWeightKg', 'weight').replace('heightCm', 'height'));
      throw err;
    }
  }
  if (!consumeInviteToken(inv.id)) return fail('this link was already used');
  const user = setUserPassword(inv.user.id, password);
  const cookie = signIn(req, user);
  if (wantsJson) return json(res, 200, { ok: true, next: '/' }, { 'Set-Cookie': cookie });
  redirect(res, '/', 303, { 'Set-Cookie': cookie });
}

/* ---------------- forgot password ---------------- */

export function getForgot(res: Res): void {
  send(res, 200, forgotPage());
}

/**
 * POST /auth/forgot-password with { identifier }: always the same answer, whether or not the account exists. An
 * active account with an email gets a 30-minute reset link. Limited per address and per name.
 */
export async function postForgot(req: Req, res: Res): Promise<void> {
  const wantsJson = wantsJsonReq(req);
  const body = await readJson(req, 8 * 1024);
  const raw = [body.identifier, body.email, body.username].find((v) => typeof v === 'string' && v.trim());
  const identifier = typeof raw === 'string' ? raw.trim().slice(0, 254) : '';
  if (!identifier) {
    if (wantsJson) return json(res, 400, { error: 'enter your username or email' });
    return send(res, 400, forgotPage({ error: 'Enter your username or email.' }));
  }
  const ip = clientIp(req);
  if (!rateLimit('forgot-ip:' + ip, 5, 15 * 60_000)) {
    if (wantsJson) return json(res, 429, { error: 'too many requests; try again in a few minutes' }, { 'Retry-After': '900' });
    return send(res, 429, forgotPage({ error: 'Too many requests. Try again in a few minutes.', identifier }), 'text/html; charset=utf-8', { 'Retry-After': '900' });
  }
  // Over the per-name limit: answer as usual, but send nothing (no hint whether the account exists).
  if (rateLimit('forgot-id:' + identifier.toLowerCase(), 3, 15 * 60_000)) {
    const user = getUserByIdentifier(identifier);
    if (user?.active && user.email) {
      const { token } = createInviteToken(user.id, 'reset');
      // Not awaited: the answer must take as long for an unknown name as for a real account (no enumeration by timing).
      void sendPasswordResetEmail(user, inviteUrl(token))
        .then((r) => {
          if (!r.ok) console.warn(`[recomp] reset email for account ${user.id} not sent: ${r.error}`);
        })
        .catch((err) => console.error('[recomp] reset email failed', err instanceof Error ? err.message : err));
    }
  }
  if (wantsJson) return json(res, 200, { ok: true, message: FORGOT_SENT });
  send(res, 200, forgotPage({ sent: true }));
}

/* ---------------- public waitlist ---------------- */

const WAITLIST_OK = "You're on the waitlist! We'll email your personal invite link as soon as a spot opens.";

/** POST /api/waitlist { email, name?, interest?, note? }: public same-origin signup for hosted access. */
export async function postWaitlist(req: Req, res: Res): Promise<void> {
  const ip = clientIp(req);
  if (!rateLimit('waitlist-ip:' + ip, 8, 15 * 60_000)) {
    return json(res, 429, { error: 'too many requests; try again in a few minutes' }, { 'Retry-After': '900' });
  }
  const body = await readJson(req, 8 * 1024);
  addWaitlistEntry({ email: body.email, name: body.name, interest: body.interest, note: body.note });
  json(res, 201, { ok: true, message: WAITLIST_OK });
}

/** Sections shown by a screen of another name (the router in static/app.js decides; this only announces the files early). */
const VIEW_OF: Record<string, string> = { '': 'today', metrics: 'body', photos: 'body', mounjaro: 'body', progress: 'body', pantry: 'shopping' };

const moduleCache = new Map<string, string[]>();
/** The modules a file of the app imports, directly or through another one (not the ones it loads later). */
export function modulesOf(file: string): string[] {
  const kept = moduleCache.get(file);
  if (kept) return kept;
  const found = new Set<string>();
  const add = (f: string) => {
    let src = '';
    try {
      src = fs.readFileSync(path.join(STATIC_DIR, f), 'utf8');
    } catch {
      return;
    }
    for (const [, rel] of src.matchAll(/^(?:import|export)\b[^;]*?from '(\.[^']+\.js)';/gm)) {
      const next = path.posix.join(path.posix.dirname(f), rel!);
      if (!found.has(next)) {
        found.add(next);
        add(next);
      }
    }
  };
  add(file);
  const list = [...found];
  if (config.released) moduleCache.set(file, list);
  return list;
}

export function getApp(res: Res, route = '/'): void {
  const section = route.split('/')[1] ?? '';
  const view = `js/views/${VIEW_OF[section] ?? section}.js`;
  send(res, 200, appShell(view, [...new Set([...modulesOf('app.js'), ...modulesOf(view)])]));
}

/** /: public Open Recomp starter page while signed out. */
export function getLanding(res: Res): void {
  send(res, 200, landingPage(), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
}

/** /ad: the public promo film (no sign-in, so it can be shared). */
export function getAd(res: Res): void {
  send(res, 200, adPage(), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
}

/** /privacy: public privacy policy (no sign-in; required by Google OAuth Branding). */
export function getPrivacy(res: Res): void {
  send(res, 200, privacyPage(), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
}
