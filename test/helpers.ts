/** Shared test setup: an in-memory database, a temporary data folder and a running server. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const TEST_ORIGIN = 'https://recomp.example.test';

/** Must run before anything from src/ is imported (config reads the environment once). */
export function testEnv(extra: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recomp-test-'));
  process.env.RECOMP_DB = ':memory:';
  process.env.RECOMP_DATA_DIR = dir;
  process.env.RECOMP_URL = TEST_ORIGIN;
  process.env.RECOMP_TZ = 'Europe/Amsterdam';
  delete process.env.RECOMP_TIME_ZONE;
  delete process.env.APP_PASSWORD_HASH;
  delete process.env.RECOMP_ADMIN_TOKEN;
  delete process.env.RECOMP_MCP_TOKEN;
  delete process.env.NODE_ENV;
  Object.assign(process.env, extra);
  return dir;
}

/** The same format as src/auth.ts, made independently (so the test also checks the format). */
export function scryptHash(password: string, N = 16384, r = 8, p = 1): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password.normalize('NFKC'), salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export type Server = { base: string; close: () => Promise<void> };

export async function startServer(): Promise<Server> {
  const { createApp, init } = await import('../src/server.ts');
  init();
  const server = createApp();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** Sign in with a password and return the session cookie ("recomp_session=…"). */
export async function login(base: string, password: string, headers: Record<string, string> = {}): Promise<string> {
  const r = await fetch(base + '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: TEST_ORIGIN, ...headers },
    body: JSON.stringify({ password }),
  });
  if (r.status !== 200) throw new Error(`login failed: ${r.status}`);
  const cookie = r.headers.get('set-cookie') ?? '';
  return cookie.split(';')[0]!;
}

/** A JSON client for the API with the session cookie and a same-origin Origin header. */
export function client(base: string, cookie: string) {
  return async function call<T = any>(method: string, p: string, body?: unknown): Promise<{ status: number; data: T; headers: Headers }> {
    const r = await fetch(base + p, {
      method,
      headers: { Cookie: cookie, Origin: TEST_ORIGIN, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = r.headers.get('content-type') ?? '';
    const data = type.includes('json') ? await r.json() : await r.text();
    return { status: r.status, data: data as T, headers: r.headers };
  };
}
