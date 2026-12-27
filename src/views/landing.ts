/**
 * Public starter / landing page for Open Recomp (GET / while signed out).
 * Signed-in visitors go straight to the app shell. Zero inline scripts or styles (CSP 'self').
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.ts';
import { esc } from './layout.ts';

const STATIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'static');
const DEMO_MP4 = path.join(STATIC_DIR, 'landing', 'demo.mp4');
const DEMO_POSTER = path.join(STATIC_DIR, 'landing', 'poster.png');
const REPO_URL = 'https://github.com/SeanKuipers/openrecomp';

const v = () => encodeURIComponent(config.build);

const ico = (d: string) =>
  `<svg class="lp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const ICONS = {
  protein: ico('<path d="M15.5 3.5a5 5 0 0 1 0 7.07l-4.6 4.6a3 3 0 0 1-4.24 0l-.83-.83a3 3 0 0 1 0-4.24l4.6-4.6a5 5 0 0 1 5.07-1.2z"/><path d="M6.5 15.5 3 19a1.5 1.5 0 0 0 2 2l3.5-3.5"/>'),
  lift: ico('<path d="M6.5 6.5v11"/><path d="M17.5 6.5v11"/><path d="M3.5 9v6"/><path d="M20.5 9v6"/><path d="M6.5 12h11"/>'),
  trend: ico('<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>'),
  spark: ico('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>'),
  wifi: ico('<path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="20" r="1"/>'),
  pantry: ico('<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>'),
  pill: ico('<rect x="2.5" y="8" width="19" height="8" rx="4" transform="rotate(-35 12 12)"/><path d="M9.2 7.9l5.6 8.2"/>'),
  lock: ico('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
  box: ico('<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>'),
  check: ico('<polyline points="20 6 9 17 4 12"/>'),
  copy: ico('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  play: ico('<polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/>'),
};

const AGENT_PROMPT = [
  `Install and self-host Open Recomp (${REPO_URL}) for me.`,
  '',
  '1. Ask me where to run it (locally with Docker, on a VPS/Coolify, or behind my domain), my username/password, and my timezone.',
  '2. Clone the repo, create .env from .env.example, generate RECOMP_SECRET (openssl rand -hex 32) and APP_PASSWORD_HASH (npm run hash-password), and set RECOMP_URL and RECOMP_TZ.',
  '3. Run `docker compose up -d --build`, verify GET /api/health returns ok, and share my login URL plus how to connect my AI assistant via /api/mcp.',
].join('\n');

const DOCKER_SNIPPET = [
  'git clone https://github.com/SeanKuipers/openrecomp.git && cd openrecomp',
  'cp .env.example .env   # set APP_PASSWORD_HASH, RECOMP_SECRET, RECOMP_URL',
  'docker compose up -d --build',
].join('\n');

export function landingPage(): string {
  const title = 'Open Recomp — Protein first. Lift. Keep going.';
  const desc = 'Open-source, self-hostable body recomposition tracker: protein-first food logging, A/B progressive overload lifting, 7-day trends, wearable sync, and 44 MCP AI tools.';
  const hasVideo = fs.existsSync(DEMO_MP4);
  const hasPoster = fs.existsSync(DEMO_POSTER);
  const og = `${config.url}${hasPoster ? '/static/landing/poster.png' : '/static/ad/og.png'}?v=${v()}`;
  const posterAttr = hasPoster ? ` poster="/static/landing/poster.png?v=${v()}"` : ` poster="/static/ad/og.png?v=${v()}"`;

  const mediaBlock = hasVideo
    ? `<div class="lp-stage-frame">
        <video class="lp-video" src="/static/landing/demo.mp4?v=${v()}"${posterAttr} controls playsinline preload="metadata"></video>
      </div>
      <div class="lp-stage-foot">
        <span>12-second overview · rendered from code with <a href="https://github.com/anomalyco/bloodshot" target="_blank" rel="noopener noreferrer">Bloodshot</a></span>
        <a href="/ad">Watch full interactive film →</a>
      </div>`
    : `<a class="lp-stage-frame lp-stage-fallback" href="/ad">
        <img src="/static/ad/og.png?v=${v()}" alt="Open Recomp preview" width="1200" height="630">
        <span class="lp-play-badge">${ICONS.play}<span>Watch the 73-second film</span></span>
      </a>`;

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#0b0e13">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(config.url)}/">
<meta property="og:image" content="${esc(og)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/static/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
<link rel="stylesheet" href="/static/app.css?v=${v()}">
<link rel="stylesheet" href="/static/landing/landing.css?v=${v()}">
<script type="module" src="/static/landing/landing.js?v=${v()}"></script>
</head>
<body class="lp-body">
  <header class="lp-nav">
    <div class="lp-wrap lp-nav-in">
      <a class="lp-brand" href="/">
        <img src="/static/icon.svg" alt="" width="30" height="30">
        <span>Open Recomp</span>
      </a>
      <nav class="lp-links" aria-label="Primary">
        <a href="#pillars">How it works</a>
        <a href="#features">Features</a>
        <a href="#hosting">Self-host</a>
        <a href="${esc(REPO_URL)}" target="_blank" rel="noopener noreferrer">GitHub</a>
      </nav>
      <div class="lp-nav-cta">
        <a class="lp-btn lp-btn-ghost" href="/login">Sign in</a>
        <a class="lp-btn lp-btn-primary" href="#hosting">Get started</a>
      </div>
    </div>
  </header>

  <main>
    <section class="lp-hero">
      <div class="lp-glow lp-glow-a" aria-hidden="true"></div>
      <div class="lp-glow lp-glow-b" aria-hidden="true"></div>
      <div class="lp-wrap lp-hero-in">
        <p class="lp-pill"><span>AGPLv3 Open Source</span><i>·</i><span>Zero Runtime Dependencies</span><i>·</i><span>SQLite Per Account</span></p>
        <h1 class="lp-title">Body recomposition,<br><span class="lp-grad">built for the long game.</span></h1>
        <p class="lp-sub">
          Protein-first food logging, A/B lifting with automatic progressive overload, 7-day trend smoothing,
          pantry &amp; groceries, Fitbit / Google Health sync, and 44 MCP tools for your AI assistant.
          Private by default. Run it yourself or use hosted access.
        </p>
        <div class="lp-actions">
          <a class="lp-btn lp-btn-primary lp-btn-lg" href="#waitlist">Join hosted waitlist</a>
          <a class="lp-btn lp-btn-secondary lp-btn-lg" href="#hosting">Self-host free</a>
          <a class="lp-btn lp-btn-ghost lp-btn-lg" href="${esc(REPO_URL)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>
        </div>
        <div class="lp-stage" id="demo">
          ${mediaBlock}
        </div>
      </div>
    </section>

    <section class="lp-section" id="pillars">
      <div class="lp-wrap">
        <p class="lp-eyebrow">The method</p>
        <h2 class="lp-h2">Most trackers just count calories.<br>Open Recomp focuses on three things.</h2>
        <div class="lp-grid-3">
          <article class="lp-card lp-pillar lp-mint">
            <div class="lp-ico-box">${ICONS.protein}</div>
            <h3>01 · Protein first</h3>
            <p>Hit your protein range every day inside a sane calorie band. Scan barcodes via Open Food Facts, save multi-portion meals, and let the protein-gap solver suggest what closes today's gap.</p>
          </article>
          <article class="lp-card lp-pillar lp-blue">
            <div class="lp-ico-box">${ICONS.lift}</div>
            <h3>02 · Lift &amp; progress</h3>
            <p>Full Body A/B templates with built-in demo videos, warm-up sets, rest timers, live PRs, and double progression that bumps your target weight automatically once every set tops the range.</p>
          </article>
          <article class="lp-card lp-pillar lp-amber">
            <div class="lp-ico-box">${ICONS.trend}</div>
            <h3>03 · Trends over noise</h3>
            <p>Daily scale weight fluctuates. Watch your 7-day rolling average, estimated lean vs. fat mass, tape measurements, weekly check-ins, and Google Health / Fitbit sleep, HRV and resting heart rate.</p>
          </article>
        </div>
      </div>
    </section>

    <section class="lp-section" id="features">
      <div class="lp-wrap">
        <p class="lp-eyebrow">Built to actually use daily</p>
        <h2 class="lp-h2">Fast on a phone. Open to your AI. Yours forever.</h2>
        <div class="lp-grid-3 lp-features">
          <article class="lp-card">
            <div class="lp-feat-head">${ICONS.spark}<h3>44 MCP Tools for AI</h3></div>
            <p>Ask Claude or your assistant "what should I make for dinner?" or snap a grocery receipt into your pantry. Per-user revocable Bearer tokens with strict account isolation.</p>
          </article>
          <article class="lp-card">
            <div class="lp-feat-head">${ICONS.wifi}<h3>Offline-First Gym PWA</h3></div>
            <p>Zero signal in the basement gym? Start workouts, log sets, tick supplements and check off groceries offline — everything queues and syncs in order when signal returns.</p>
          </article>
          <article class="lp-card">
            <div class="lp-feat-head">${ICONS.pantry}<h3>Pantry &amp; Smart Groceries</h3></div>
            <p>Track fridge, freezer and cupboard items with expiry nudges, then generate aisle-sorted shopping lists from your staples and saved meals.</p>
          </article>
          <article class="lp-card">
            <div class="lp-feat-head">${ICONS.pill}<h3>Supplements &amp; Reminders</h3></div>
            <p>Configure daily or AM/PM schedules with private empty Web Push reminders, plus optional admin-enabled GLP-1 / Mounjaro shot tracking.</p>
          </article>
          <article class="lp-card">
            <div class="lp-feat-head">${ICONS.lock}<h3>Isolated Per Account</h3></div>
            <p>Every user gets their own SQLite database file and private photo folder. Strict CSP, scrypt auth, zero analytics trackers, and full JSON/CSV export any time.</p>
          </article>
          <article class="lp-card">
            <div class="lp-feat-head">${ICONS.box}<h3>Zero Runtime Deps</h3></div>
            <p>Plain Node 24 running TypeScript directly with built-in <code>node:sqlite</code> and <code>node:http</code>. Tiny Docker image, instant boot, trivial backups.</p>
          </article>
        </div>
      </div>
    </section>

    <section class="lp-section" id="hosting">
      <div class="lp-wrap">
        <p class="lp-eyebrow">Two ways to run</p>
        <h2 class="lp-h2">Self-host free forever, or use hosted access.</h2>
        <div class="lp-grid-2">
          <article class="lp-card lp-plan">
            <div class="lp-plan-top">
              <div>
                <span class="lp-tag lp-tag-mint">AGPLv3 · Free forever</span>
                <h3>Self-Host</h3>
              </div>
              <span class="lp-price">$0</span>
            </div>
            <p class="lp-plan-desc">Paste one prompt into your AI coding agent and let it deploy the full multi-account server on your machine, VPS, or Coolify in under two minutes.</p>
            <ul class="lp-list">
              <li>${ICONS.check}<span>Full app, offline PWA &amp; Android TWA project</span></li>
              <li>${ICONS.check}<span>Unlimited accounts, each in its own SQLite file</span></li>
              <li>${ICONS.check}<span>Built-in MCP server, Google Health &amp; Nightmail support</span></li>
              <li>${ICONS.check}<span>100% data ownership with one-click JSON &amp; CSV exports</span></li>
            </ul>
            <div class="lp-prompt-box" data-mode="agent">
              <div class="lp-prompt-bar">
                <div class="lp-tabs" role="tablist" aria-label="Self-host install method">
                  <button type="button" class="lp-tab is-active" id="lp-tab-agent" role="tab" aria-selected="true" aria-controls="lp-agent-prompt" data-target="agent">${ICONS.spark}<span>AI Agent</span></button>
                  <button type="button" class="lp-tab" id="lp-tab-manual" role="tab" aria-selected="false" aria-controls="lp-docker-wrap" data-target="manual"><span>Manual</span></button>
                </div>
                <button type="button" class="lp-copy" id="lp-copy-btn" aria-label="Copy AI agent install prompt">${ICONS.copy}<span>Copy prompt</span></button>
              </div>
              <div class="lp-prompt-body">
                <p class="lp-prompt-text" id="lp-agent-prompt" role="tabpanel" aria-labelledby="lp-tab-agent">${esc(AGENT_PROMPT)}</p>
                <pre class="lp-code" id="lp-docker-wrap" role="tabpanel" aria-labelledby="lp-tab-manual" hidden><code id="lp-docker-cmd">${esc(DOCKER_SNIPPET)}</code></pre>
              </div>
              <p class="lp-prompt-hint" id="lp-prompt-hint">Paste into Claude Code, Codex, Cursor, or any coding agent.</p>
            </div>
            <a class="lp-btn lp-btn-secondary lp-btn-full" href="${esc(REPO_URL)}" target="_blank" rel="noopener noreferrer">Read setup guide on GitHub ↗</a>
          </article>

          <article class="lp-card lp-plan lp-plan-accent" id="waitlist">
            <div class="lp-plan-top">
              <div>
                <span class="lp-tag lp-tag-blue">Managed · Early access</span>
                <h3>Hosted Open Recomp</h3>
              </div>
              <span class="lp-price">Waitlist</span>
            </div>
            <p class="lp-plan-desc">Skip server maintenance, SSL, and Google Cloud OAuth verification. Request an invite and we'll email your personal setup link.</p>
            <ul class="lp-list">
              <li>${ICONS.check}<span>Pre-configured Google Health / Fitbit wearable sync</span></li>
              <li>${ICONS.check}<span>Automatic backups, updates &amp; transactional email</span></li>
              <li>${ICONS.check}<span>Instant MCP endpoint ready for Claude &amp; AI assistants</span></li>
              <li>${ICONS.check}<span>Same per-account SQLite isolation &amp; full data export</span></li>
            </ul>
            <form class="lp-waitlist" id="lp-waitlist-form" novalidate>
              <div class="lp-wl-row">
                <label class="lp-wl-field">
                  <span class="lp-wl-label">Email</span>
                  <input class="lp-wl-input" id="lp-wl-email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required>
                </label>
                <label class="lp-wl-field">
                  <span class="lp-wl-label">Name <small>(optional)</small></span>
                  <input class="lp-wl-input" id="lp-wl-name" name="name" type="text" autocomplete="given-name" maxlength="80" placeholder="Alex">
                </label>
              </div>
              <fieldset class="lp-wl-tracks">
                <legend class="lp-wl-label">What do you want to track?</legend>
                <div class="lp-wl-pills">
                  <label class="lp-wl-pill"><input type="radio" name="interest" value="full" checked><span>Full Recomp</span></label>
                  <label class="lp-wl-pill"><input type="radio" name="interest" value="gym"><span>Gym only</span></label>
                  <label class="lp-wl-pill"><input type="radio" name="interest" value="food"><span>Food &amp; Body</span></label>
                </div>
              </fieldset>
              <button class="lp-btn lp-btn-primary lp-btn-full" type="submit" id="lp-wl-submit">Join the waitlist</button>
              <p class="lp-wl-msg" id="lp-wl-msg" role="status" aria-live="polite" hidden></p>
            </form>
            <p class="lp-plan-note">Already have an account? <a href="/login">Sign in →</a></p>
          </article>
        </div>
      </div>
    </section>
  </main>

  <footer class="lp-footer">
    <div class="lp-wrap lp-footer-in">
      <div class="lp-footer-brand">
        <img src="/static/icon.svg" alt="" width="22" height="22">
        <span>Open Recomp · Licensed under GNU AGPLv3</span>
      </div>
      <div class="lp-footer-links">
        <a href="${esc(REPO_URL)}" target="_blank" rel="noopener noreferrer">GitHub</a>
        <a href="/ad">Interactive film</a>
        <a href="/privacy">Privacy</a>
        <a href="/login">Sign in</a>
      </div>
    </div>
  </footer>
</body>
</html>`;
}
