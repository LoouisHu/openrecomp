/**
 * Email through Nightmail (https://nightmail.dev): account invites and password resets, nothing else. Without
 * RECOMP_NIGHTMAIL_KEY, emails are written to <data>/outbox/ (a .json and a .txt per email) so dev works offline.
 *
 * Every email first gets a row in users.db `mails`; its id is the Idempotency-Key, so the one retry (network error,
 * 429, 5xx, 409, or error.retryable) can never deliver twice. 422 (invalid) is never retried. The API key is never
 * logged. The optional webhook (POST /webhooks/nightmail, Standard Webhooks signatures) records delivered, bounced
 * and complained statuses on the matching row.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getMailByProviderId, recordMail, recordWebhookEvent, updateMailStatus, type AccountUser } from './accounts.ts';
import { config } from './config.ts';
import { HttpError } from './http.ts';
import { esc } from './views/layout.ts';

export type MailKind = 'invite' | 'reset';

export type Mail = { to: string; subject: string; html: string; text: string; kind: MailKind; userId: number | null };

export type SendResult = { ok: boolean; mailId: number; providerId?: string; error?: string };

/** Retry pause cap: up to 5 s in production, short under `node --test`. Tests may change it. */
export const mailTuning = { retryCapMs: process.env.NODE_TEST_CONTEXT ? 50 : 5000, timeoutMs: 15_000 };

export function outboxDir(): string {
  return path.join(config.dataDir, 'outbox');
}

export function mailConfigured(): boolean {
  return !!config.nightmailKey;
}

/* ---------------- transport ---------------- */

type Attempt = { ok: boolean; retry: boolean; retryAfterS?: number; providerId?: string; error?: string };

async function postNightmail(m: Mail, idempotencyKey: string): Promise<Attempt> {
  try {
    const res = await fetch(`${config.nightmailApi}/v1/emails/send`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.nightmailKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        'User-Agent': 'recomp-server/1.0',
      },
      body: JSON.stringify({
        from: config.mailFrom,
        to: m.to,
        subject: m.subject,
        html: m.html,
        text: m.text,
        kind: 'transactional',
        tracking: false,
        ...(config.mailReplyTo ? { replyTo: [config.mailReplyTo] } : {}),
      }),
      signal: AbortSignal.timeout(mailTuning.timeoutMs),
    });
    const data = ((await res.json().catch(() => ({}))) ?? {}) as { id?: unknown; error?: { code?: string; message?: string; retryable?: boolean } };
    if (res.ok) return { ok: true, retry: false, providerId: data.id == null ? undefined : String(data.id) };
    const code = data.error?.code ?? '';
    console.error('[recomp] mail failed', res.status, String(code).slice(0, 60));
    // 409: the same idempotency key is still in flight, so the same send: worth one more try. 422 never.
    const retry = res.status !== 422 && (res.status === 429 || res.status >= 500 || res.status === 409 || data.error?.retryable === true);
    return { ok: false, retry, retryAfterS: Number(res.headers.get('retry-after')) || undefined, error: code ? `${res.status} ${code}` : `HTTP ${res.status}` };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    console.error('[recomp] mail failed', name === 'TimeoutError' ? 'timeout' : 'network error');
    return { ok: false, retry: true, error: name === 'TimeoutError' ? 'timeout' : 'network error' };
  }
}

function writeOutbox(m: Mail, mailId: number, now: number): Attempt {
  try {
    const dir = outboxDir();
    fs.mkdirSync(dir, { recursive: true });
    const base = path.join(dir, `${new Date(now).toISOString().replace(/[:.]/g, '-')}-${m.kind}-${mailId}`);
    fs.writeFileSync(`${base}.json`, JSON.stringify({ from: config.mailFrom, to: m.to, subject: m.subject, kind: m.kind, html: m.html, text: m.text }, null, 2));
    fs.writeFileSync(`${base}.txt`, `To: ${m.to}\nSubject: ${m.subject}\n\n${m.text}\n`);
    return { ok: true, retry: false, providerId: `outbox-${mailId}` };
  } catch (err) {
    console.error('[recomp] outbox write failed', err instanceof Error ? err.message : err);
    return { ok: false, retry: false, error: 'outbox write failed' };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function sendMail(m: Mail, now = Date.now()): Promise<SendResult> {
  const mailId = recordMail({ userId: m.userId, kind: m.kind, to: m.to }, now);
  let r: Attempt;
  if (!config.nightmailKey) {
    r = writeOutbox(m, mailId, now);
  } else {
    const key = `recomp-mail-${mailId}`;
    r = await postNightmail(m, key);
    if (!r.ok && r.retry) {
      await sleep(Math.min(mailTuning.retryCapMs, (r.retryAfterS ?? 1) * 1000));
      r = await postNightmail(m, key);
    }
  }
  updateMailStatus(mailId, { ok: r.ok, providerId: r.providerId ?? null, status: r.ok ? (config.nightmailKey ? 'queued' : 'outbox') : 'failed' });
  return { ok: r.ok, mailId, providerId: r.providerId, error: r.ok ? undefined : (r.error ?? 'send failed') };
}

/* ---------------- templates ---------------- */

const ACCENT = '#2dd4a8';
const INK = '#14171f';
const FONT = 'Inter,Segoe UI,Helvetica,Arial,sans-serif';

function siteHost(): string {
  try {
    return new URL(config.url).host;
  } catch {
    return 'recomp';
  }
}

/** A plain, robust email layout (inline styles are fine in email; there is no CSP there). Body parts are trusted HTML. */
function emailHtml(o: { preheader: string; heading: string; paragraphs: string[]; cta: { label: string; url: string }; footnote: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(o.heading)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(o.preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f3f4f6"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:540px">
<tr><td style="padding:0 6px 16px;font-family:${FONT};font-size:20px;font-weight:800;color:${INK}">Recomp</td></tr>
<tr><td style="background:#ffffff;border-radius:18px;padding:28px 26px;border:1px solid #e5e7eb;font-family:${FONT};color:${INK};font-size:16px;line-height:1.55">
<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25">${esc(o.heading)}</h1>
${o.paragraphs.map((p) => `<p style="margin:0 0 12px">${p}</p>`).join('\n')}
<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 10px"><tr><td style="border-radius:12px;background:${ACCENT}">
<a href="${esc(o.cta.url)}" style="display:inline-block;padding:13px 24px;font-family:${FONT};font-size:16px;font-weight:700;color:#06261d;text-decoration:none;border-radius:12px">${esc(o.cta.label)}</a></td></tr></table>
<p style="margin:14px 0 0;font-size:13px;color:#6b7280;word-break:break-all">Or paste this link into your browser:<br><a href="${esc(o.cta.url)}" style="color:#0f766e">${esc(o.cta.url)}</a></p>
</td></tr>
<tr><td style="padding:16px 10px;font-family:${FONT};color:#6b7280;font-size:13px;line-height:1.5">${o.footnote}</td></tr>
</table></td></tr></table></body></html>`;
}

function firstName(u: AccountUser): string {
  return u.displayName.split(/\s+/)[0] || u.username;
}

export function inviteEmail(user: AccountUser, url: string): Mail {
  const host = siteHost();
  const name = firstName(user);
  const heading = 'Your Recomp account is ready';
  return {
    to: user.email ?? '',
    kind: 'invite',
    userId: user.id,
    subject: 'Set up your Recomp account',
    html: emailHtml({
      preheader: 'Choose a password to start tracking food, training and progress.',
      heading,
      paragraphs: [
        `Hi ${esc(name)},`,
        `An account on Recomp (${esc(host)}) has been created for you: a private tracker for protein-first eating, lifting and body progress. Your sign-in name is <strong>${esc(user.username)}</strong>.`,
        'Choose a password with the button below. The link works once and expires in 7 days.',
      ],
      cta: { label: 'Set up my account', url },
      footnote: `You got this because someone added you to Recomp at ${esc(host)}. Not expecting it? Just ignore this email.`,
    }),
    text: [
      heading,
      '',
      `Hi ${name},`,
      '',
      `An account on Recomp (${host}) has been created for you. Your sign-in name is: ${user.username}`,
      '',
      'Choose a password here (the link works once and expires in 7 days):',
      url,
      '',
      'Not expecting this? Just ignore this email.',
    ].join('\n'),
  };
}

export function resetEmail(user: AccountUser, url: string): Mail {
  const host = siteHost();
  const name = firstName(user);
  const heading = 'Reset your Recomp password';
  return {
    to: user.email ?? '',
    kind: 'reset',
    userId: user.id,
    subject: 'Reset your Recomp password',
    html: emailHtml({
      preheader: 'A one-time link to choose a new password (valid for 30 minutes).',
      heading,
      paragraphs: [
        `Hi ${esc(name)},`,
        `Someone asked to reset the password of your Recomp account (<strong>${esc(user.username)}</strong>) on ${esc(host)}.`,
        'Choose a new password with the button below. The link works once and expires in 30 minutes.',
      ],
      cta: { label: 'Choose a new password', url },
      footnote: "Didn't ask for this? Ignore this email: your password stays the same.",
    }),
    text: [
      heading,
      '',
      `Hi ${name},`,
      '',
      `Someone asked to reset the password of your Recomp account (${user.username}) on ${host}.`,
      '',
      'Choose a new password here (the link works once and expires in 30 minutes):',
      url,
      '',
      "Didn't ask for this? Ignore this email: your password stays the same.",
    ].join('\n'),
  };
}

function noEmail(): SendResult {
  return { ok: false, mailId: 0, error: 'this account has no email address' };
}

export function sendInviteEmail(user: AccountUser, url: string): Promise<SendResult> {
  if (!user.email) return Promise.resolve(noEmail());
  return sendMail(inviteEmail(user, url));
}

export function sendPasswordResetEmail(user: AccountUser, url: string): Promise<SendResult> {
  if (!user.email) return Promise.resolve(noEmail());
  return sendMail(resetEmail(user, url));
}

/* ---------------- webhook ---------------- */

export type WebhookHeaders = { id: string; timestamp: string; signature: string };

/** The Standard Webhooks headers from a request (webhook-* or the svix-* aliases). */
export function webhookHeaders(h: Record<string, string | string[] | undefined>): WebhookHeaders {
  const one = (k: string) => {
    const v = h[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  return { id: one('webhook-id') || one('svix-id'), timestamp: one('webhook-timestamp') || one('svix-timestamp'), signature: one('webhook-signature') || one('svix-signature') };
}

/**
 * Standard Webhooks: Webhook-Signature holds space-separated "v1,<base64 HMAC-SHA256 of `${id}.${timestamp}.${body}`>",
 * keyed with the base64-decoded part of the secret after "whsec_". Timestamps more than five minutes off are refused.
 */
export function verifyNightmailSignature(raw: Buffer | string, h: WebhookHeaders, now = Date.now(), secret = config.nightmailWebhookSecret): boolean {
  if (!secret.startsWith('whsec_') || !h.id || !h.timestamp || !h.signature) return false;
  if (h.id.length > 200 || h.signature.length > 2000) return false;
  const ts = Number(h.timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 300) return false;
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  if (!key.length) return false;
  const expected = crypto.createHmac('sha256', key).update(`${h.id}.${h.timestamp}.`).update(raw).digest();
  return h.signature.split(' ').some((part) => {
    const [version, sig = ''] = part.split(',');
    const given = Buffer.from(sig, 'base64');
    return version === 'v1' && given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

const STATUS_BY_TYPE: Record<string, string> = {
  'email.sent': 'sent',
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'delayed',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
  'email.rejected': 'failed',
};

/**
 * One verified Nightmail event: repeats (same webhook-id) are acknowledged and ignored; an event about an email we
 * sent updates that row's status. Throws 400 for a bad signature or body.
 */
export function handleNightmailWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>, now = Date.now()): 'ok' | 'duplicate' | 'ignored' {
  const h = webhookHeaders(headers);
  if (!verifyNightmailSignature(raw, h, now)) throw new HttpError(400, 'bad signature');
  let ev: { type?: unknown; data?: { emailId?: unknown; id?: unknown; bounceType?: unknown } };
  try {
    ev = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'body must be JSON');
  }
  if (!ev || typeof ev !== 'object') throw new HttpError(400, 'body must be a JSON object');
  if (!recordWebhookEvent(h.id, now)) return 'duplicate';
  const type = String(ev.type ?? '');
  const emailId = String(ev.data?.emailId ?? ev.data?.id ?? '');
  const mail = emailId ? getMailByProviderId(emailId) : undefined;
  const status = STATUS_BY_TYPE[type];
  if (!mail || !status) return 'ignored';
  updateMailStatus(mail.id, { status, ...(status === 'bounced' || status === 'complained' || status === 'failed' ? { ok: false } : {}) });
  if (status === 'bounced' || status === 'complained') console.warn(`[recomp] mail ${mail.id} (${mail.kind}) ${status}`);
  return 'ok';
}
