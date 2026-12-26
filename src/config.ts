/** Settings, all from the environment. See README.md for the list. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const production = process.env.NODE_ENV === 'production';
const envSecret = process.env.RECOMP_SECRET?.trim() ?? '';
const defaultPort = production ? 3000 : 3070;
const port = Number(process.env.PORT) || defaultPort;

/** An IANA time zone Intl accepts, else the fallback (a typo must not crash the server or shift "today" to UTC). */
function validTimeZone(raw: string | undefined, fallback: string): string {
  const tz = raw?.trim();
  if (!tz) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    console.warn(`[recomp] unknown time zone "${tz.slice(0, 60)}"; using ${fallback}`);
    return fallback;
  }
}

export const config = {
  production,
  port,
  /** Public address, e.g. https://openrecomp.com (used for links, invites and the hub). */
  url: (process.env.RECOMP_URL?.trim() || `http://localhost:${port}`).replace(/\/+$/, ''),
  /** SQLite database and progress photos live here. */
  dataDir: path.resolve(process.env.RECOMP_DATA_DIR?.trim() || (production ? '/data' : './data')),
  /** Override for the database file (tests use ":memory:"). */
  dbFile: process.env.RECOMP_DB?.trim() || '',
  /** scrypt$N$r$p$saltHex$hashHex (npm run hash-password). Unset in dev = the password is "dev". */
  passwordHash: process.env.APP_PASSWORD_HASH?.trim() || '',
  /** Signs the session cookie. Unset in dev = a random secret per process (sessions end on restart). */
  secret: envSecret || (production ? '' : crypto.randomBytes(32).toString('hex')),
  secretIsEphemeral: !envSecret,
  /** Bearer token for an external admin hub (/api/admin/*). Empty = those addresses answer 404. */
  adminToken: process.env.RECOMP_ADMIN_TOKEN?.trim() || '',
  /** Schema identifier reported by /api/admin/status. */
  hubSchema: process.env.RECOMP_HUB_SCHEMA?.trim() || 'openrecomp.admin/v1',
  /** Header the proxy sets with the visitor's address (cf-connecting-ip behind Cloudflare). */
  clientIpHeader: process.env.RECOMP_CLIENT_IP_HEADER?.trim().toLowerCase() || '',
  /** Bearer token for the MCP endpoint /api/mcp (AI assistants). Empty = that address answers 404. */
  mcpToken: process.env.RECOMP_MCP_TOKEN?.trim() || '',
  /**
   * The user's time zone: "today" and "now" on the server (hub numbers, MCP tools called without a date or hour).
   * The app itself sends the phone's local date. RECOMP_TZ, or the older name RECOMP_TIME_ZONE.
   */
  timeZone: validTimeZone(process.env.RECOMP_TZ || process.env.RECOMP_TIME_ZONE, 'Europe/Amsterdam'),
  build: process.env.RECOMP_BUILD?.trim() || 'dev',
  /** Whether `build` names exactly one version of the files (a commit), so a browser may keep them; not while developing. */
  released: !['', 'dev', 'local'].includes(process.env.RECOMP_BUILD?.trim() ?? ''),
  /**
   * Open Food Facts: where scanned barcodes are looked up, and (with an account) where products a scan didn't find
   * are added. https://world.openfoodfacts.net is their test server. RECOMP_OFF_USER is the username, not the email;
   * without user and password, products you add are filled in for your own library only.
   */
  off: {
    url: (process.env.RECOMP_OFF_URL?.trim() || 'https://world.openfoodfacts.org').replace(/\/+$/, ''),
    /** Their separate service that finds products by name. */
    searchUrl: (process.env.RECOMP_OFF_SEARCH_URL?.trim() || 'https://search.openfoodfacts.org').replace(/\/+$/, ''),
    user: process.env.RECOMP_OFF_USER?.trim() || '',
    password: process.env.RECOMP_OFF_PASSWORD ?? '',
    /** Language of the names and label photos you add (product_name_xx, front_xx). */
    lang: /^[a-z]{2}$/.test(process.env.RECOMP_OFF_LANG?.trim() ?? '') ? process.env.RECOMP_OFF_LANG!.trim() : 'en',
  },
  /** Android TWA package name for /.well-known/assetlinks.json. */
  androidPackage: process.env.RECOMP_ANDROID_PACKAGE?.trim() || 'com.openrecomp.app',
  /**
   * SHA-256 fingerprints of the keys that sign the Android app (comma-separated), for /.well-known/assetlinks.json.
   * Empty until you configure your own release key fingerprint.
   */
  androidCertSha256: (process.env.RECOMP_ANDROID_CERT_SHA256?.trim() || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s)),
  /** The first account (created on first start from APP_PASSWORD_HASH): sign-in name, optional email and name shown. */
  ownerUsername: process.env.RECOMP_OWNER_USERNAME?.trim() || 'admin',
  ownerEmail: process.env.RECOMP_OWNER_EMAIL?.trim() || '',
  ownerDisplayName: process.env.RECOMP_OWNER_DISPLAY_NAME?.trim() || '',
  /**
   * Nightmail (invites and password resets). Without a key, emails are written to <data>/outbox/ instead (dev).
   * RECOMP_NIGHTMAIL_KEY, or the shared name NIGHTMAIL_API_KEY.
   */
  nightmailKey: process.env.RECOMP_NIGHTMAIL_KEY?.trim() || process.env.NIGHTMAIL_API_KEY?.trim() || '',
  nightmailApi: (process.env.RECOMP_NIGHTMAIL_API?.trim() || 'https://nightmail.dev').replace(/\/+$/, ''),
  /** whsec_… for POST /webhooks/nightmail (delivery, bounce, complaint). Empty = that address answers 404. */
  nightmailWebhookSecret: process.env.RECOMP_NIGHTMAIL_WEBHOOK_SECRET?.trim() || '',
  mailFrom: process.env.RECOMP_MAIL_FROM?.trim() || 'Open Recomp <noreply@example.com>',
  mailReplyTo: process.env.RECOMP_MAIL_REPLY_TO?.trim() || '',
  /**
   * Google Health API (Fitbit Air and other Google Health wearables). Empty clientId/clientSecret disables OAuth.
   * API/OAuth URLs are overridable for tests.
   */
  googleHealth: {
    clientId: process.env.RECOMP_GOOGLE_HEALTH_CLIENT_ID?.trim() || '',
    clientSecret: process.env.RECOMP_GOOGLE_HEALTH_CLIENT_SECRET?.trim() || '',
    apiBase: (process.env.RECOMP_GOOGLE_HEALTH_API?.trim() || 'https://health.googleapis.com/v4').replace(/\/+$/, ''),
    oauthUrl: (process.env.RECOMP_GOOGLE_OAUTH_URL?.trim() || 'https://accounts.google.com/o/oauth2/v2/auth').replace(/\/+$/, ''),
    tokenUrl: (process.env.RECOMP_GOOGLE_TOKEN_URL?.trim() || 'https://oauth2.googleapis.com/token').replace(/\/+$/, ''),
    revokeUrl: (process.env.RECOMP_GOOGLE_REVOKE_URL?.trim() || 'https://oauth2.googleapis.com/revoke').replace(/\/+$/, ''),
  },
  /** Largest progress photo accepted. */
  maxPhotoBytes: 10 * 1024 * 1024,
};

export function assertConfig(): void {
  if (!production) return;
  // Needed to create the first account; once users.db has one, passwords live there (APP_PASSWORD_HASH still resets the owner's).
  if (!config.passwordHash && !(config.dbFile !== ':memory:' && fs.existsSync(path.join(config.dataDir, 'users.db')))) throw new Error('APP_PASSWORD_HASH must be set (npm run hash-password)');
  if (config.passwordHash && !/^scrypt([$:])\d+\1\d+\1\d+\1[0-9a-f]+\1[0-9a-f]+$/.test(config.passwordHash)) throw new Error('APP_PASSWORD_HASH has the wrong format (expected scrypt$N$r$p$salt$hash)');
  if (config.secret.length < 32) throw new Error('RECOMP_SECRET must be set to a long random value (openssl rand -hex 32)');
  if (config.adminToken && config.adminToken.length < 32) throw new Error('RECOMP_ADMIN_TOKEN must be at least 32 characters (or empty)');
  if (config.mcpToken && config.mcpToken.length < 32) throw new Error('RECOMP_MCP_TOKEN must be at least 32 characters (or empty)');
  if (config.nightmailWebhookSecret && !config.nightmailWebhookSecret.startsWith('whsec_')) throw new Error('RECOMP_NIGHTMAIL_WEBHOOK_SECRET must start with whsec_ (or be empty)');
  if (!config.url.startsWith('https://')) throw new Error('RECOMP_URL must be the public https:// address');
}
