# Open Recomp

A self-hostable, multi-account body recomposition tracker: protein-first food
logging, A/B machine-based lifting with progressive overload, daily biometrics, progress photos, pantry & grocery
tracking, Google Health / Fitbit wearable sync, configurable supplements & medications, optional Mounjaro
(tirzepatide) shot tracking, an MCP server for AI assistants, and a weekly check-in. There is no fixed
program length: targets are ongoing, editable milestones.

Licensed under **GNU AGPLv3** — see [LICENSE](LICENSE).

## Self-host with an AI agent

Paste this into Claude Code, Codex, Cursor, or any coding agent:

```text
Install and self-host Open Recomp (https://github.com/SeanKuipers/openrecomp) for me.

1. Ask me where to run it (locally with Docker, on a VPS/Coolify, or behind my domain), my username/password, and my timezone.
2. Clone the repo, create .env from .env.example, generate RECOMP_SECRET (openssl rand -hex 32) and APP_PASSWORD_HASH (npm run hash-password), and set RECOMP_URL and RECOMP_TZ.
3. Run `docker compose up -d --build`, verify GET /api/health returns ok, and share my login URL plus how to connect my AI assistant via /api/mcp.
```

- **Accounts.** Every account has its **own SQLite database file** and photo folder (`users.db` only knows who
  exists). The first account (the owner, an admin) is created on first start from `APP_PASSWORD_HASH` and keeps the
  original `recomp.db` and `photos/`, so a single-user install upgrades in place. Sign in with username **or** email.
- **Admin panel** (`/admin`, admins only): add an account, which creates its database with neutral starter
  settings and the A/B workouts, and a one-time **invite link** (7 days). The link is emailed through
  [Nightmail](https://nightmail.dev) when the account has an address, and always shown to copy. The same panel
  makes reset links, enables/disables accounts, gives or takes admin rights and switches **Mounjaro** per account.
- **Forgot password** (`/forgot-password`): a 30-minute single-use reset link by email; the answer never says
  whether an account exists.
- **GLP-1 / Mounjaro tracking is optional and per account**: off for new accounts, toggleable in Settings → Features (or by an admin in `/admin`). While off, its API answers 403, the dashboard, nudges, check-in, MCP tools/prompts and the app hide it, and logged shots stay untouched for when it is back on.
- **Supplements & medications** are configured per account in Settings (presets, doses, Daily / AM+PM / custom
  slots, reminder hours, archive/restore). The owner's old creatine/magnesium/electrolytes/vitamin D3 ticks were
  migrated into it with their history.
- **Reminders** can be a notification, switched on per phone in Settings: what is not ticked after its reminder hour,
  shot day, and an evening short of protein (each from an hour the account picks). Nothing to configure: the server makes its own key (kept in `users.db`) and needs outgoing HTTPS to the
  browsers' push services. A push is empty; the phone asks this server what to show.
- **AI assistants (MCP):** each account makes its own tokens in Settings → AI assistants.
- **Works without signal in the gym:** the app opens from the phone, and starting a workout, every set,
  warm-up, note and finishing it are kept there and sent in order once there is signal (`static/js/outbox.js`). Only
  swapping an exercise still needs the server.
- **And for the rest of the day:** Today, Food, Body and the shopping list open with what the phone last knew, and
  food, saved meals, water, supplements, weight, steps and ticks on the list count at once and are sent later
  (`static/js/day-store.js`). It keeps the last answers for today only, per account, and signing out removes them.
  Copying a day, barcodes and the pantry still need the server.

Plain Node (≥ 24) with **no runtime dependencies** and no build step: Node runs the TypeScript directly (type
stripping), SQLite is `node:sqlite`, the server is `node:http`. Dev dependencies are only `typescript` and
`@types/node` for `npm run typecheck`.

## Local development

```sh
npm install          # dev deps only (typecheck)
npm run dev          # http://localhost:3070, user "admin", password "dev", data in ./data
npm run check        # tsc --noEmit + node --test
```

Without `APP_PASSWORD_HASH` (and outside production) the first account is `admin` with password `dev`; the server
says so at startup. Without `RECOMP_SECRET` a random secret is used, so sessions end when the server restarts.
Without `RECOMP_NIGHTMAIL_KEY`, invite and reset emails are written to `data/outbox/` (a `.txt` and a `.json` each),
so the whole invite flow works offline: open the link from there, or copy it from the Admin panel.

## Environment

| Variable | Default | What |
| --- | --- | --- |
| `APP_PASSWORD_HASH` | — (dev: password `dev`) | **Required in production for the first start.** The owner account's password: `scrypt$N$r$p$saltHex$hashHex`, from `npm run hash-password`. `:` may be used instead of `$`. Once `users.db` exists, passwords live there (Settings → Account changes yours); setting a *different* hash later resets the owner's password (the operator's way back in). |
| `RECOMP_SECRET` | random per process (dev) | **Required in production** (≥ 32 chars). Signs the session cookie. `openssl rand -hex 32` |
| `RECOMP_URL` | `http://localhost:<port>` | Public address, e.g. `https://openrecomp.com` (must be https in production). |
| `RECOMP_DATA_DIR` | `./data` (dev), `/data` (prod) | `users.db` (accounts, tokens, email log), the owner's `recomp.db` and `photos/`, other accounts' `users/<id>.db` and `photos/<id>/`, and `outbox/` (emails, when Nightmail is not configured). |
| `RECOMP_OWNER_USERNAME` | `admin` | First start only: the owner account's sign-in name. |
| `RECOMP_OWNER_EMAIL` | empty | First start only: the owner's email (for password resets). Editable later in Settings → Account. |
| `RECOMP_OWNER_DISPLAY_NAME` | the username | First start only: the owner's name as shown in the app. |
| `RECOMP_ADMIN_TOKEN` | empty | Optional Bearer token for an external admin hub (`/api/admin/status`, `/api/admin/sso`). Empty = 404. ≥ 32 chars. |
| `RECOMP_HUB_SCHEMA` | `openrecomp.admin/v1` | Schema string reported by `/api/admin/status`. |
| `RECOMP_CLIENT_IP_HEADER` | empty | Header with the visitor's IP from the proxy (`cf-connecting-ip` behind Cloudflare). Used for login lockout. |
| `RECOMP_MCP_TOKEN` | empty | Legacy shared Bearer token for `/api/mcp` ([docs/mcp.md](docs/mcp.md)), acting as the primary admin. Personal tokens from Settings → AI assistants work without it. ≥ 32 chars. |
| `RECOMP_NIGHTMAIL_KEY` | empty | Send-only [Nightmail](https://nightmail.dev) API key for invite and reset emails (`NIGHTMAIL_API_KEY` is read as a fallback). Empty = emails go to `<data>/outbox/`. |
| `RECOMP_MAIL_FROM` | `Open Recomp <noreply@example.com>` | Sender; its domain must be verified in Nightmail. |
| `RECOMP_MAIL_REPLY_TO` | empty | Optional reply-to address (same domain). |
| `RECOMP_NIGHTMAIL_API` | `https://nightmail.dev` | API base URL (tests point it at a local fake). |
| `RECOMP_NIGHTMAIL_WEBHOOK_SECRET` | empty | Optional `whsec_…` secret: `POST /webhooks/nightmail` records delivered/bounced/complained per email. Empty = that address answers 404. |
| `RECOMP_TZ` | `Europe/Amsterdam` | The owner's time zone on first start, and the default for new accounts. Each account then has its own (Settings → Account): server-side "today" (MCP tools without a date, API defaults). The app sends the phone's own date. `RECOMP_TIME_ZONE` is still read as a fallback. |
| `RECOMP_OFF_USER`, `RECOMP_OFF_PASSWORD` | empty | An [Open Food Facts](https://world.openfoodfacts.org) account (username, not email). When a scanned barcode isn't there (or has no nutrition facts), Food → Scan offers to add it from the label, with optional photos; with an account it's added to Open Food Facts, otherwise it's only filled in for your own log and library. |
| `RECOMP_OFF_LANG` | `en` | Language of the names and label photos you add there (`nl`, `de`, …). |
| `RECOMP_OFF_URL` | `https://world.openfoodfacts.org` | Where barcodes are looked up and products added; `https://world.openfoodfacts.net` is their test server (it needs its own account). |
| `RECOMP_OFF_SEARCH_URL` | `https://search.openfoodfacts.org` | Their search service, for finding a product by name (Food → Find it online). |
| `RECOMP_BUILD` | `dev` | Git commit, reported by `/api/health` (set by the Docker build). |
| `RECOMP_ANDROID_PACKAGE` | `com.openrecomp.app` | Android TWA package name for `/.well-known/assetlinks.json`. |
| `RECOMP_ANDROID_CERT_SHA256` | empty | Android signing-key fingerprints for `/.well-known/assetlinks.json` (comma-separated). |
| `PORT` | `3070` (dev), `3000` (Docker) | |

### Making the password hash

```sh
npm run hash-password                          # asks twice, hidden
npm run hash-password -- --password 'secret'   # or pass it (ends up in shell history)
printf '%s' 'secret' | npm run hash-password --silent
```

Only the hash is printed to stdout. Changing a password (in Settings, by a reset link, or the owner's through
`APP_PASSWORD_HASH`) signs out that account's sessions; changing `RECOMP_SECRET` signs out everyone.

## Email (Nightmail)

Invites and password resets go out through [Nightmail](https://nightmail.dev) (`POST /v1/emails/send`,
transactional, no tracking). Each email gets a row in `users.db` `mails` first; its id is the `Idempotency-Key`
(`recomp-mail-<id>`), so the single retry (network error, 429, 5xx, 409, or `retryable`) can never send twice; 422 is
never retried. Only the status and error code are logged, never the key. The Admin panel always shows the link to
copy too, so onboarding works before the domain verifies.

One-time setup:

1. In Nightmail, add your sending domain (e.g. `recomp.example.com`).
2. In your DNS provider, publish the records Nightmail shows: the 3 DKIM `CNAME`s (DNS only, not proxied) and the
   `_nightmail` `TXT`, plus `_dmarc` `TXT` `v=DMARC1; p=none` if there is none yet. Finish within 72 hours, or Nightmail drops the unverified domain.
3. Create a **send-only** API key scoped to that domain.
4. Set `RECOMP_NIGHTMAIL_KEY`, `RECOMP_MAIL_FROM=Open Recomp <noreply@recomp.example.com>` and, for delivery
   events, add a webhook to `https://recomp.example.com/webhooks/nightmail` in Nightmail and set its secret as
   `RECOMP_NIGHTMAIL_WEBHOOK_SECRET`. Redeploy.

The webhook checks the Standard Webhooks signature (HMAC-SHA256, `timingSafeEqual`, timestamps more than 5 minutes
off refused), ignores repeated event ids, and sets `mails.status` for the email it is about.

## Security

- Per-account passwords (scrypt, `timingSafeEqual`), HMAC-SHA256 signed session cookie `recomp_session` (30 days,
  renewed at the app's start once it is a week old, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in production or
  behind an https proxy) naming the account and bound to its password hash, so a password change ends its other
  sessions. Disabled accounts are signed out at once.
- 5 wrong passwords from one address, or for one username/email → locked out for 10 minutes (same for wrong hub
  and MCP tokens from one address). Unknown and disabled accounts take as long to refuse as a wrong password.
- **Data isolation:** every request, MCP call and hub call runs inside its account's database
  (`AsyncLocalStorage`), so no query can reach another account's rows or photos. Admins manage accounts but cannot
  read other accounts' data through the app.
- Invite, reset and MCP tokens are 32 random bytes, stored only as SHA-256. Invite and reset links are single-use
  (7 days / 30 minutes; a newer link cancels older ones), sent with `Referrer-Policy: no-referrer`, and never cached
  by the service worker. Forgot-password answers the same for every name and is rate-limited per address and name.
- Writes (`POST/PUT/PATCH/DELETE`) must come from the site itself (`Sec-Fetch-Site` / `Origin` / `Referer`).
- Strict CSP (`default-src 'self'`, no inline scripts or styles), `X-Frame-Options: DENY`, `noindex`;
  `/robots.txt` disallows everything.
- Progress photos: JPEG/PNG/WebP only (checked by magic bytes), max 10 MB, random file names in the account's own
  folder, served only to that account's session with `Cache-Control: private` (another account gets 404).
- Videos (Gym → Record video, and "Film a set" during a workout) are recorded in the browser and only
  saved or shared from the phone: they are never uploaded. `Permissions-Policy` allows camera and microphone for
  this origin only; `media-src blob:` lets a take play back before you save it.
- Open Food Facts is only ever called by the server (lookups by barcode or by the words you typed, and products you add with `RECOMP_OFF_*` set), so
  the browser stays `connect-src 'self'`. Label photos for a product you add are passed straight on to Open Food
  Facts (JPEG/PNG only) and not kept here. What you add there is public under their free licence.

## External admin hub

With `RECOMP_ADMIN_TOKEN` set, Open Recomp exposes status & one-click SSO endpoints (schema configurable via `RECOMP_HUB_SCHEMA`, default `openrecomp.admin/v1`):

- `GET /api/admin/status` — health (database, photo folder, password configured), the primary admin's metrics
  (today's protein and calories, 7-day average weight, workouts this week, Mounjaro day while it is on for that
  account), active accounts, build, and 30-day protein and weight charts.
- `POST /api/admin/sso` — one-click login as the primary admin: answers `{ ok, url: "<RECOMP_URL>/auth/sso?code=…" }`;
  the code is single-use and valid for 60 seconds. `GET /auth/sso?code=…` sets the normal session cookie and
  redirects to `/`.

(`/api/admin/users*` is not the hub: it is the app's own account admin, with the session cookie of an admin.)

## AI assistants (MCP)

`POST /api/mcp` is a Model Context Protocol server (Streamable HTTP, Bearer token). Each account makes its own
tokens under Settings → AI assistants (`rcmp_…`, shown once, revocable); a token works on that account's data only.
The older shared `RECOMP_MCP_TOKEN` still works and acts as the primary admin. With neither, the address answers 404.

38 tools: today's dashboard, a one-shot dinner-planning context, food day, library, saved meals, metrics, workouts,
exercise history, Mounjaro, hydration, supplements & medications, shopping list, pantry, weekly check-in and
settings, plus logging food, saved meals, metrics, hydration, supplements, shots, cardio and shopping items (or
generating the list), setting up supplements & medications, stocking the pantry from a receipt and using it up,
correcting or deleting a food entry, editing library foods and saved meals, and changing settings, targets and
workout exercises; and 5 coaching prompts (plan-dinner, weekly-review, gym-progression-check, prep-groceries,
stock-pantry). For an account without Mounjaro, its 2 tools are not listed and the instructions and prompts don't
mention it. Connect a client directly to the URL, or locally through the zero-dependency stdio bridge
`scripts/mcp-stdio.ts` (reads the token from `~/.config/recomp/production-secrets.env`). Setup, tools and client
configs: [docs/mcp.md](docs/mcp.md).

## Android app

`android/` is a Trusted Web Activity: a small native shell (default package `com.openrecomp.app`, configurable in
`android/twa.properties`) that opens your server full screen in Chrome (WebView fallback without Chrome). It loads the
live site, so web changes need no new APK.

- **Download:** `https://<your-host>/download/recomp.apk` (always the newest; `/download` redirects there).
  Signed-in only (signed out it redirects to `/login`; sent `private, no-store`), and linked only inside the app
  under Settings → Android App via `GET /api/app` (`android.latestUrl`), not on the login page.
  `/.well-known/assetlinks.json` stays public. Versioned files: `/download/recomp-<version>.apk`.
- **Build:** bump `versionCode`/`versionName` in `android/app/build.gradle.kts`, run `scripts/build-apk.sh`, and
  place the APK in `/data/apk/` on your volume (or publish via Releases). Details, signing key and install steps: [docs/android.md](docs/android.md).

## Promo film (/ad)

**`/ad`** is a 73-second interactive web film about Recomp: the idea (body recomposition), protein first,
A/B lifting, trends, and a day with the app (nothing about Mounjaro, on purpose). It is **public** (no sign-in, `noindex`) so it can be shared.
The page is a 1080×1920 stage animated from one clock by `static/ad/ad.js`, with a soundtrack synthesized in the
browser; the numbers on it are illustrative, not real data. If you render an MP4 (`node scripts/render-ad.ts`,
needs `chromium` and `ffmpeg`), "Save the video" automatically appears and serves `static/ad/recomp.mp4` with
`Range` support (206/416).

## Docker (Self-hosting)

```sh
cp .env.example .env             # set APP_PASSWORD_HASH, RECOMP_SECRET, RECOMP_URL
docker compose up -d --build     # builds locally, data in ./data, port 3070
```

In `.env` files write `APP_PASSWORD_HASH` with `:` instead of `$` (or escape each `$` as `$$`), because Compose expands `$` there.

## Deploying with Coolify (prebuilt image)

To build on your dev machine and deploy to Coolify without building on the VPS:

1. In Coolify: new resource → Docker Compose → this repo, compose file `docker-compose.prebuilt.yml`, set your domain,
   "Redirect HTTP to HTTPS" off if Cloudflare handles TLS.
2. Environment in Coolify: `RECOMP_URL`, `APP_PASSWORD_HASH` (mark **Is Literal** or use the `:` form),
   `RECOMP_SECRET`, `RECOMP_OWNER_*`, optional `RECOMP_NIGHTMAIL_*`, `RECOMP_ANDROID_PACKAGE` /
   `RECOMP_ANDROID_CERT_SHA256`, `RECOMP_ADMIN_TOKEN` / `RECOMP_HUB_SCHEMA`, and `RECOMP_TZ`. `RECOMP_IMAGE_TAG`
   is set by `scripts/deploy.sh`.
3. Create `.deploy.env` (gitignored) with `DEPLOY_SSH`, `DEPLOY_SSH_KEY`, `COOLIFY_URL`, `COOLIFY_TOKEN_FILE`,
   `COOLIFY_APP_UUID`, and `SITE_URL`.
4. Run `scripts/deploy.sh` — builds `recomp:<commit>`, sends only missing layers over SSH, points Coolify at the
   tag, waits for the rollout, and checks `/api/health`.

Everything lives in the `recomp-data` volume (`/data`): `users.db`, `recomp.db`, `users/*.db` and `photos/`. Back
up the whole volume (stop the container or use `sqlite3 .backup` for consistent copies); each account can also
download its own data with `GET /api/export?format=json`.

## Layout

```
src/server.ts        HTTP server and routing (auth, CSRF, static files, hub, Nightmail webhook)
src/routes/api.ts    the JSON API (see docs/api.md), incl. /api/me and the account admin /api/admin/users
src/routes/pages.ts  login/logout, invite and reset links, forgot password, SSO landing, app shell, /static
src/views/layout.ts  server-rendered HTML (login, invite, forgot-password pages, app shell)
src/accounts.ts      users.db: accounts, roles, Mounjaro flag, invite/reset tokens, MCP tokens, email log
src/mail.ts          Nightmail sending (invite and reset emails, one idempotent retry) and the webhook
src/supplements.ts   per-account supplements & medications: items, slots, daily ticks, history badges
src/reminders.ts     reminders as a notification: phones per account, what is due, empty Web Push (VAPID), once a minute
src/analytics.ts     pure functions: rolling weight, body composition, nudges, protein-gap solver,
                     progressive overload, Mounjaro correlation, weekly check-in
src/food.ts, workouts.ts, body.ts, shopping.ts, pantry.ts, dashboard.ts, settings.ts   data + domain logic
src/progress.ts      the Progress tab: fat against lean mass on measured days, weight, waist, every month
src/db.ts            per-account SQLite schema (numbered migrations), the AsyncLocalStorage database pool, helpers
src/seed.ts          a new account's data: neutral settings, Full Body A/B with videos and how-tos (no foods)
src/once.ts          Idempotency-Key: a POST sent again (its answer was lost) is not done twice
src/hub.ts           external admin hub status + SSO codes
src/mcp.ts           MCP server for AI assistants (POST /api/mcp, personal Bearer tokens; docs/mcp.md)
static/              the frontend (PWA, no build step): app.js (shell + router), js/ (api, dom, charts, timer,
                     supplements, outbox + gym-store + day-store for working without signal, meal-text: reads "2 eggs, 200 g skyr"),
                     js/views/ (one module per screen, admin.js for admins), app.css, sw.js,
                     manifest, icon, login.js, invite.js, forgot.js; js/groceries.js reads a shopping list and knows aisles
src/views/landing.ts public Open Recomp starter page (GET / while signed out; static/landing/)
src/views/ad.ts      the /ad interactive promo film (static/ad/: player, styles, music, og.png; scripts/render-ad.ts)
video/openrecomp.blood   Bloodshot film source for the landing page demo video (static/landing/demo.mp4)
src/android.ts       APK downloads + /.well-known/assetlinks.json; android/ the TWA project; downloads/ the APKs
scripts/             deploy.sh, hash-password.ts, build-apk.sh, mcp-stdio.ts (MCP stdio bridge), render-ad.ts
test/                node:test suites (accounts, analytics, android, api, auth, hub, mail, mcp, static)
```

Every account's food library, pantry and shopping list start empty: add your own foods in the app (star them as staples to have
"Smart list → Your staples" put them on the shopping list).
