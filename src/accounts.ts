/**
 * Accounts: the central users.db (users, one-time invite/reset links, personal MCP tokens, the email log and seen
 * webhook events). Every account's own data lives in its own SQLite file (see src/db.ts); this file only knows who
 * exists, how they sign in and which database is theirs.
 *
 * On first start (no users yet) the owner's account is created from the old single-user settings: APP_PASSWORD_HASH
 * (or "dev" outside production), RECOMP_OWNER_USERNAME (default "admin"), RECOMP_OWNER_EMAIL, and the existing
 * recomp.db and photo folder, untouched. Changing APP_PASSWORD_HASH later still resets the owner's password.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { hashPassword, safeEqual } from './auth.ts';
import { config } from './config.ts';
import { inMemory, OWNER_DB_FILE } from './db.ts';
import { badRequest, HttpError, notFound } from './http.ts';
import { isTimeZone, nowIso } from './time.ts';

export type Role = 'admin' | 'user';

export const FEATURE_KEYS = ['food', 'gym', 'body', 'health', 'hydration', 'shop', 'mounjaro'] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];
export type UserFeatures = Record<FeatureKey, boolean>;
export const CORE_FEATURES: readonly FeatureKey[] = ['food', 'gym', 'body', 'health'];
export const DEFAULT_FEATURES: UserFeatures = {
  food: true,
  gym: true,
  body: true,
  health: true,
  hydration: true,
  shop: false,
  mounjaro: false,
};

export type AccountUser = {
  id: number;
  username: string;
  email: string | null;
  displayName: string;
  /** scrypt; null while an invite is pending. */
  passwordHash: string | null;
  role: Role;
  /** "recomp.db" for the owner, "users/<id>.db" for everyone else. */
  dbFile: string;
  /** "" for the owner, "<id>" for everyone else. */
  photosSubdir: string;
  mounjaroEnabled: boolean;
  shopEnabled: boolean;
  features: UserFeatures;
  timeZone: string;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
};

/** What the API shows of an account (no hash, no file names). */
export type PublicUser = Omit<AccountUser, 'passwordHash' | 'dbFile' | 'photosSubdir'> & { hasPassword: boolean };

export type InvitePurpose = 'invite' | 'reset';
export const INVITE_TTL_MS = 7 * 86_400_000;
export const RESET_TTL_MS = 30 * 60_000;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    db_file TEXT NOT NULL UNIQUE,
    photos_subdir TEXT NOT NULL DEFAULT '',
    mounjaro_enabled INTEGER NOT NULL DEFAULT 0,
    shop_enabled INTEGER NOT NULL DEFAULT 0,
    features_json TEXT NOT NULL DEFAULT '{}',
    time_zone TEXT NOT NULL DEFAULT 'Europe/Amsterdam',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    last_login_at TEXT
  );
  CREATE TABLE IF NOT EXISTS invite_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    purpose TEXT NOT NULL CHECK (purpose IN ('invite', 'reset')),
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS invite_tokens_user ON invite_tokens (user_id);
  CREATE TABLE IF NOT EXISTS mcp_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS mcp_tokens_user ON mcp_tokens (user_id);
  CREATE TABLE IF NOT EXISTS mails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    to_addr TEXT NOT NULL,
    at TEXT NOT NULL,
    ok INTEGER NOT NULL DEFAULT 0,
    provider_id TEXT,
    status TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS mails_provider ON mails (provider_id);
  CREATE TABLE IF NOT EXISTS webhook_events (
    event_id TEXT PRIMARY KEY,
    received_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS waitlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL DEFAULT '',
    interest TEXT NOT NULL DEFAULT 'full' CHECK (interest IN ('full', 'gym', 'food')),
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'invited', 'dismissed')),
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    invited_at TEXT
  );
`;

/* ---------------- the database ---------------- */

let udb: DatabaseSync | undefined;

export function usersDb(): DatabaseSync {
  if (udb) return udb;
  const file = inMemory() ? ':memory:' : path.join(config.dataDir, 'users.db');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  udb = new DatabaseSync(file);
  udb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  udb.exec(SCHEMA);
  const cols = (udb.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('shop_enabled')) udb.exec('ALTER TABLE users ADD COLUMN shop_enabled INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('features_json')) udb.exec("ALTER TABLE users ADD COLUMN features_json TEXT NOT NULL DEFAULT '{}'");
  return udb;
}

export function closeAccounts(): void {
  try {
    udb?.close();
  } catch {
    /* already closed */
  }
  udb = undefined;
}

type Row = Record<string, unknown>;
const q = {
  all: <T = Row>(sql: string, ...p: SQLInputValue[]) => usersDb().prepare(sql).all(...p) as T[],
  get: <T = Row>(sql: string, ...p: SQLInputValue[]) => usersDb().prepare(sql).get(...p) as T | undefined,
  run: (sql: string, ...p: SQLInputValue[]) => {
    const r = usersDb().prepare(sql).run(...p);
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  },
};

function utx<T>(fn: () => T): T {
  const d = usersDb();
  d.exec('BEGIN');
  try {
    const out = fn();
    d.exec('COMMIT');
    return out;
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

export function metaGet(key: string): string | undefined {
  return q.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value;
}
function metaSet(key: string, value: string): void {
  q.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
}
/** Keeps the value that is there already; returns the one that counts. */
export function metaSetOnce(key: string, value: string): string {
  q.run('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', key, value);
  return metaGet(key)!;
}

function parseFeatures(raw: unknown, mounjaro: boolean, shop: boolean): UserFeatures {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
    } catch {
      /* ignore corrupt json */
    }
  }
  return {
    food: typeof obj.food === 'boolean' ? obj.food : DEFAULT_FEATURES.food,
    gym: typeof obj.gym === 'boolean' ? obj.gym : DEFAULT_FEATURES.gym,
    body: typeof obj.body === 'boolean' ? obj.body : DEFAULT_FEATURES.body,
    health: typeof obj.health === 'boolean' ? obj.health : DEFAULT_FEATURES.health,
    hydration: typeof obj.hydration === 'boolean' ? obj.hydration : DEFAULT_FEATURES.hydration,
    shop,
    mounjaro,
  };
}

function cleanFeaturesPatch(raw: unknown): Partial<UserFeatures> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('features must be an object');
  const out: Partial<UserFeatures> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(FEATURE_KEYS as readonly string[]).includes(k)) throw badRequest(`unknown feature: ${k}`);
    out[k as FeatureKey] = flag(v, `features.${k}`);
  }
  return out;
}

function assertHasCoreFeature(f: UserFeatures): void {
  if (!CORE_FEATURES.some((k) => f[k])) throw badRequest('keep at least one core module enabled (food, gym, body or health)');
}

function toUser(r: Row): AccountUser {
  const mounjaroEnabled = Number(r.mounjaro_enabled) === 1;
  const shopEnabled = Number(r.shop_enabled) === 1;
  return {
    id: Number(r.id),
    username: String(r.username),
    email: (r.email as string | null) ?? null,
    displayName: String(r.display_name),
    passwordHash: (r.password_hash as string | null) ?? null,
    role: r.role === 'admin' ? 'admin' : 'user',
    dbFile: String(r.db_file),
    photosSubdir: String(r.photos_subdir ?? ''),
    mounjaroEnabled,
    shopEnabled,
    features: parseFeatures(r.features_json, mounjaroEnabled, shopEnabled),
    timeZone: String(r.time_zone),
    active: Number(r.active) === 1,
    createdAt: String(r.created_at),
    lastLoginAt: (r.last_login_at as string | null) ?? null,
  };
}

export function publicUser(u: AccountUser): PublicUser {
  const { passwordHash, dbFile, photosSubdir, ...rest } = u;
  void dbFile;
  void photosSubdir;
  return { ...rest, hasPassword: !!passwordHash };
}

/* ---------------- start-up: the owner's account ---------------- */

/** users.db ready; on first start the owner's account is created from the single-user settings. Returns the primary admin. */
export function initAccounts(): AccountUser {
  usersDb();
  const count = q.get<{ n: number }>('SELECT count(*) AS n FROM users')!.n;
  if (!count) {
    let hash: string | null = config.passwordHash || null;
    if (!hash && !config.production) hash = hashPassword('dev');
    if (!hash) throw new Error('APP_PASSWORD_HASH must be set to create the first account');
    const username = validUsername(config.ownerUsername) ? config.ownerUsername : 'admin';
    const email = config.ownerEmail && validEmail(config.ownerEmail) ? config.ownerEmail : null;
    q.run(
      `INSERT INTO users (username, email, display_name, password_hash, role, db_file, photos_subdir, mounjaro_enabled, time_zone, active, created_at)
       VALUES (?, ?, ?, ?, 'admin', ?, '', 1, ?, 1, ?)`,
      username,
      email,
      config.ownerDisplayName || config.ownerUsername || 'Admin',
      hash,
      OWNER_DB_FILE,
      config.timeZone,
      nowIso(),
    );
    if (config.passwordHash) metaSet('owner_env_password_hash', config.passwordHash);
    console.log(`[recomp] created the owner account "${username}" (admin)`);
  } else if (config.passwordHash && metaGet('owner_env_password_hash') !== config.passwordHash) {
    // APP_PASSWORD_HASH changed since it was last applied: the server operator's way to reset the owner's password.
    const owner = q.get('SELECT * FROM users WHERE db_file = ?', OWNER_DB_FILE);
    if (owner) {
      q.run('UPDATE users SET password_hash = ? WHERE id = ?', config.passwordHash, Number(owner.id));
      console.log('[recomp] APP_PASSWORD_HASH changed: applied it to the owner account');
    }
    metaSet('owner_env_password_hash', config.passwordHash);
  }
  return getPrimaryAdmin();
}

/* ---------------- lookups ---------------- */

export function getUserById(id: number): AccountUser | undefined {
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  const r = q.get('SELECT * FROM users WHERE id = ?', id);
  return r ? toUser(r) : undefined;
}

/** By username or email, case-insensitive. */
export function getUserByIdentifier(identifier: string): AccountUser | undefined {
  const v = identifier.trim();
  if (!v || v.length > 254) return undefined;
  const r = v.includes('@') ? q.get('SELECT * FROM users WHERE email = ?', v) : q.get('SELECT * FROM users WHERE username = ?', v);
  return r ? toUser(r) : undefined;
}

/**
 * The account the admin hub, the legacy RECOMP_MCP_TOKEN and old single-user cookies belong to: the owner (the
 * account with recomp.db), else the oldest active admin.
 */
export function getPrimaryAdmin(): AccountUser {
  const r =
    q.get("SELECT * FROM users WHERE db_file = ? AND role = 'admin' AND active = 1", OWNER_DB_FILE) ??
    q.get("SELECT * FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1") ??
    q.get('SELECT * FROM users WHERE db_file = ?', OWNER_DB_FILE);
  if (!r) throw new Error('no accounts yet: call initAccounts() first');
  return toUser(r);
}

export function listUsers(): AccountUser[] {
  return q.all('SELECT * FROM users ORDER BY id').map(toUser);
}

export function countActiveUsers(): number {
  return q.get<{ n: number }>('SELECT count(*) AS n FROM users WHERE active = 1')!.n;
}

/** The newest unused, unexpired invite/reset link per account (for the admin list). */
export function pendingInvites(now = Date.now()): Map<number, { purpose: InvitePurpose; expiresAt: string }> {
  const rows = q.all<{ user_id: number; purpose: InvitePurpose; expires_at: string }>(
    'SELECT user_id, purpose, expires_at FROM invite_tokens WHERE used_at IS NULL AND expires_at > ? ORDER BY id',
    nowIso(now),
  );
  return new Map(rows.map((r) => [r.user_id, { purpose: r.purpose, expiresAt: r.expires_at }]));
}

/* ---------------- validation ---------------- */

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/i;
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

export function validUsername(v: unknown): v is string {
  return typeof v === 'string' && USERNAME_RE.test(v);
}
export function validEmail(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 254 && EMAIL_RE.test(v);
}

function cleanUsername(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!validUsername(s)) throw badRequest('username must be 2–32 letters, digits, dots, dashes or underscores');
  return s;
}
function cleanEmail(v: unknown): string | null {
  if (v == null || v === '') return null;
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return null;
  if (!validEmail(s)) throw badRequest('email must be a valid address');
  return s;
}
function cleanDisplayName(v: unknown, fallback?: string): string {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  if (!s) {
    if (fallback) return fallback;
    throw badRequest('displayName is required');
  }
  if (s.length > 80) throw badRequest('displayName is too long (max 80 characters)');
  return s;
}
function cleanTimeZone(v: unknown): string {
  if (v == null || v === '') return config.timeZone;
  if (!isTimeZone(v)) throw badRequest('timeZone must be an IANA time zone like Europe/Amsterdam');
  return v;
}
function cleanRole(v: unknown): Role {
  if (v == null || v === '') return 'user';
  if (v !== 'admin' && v !== 'user') throw badRequest('role must be admin or user');
  return v;
}
function flag(v: unknown, field: string): boolean {
  if (v === true || v === 1 || v === '1' || v === 'true' || v === 'on') return true;
  if (v === false || v === 0 || v === '0' || v === 'false' || v === 'off') return false;
  throw badRequest(`${field} must be true or false`);
}

/** A password someone chooses: 8–1024 characters. */
export function checkNewPassword(v: unknown, field = 'password'): string {
  if (typeof v !== 'string' || v.length < 8) throw badRequest(`${field} must be at least 8 characters`);
  if (v.length > 1024) throw badRequest(`${field} is too long`);
  return v;
}

function uniqueGuard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/UNIQUE constraint failed: users\.username/.test(msg)) throw new HttpError(409, 'that username is taken');
    if (/UNIQUE constraint failed: users\.email/.test(msg)) throw new HttpError(409, 'that email address is already used by another account');
    throw err;
  }
}

/* ---------------- changes ---------------- */

export type NewUser = { username: unknown; email?: unknown; displayName?: unknown; role?: unknown; mounjaroEnabled?: unknown; shopEnabled?: unknown; features?: unknown; timeZone?: unknown };

/** A new account without a password (it is set through the invite link), with its own database file and photo folder. */
export function createUser(input: NewUser): AccountUser {
  const username = cleanUsername(input.username);
  const email = cleanEmail(input.email);
  const displayName = cleanDisplayName(input.displayName, username);
  const role = cleanRole(input.role);
  const fPatch = input.features != null ? cleanFeaturesPatch(input.features) : {};
  const mounjaro = input.mounjaroEnabled != null ? flag(input.mounjaroEnabled, 'mounjaroEnabled') : (fPatch.mounjaro ?? false);
  const shop = input.shopEnabled != null ? flag(input.shopEnabled, 'shopEnabled') : (fPatch.shop ?? false);
  const features: UserFeatures = { ...DEFAULT_FEATURES, ...fPatch, mounjaro, shop };
  assertHasCoreFeature(features);
  const timeZone = cleanTimeZone(input.timeZone);
  return uniqueGuard(() =>
    utx(() => {
      const placeholder = `pending:${crypto.randomBytes(8).toString('hex')}`;
      const id = q.run(
        `INSERT INTO users (username, email, display_name, password_hash, role, db_file, photos_subdir, mounjaro_enabled, shop_enabled, features_json, time_zone, active, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, '', ?, ?, ?, ?, 1, ?)`,
        username,
        email,
        displayName,
        role,
        placeholder,
        mounjaro ? 1 : 0,
        shop ? 1 : 0,
        JSON.stringify(features),
        timeZone,
        nowIso(),
      ).lastInsertRowid;
      q.run('UPDATE users SET db_file = ?, photos_subdir = ? WHERE id = ?', `users/${id}.db`, String(id), id);
      return getUserById(id)!;
    }),
  );
}

export type UserPatch = { displayName?: unknown; email?: unknown; role?: unknown; mounjaroEnabled?: unknown; shopEnabled?: unknown; features?: unknown; active?: unknown; timeZone?: unknown };

/** Changes an account. Refuses to leave no active admin (demoting or disabling the last one). */
export function updateUser(id: number, patch: UserPatch): AccountUser {
  const user = getUserById(id);
  if (!user) throw notFound('no such user');
  const sets: string[] = [];
  const values: SQLInputValue[] = [];
  const set = (col: string, v: SQLInputValue) => {
    sets.push(`${col} = ?`);
    values.push(v);
  };
  if (patch.displayName !== undefined) set('display_name', cleanDisplayName(patch.displayName));
  if (patch.email !== undefined) set('email', cleanEmail(patch.email));
  if (patch.timeZone !== undefined) set('time_zone', cleanTimeZone(patch.timeZone));
  const hasFeatureChange = patch.features !== undefined || patch.mounjaroEnabled !== undefined || patch.shopEnabled !== undefined;
  if (hasFeatureChange) {
    const fPatch = patch.features !== undefined ? cleanFeaturesPatch(patch.features) : {};
    const nextMounjaro = patch.mounjaroEnabled !== undefined ? flag(patch.mounjaroEnabled, 'mounjaroEnabled') : (fPatch.mounjaro ?? user.mounjaroEnabled);
    const nextShop = patch.shopEnabled !== undefined ? flag(patch.shopEnabled, 'shopEnabled') : (fPatch.shop ?? user.shopEnabled);
    const nextFeatures: UserFeatures = { ...user.features, ...fPatch, mounjaro: nextMounjaro, shop: nextShop };
    assertHasCoreFeature(nextFeatures);
    set('mounjaro_enabled', nextMounjaro ? 1 : 0);
    set('shop_enabled', nextShop ? 1 : 0);
    set('features_json', JSON.stringify(nextFeatures));
  }
  const role = patch.role !== undefined ? cleanRole(patch.role) : user.role;
  const active = patch.active !== undefined ? flag(patch.active, 'active') : user.active;
  if (patch.role !== undefined) set('role', role);
  if (patch.active !== undefined) set('active', active ? 1 : 0);
  if (user.role === 'admin' && user.active && (role !== 'admin' || !active)) {
    const others = q.get<{ n: number }>("SELECT count(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?", id)!.n;
    if (!others) throw badRequest('this is the last active admin: make someone else admin first');
  }
  if (!sets.length) return user;
  return uniqueGuard(() => {
    q.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...values, id);
    return getUserById(id)!;
  });
}

/** Sets a new password (scrypt, the same format as APP_PASSWORD_HASH). Every session of the account ends with it. */
export function setUserPassword(id: number, password: string): AccountUser {
  const hash = hashPassword(checkNewPassword(password));
  if (!q.run('UPDATE users SET password_hash = ? WHERE id = ?', hash, id).changes) throw notFound('no such user');
  return getUserById(id)!;
}

export function touchLastLogin(id: number, now = Date.now()): void {
  q.run('UPDATE users SET last_login_at = ? WHERE id = ?', nowIso(now), id);
}

/* ---------------- one-time invite and reset links ---------------- */

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * A fresh one-time link token (32 random bytes, base64url) for an account: 7 days for an invite, 30 minutes for a
 * password reset. Only its SHA-256 is stored; older unused links of the account stop working.
 */
export function createInviteToken(userId: number, purpose: InvitePurpose, createdBy: number | null = null, now = Date.now()): { token: string; expiresAt: string } {
  if (!getUserById(userId)) throw notFound('no such user');
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = nowIso(now + (purpose === 'invite' ? INVITE_TTL_MS : RESET_TTL_MS));
  utx(() => {
    q.run('UPDATE invite_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL', nowIso(now), userId);
    q.run('INSERT INTO invite_tokens (user_id, token_hash, purpose, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', userId, sha256(token), purpose, createdBy, expiresAt, nowIso(now));
  });
  return { token, expiresAt };
}

export type InviteLookup = { id: number; user: AccountUser; purpose: InvitePurpose; expiresAt: string };

/** A valid (unused, unexpired) link for an active account, else undefined. */
export function lookupInviteToken(token: unknown, now = Date.now()): InviteLookup | undefined {
  if (typeof token !== 'string' || !/^[\w-]{20,100}$/.test(token)) return undefined;
  const r = q.get<{ id: number; user_id: number; purpose: InvitePurpose; expires_at: string; used_at: string | null }>(
    'SELECT id, user_id, purpose, expires_at, used_at FROM invite_tokens WHERE token_hash = ?',
    sha256(token),
  );
  if (!r || r.used_at || r.expires_at <= nowIso(now)) return undefined;
  const user = getUserById(r.user_id);
  if (!user || !user.active) return undefined;
  return { id: r.id, user, purpose: r.purpose, expiresAt: r.expires_at };
}

/** Marks a link used (true once). */
export function consumeInviteToken(id: number, now = Date.now()): boolean {
  return q.run('UPDATE invite_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL', nowIso(now), id).changes === 1;
}

export function inviteUrl(token: string): string {
  return `${config.url}/invite/${token}`;
}

/* ---------------- personal MCP tokens ---------------- */

export type McpTokenInfo = { id: number; label: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

const MCP_PREFIX = 'rcmp_';

/** A new token for an AI assistant: returned once, only its SHA-256 is kept. */
export function createMcpToken(userId: number, label: unknown): { token: string; info: McpTokenInfo } {
  const name = typeof label === 'string' ? label.trim().replace(/\s+/g, ' ') : '';
  if (name.length > 60) throw badRequest('label is too long (max 60 characters)');
  const count = q.get<{ n: number }>('SELECT count(*) AS n FROM mcp_tokens WHERE user_id = ? AND revoked_at IS NULL', userId)!.n;
  if (count >= 20) throw badRequest('at most 20 active tokens: revoke one first');
  const token = MCP_PREFIX + crypto.randomBytes(32).toString('base64url');
  const id = q.run('INSERT INTO mcp_tokens (user_id, label, token_hash, created_at) VALUES (?, ?, ?, ?)', userId, name || 'AI assistant', sha256(token), nowIso()).lastInsertRowid;
  return { token, info: listMcpTokens(userId).find((t) => t.id === id)! };
}

export function listMcpTokens(userId: number): McpTokenInfo[] {
  return q
    .all<{ id: number; label: string; created_at: string; last_used_at: string | null; revoked_at: string | null }>(
      'SELECT id, label, created_at, last_used_at, revoked_at FROM mcp_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY id DESC',
      userId,
    )
    .map((r) => ({ id: r.id, label: r.label, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at }));
}

/** Revokes one of the account's own tokens (404 for anyone else's). */
export function revokeMcpToken(userId: number, tokenId: number): void {
  if (!q.run('UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', nowIso(), tokenId, userId).changes) throw notFound('no such token');
}

/** True when /api/mcp has anything to accept: the legacy RECOMP_MCP_TOKEN or at least one personal token. */
export function mcpEnabled(): boolean {
  return !!config.mcpToken || !!q.get('SELECT 1 FROM mcp_tokens WHERE revoked_at IS NULL LIMIT 1');
}

/** The active account a Bearer token belongs to: a personal token, else the legacy RECOMP_MCP_TOKEN (the primary admin). */
export function resolveMcpToken(token: string | null, now = Date.now()): AccountUser | null {
  if (!token || token.length > 256) return null;
  if (token.startsWith(MCP_PREFIX)) {
    const r = q.get<{ id: number; user_id: number }>('SELECT id, user_id FROM mcp_tokens WHERE token_hash = ? AND revoked_at IS NULL', sha256(token));
    if (r) {
      const user = getUserById(r.user_id);
      if (!user?.active) return null;
      q.run('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?', nowIso(now), r.id);
      return user;
    }
  }
  if (config.mcpToken && safeEqual(token, config.mcpToken)) {
    const admin = getPrimaryAdmin();
    return admin.active ? admin : null;
  }
  return null;
}

/* ---------------- email log and webhook events ---------------- */

export function recordMail(m: { userId: number | null; kind: string; to: string }, now = Date.now()): number {
  return q.run('INSERT INTO mails (user_id, kind, to_addr, at, ok) VALUES (?, ?, ?, ?, 0)', m.userId, m.kind, m.to.trim().toLowerCase(), nowIso(now)).lastInsertRowid;
}

export function updateMailStatus(id: number, u: { ok?: boolean; providerId?: string | null; status?: string }): void {
  const sets: string[] = [];
  const values: SQLInputValue[] = [];
  if (u.ok !== undefined) {
    sets.push('ok = ?');
    values.push(u.ok ? 1 : 0);
  }
  if (u.providerId !== undefined) {
    sets.push('provider_id = ?');
    values.push(u.providerId || null);
  }
  if (u.status !== undefined) {
    sets.push('status = ?');
    values.push(u.status.slice(0, 40));
  }
  if (sets.length) q.run(`UPDATE mails SET ${sets.join(', ')} WHERE id = ?`, ...values, id);
}

export type MailRow = { id: number; userId: number | null; kind: string; toAddr: string; at: string; ok: boolean; providerId: string | null; status: string };

function toMail(r: Row): MailRow {
  return { id: Number(r.id), userId: r.user_id == null ? null : Number(r.user_id), kind: String(r.kind), toAddr: String(r.to_addr), at: String(r.at), ok: Number(r.ok) === 1, providerId: (r.provider_id as string | null) ?? null, status: String(r.status ?? '') };
}

export function getMailByProviderId(providerId: string): MailRow | undefined {
  if (!providerId) return undefined;
  const r = q.get('SELECT * FROM mails WHERE provider_id = ?', providerId);
  return r ? toMail(r) : undefined;
}

export function listMails(limit = 50): MailRow[] {
  return q.all('SELECT * FROM mails ORDER BY id DESC LIMIT ?', Math.max(1, Math.min(500, limit))).map(toMail);
}

/** Remembers a webhook event id: true the first time, false for a repeat delivery. Old ids are pruned now and then. */
export function recordWebhookEvent(eventId: string, now = Date.now()): boolean {
  const added = q.run('INSERT OR IGNORE INTO webhook_events (event_id, received_at) VALUES (?, ?)', eventId.slice(0, 200), nowIso(now)).changes === 1;
  if (added && Math.random() < 0.02) q.run('DELETE FROM webhook_events WHERE received_at < ?', nowIso(now - 30 * 86_400_000));
  return added;
}

/* ---------------- public waitlist ---------------- */

export const WAITLIST_INTERESTS = ['full', 'gym', 'food'] as const;
export type WaitlistInterest = (typeof WAITLIST_INTERESTS)[number];
export type WaitlistStatus = 'pending' | 'invited' | 'dismissed';

export type WaitlistEntry = {
  id: number;
  email: string;
  name: string;
  interest: WaitlistInterest;
  note: string;
  status: WaitlistStatus;
  userId: number | null;
  createdAt: string;
  invitedAt: string | null;
};

function toWaitlist(r: Row): WaitlistEntry {
  const interest = WAITLIST_INTERESTS.includes(r.interest as WaitlistInterest) ? (r.interest as WaitlistInterest) : 'full';
  const status: WaitlistStatus = r.status === 'invited' || r.status === 'dismissed' ? r.status : 'pending';
  return {
    id: Number(r.id),
    email: String(r.email),
    name: String(r.name ?? ''),
    interest,
    note: String(r.note ?? ''),
    status,
    userId: r.user_id == null ? null : Number(r.user_id),
    createdAt: String(r.created_at),
    invitedAt: (r.invited_at as string | null) ?? null,
  };
}

export function featuresForInterest(interest: WaitlistInterest): UserFeatures {
  if (interest === 'gym') {
    return { food: false, gym: true, body: false, health: false, hydration: false, shop: false, mounjaro: false };
  }
  if (interest === 'food') {
    return { food: true, gym: false, body: true, health: true, hydration: true, shop: false, mounjaro: false };
  }
  return { ...DEFAULT_FEATURES };
}

export function addWaitlistEntry(input: { email: unknown; name?: unknown; interest?: unknown; note?: unknown }, now = Date.now()): { entry: WaitlistEntry | null; status: 'created' | 'existing' | 'existing_user' } {
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!validEmail(email)) throw badRequest('enter a valid email address');
  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
  const rawInterest = typeof input.interest === 'string' ? input.interest.trim().toLowerCase() : 'full';
  const interest: WaitlistInterest = WAITLIST_INTERESTS.includes(rawInterest as WaitlistInterest) ? (rawInterest as WaitlistInterest) : 'full';
  const note = typeof input.note === 'string' ? input.note.trim().replace(/\s+/g, ' ').slice(0, 300) : '';

  if (q.get('SELECT id FROM users WHERE email = ?', email)) {
    return { entry: null, status: 'existing_user' };
  }
  const existing = q.get('SELECT * FROM waitlist WHERE email = ?', email);
  if (existing) {
    if (existing.status === 'pending') {
      q.run(
        'UPDATE waitlist SET name = ?, interest = ?, note = ? WHERE id = ?',
        name || String(existing.name ?? ''),
        interest,
        note || String(existing.note ?? ''),
        Number(existing.id),
      );
    }
    return { entry: toWaitlist(q.get('SELECT * FROM waitlist WHERE id = ?', Number(existing.id))!), status: 'existing' };
  }
  const id = q.run(
    "INSERT INTO waitlist (email, name, interest, note, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
    email,
    name,
    interest,
    note,
    nowIso(now),
  ).lastInsertRowid;
  return { entry: toWaitlist(q.get('SELECT * FROM waitlist WHERE id = ?', id)!), status: 'created' };
}

export function listWaitlist(): WaitlistEntry[] {
  return q
    .all("SELECT * FROM waitlist ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'invited' THEN 1 ELSE 2 END, id DESC")
    .map(toWaitlist);
}

export function getWaitlistEntry(id: number): WaitlistEntry | undefined {
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  const r = q.get('SELECT * FROM waitlist WHERE id = ?', id);
  return r ? toWaitlist(r) : undefined;
}

export function markWaitlistInvited(id: number, userId: number, now = Date.now()): WaitlistEntry {
  const r = q.run("UPDATE waitlist SET status = 'invited', user_id = ?, invited_at = ? WHERE id = ?", userId, nowIso(now), id);
  if (!r.changes) throw notFound('no such waitlist entry');
  return getWaitlistEntry(id)!;
}

export function dismissWaitlistEntry(id: number): WaitlistEntry {
  const r = q.run("UPDATE waitlist SET status = 'dismissed' WHERE id = ?", id);
  if (!r.changes) throw notFound('no such waitlist entry');
  return getWaitlistEntry(id)!;
}

/** Suggest a clean, unused username from a waitlist person's name or email local-part. */
export function uniqueUsernameFor(name: string, email: string): string {
  const fromName = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '')
    .replace(/^[^a-z0-9]+/, '');
  const fromEmail = email
    .split('@')[0]!
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '')
    .replace(/^[^a-z0-9]+/, '');
  let base = (fromName.length >= 2 ? fromName : fromEmail).slice(0, 24);
  if (base.length < 2) base = 'member';
  if (!q.get('SELECT id FROM users WHERE username = ?', base)) return base;
  for (let i = 2; i < 1000; i++) {
    const cand = `${base.slice(0, 28 - String(i).length)}${i}`;
    if (!q.get('SELECT id FROM users WHERE username = ?', cand)) return cand;
  }
  return `u${crypto.randomBytes(4).toString('hex')}`;
}
