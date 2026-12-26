/**
 * Server-rendered HTML: the page frame, sign-in, invite/reset and forgot-password pages, and the app shell. The app itself is static/app.js
 * (a single-page app talking to /api/*). No inline scripts or styles: the CSP only allows 'self'.
 */
import { config } from '../config.ts';

export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const v = () => encodeURIComponent(config.build);

export function layout(opts: { title: string; body: string; bodyClass?: string; scripts?: string[]; head?: string }): string {
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#0b0e13">
<meta name="robots" content="noindex, nofollow">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Recomp">
<title>${esc(opts.title)}</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/static/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
${opts.head ?? `<link rel="stylesheet" href="/static/app.css?v=${v()}">`}
${(opts.scripts ?? []).map((s) => `<script type="module" src="${esc(s)}?v=${v()}"></script>`).join('\n')}
</head>
<body class="${esc(opts.bodyClass ?? '')}">
${opts.body}
</body>
</html>`;
}

const ALERT_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>';
const OK_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

const errorBox = (msg?: string) => (msg ? `<p class="login-error" role="alert">${ALERT_ICON}<span>${esc(msg)}</span></p>` : '');
const okBox = (msg?: string) => (msg ? `<p class="login-ok" role="status">${OK_ICON}<span>${esc(msg)}</span></p>` : '');

function authCard(opts: { title: string; script: string; inner: string }): string {
  return layout({
    title: `${opts.title} · Recomp`,
    bodyClass: 'login-page',
    scripts: [opts.script],
    body: `<main class="login">
${opts.inner}
</main>`,
  });
}

export function loginPage(opts: { error?: string; next?: string; identifier?: string } = {}): string {
  return authCard({
    title: 'Sign in',
    script: '/static/login.js',
    inner: `  <form class="login-card" method="post" action="/login" id="login-form">
    <img class="login-logo" src="/static/icon.svg" alt="" width="64" height="64">
    <h1>Recomp</h1>
    <p class="login-sub">Protein first. Lift. Keep going.</p>
    ${errorBox(opts.error)}
    <label for="identifier">Username or email</label>
    <input id="identifier" name="identifier" type="text" autocomplete="username" autocapitalize="off" spellcheck="false" enterkeyhint="next" value="${esc(opts.identifier ?? '')}" required${opts.identifier ? '' : ' autofocus'}>
    <label for="password">Password</label>
    <div class="pw-wrap">
      <input id="password" name="password" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" enterkeyhint="go" required${opts.identifier ? ' autofocus' : ''}>
    </div>
    <input type="hidden" name="next" value="${esc(opts.next ?? '/')}">
    <button type="submit">Sign in</button>
    <p class="login-links"><a href="/forgot-password">Forgot password?</a></p>
  </form>`,
  });
}

/** /invite/<token>: choose a password, for an invite or a reset link. */
export function invitePage(opts: { token: string; purpose: 'invite' | 'reset'; username: string; displayName: string; error?: string }): string {
  const invite = opts.purpose === 'invite';
  const action = `/auth/invite/${encodeURIComponent(opts.token)}`;
  return authCard({
    title: invite ? 'Set up your account' : 'Reset your password',
    script: '/static/invite.js',
    inner: `  <form class="login-card" method="post" action="${esc(action)}" id="invite-form" novalidate>
    <img class="login-logo" src="/static/icon.svg" alt="" width="64" height="64">
    <h1>${invite ? 'Welcome' : 'New password'}</h1>
    <p class="login-sub">${invite ? `Set up your account, ${esc(opts.displayName)}` : `Reset the password for ${esc(opts.displayName)}`}</p>
    <p class="login-who">Signing in as <strong>${esc(opts.username)}</strong></p>
    <div id="invite-error">${errorBox(opts.error)}</div>
    <input type="text" name="username" value="${esc(opts.username)}" autocomplete="username" hidden>
    <label for="password">${invite ? 'Choose a password' : 'New password'}</label>
    <div class="pw-wrap">
      <input id="password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="1024" required autofocus>
    </div>
    <label for="confirm">Repeat password</label>
    <input id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="8" maxlength="1024" required>
    <p class="login-hint">At least 8 characters.</p>
    <button type="submit">${invite ? 'Create my account' : 'Save new password'}</button>
  </form>`,
  });
}

/** A used, expired or unknown link. */
export function inviteInvalidPage(): string {
  return authCard({
    title: 'Link expired',
    script: '/static/login.js',
    inner: `  <div class="login-card">
    <img class="login-logo" src="/static/icon.svg" alt="" width="64" height="64">
    <h1>Link not valid</h1>
    ${errorBox('This link was already used or has expired.')}
    <p class="login-sub">Ask for a new reset link, or ask the person who invited you to send a fresh invite.</p>
    <p class="login-links"><a href="/forgot-password">Reset my password</a> · <a href="/login">Sign in</a></p>
  </div>`,
  });
}

export function forgotPage(opts: { error?: string; sent?: boolean; identifier?: string } = {}): string {
  return authCard({
    title: 'Forgot password',
    script: '/static/forgot.js',
    inner: `  <form class="login-card" method="post" action="/auth/forgot-password" id="forgot-form">
    <img class="login-logo" src="/static/icon.svg" alt="" width="64" height="64">
    <h1>Forgot password</h1>
    <p class="login-sub">We'll email you a link to choose a new one.</p>
    <div id="forgot-status">${errorBox(opts.error)}${opts.sent ? okBox(FORGOT_SENT) : ''}</div>
    <label for="identifier">Username or email</label>
    <input id="identifier" name="identifier" type="text" autocomplete="username" autocapitalize="off" spellcheck="false" enterkeyhint="send" value="${esc(opts.identifier ?? '')}" required autofocus>
    <button type="submit">Send reset link</button>
    <p class="login-links"><a href="/login">Back to sign in</a></p>
  </form>`,
  });
}

export const FORGOT_SENT = 'If that account exists and has an email address, a reset link is on its way. It works for 30 minutes.';

/**
 * The app: its files are asked for under /static/b/<build>/, so everything one of them imports is of the same build and
 * can be kept for good. The screen (`view`, loaded by the router with ?v=<build>) and the `modules` it needs are announced
 * here: otherwise the phone finds them one after another, each a round trip later.
 */
export function appShell(view: string, modules: string[]): string {
  const base = `/static/b/${v()}`;
  return layout({
    title: 'Recomp',
    bodyClass: 'app-page',
    head: [
      `<link rel="stylesheet" href="${base}/app.css">`,
      ...[...modules, `${view}?v=${v()}`].map((m) => `<link rel="modulepreload" href="${base}/${esc(m)}">`),
      `<script type="module" src="${base}/app.js"></script>`,
    ].join('\n'),
    body: `<div id="app" data-build="${esc(config.build)}">
  <noscript>Recomp needs JavaScript.</noscript>
  <div class="boot">Loading…</div>
</div>`,
  });
}

export function privacyPage(): string {
  return layout({
    title: 'Privacy policy · Recomp',
    bodyClass: 'login-page',
    body: `<main class="login">
  <article class="login-card privacy-card">
    <img class="login-logo" src="/static/icon.svg" alt="" width="48" height="48">
    <h1>Privacy policy</h1>
    <p class="small muted">Recomp is a private, self-hosted personal health and fitness tracker.</p>
    <h2>What data Recomp stores</h2>
    <p class="small muted">Recomp stores only the nutrition, workout, hydration, body measurement, and wearable data that you enter or explicitly connect to your own account. Each account has its own isolated database on this server.</p>
    <h2>Google Health data</h2>
    <p class="small muted">If you choose to connect Google Health, Recomp requests read-only access to activity, sleep, and health metrics (such as steps, sleep stages, resting heart rate, HRV, SpO₂, active zone minutes, calories burned, and optionally weight) solely to display them in your personal dashboard and check-ins.</p>
    <p class="small muted">Google Health data is never sold, shared with third parties, or used for advertising. You can disconnect Google Health at any time in Settings, which revokes the OAuth token immediately.</p>
    <h2>Contact &amp; deletion</h2>
    <p class="small muted">You can export your data at any time from Settings. For questions or account deletion, contact the server administrator.</p>
    <p class="login-links"><a href="/login">Sign in to Recomp</a></p>
  </article>
</main>`,
  });
}

export function notFoundPage(): string {
  return layout({ title: 'Not found · Recomp', bodyClass: 'login-page', body: '<main class="login"><div class="login-card"><h1>Not found</h1><p><a href="/">Back to Recomp</a></p></div></main>' });
}
