/**
 * Login: scrypt password hashes (per account, in users.db), an HMAC-signed session cookie naming the account, a
 * lockout after repeated wrong passwords, simple rate limits, and a same-origin check for requests that change
 * something. Accounts themselves live in src/accounts.ts.
 */
import crypto from 'node:crypto';
import { config } from './config.ts';

export const SESSION_COOKIE = 'recomp_session';
export const SESSION_DAYS = 30;
const DEV_PASSWORD = 'dev';

/* ---------------- passwords ---------------- */

const SCRYPT_DEFAULTS = { N: 16384, r: 8, p: 1, keyLength: 64 };

/** "scrypt$16384$8$1$<salt hex>$<hash hex>" */
export function hashPassword(password: string, opts: Partial<typeof SCRYPT_DEFAULTS> = {}): string {
  const { N, r, p, keyLength } = { ...SCRYPT_DEFAULTS, ...opts };
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password.normalize('NFKC'), salt, keyLength, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 });
  return ['scrypt', N, r, p, salt.toString('hex'), hash.toString('hex')].join('$');
}

export function verifyPassword(password: string, stored: string): boolean {
  // "$" is the usual separator; ":" is accepted too, for places where "$" gets mangled (shell, compose .env files).
  const parts = stored.split(stored.startsWith('scrypt:') ? ':' : '$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  const salt = Buffer.from(parts[4]!, 'hex');
  const expected = Buffer.from(parts[5]!, 'hex');
  // Refuse silly parameters rather than burning CPU or memory on them.
  if (!Number.isInteger(N) || N < 1024 || N > 1 << 20 || (N & (N - 1)) !== 0) return false;
  if (!Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16) return false;
  if (salt.length < 8 || expected.length < 16 || expected.length > 128) return false;
  try {
    const got = crypto.scryptSync(password.normalize('NFKC'), salt, expected.length, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 });
    return crypto.timingSafeEqual(got, expected);
  } catch {
    return false;
  }
}

/** The configured hash, or (outside production, with no hash set) the password "dev". */
export function checkPassword(given: unknown, passwordHash = config.passwordHash): boolean {
  if (typeof given !== 'string' || !given || given.length > 1024) return false;
  if (passwordHash) return verifyPassword(given, passwordHash);
  if (config.production) return false;
  return safeEqual(given, DEV_PASSWORD);
}

export function safeEqual(a: string, b: string): boolean {
  const x = crypto.createHash('sha256').update(a).digest();
  const y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
}

export function bearer(header: string | undefined): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header?.trim() ?? '');
  return m ? m[1]! : null;
}

export function checkAdmin(token: string | null): boolean {
  if (!token || !config.adminToken) return false;
  return safeEqual(token, config.adminToken);
}

export function checkMcp(token: string | null): boolean {
  if (!token || !config.mcpToken) return false;
  return safeEqual(token, config.mcpToken);
}

/* ---------------- sessions ---------------- */

function sign(value: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url');
}

/** A short, one-way fingerprint of a password hash: a new password changes it (and so signs sessions out). */
export function passwordFingerprint(passwordHash: string | null | undefined): string {
  return crypto.createHash('sha256').update(passwordHash || 'dev-password').digest('base64url').slice(0, 16);
}

/** Changing the password (hash) or RECOMP_SECRET signs every session out. */
function sessionPayload(expires: string, nonce: string, passwordHash: string): string {
  return `session:v1:${expires}:${nonce}:${passwordFingerprint(passwordHash)}`;
}

function userSessionPayload(userId: number, expires: string, nonce: string, passwordHash: string | null): string {
  return `session:v2:${userId}:${expires}:${nonce}:${passwordFingerprint(passwordHash)}`;
}

/**
 * Cookie value for one account: "v2.<userId>.<expiry ms>.<nonce>.<signature>", signed with RECOMP_SECRET over the
 * account's password fingerprint: a password change or reset ends every session of that account.
 */
export function createUserSession(user: { id: number; passwordHash: string | null }, now = Date.now(), secret = config.secret): string {
  const expires = String(now + SESSION_DAYS * 86_400_000);
  const nonce = crypto.randomBytes(12).toString('base64url');
  return `v2.${user.id}.${expires}.${nonce}.${sign(userSessionPayload(user.id, expires, nonce, user.passwordHash), secret)}`;
}

/** Which account a cookie claims (v2), or 0 for a legacy single-user v1 cookie, or null when malformed/expired. Not verified yet. */
export function sessionUserId(value: string | undefined, now = Date.now()): number | null {
  if (!value || value.length > 256) return null;
  const parts = value.split('.');
  if (parts[0] === 'v1') {
    const [, expires, nonce, signature, extra] = parts;
    if (!expires || !nonce || !signature || extra !== undefined || !/^\d{10,16}$/.test(expires) || Number(expires) <= now) return null;
    return 0;
  }
  if (parts[0] !== 'v2' || parts.length !== 5) return null;
  const [, uid, expires, nonce, signature] = parts as [string, string, string, string, string];
  if (!/^\d{1,12}$/.test(uid) || !/^\d{10,16}$/.test(expires) || !nonce || !signature) return null;
  if (Number(expires) <= now) return null;
  const id = Number(uid);
  return id > 0 ? id : null;
}

/** True when a v2 cookie is signed for this account with its current password. */
export function verifyUserSession(value: string | undefined, user: { id: number; passwordHash: string | null }, now = Date.now(), secret = config.secret): boolean {
  if (!value || !secret || value.length > 256) return false;
  if (sessionUserId(value, now) !== user.id) return false;
  const [, , expires, nonce, signature] = value.split('.') as [string, string, string, string, string];
  return safeEqual(signature, sign(userSessionPayload(user.id, expires, nonce, user.passwordHash), secret));
}

/** Cookie value (legacy, single user): "v1.<expiry ms>.<nonce>.<signature>". Still accepted for the owner's account. */
export function createSession(now = Date.now(), secret = config.secret, passwordHash = config.passwordHash): string {
  const expires = String(now + SESSION_DAYS * 86_400_000);
  const nonce = crypto.randomBytes(12).toString('base64url');
  return `v1.${expires}.${nonce}.${sign(sessionPayload(expires, nonce, passwordHash), secret)}`;
}

export function verifySession(value: string | undefined, now = Date.now(), secret = config.secret, passwordHash = config.passwordHash): boolean {
  if (!value || !secret || value.length > 256) return false;
  const [version, expires, nonce, signature, extra] = value.split('.');
  if (version !== 'v1' || !expires || !nonce || !signature || extra !== undefined || !/^\d{10,16}$/.test(expires)) return false;
  if (Number(expires) <= now) return false;
  return safeEqual(signature, sign(sessionPayload(expires, nonce, passwordHash), secret));
}

/** Whether a session (checked before) is over a week old: then the app's next start renews it, so whoever keeps using the app stays signed in. */
export function sessionIsAging(value: string | undefined, now = Date.now()): boolean {
  const parts = value?.split('.') ?? [];
  const expires = Number(parts[parts[0] === 'v1' ? 1 : 2]);
  return expires - now < (SESSION_DAYS - 7) * 86_400_000;
}

export function sessionCookie(value: string, secure: boolean, maxAgeSeconds = SESSION_DAYS * 86_400): string {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(secure: boolean): string {
  return sessionCookie('', secure, 0);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/* ---------------- CSRF ---------------- */

/**
 * A request that changes something must come from this site's own pages. Sec-Fetch-Site is set by the browser and
 * cannot be forged by a page; otherwise Origin (or Referer) must name this host. A request with none of them is a
 * script (curl), which has no cookie unless it logged in itself.
 */
export function sameOrigin(headers: { origin?: string; referer?: string; host?: string; 'sec-fetch-site'?: string }, siteUrl = config.url): boolean {
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (site === 'same-origin') return true;
  // Origin "null" (sandboxed frames, some redirects) is not a URL, so it fails below, as it should.
  const source = headers.origin || headers.referer;
  if (!source) return true;
  let host: string;
  try {
    host = new URL(source).host;
  } catch {
    return false;
  }
  let siteHost = '';
  try {
    siteHost = new URL(siteUrl).host;
  } catch {
    /* ignore */
  }
  return host === siteHost || (!!headers.host && host === headers.host);
}

/* ---------------- wrong-password lockout ---------------- */

export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MS = 10 * 60_000;

type Failures = { times: number[]; lockedUntil: number };
const failures = new Map<string, Failures>();

/** Milliseconds until this key may try again (0 = allowed now). */
export function lockedFor(key: string, now = Date.now()): number {
  const f = failures.get(key);
  if (!f) return 0;
  if (f.lockedUntil > now) return f.lockedUntil - now;
  f.times = f.times.filter((t) => now - t < LOGIN_LOCK_MS);
  if (!f.times.length && f.lockedUntil <= now) failures.delete(key);
  return 0;
}

export function recordFailure(key: string, now = Date.now()): void {
  const f = failures.get(key) ?? { times: [], lockedUntil: 0 };
  f.times = [...f.times.filter((t) => now - t < LOGIN_LOCK_MS), now];
  if (f.times.length >= LOGIN_MAX_FAILURES) {
    f.lockedUntil = now + LOGIN_LOCK_MS;
    f.times = [];
  }
  failures.set(key, f);
  // Bound memory if someone cycles through addresses.
  if (failures.size > 10_000) {
    for (const [k, v] of failures) if (v.lockedUntil <= now && !v.times.some((t) => now - t < LOGIN_LOCK_MS)) failures.delete(k);
  }
}

export function clearFailures(key: string): void {
  failures.delete(key);
}

/* ---------------- rate limits ---------------- */

const hits = new Map<string, number[]>();

/** True (and counted) while `key` has had fewer than `max` hits in the last `windowMs`; false once over. */
export function rateLimit(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) {
    for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  }
  return true;
}
