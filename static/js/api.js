/**
 * The JSON API client. Every call is same-origin with the session cookie; a 401 sends the user to /login
 * (keeping where they were as ?next=). Dates are always the phone's local calendar day.
 */

export class ApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

/** "YYYY-MM-DD" for a Date in the phone's time zone. */
export function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const today = () => localDate();
export const hour = () => new Date().getHours();

/** "2026-12-13" + n days (calendar math in UTC, so DST never shifts it). */
export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Query string from an object (null/undefined skipped). */
export function qs(params = {}) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}

let redirecting = false;
function toLogin() {
  if (redirecting) return;
  redirecting = true;
  const next = location.pathname + location.search;
  location.assign(next && next !== '/' ? `/login?next=${encodeURIComponent(next)}` : '/login');
}

/** No answer from the server (no signal, a request that hangs), as opposed to an answer that says no. */
export const unreachable = (err) => err instanceof ApiError && err.status === 0;

let missedAt = -Infinity;
/** The server just didn't answer (in time). */
export const noAnswer = () => (missedAt = performance.now());
/** Whether the signal was bad a moment ago: then waiting long for the next answer makes little sense. */
export const badSignal = () => performance.now() - missedAt < 30_000;

export const newKey = () => globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * An answer that got lost: the screen says it did not work, you do it again, and it would be there twice. So the same
 * thing done again within an hour carries the same Idempotency-Key, and the server does it once (src/once.ts). Only for
 * what you log and list: answers with something secret in them (tokens, invites) are not to be remembered.
 */
const REPEATABLE = /^\/api\/(food|foods|saved-meals|hydration|metrics|mounjaro|shopping|pantry|supplements|workouts)(\/|$)/;
const LOST_KEY = 'recomp.lost';
const HOUR = 3_600_000;
function lost(change) {
  try {
    const list = JSON.parse(sessionStorage.getItem(LOST_KEY) ?? '[]').filter((x) => Date.now() - x.at < HOUR);
    if (change) sessionStorage.setItem(LOST_KEY, JSON.stringify(change(list).slice(-20)));
    return list;
  } catch {
    return [];
  }
}

let keeper = null;
/** Something that answers some requests itself (static/js/day-store.js): fn(method, path, body, opts) → a promise, or undefined to leave it to the server. */
export const setKeeper = (fn) => (keeper = fn);

/**
 * api('POST', '/api/food/log', { … }) → parsed JSON. Throws ApiError with the server's message.
 * `body` may be a FormData (multipart upload). opts: signal, headers, timeout (ms; gives up like without signal),
 * direct (straight to the server).
 */
export async function api(method, path, body, opts = {}) {
  const kept = opts.direct ? undefined : keeper?.(method, path, body, opts);
  if (kept) return kept;
  const headers = { Accept: 'application/json', ...opts.headers };
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const what = method === 'POST' && payload && payload !== body && !headers['Idempotency-Key'] && REPEATABLE.test(path) ? `${path} ${payload}` : null;
  const before = what && lost().find((x) => x.what === what);
  if (what) headers['Idempotency-Key'] = before?.key ?? newKey();
  let res;
  let raw;
  // Reading never waits forever: a signal that is almost gone lets a request hang, and "Try again" is better than that.
  const timeout = opts.timeout ?? (method === 'GET' && !opts.signal ? 30_000 : 0);
  const giveUp = timeout ? new AbortController() : null;
  const timer = giveUp && setTimeout(() => giveUp.abort(), timeout);
  try {
    res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin', cache: 'no-store', signal: giveUp?.signal ?? opts.signal });
    raw = await res.text();
    missedAt = -Infinity;
    if (before) lost((list) => list.filter((x) => x.what !== what));
  } catch (err) {
    if (err?.name === 'AbortError' && !giveUp) throw err;
    noAnswer();
    if (what && !before) lost((list) => [...list, { what, key: headers['Idempotency-Key'], at: Date.now() }]);
    throw new ApiError(0, navigator.onLine === false ? 'You are offline. Try again when you have signal.' : 'Could not reach the server. Try again.');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401) {
    toLogin();
    throw new ApiError(401, 'Signed out');
  }
  const type = res.headers.get('content-type') ?? '';
  let data = raw;
  if (type.includes('json')) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const msg = (data && typeof data === 'object' && data.error) || (res.status === 413 ? 'That is too large.' : res.status === 429 ? 'Too many tries; wait a moment.' : `Request failed (${res.status})`);
    throw new ApiError(res.status, msg.charAt(0).toUpperCase() + msg.slice(1), data);
  }
  return data;
}

export const get = (path, opts) => api('GET', path, undefined, opts);
export const post = (path, body) => api('POST', path, body ?? {});
export const patch = (path, body) => api('PATCH', path, body ?? {});
export const put = (path, body) => api('PUT', path, body ?? {});
export const del = (path) => api('DELETE', path);
