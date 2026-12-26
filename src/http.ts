/** Plain-Node HTTP helpers: responses, bodies, errors, input checks, and a tiny router. */
import type http from 'node:http';
import type { AccountUser } from './accounts.ts';
import { config } from './config.ts';
import { isDay } from './time.ts';

export type Req = http.IncomingMessage;
export type Res = http.ServerResponse;

export class HttpError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const badRequest = (msg: string) => new HttpError(400, msg);
export const notFound = (what = 'not found') => new HttpError(404, what);
export const forbidden = (what = 'forbidden') => new HttpError(403, what);

export const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-src https://www.youtube-nocookie.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
};

export function send(res: Res, status: number, body: string | Buffer, type = 'text/html; charset=utf-8', extra: Record<string, string> = {}): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Cache-Control': 'private, no-store', 'Content-Type': type, 'Content-Length': String(Buffer.byteLength(body)), ...extra });
  res.end(res.req?.method === 'HEAD' ? undefined : body);
}

export function json(res: Res, status: number, data: unknown, extra: Record<string, string> = {}): void {
  send(res, status, JSON.stringify(data), 'application/json; charset=utf-8', extra);
}

export function redirect(res: Res, location: string, status = 302, extra: Record<string, string> = {}): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Cache-Control': 'private, no-store', Location: location, 'Content-Length': '0', ...extra });
  res.end();
}

export async function readBody(req: Req, max: number): Promise<Buffer> {
  const tooLarge = () => {
    req.resume();
    return new HttpError(413, `body too large (max ${Math.round(max / 1024 / 1024) || 1} MB)`);
  };
  if (Number(req.headers['content-length']) > max) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** JSON or form-urlencoded body as an object. */
export async function readJson(req: Req, max = 256 * 1024): Promise<Record<string, unknown>> {
  const raw = (await readBody(req, max)).toString('utf8');
  if (!raw.trim()) return {};
  const type = String(req.headers['content-type'] ?? '');
  if (type.startsWith('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(raw));
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw badRequest('body must be valid JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw badRequest('body must be a JSON object');
  return data as Record<string, unknown>;
}

export function clientIp(req: Req): string {
  if (config.clientIpHeader) {
    const v = req.headers[config.clientIpHeader];
    const ip = (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim();
    if (ip && ip.length <= 64) return ip;
  }
  return req.socket.remoteAddress ?? 'local';
}

/** HTTPS as seen by the browser: production, or a proxy saying so. */
export function isSecure(req: Req): boolean {
  return config.production || String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim() === 'https';
}

/* ---------------- input checks ---------------- */

type NumOpts = { min?: number; max?: number };

export function has(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
}

export function str(v: unknown, field: string, max = 200, required = false): string {
  if (v == null || v === '') {
    if (required) throw badRequest(`${field} is required`);
    return '';
  }
  if (typeof v !== 'string' && typeof v !== 'number') throw badRequest(`${field} must be text`);
  const s = String(v).trim();
  if (required && !s) throw badRequest(`${field} is required`);
  if (s.length > max) throw badRequest(`${field} is too long (max ${max} characters)`);
  return s;
}

export function num(v: unknown, field: string, opts: NumOpts = {}): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw badRequest(`${field} must be a number`);
  if (opts.min != null && n < opts.min) throw badRequest(`${field} must be at least ${opts.min}`);
  if (opts.max != null && n > opts.max) throw badRequest(`${field} must be at most ${opts.max}`);
  return n;
}

export function numOrNull(v: unknown, field: string, opts: NumOpts = {}): number | null {
  return v == null || v === '' ? null : num(v, field, opts);
}

export function int(v: unknown, field: string, opts: NumOpts = {}): number {
  const n = num(v, field, opts);
  if (!Number.isInteger(n)) throw badRequest(`${field} must be a whole number`);
  return n;
}

export function intOrNull(v: unknown, field: string, opts: NumOpts = {}): number | null {
  return v == null || v === '' ? null : int(v, field, opts);
}

export function bool(v: unknown, field: string): boolean {
  if (v === true || v === 1 || v === '1' || v === 'true' || v === 'on') return true;
  if (v === false || v === 0 || v === '0' || v === 'false' || v === 'off' || v == null) return false;
  throw badRequest(`${field} must be true or false`);
}

export function oneOf<T extends string>(v: unknown, field: string, values: readonly T[]): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) throw badRequest(`${field} must be one of: ${values.join(', ')}`);
  return v as T;
}

export function day(v: unknown, field = 'date'): string {
  if (!isDay(v)) throw badRequest(`${field} must be a date like 2026-12-13`);
  return v;
}

export function id(v: unknown, field = 'id'): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw notFound(`no such ${field}`);
  return n;
}

/* ---------------- router ---------------- */

export type Ctx = {
  req: Req;
  res: Res;
  params: Record<string, string>;
  query: URLSearchParams;
  body: () => Promise<Record<string, unknown>>;
  /** The signed-in account (always set on /api/* routes, which need a session). */
  user?: AccountUser;
  /** Set to send something other than 200. */
  status?: number;
};
/** A handler returns JSON data, or SENT after writing the response itself. */
export const SENT = Symbol('sent');
export type Handler = (ctx: Ctx) => unknown | Promise<unknown>;
type Route = { method: string; parts: string[]; handler: Handler };

export class Router {
  routes: Route[] = [];
  on(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method, parts: pattern.split('/').filter(Boolean), handler });
    return this;
  }
  get(p: string, h: Handler) {
    return this.on('GET', p, h);
  }
  post(p: string, h: Handler) {
    return this.on('POST', p, h);
  }
  put(p: string, h: Handler) {
    return this.on('PUT', p, h);
  }
  patch(p: string, h: Handler) {
    return this.on('PATCH', p, h);
  }
  delete(p: string, h: Handler) {
    return this.on('DELETE', p, h);
  }

  /** The handler for a path, or which methods exist there (for 405). */
  match(method: string, segments: string[]): { handler: Handler; params: Record<string, string> } | { allowed: string[] } | null {
    const allowed: string[] = [];
    for (const r of this.routes) {
      if (r.parts.length !== segments.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < r.parts.length; i++) {
        const p = r.parts[i]!;
        if (p.startsWith(':')) params[p.slice(1)] = segments[i]!;
        else if (p !== segments[i]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      if (r.method === method) return { handler: r.handler, params };
      allowed.push(r.method);
    }
    return allowed.length ? { allowed } : null;
  }
}
