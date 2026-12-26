#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
/*
 * Recomp MCP over stdio: a zero-dependency bridge for MCP clients that start a local command (Claude Code,
 * Claude Desktop, T3 Code, …). It reads newline-delimited JSON-RPC from stdin, forwards each message to
 * <RECOMP_URL>/api/mcp with the Bearer token, and writes the answers to stdout. Diagnostics go to stderr only;
 * the token is never printed.
 *
 *   RECOMP_URL          your server URL (default http://localhost:3070)
 *   RECOMP_MCP_TOKEN    else read from RECOMP_SECRETS_FILE (default ~/.config/recomp/production-secrets.env)
 *
 *   node --disable-warning=ExperimentalWarning scripts/mcp-stdio.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const TIMEOUT_MS = 60_000;

/** KEY=value lines (optional "export ", optional quotes); anything unreadable is ignored. */
function readEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2]!;
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  return out;
}

const secretsFile = process.env.RECOMP_SECRETS_FILE?.trim() || path.join(os.homedir(), '.config', 'recomp', 'production-secrets.env');
const fileEnv = process.env.RECOMP_MCP_TOKEN?.trim() && process.env.RECOMP_URL?.trim() ? {} : readEnvFile(secretsFile);
const baseUrl = (process.env.RECOMP_URL?.trim() || fileEnv.RECOMP_URL?.trim() || 'http://localhost:3070').replace(/\/+$/, '');
const token = process.env.RECOMP_MCP_TOKEN?.trim() || fileEnv.RECOMP_MCP_TOKEN?.trim() || '';
const endpoint = `${baseUrl}/api/mcp`;

const log = (msg: string): void => {
  process.stderr.write(`[recomp-mcp] ${msg}\n`);
};
if (!token) log(`RECOMP_MCP_TOKEN is not set (environment or ${secretsFile}); every request will fail.`);

type Id = string | number | null;
const write = (msg: unknown): void => {
  process.stdout.write(JSON.stringify(msg) + '\n');
};
const rpcError = (id: Id, code: number, message: string): void => write({ jsonrpc: '2.0', id, error: { code, message } });

/** The ids of the requests (not notifications) in a message or batch: those must get an answer. */
function requestIds(msg: unknown): Id[] {
  const list = Array.isArray(msg) ? msg : [msg];
  return list
    .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object' && 'id' in m && typeof (m as Record<string, unknown>).method === 'string')
    .map((m) => (typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null));
}

function httpProblem(status: number): string {
  if (status === 401) return 'Recomp refused the MCP token (HTTP 401): check RECOMP_MCP_TOKEN.';
  if (status === 404) return 'Recomp has no MCP endpoint (HTTP 404): RECOMP_MCP_TOKEN is not configured on the server.';
  if (status === 429) return 'Too many wrong tokens from this address (HTTP 429); wait 10 minutes.';
  return `Recomp MCP endpoint answered HTTP ${status}.`;
}

async function forward(line: string): Promise<void> {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return rpcError(null, -32700, 'Parse error');
  }
  const ids = requestIds(msg);
  const failAll = (message: string) => {
    for (const id of ids) rpcError(id, -32603, message);
  };
  if (!token) return failAll('RECOMP_MCP_TOKEN is not set for the Recomp MCP bridge.');
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: line,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const reason = err instanceof Error ? (err.name === 'TimeoutError' ? `no answer within ${TIMEOUT_MS / 1000} s` : err.message) : 'network error';
    log(`request to ${endpoint} failed: ${reason}`);
    return failAll(`Could not reach Recomp at ${baseUrl}: ${reason}`);
  }
  const text = await res.text().catch(() => '');
  if (res.status === 202 || (!text.trim() && res.ok)) return; // notification accepted
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  // A JSON-RPC answer (also on 4xx, e.g. a parse error): pass it through as is.
  const isRpc = (x: unknown) => !!x && typeof x === 'object' && (x as Record<string, unknown>).jsonrpc === '2.0';
  if (body && (isRpc(body) || (Array.isArray(body) && body.every(isRpc)))) {
    if (ids.length || !res.ok) write(body);
    return;
  }
  log(`${endpoint} answered HTTP ${res.status}`);
  failAll(httpProblem(res.status));
}

const pending = new Set<Promise<void>>();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const p = forward(line)
    .catch((err: unknown) => log(`bridge error: ${err instanceof Error ? err.message : 'unknown'}`))
    .finally(() => pending.delete(p));
  pending.add(p);
});
rl.on('close', () => {
  // stdin closed: finish what is in flight, then exit.
  void Promise.allSettled([...pending]).then(() => process.stdout.write('', () => process.exit(0)));
});
