/** src/mail.ts against a fake Nightmail (a real local node:http server): the request, the one retry, and the webhook. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, beforeEach, test } from 'node:test';
import { testEnv } from './helpers.ts';

/* ---------------- the fake Nightmail ---------------- */

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: any };
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
const seen: Seen[] = [];
/** Replies for the next requests, in order; when empty, a 202 with a fresh id. */
const replies: Reply[] = [];
let nextProviderId = 1;

const fake = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: unknown = raw;
    try {
      body = JSON.parse(raw);
    } catch {
      /* kept as text */
    }
    seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
    const r = replies.shift() ?? { status: 202, body: { id: `em_${nextProviderId++}` } };
    res.writeHead(r.status, { 'Content-Type': 'application/json', ...r.headers });
    res.end(JSON.stringify(r.body ?? {}));
  });
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const FAKE = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

const KEY = 'nm_test_send_only_key_1234567890';
const SECRET = 'whsec_' + Buffer.from('webhook-secret-for-the-mail-tests').toString('base64');
const dataDir = testEnv({
  RECOMP_NIGHTMAIL_KEY: KEY,
  RECOMP_NIGHTMAIL_API: FAKE + '/',
  RECOMP_MAIL_FROM: 'Recomp <noreply@recomp.example.test>',
  RECOMP_MAIL_REPLY_TO: 'help@recomp.example.test',
  RECOMP_NIGHTMAIL_WEBHOOK_SECRET: SECRET,
});

const accounts = await import('../src/accounts.ts');
const mail = await import('../src/mail.ts');
const { config } = await import('../src/config.ts');
const { HttpError } = await import('../src/http.ts');

accounts.initAccounts();
const eve = accounts.createUser({ username: 'eve', email: 'Eve@Example.test', displayName: 'Zoë<script>alert(1)</script> & co' });
const INVITE_URL = 'https://recomp.example.test/invite/tok_abc?x=1&y=2';

after(async () => {
  accounts.closeAccounts();
  await new Promise<void>((r) => fake.close(() => r()));
});

/** console.error / console.warn output of the current test (kept quiet, and checked for the API key). */
const logged: unknown[][] = [];
const realConsole = { error: console.error, warn: console.warn };
beforeEach(() => {
  seen.length = 0;
  replies.length = 0;
  logged.length = 0;
  console.error = (...a: unknown[]) => void logged.push(a);
  console.warn = (...a: unknown[]) => void logged.push(a);
});
afterEach(() => {
  Object.assign(console, realConsole);
  assert.ok(!JSON.stringify(logged).includes(KEY), 'the API key is never logged');
});

const mailRow = (id: number) => accounts.listMails(500).find((m) => m.id === id)!;

/* ---------------- sending ---------------- */

test('invite: POST /v1/emails/send with Bearer key, Idempotency-Key from the mails row, transactional, no tracking', async () => {
  const r = await mail.sendInviteEmail(eve, INVITE_URL);
  assert.equal(r.ok, true, r.error);
  assert.equal(seen.length, 1);
  const req = seen[0]!;
  assert.equal(req.method, 'POST');
  assert.equal(req.url, '/v1/emails/send', 'the trailing slash of RECOMP_NIGHTMAIL_API is dropped');
  assert.equal(req.headers.authorization, `Bearer ${KEY}`);
  assert.equal(req.headers['idempotency-key'], `recomp-mail-${r.mailId}`);
  assert.match(String(req.headers['content-type']), /application\/json/);
  const b = req.body;
  assert.equal(b.from, 'Recomp <noreply@recomp.example.test>');
  assert.equal(b.to, 'Eve@Example.test');
  assert.equal(b.subject, 'Set up your Recomp account');
  assert.equal(b.kind, 'transactional');
  assert.equal(b.tracking, false);
  assert.deepEqual(b.replyTo, ['help@recomp.example.test']);
  assert.equal(b.headers, undefined, 'no raw List-Unsubscribe or other headers');

  // HTML: the display name and the link are escaped; nothing from the name runs.
  assert.ok(!b.html.includes('<script>'), 'display name escaped');
  assert.match(b.html, /Hi Zoë&lt;script&gt;alert\(1\)&lt;\/script&gt;,/);
  assert.match(b.html, /<strong>eve<\/strong>/);
  assert.ok(b.html.includes('href="https://recomp.example.test/invite/tok_abc?x=1&amp;y=2"'));
  assert.match(b.html, /expires in 7 days/);
  // Plain-text fallback: readable, unescaped, with the raw link.
  assert.ok(b.text.includes('Hi Zoë<script>alert(1)</script>,'));
  assert.ok(b.text.includes(INVITE_URL));
  assert.ok(!/<[a-z]/i.test(b.text.replace('<script>', '').replace('</script>', '')), 'no markup in the text part');

  // The mails row: sent, with Nightmail's id for webhook matching; the address stored lower-case.
  const row = mailRow(r.mailId);
  assert.equal(r.providerId, row.providerId);
  assert.ok(row.providerId?.startsWith('em_'));
  assert.equal(row.ok, true);
  assert.equal(row.status, 'queued');
  assert.equal(row.kind, 'invite');
  assert.equal(row.toAddr, 'eve@example.test');
  assert.equal(row.userId, eve.id);
});

test('reset: its own subject, 30-minute expiry and wording', async () => {
  const r = await mail.sendPasswordResetEmail(eve, 'https://recomp.example.test/invite/reset_tok');
  assert.equal(r.ok, true);
  const b = seen[0]!.body;
  assert.equal(b.subject, 'Reset your Recomp password');
  assert.match(b.html, /expires in 30 minutes/);
  assert.match(b.text, /expires in 30 minutes/);
  assert.match(b.text, /https:\/\/recomp\.example\.test\/invite\/reset_tok/);
  assert.equal(mailRow(r.mailId).kind, 'reset');
});

test('an account without an email address: nothing is sent', async () => {
  const noMail = accounts.createUser({ username: 'nomail', displayName: 'No Mail' });
  const r = await mail.sendInviteEmail(noMail, INVITE_URL);
  assert.equal(r.ok, false);
  assert.match(r.error!, /no email/);
  assert.equal(seen.length, 0);
});

for (const status of [429, 500, 503]) {
  test(`${status}: one retry with the same Idempotency-Key, then success`, async () => {
    replies.push({ status, body: { error: { code: status === 429 ? 'rate_limited' : 'internal' } }, headers: status === 429 ? { 'Retry-After': '1' } : {} });
    const r = await mail.sendInviteEmail(eve, INVITE_URL);
    assert.equal(r.ok, true, r.error);
    assert.equal(seen.length, 2, 'exactly one retry');
    assert.equal(seen[0]!.headers['idempotency-key'], `recomp-mail-${r.mailId}`);
    assert.equal(seen[1]!.headers['idempotency-key'], seen[0]!.headers['idempotency-key'], 'same key, so never delivered twice');
    assert.deepEqual(seen[1]!.body, seen[0]!.body, 'the same email');
    assert.equal(mailRow(r.mailId).ok, true);
  });
}

test('two failures: one retry only, then the row is marked failed (status and error code, never the key)', async () => {
  replies.push({ status: 500, body: { error: { code: 'internal' } } }, { status: 500, body: { error: { code: 'internal' } } }, { status: 202, body: { id: 'never' } });
  const r = await mail.sendInviteEmail(eve, INVITE_URL);
  assert.equal(r.ok, false);
  assert.equal(r.error, '500 internal');
  assert.equal(seen.length, 2);
  const row = mailRow(r.mailId);
  assert.equal(row.ok, false);
  assert.equal(row.status, 'failed');
  assert.equal(row.providerId, null);
  assert.deepEqual(logged.map((a) => a.slice(1)), [[500, 'internal'], [500, 'internal']], 'status and error code only');
});

test('error.retryable on another status is retried too', async () => {
  replies.push({ status: 400, body: { error: { code: 'temporarily_unavailable', retryable: true } } });
  const r = await mail.sendInviteEmail(eve, INVITE_URL);
  assert.equal(r.ok, true);
  assert.equal(seen.length, 2);
});

test('422: never retried', async () => {
  replies.push({ status: 422, body: { error: { code: 'invalid_recipient', retryable: true } } });
  const r = await mail.sendInviteEmail(eve, INVITE_URL);
  assert.equal(r.ok, false);
  assert.equal(r.error, '422 invalid_recipient');
  assert.equal(seen.length, 1, 'no retry, even when the body says retryable');
  assert.equal(mailRow(r.mailId).status, 'failed');
});

test('without a key: written to <data>/outbox instead, nothing sent', async () => {
  const saved = config.nightmailKey;
  config.nightmailKey = '';
  try {
    assert.equal(mail.mailConfigured(), false);
    const r = await mail.sendInviteEmail(eve, INVITE_URL);
    assert.equal(r.ok, true);
    assert.equal(r.providerId, `outbox-${r.mailId}`);
    assert.equal(seen.length, 0);
    const files = fs.readdirSync(`${dataDir}/outbox`).filter((f) => f.endsWith(`-invite-${r.mailId}.txt`));
    assert.equal(files.length, 1);
    assert.equal(mailRow(r.mailId).status, 'outbox');
  } finally {
    config.nightmailKey = saved;
  }
});

/* ---------------- webhook ---------------- */

function sign(id: string, ts: string, raw: string, secret = SECRET): string {
  return 'v1,' + crypto.createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64')).update(`${id}.${ts}.${raw}`).digest('base64');
}
const nowS = () => String(Math.floor(Date.now() / 1000));

test('verifyNightmailSignature: valid, any of several signatures, wrong secret, tampered body, old or future timestamps', () => {
  const raw = '{"type":"email.delivered"}';
  const ts = nowS();
  const ok = { id: 'msg_v1', timestamp: ts, signature: sign('msg_v1', ts, raw) };
  assert.equal(mail.verifyNightmailSignature(raw, ok), true);
  assert.equal(mail.verifyNightmailSignature(Buffer.from(raw), ok), true);
  assert.equal(mail.verifyNightmailSignature(raw, { ...ok, signature: `v1,AAAA ${ok.signature}` }), true, 'rotation: any listed signature');
  assert.equal(mail.verifyNightmailSignature(raw + ' ', ok), false, 'tampered body');
  assert.equal(mail.verifyNightmailSignature(raw, { ...ok, id: 'msg_other' }), false, 'signature bound to the id');
  assert.equal(mail.verifyNightmailSignature(raw, { ...ok, signature: sign('msg_v1', ts, raw, 'whsec_' + Buffer.from('other').toString('base64')) }), false, 'wrong secret');
  assert.equal(mail.verifyNightmailSignature(raw, { ...ok, signature: ok.signature.replace('v1,', 'v2,') }), false, 'unknown version');
  assert.equal(mail.verifyNightmailSignature(raw, { ...ok, signature: '' }), false);
  assert.equal(mail.verifyNightmailSignature(raw, ok, Date.now(), ''), false, 'no secret configured');
  // Five minutes is the limit, both ways.
  const old = String(Math.floor(Date.now() / 1000) - 301);
  assert.equal(mail.verifyNightmailSignature(raw, { id: 'msg_old', timestamp: old, signature: sign('msg_old', old, raw) }), false, 'expired');
  const future = String(Math.floor(Date.now() / 1000) + 301);
  assert.equal(mail.verifyNightmailSignature(raw, { id: 'msg_f', timestamp: future, signature: sign('msg_f', future, raw) }), false, 'too far ahead');
  const edge = String(Math.floor(Date.now() / 1000) - 290);
  assert.equal(mail.verifyNightmailSignature(raw, { id: 'msg_e', timestamp: edge, signature: sign('msg_e', edge, raw) }), true, 'inside five minutes');
});

test('handleNightmailWebhook: a valid event updates mails.status; repeats are deduplicated; bad signatures and stale events are refused', async () => {
  const sent = await mail.sendInviteEmail(eve, INVITE_URL);
  const providerId = sent.providerId!;
  const event = (id: string, type: string, ts = nowS(), extra: Record<string, unknown> = {}) => {
    const raw = JSON.stringify({ type, data: { emailId: providerId, ...extra } });
    return { raw: Buffer.from(raw), headers: { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': sign(id, ts, raw) } };
  };

  const d = event('evt_delivered', 'email.delivered');
  assert.equal(mail.handleNightmailWebhook(d.raw, d.headers), 'ok');
  assert.equal(mailRow(sent.mailId).status, 'delivered');
  assert.equal(mailRow(sent.mailId).ok, true);
  // The same event id again (a redelivery) is acknowledged and changes nothing.
  assert.equal(mail.handleNightmailWebhook(d.raw, d.headers), 'duplicate');

  // A bounce marks the row failed; the svix-* header aliases work too.
  const b = event('evt_bounced', 'email.bounced', nowS(), { bounceType: 'hard' });
  assert.equal(mail.handleNightmailWebhook(b.raw, { 'svix-id': b.headers['webhook-id'], 'svix-timestamp': b.headers['webhook-timestamp'], 'svix-signature': b.headers['webhook-signature'] }), 'ok');
  assert.equal(mailRow(sent.mailId).status, 'bounced');
  assert.equal(mailRow(sent.mailId).ok, false);

  // Invalid signature: 400, and the event id is not remembered (a correctly signed retry still counts).
  const bad = event('evt_late', 'email.complained');
  assert.throws(() => mail.handleNightmailWebhook(bad.raw, { ...bad.headers, 'webhook-signature': 'v1,' + Buffer.alloc(32).toString('base64') }), (e: unknown) => e instanceof HttpError && e.status === 400);
  // Expired (more than five minutes old) with an otherwise valid signature: 400 too.
  const stale = event('evt_stale', 'email.complained', String(Math.floor(Date.now() / 1000) - 600));
  assert.throws(() => mail.handleNightmailWebhook(stale.raw, stale.headers), (e: unknown) => e instanceof HttpError && e.status === 400);
  assert.equal(mailRow(sent.mailId).status, 'bounced', 'refused events change nothing');
  assert.equal(mail.handleNightmailWebhook(bad.raw, bad.headers), 'ok');
  assert.equal(mailRow(sent.mailId).status, 'complained');

  // Unknown emails and unknown event types are acknowledged but ignored.
  const other = (() => {
    const raw = JSON.stringify({ type: 'email.delivered', data: { emailId: 'em_unknown' } });
    const ts = nowS();
    return { raw: Buffer.from(raw), headers: { 'webhook-id': 'evt_unknown', 'webhook-timestamp': ts, 'webhook-signature': sign('evt_unknown', ts, raw) } };
  })();
  assert.equal(mail.handleNightmailWebhook(other.raw, other.headers), 'ignored');
  const opened = event('evt_opened', 'email.opened');
  assert.equal(mail.handleNightmailWebhook(opened.raw, opened.headers), 'ignored');

  // A signed body that isn't JSON: 400.
  const ts = nowS();
  assert.throws(() => mail.handleNightmailWebhook(Buffer.from('not json'), { 'webhook-id': 'evt_nj', 'webhook-timestamp': ts, 'webhook-signature': sign('evt_nj', ts, 'not json') }), (e: unknown) => e instanceof HttpError && e.status === 400);
});
