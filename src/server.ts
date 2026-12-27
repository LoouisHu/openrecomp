/**
 * The web server. No framework, only Node. Several accounts (src/accounts.ts), each with its own database: every
 * signed-in request runs inside runWithUserDb(user, …) (src/db.ts).
 * - /login, /logout, /auth/sso          sign in (username or email + password, or one-click from an external admin hub)
 * - /invite/<token>, /auth/invite/<token>   one-time invite / password-reset links (open)
 * - /forgot-password, /auth/forgot-password  ask for a reset link by email (open, rate limited)
 * - /webhooks/nightmail                 email delivery events (Standard Webhooks signature; 404 without a secret)
 * - /, /food, /workouts, …              the app shell (session cookie)
 * - /api/*                              the app's JSON API (session cookie) — see src/routes/api.ts
 * - /api/admin/users*                   account admin (session cookie of an admin) — see src/routes/api.ts
 * - /api/admin/status|sso|action        external admin hub (Bearer RECOMP_ADMIN_TOKEN)
 * - /api/mcp                            MCP server for AI assistants (Bearer: a personal token or RECOMP_MCP_TOKEN) — see src/mcp.ts
 * - /download, /download/*             the Android APK (session cookie; else 302 to /login)
 * - /api/health, /robots.txt, /static/*, /.well-known/assetlinks.json   open
 * - /ad                                 the promo film (open, so it can be shared)
 */
import http from 'node:http';
import { getPrimaryAdmin, getUserById, initAccounts, listUsers, type AccountUser } from './accounts.ts';
import { bearer, checkAdmin, clearFailures, lockedFor, readCookie, recordFailure, sameOrigin, SESSION_COOKIE, sessionUserId, verifySession, verifyUserSession } from './auth.ts';
import { assetLinks, LATEST_APK_PATH, serveApk } from './android.ts';
import { assertConfig, config } from './config.ts';
import { OWNER_DB_FILE, runWithUserDb } from './db.ts';
import { clientIp, HttpError, json, readBody, readJson, redirect, send, SENT, type Ctx, type Req, type Res } from './http.ts';
import { createSsoCode, hubStatus } from './hub.ts';
import { handleNightmailWebhook } from './mail.ts';
import { handleMcp } from './mcp.ts';
import { onceKey, runOnce } from './once.ts';
import { api } from './routes/api.ts';
import { APP_SECTIONS, getAd, getApp, getForgot, getInvite, getLanding, getLogin, getPrivacy, getSso, postForgot, postInvite, postLogin, postLogout, postWaitlist, serveStatic } from './routes/pages.ts';
import { ensureUserInitialized } from './seed.ts';
import { startGoogleHealthSync } from './google-health.ts';
import { startReminders } from './reminders.ts';
import { notFoundPage } from './views/layout.ts';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The active account a session cookie belongs to, checked against its current password (a new password ends old
 * sessions). A legacy single-user cookie (v1) still works for the owner's account until it expires.
 */
export function sessionUser(req: Req, now = Date.now()): AccountUser | null {
  const value = readCookie(req.headers.cookie, SESSION_COOKIE);
  const uid = sessionUserId(value, now);
  if (uid === null) return null;
  if (uid === 0) {
    const owner = getPrimaryAdmin();
    if (owner.dbFile !== OWNER_DB_FILE || !owner.active || !owner.passwordHash) return null;
    return verifySession(value, now, config.secret, owner.passwordHash) ? owner : null;
  }
  const user = getUserById(uid);
  if (!user?.active || !user.passwordHash) return null;
  return verifyUserSession(value, user, now) ? user : null;
}

function signedIn(req: Req): boolean {
  return sessionUser(req) !== null;
}

function originOk(req: Req): boolean {
  const h = req.headers;
  return sameOrigin({ origin: h.origin, referer: h.referer, host: h.host, 'sec-fetch-site': h['sec-fetch-site'] as string | undefined });
}

/* ---------------- external admin hub ---------------- */

async function handleHub(req: Req, res: Res, route: string, method: string): Promise<void> {
  if (!config.adminToken) return json(res, 404, { error: 'not found' });
  const key = 'hub:' + clientIp(req);
  if (lockedFor(key) > 0) return json(res, 429, { error: 'too many wrong tokens; wait 10 minutes' });
  if (!checkAdmin(bearer(req.headers.authorization))) {
    recordFailure(key);
    return json(res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
  }
  clearFailures(key);
  if (route === '/api/admin/status' && method === 'GET') return json(res, 200, hubStatus());
  // One-click login signs in as the primary admin (the owner).
  if (route === '/api/admin/sso' && method === 'POST') return json(res, 200, { ok: true, url: `${config.url}/auth/sso?code=${createSsoCode()}` });
  if (route === '/api/admin/action' && method === 'POST') {
    const b = await readJson(req, 16 * 1024);
    return json(res, 400, { ok: false, message: `unknown action: ${String(b.action ?? '').slice(0, 40)}` });
  }
  return json(res, 404, { error: 'not found' });
}

/* ---------------- everything ---------------- */

async function handle(req: Req, res: Res): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://recomp');
  const route = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');

  // Open to everyone.
  if (method === 'GET' && route === '/api/health') return json(res, 200, { ok: true, build: config.build });
  if (method === 'GET' && route === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /\n', 'text/plain; charset=utf-8');
  if (method === 'GET' && route.startsWith('/static/')) {
    let rel = '';
    try {
      rel = decodeURIComponent(route.slice('/static/'.length));
    } catch {
      /* malformed: 404 below */
    }
    // /static/b/<build>/…: the same files. An answer for another build (a deploy is under way, an old page is open) must not be kept.
    const [, build, file] = /^b\/([^/]+)\/(.+)$/.exec(rel) ?? [];
    if (file && serveStatic(res, file, build === config.build ? {} : { 'Cache-Control': 'no-store' }, { versioned: build === config.build })) return;
    if (rel && serveStatic(res, rel, {}, { versioned: url.searchParams.has('v') })) return;
    return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }
  if (method === 'GET' && route === '/manifest.webmanifest' && serveStatic(res, 'manifest.webmanifest')) return;
  if (method === 'GET' && route === '/sw.js' && serveStatic(res, 'sw.js', { 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' })) return;
  // The promo film and privacy policy: public on purpose.
  if (method === 'GET' && route === '/ad') return getAd(res);
  if (method === 'GET' && route === '/privacy') return getPrivacy(res);
  if (method === 'GET' && route === '/favicon.ico') return redirect(res, '/static/icon.svg', 301);
  // Digital Asset Links: public, Android/Chrome fetch it without cookies to verify the app.
  if (method === 'GET' && route === '/.well-known/assetlinks.json') return json(res, 200, assetLinks(), { 'Cache-Control': 'public, max-age=3600' });
  // The APK itself: signed-in only, like the app's pages.
  if (method === 'GET' && (route === '/download' || route === '/android' || route.startsWith('/download/'))) {
    if (!signedIn(req)) return redirect(res, `/login?next=${encodeURIComponent(route)}`);
    if (route === '/download' || route === '/android') return redirect(res, LATEST_APK_PATH);
    if (serveApk(req, res, route.slice('/download/'.length))) return;
    return send(res, 404, 'No Android build published yet.', 'text/plain; charset=utf-8', { 'Cache-Control': 'private, no-store' });
  }
  // Account admin (/api/admin/users… and /api/admin/waitlist…) is part of the app's API (session cookie); the rest of /api/admin/ is the hub.
  if (route.startsWith('/api/admin/') && !/^\/api\/admin\/(users|waitlist)(\/|$)/.test(route)) return handleHub(req, res, route, method);
  // Bearer-only (no cookie), so it is no CSRF target: handled before the same-origin check.
  if (route === '/api/mcp') return handleMcp(req, res, method);
  // Signed by Nightmail, not sent by a browser: before the same-origin check too.
  if (route === '/webhooks/nightmail') {
    if (!config.nightmailWebhookSecret) return json(res, 404, { error: 'not found' });
    if (method !== 'POST') return json(res, 405, { error: 'use POST' }, { Allow: 'POST' });
    const raw = await readBody(req, 256 * 1024);
    return json(res, 200, { ok: true, result: handleNightmailWebhook(raw, req.headers) });
  }

  // Requests that change something must come from our own pages (the Bearer calls are handled above).
  if (MUTATING.has(method) && !originOk(req)) return json(res, 403, { error: 'cross-site request refused' });

  if (route === '/login') {
    if (method === 'GET') return signedIn(req) ? redirect(res, '/') : getLogin(res, url);
    if (method === 'POST') return postLogin(req, res);
  }
  if (route === '/logout' && (method === 'POST' || method === 'GET')) return postLogout(req, res);
  if (route === '/auth/sso' && method === 'GET') return getSso(req, res, url);
  if (route === '/forgot-password' && method === 'GET') return getForgot(res);
  if (route === '/auth/forgot-password' && method === 'POST') return postForgot(req, res);
  if (route === '/api/waitlist' && method === 'POST') return postWaitlist(req, res);
  const link = /^\/(invite|auth\/invite)\/([\w-]{1,200})$/.exec(route);
  if (link) {
    if (link[1] === 'invite' && method === 'GET') return getInvite(res, link[2]!);
    if (link[1] === 'auth/invite' && method === 'POST') return postInvite(req, res, link[2]!);
    return send(res, 405, 'Method not allowed', 'text/plain; charset=utf-8');
  }

  if (route.startsWith('/api/')) {
    const user = sessionUser(req);
    if (!user) {
      if (method === 'GET' && (route === '/api/google-health/connect' || route === '/api/google-health/callback')) return redirect(res, '/login?next=%2Fsettings%23google-health');
      return json(res, 401, { error: 'sign in first' });
    }
    // Changes kept on a phone name the account they were made in: never write them into another one's data.
    const forAccount = req.headers['x-recomp-account'];
    if (forAccount !== undefined && forAccount !== String(user.id)) return json(res, 409, { error: 'this change belongs to another account', wrongAccount: true });
    const segments = route.split('/').filter(Boolean);
    const m = api.match(method, segments);
    if (!m) return json(res, 404, { error: `no such endpoint: ${method} ${route}` });
    if ('allowed' in m) return json(res, 405, { error: `use ${m.allowed.join(' or ')}` }, { Allow: m.allowed.join(', ') });
    let bodyCache: Promise<Record<string, unknown>> | undefined;
    const ctx: Ctx = { req, res, params: m.params, query: url.searchParams, body: () => (bodyCache ??= readJson(req)), user };
    return runWithUserDb(user, async () => {
      const data = await runOnce(ctx, onceKey(ctx, method), route, () => m.handler(ctx));
      if (data === SENT) return;
      return json(res, ctx.status ?? 200, data ?? { ok: true });
    });
  }

  if (method !== 'GET') return send(res, 405, 'Method not allowed', 'text/plain; charset=utf-8');
  const first = route.split('/')[1] ?? '';
  if (APP_SECTIONS.has(first)) {
    if (!signedIn(req)) {
      if (route === '/') return getLanding(res);
      return redirect(res, `/login?next=${encodeURIComponent(route)}`);
    }
    return getApp(res, route);
  }
  return send(res, 404, notFoundPage());
}

export function createApp(): http.Server {
  return http.createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (res.headersSent) return void res.end();
      if (err instanceof HttpError) return json(res, err.status, { error: err.message, ...err.extra });
      console.error('[recomp] request failed', req.method, req.url, err);
      json(res, 500, { error: 'something went wrong on the server' });
    });
  });
}

/** Accounts ready (the owner's created on first start), every account's database migrated and first-run data in place. */
export function init(): void {
  const owner = initAccounts();
  for (const user of listUsers()) {
    try {
      ensureUserInitialized(user, { isOwner: user.dbFile === OWNER_DB_FILE });
    } catch (err) {
      // One broken account file must not keep everyone else out.
      if (user.id === owner.id) throw err;
      console.error(`[recomp] could not open the database of account ${user.id}`, err);
    }
  }
}

if (import.meta.main) {
  assertConfig();
  init();
  if (!config.passwordHash && !config.production) console.warn('[recomp] APP_PASSWORD_HASH is not set: a new owner account gets the password "dev" (development only)');
  if (!config.nightmailKey) console.warn('[recomp] RECOMP_NIGHTMAIL_KEY is not set: invite and reset emails go to <data>/outbox/');
  if (config.secretIsEphemeral && !config.production) console.warn('[recomp] RECOMP_SECRET is not set: using a random secret, so sessions end when the server restarts');
  createApp().listen(config.port, '0.0.0.0', () => console.log(`[recomp] build ${config.build} listening on :${config.port} (${config.url}), data in ${config.dataDir}`));
  startReminders();
  startGoogleHealthSync();
}
