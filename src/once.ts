/**
 * "Do this once": a POST sent with an `Idempotency-Key` header is answered from memory when the same key comes in
 * again. The gym screen keeps changes on the phone while there is no signal and sends them again until it gets an
 * answer; when only the answer was lost, the set or cardio must not be added twice. Keys live in the account's own
 * database for a week.
 */
import { get, run } from './db.ts';
import { badRequest, SENT, type Ctx } from './http.ts';

const KEEP_DAYS = 7;

/** The request's idempotency key, or null (GETs, PATCHes and DELETEs are repeatable as they are). */
export function onceKey(ctx: Ctx, method: string): string | null {
  const v = ctx.req.headers['idempotency-key'];
  if (method !== 'POST' || v === undefined) return null;
  if (typeof v !== 'string' || !/^[\w-]{8,80}$/.test(v)) throw badRequest('Idempotency-Key must be 8–80 letters, digits, - or _');
  return v;
}

/** Runs the handler, or answers with what it answered the first time this key was used (errors are not kept). */
export async function runOnce(ctx: Ctx, key: string | null, route: string, handler: () => unknown): Promise<unknown> {
  if (!key) return handler();
  // Wait for the whole request before looking: one that hangs halfway may be sent again meanwhile, and both would find nothing.
  if (!String(ctx.req.headers['content-type'] ?? '').startsWith('multipart/')) await ctx.body();
  const seen = get<{ route: string; status: number; response: string }>('SELECT route, status, response FROM request_keys WHERE key = ?', key);
  if (seen) {
    if (seen.route !== route) throw badRequest('this Idempotency-Key was used for another request');
    ctx.status = Number(seen.status);
    return JSON.parse(seen.response);
  }
  const data = await handler();
  if (data === SENT) return data;
  run('DELETE FROM request_keys WHERE created_at < ?', new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
  run('INSERT OR IGNORE INTO request_keys (key, route, status, response, created_at) VALUES (?, ?, ?, ?, ?)', key, route, ctx.status ?? 200, JSON.stringify(data ?? { ok: true }), new Date().toISOString());
  return data;
}
