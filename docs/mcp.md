# Recomp MCP server

Recomp speaks the [Model Context Protocol](https://modelcontextprotocol.io), so an AI assistant (T3 Code,
Claude Code, Claude Desktop, …) can read your live numbers — today's macros, food library, saved meals, shopping
list, workouts, biometrics, supplements & medications, Mounjaro status — and, when you ask, log meals, metrics,
supplements, shots, cardio or shopping items, set up supplements and medications, correct or delete a food entry, or
edit foods, recipes and settings, right from chat. "What should I make for dinner?" is one tool call, and five
built-in prompts (`plan-dinner`, `weekly-review`, `gym-progression-check`, `prep-groceries`, `stock-pantry`) package
the usual coaching workflows.

**Every token belongs to one account** and works on that account's data only (its own database): your assistant
never sees anyone else's food, photos or numbers.

- **Endpoint:** `POST https://<your-host>/api/mcp` (Streamable HTTP, stateless: one JSON-RPC message, or a
  batch, per POST, answered with `application/json`; no sessions, no SSE stream).
- **Auth:** `Authorization: Bearer <token>`, where the token is either
  - a **personal token** (`rcmp_…`) made in the app under Settings → AI assistants: one per assistant, shown once,
    stored only as its SHA-256, revocable there (at most 20 active per account). It acts as the account that made
    it, and stops working when it is revoked or the account is disabled; or
  - the legacy shared **`RECOMP_MCP_TOKEN`** from the server's environment, which acts as the **primary admin**
    (the owner), so existing single-user setups keep working unchanged.

  With no `RECOMP_MCP_TOKEN` and no personal token anywhere, the address answers **404**. A missing, wrong or
  revoked token answers **401**; 5 wrong tokens from one address lock it out for 10 minutes (**429**). The shared
  token is compared in constant time; personal tokens are looked up by hash. No session cookie is needed (or accepted) and the
  same-origin check of the app's API does not apply, because a cookie-less Bearer call cannot be forged by a web
  page. Every answer is `Cache-Control: no-store`.
- `GET` and `DELETE /api/mcp` answer **405** (`Allow: POST`). The service worker never touches `/api/*`.
- Protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` (the client's is echoed; otherwise
  `2025-03-26`). Methods: `initialize` (capabilities `tools` and `prompts`), `ping`, `tools/list`, `tools/call`,
  `prompts/list`, `prompts/get` (plus an empty `resources/list`); notifications get **202** with an empty body.
- Days are `YYYY-MM-DD`. Tools called without `date`/`hour` use **today and now in the account's time zone**
  (Settings → Account; new accounts get `RECOMP_TZ`, default `Europe/Amsterdam`), so "today" matches your day, not
  the server's UTC clock.
- **Mounjaro is per account** (an admin switches it on). For an account without it, `tools/list` leaves out
  `recomp_get_mounjaro` and `recomp_log_mounjaro` (calling them answers `isError` "Mounjaro tracking is not enabled
  for this account."), no tool description mentions it, `recomp_get_dinner_context` has no `mounjaro` block or
  appetite note, and the `initialize` instructions and the `plan-dinner`, `weekly-review` and
  `gym-progression-check` prompts are written without it. Shots already logged are kept.

## Setting it up

1. In the app, open **Settings → AI assistants**, give the token a label (e.g. "Claude Code on the laptop") and
   copy it: it is shown only once. The card also shows the endpoint URL. Make one token per assistant so you can
   revoke them separately.

   *(Legacy, owner only: a shared token in the server's environment still works:
   `openssl rand -hex 32` → `RECOMP_MCP_TOKEN` in Coolify, at least 32 characters, then redeploy.)*
2. Connect a client — either way below, with your token as `RECOMP_MCP_TOKEN`.

### A. Local stdio bridge (any MCP client that starts a command)

`scripts/mcp-stdio.ts` is a zero-dependency bridge: newline-delimited JSON-RPC on stdin/stdout, forwarded to
`<RECOMP_URL>/api/mcp`. It reads `RECOMP_URL` (default `http://localhost:3070`) and `RECOMP_MCP_TOKEN` (a
personal `rcmp_…` token or the shared one: the bridge only forwards it) from its environment, or else from
`~/.config/recomp/production-secrets.env` (`RECOMP_SECRETS_FILE` to use another file). It never prints the token; diagnostics go to stderr. Network or HTTP failures come back as JSON-RPC errors
for the request (with a hint: 401 = wrong or revoked token, 404 = no token configured on the server), so the client
never hangs. It exits when stdin closes.

```json
{
  "mcpServers": {
    "recomp": {
      "command": "node",
      "args": ["--disable-warning=ExperimentalWarning", "/path/to/openrecomp/scripts/mcp-stdio.ts"]
    }
  }
}
```

Claude Code: `claude mcp add recomp -- node --disable-warning=ExperimentalWarning /path/to/openrecomp/scripts/mcp-stdio.ts`

Quick check from a shell (prints JSON-RPC only):

```sh
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node --disable-warning=ExperimentalWarning scripts/mcp-stdio.ts
```

### B. Remote Streamable HTTP (clients that take a URL + header)

```json
{
  "mcpServers": {
    "recomp": {
      "type": "http",
      "url": "https://recomp.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${RECOMP_MCP_TOKEN}" }
    }
  }
}
```

Claude Code: `claude mcp add --transport http recomp https://recomp.example.com/api/mcp --header "Authorization: Bearer $RECOMP_MCP_TOKEN"`

Raw:

```sh
curl -sS https://recomp.example.com/api/mcp -H "Authorization: Bearer $RECOMP_MCP_TOKEN" \
  -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"recomp_get_today","arguments":{}}}'
```

## Tools

Results are `{ content: [{ type: "text", text: "<pretty JSON>" }] }` (and `recomp_get_photo` also includes an `{ type: "image", data: "<base64>", mimeType }` block). Bad input (a wrong date, an unknown food id,
an unknown argument) answers `isError: true` with `{ "error": "…" }` naming the field; an unknown tool name is a
JSON-RPC error `-32602`. There are **40 tools** (38 for an account without Mounjaro). Every tool has a JSON Schema
(`additionalProperties: false`) and annotations. The only
destructive tool is `recomp_delete_food_log` (one food entry); there is no other delete. Update tools change only
the fields given and refuse a call that changes nothing.

### Read (`readOnlyHint: true`)

| Tool | Arguments | What |
| --- | --- | --- |
| `recomp_get_today` | `date?`, `hour?` | The dashboard: targets, kcal/protein consumed + remaining + status, meal-slot totals, steps, the day's supplements & medications (ticked or not), nudges (incl. supplement reminders), Mounjaro day (`null` without Mounjaro), next workout + this week, latest weigh-in with 7-day average, body composition and target progress. |
| `recomp_get_dinner_context` | `date?`, `hour?` | One-shot meal planning: remaining protein/kcal budget (to target, min and max), Mounjaro day + expected appetite (only with Mounjaro on), under-eating warnings, today's log by slot, recent dinners, `favoriteDinners` (the dishes and single foods eaten most at dinner over 120 days), `pantry` (`items` soonest to expire first, `useSoon` within 2 days or past), top/high-protein/staple foods, the full library (compact), saved meals, unchecked shopping list, protein-gap combos, the day's `supplements`. |
| `recomp_get_food_day` | `date?` | Entries by slot, totals, targets, remaining, protein-gap combos, yesterday's totals. |
| `recomp_list_foods` | `query?`, `staplesOnly?` | The food library (per serving), most used first. |
| `recomp_list_saved_meals` | — | Saved meals with items and totals. |
| `recomp_get_metrics` | `range?` (`14d`/`30d`/`90d`/`all`, default `30d`), `date?` | Daily weight, 7-day average, waist, body fat, estimated lean/fat mass; all entries (steps, notes) and the supplements ticked per day; target progress. |
| `recomp_get_workouts` | `historyLimit?` (default 10) | Next A/B workout, active session, templates with previous sets, suggested weights and `readyToProgress`, this week, history. |
| `recomp_get_exercise_history` | `exerciseName`, `limit?` (1–100, default 20) | One exercise (case-insensitive) across completed sessions, oldest first: working sets (warm-ups left out), `topWeightKg`, `bestE1rmKg` (Epley, `weight × (1 + reps/30)`; a single is its own weight), `volumeKg`; plus all-time `bestWeightKg`, `bestE1rmKg` and `totalSessions`. `limit` keeps the latest sessions. |
| `recomp_get_mounjaro` | `date?` | Shots, days since the last one, next due, Day 0–6 kcal/protein averages. *Mounjaro accounts only.* |
| `recomp_get_supplements` | `date?`, `includeArchived?` (default false) | The account's own supplements and medications: `items` (dose, kind `supplement`/`medication`, schedule `daily`/`am_pm`/`custom`, slots with reminder hours), `day` (each slot ticked or not on `date`), `archived` (when asked) and the `presets`. Ids are used by the two tools below. |
| `recomp_get_hydration` | `date?` | Daily fluids: total ml, goal, remaining, breakdown by drink type (`water`, `coffee`, `coke_zero`, `tea`, `sparkling_water`, `electrolytes`, `other`), entries, and 7-day average. |
| `recomp_get_shopping_list` | `includeChecked?` (default false) | The list by aisle. |
| `recomp_get_pantry` | `location?` (`fridge`/`freezer`/`cupboard`) | What's at home: items with count, pack size, best-before day, `daysLeft` and `status` (`expired`/`use_soon`/`ok`/`no_date`), soonest first, by location, plus `useSoon`. |
| `recomp_get_weekly_checkin` | `date?` | 7 days vs the 7 before: weight, kcal, protein, workouts X/3, waist, steps, highlights. |
| `recomp_get_settings` | — | Profile, baseline (with lean/fat mass), macro ranges, low-kcal floor, target milestones, step/workout goals, progression increments, hydration goal, time zone. (Supplements: `recomp_get_supplements`.) |
| `recomp_list_photos` | `pose?` (`front`/`side`/`back`/`other`), `limit?` (1–100, default 50) | Saved progress photo metadata (`id`, `logDate`, `pose`, `mimeType`, `notes`, `createdAt`), newest first. |
| `recomp_get_photo` | `id` | One progress photo's metadata plus the image itself as an MCP `image` content block (base64 + `mimeType`). Per-account isolated. |

### Write (`readOnlyHint: false`, `destructiveHint: false`)

| Tool | Arguments | What |
| --- | --- | --- |
| `recomp_log_food` | `mealSlot`, `label` or `foodId`, `servings?`, per-serving `kcal`/`proteinG`/`carbsG`/`fatG`, `date?`, `saveToLibrary?` (default true), `category?`, `servingLabel?` | Log an entry; a new label is learned into the library. Returns the entry and the day's totals/remaining. |
| `recomp_log_saved_meal` | `savedMealId`, `mealSlot?`, `servings?` (scale), `date?` | Log all items of a saved meal. |
| `recomp_add_food` | `name`, `kcal`, `proteinG`, `carbsG?`, `fatG?`, `category?`, `servingLabel?`, `servingGrams?`, `isStaple?` | Add a library food. |
| `recomp_create_saved_meal` | `name`, `items[]` (`foodId` and/or `label` + per-serving macros, `servings`), `defaultSlot?`, `notes?` | Create a recipe. |
| `recomp_log_metrics` | `date?`, `weightKg?`, `waistCm?`, `bodyFatPct?`, `steps?`, `notes?` | Upsert a day's biometrics (idempotent; only given fields change, `null` clears a number). The old supplement booleans (`creatineAm`, `magnesium`, …) are gone: an unknown argument is an error; tick supplements with `recomp_log_supplement`. |
| `recomp_log_supplement` | `supplementId` or `name` (case-insensitive), `slot?` (label, e.g. `AM`) or `slotId?`, `taken?` (default true; false unticks), `date?` | Tick a supplement or medication for a day (idempotent). An item with several slots needs `slot`/`slotId`; an unknown name lists the known ones. Returns `{ date, item, day }`. |
| `recomp_manage_supplement` | `action` (`create`/`update`/`archive`/`restore`); create: `name`, `kind?`, `doseAmount?`, `doseUnit?`, `schedule?` (`daily` → "Daily", `am_pm` → "AM" + "PM", `custom` → give `slots`), `remindAfterHour?` (0–23), `slots?` (`[{ label, remindAfterHour? }]`, ≤ 8), `notes?`; update: `supplementId` (or `name`, then `newName` renames) + the fields to change; archive/restore: `supplementId` or `name` | Set up the account's supplements and medications. `slots` sets them exactly (history of a dropped slot is kept). Archive takes an item off the daily list, keeping its history; restore brings it back. Returns `{ supplement }`. |
| `recomp_log_mounjaro` | `doseMg`, `injectedAt?`, `site?`, `appetiteScore?` 1–5, `sideEffectScore?` 1–5, `notes?` | Log a shot. *Mounjaro accounts only.* |
| `recomp_add_shopping_items` | `items: [{ name, category?, quantity? }]` (1–50) | Add to the list; an existing name is reused and unchecked (idempotent). |
| `recomp_toggle_shopping_item` | `id`, `checked?` (default true) | Check or uncheck an item. |
| `recomp_add_pantry_items` | `items: [{ name, count?, size?, location?, category?, boughtOn?, expiresOn? }]` (1–100) | Stock the pantry, e.g. from a receipt Claude has read (the description tells it what to skip and how to estimate best-before days). All or nothing; the same name + size + location tops up the existing item (counts add, earliest date kept). Returns `added`, `merged`, the items and the new total. |
| `recomp_use_pantry_item` | `id`, `amount?` (default 1), `addToShoppingList?` | Take food out; the last one removes the item and can put it on the shopping list. Returns `{ item \| null, usedUp, name, shoppingItem }`. |
| `recomp_update_pantry_item` | `id`, any of `name`, `count`, `size`, `location`, `category`, `boughtOn`, `expiresOn` (`null` clears) | Correct an item (idempotent). |
| `recomp_update_settings` | any field of `recomp_get_settings` (except `updatedAt`, `baselineComposition`, `timeZone`), same bounds as the Settings screen | Change only the fields given (idempotent). Returns `changed` (from → to), `warnings` (a target outside its own Min/Max) and the new settings. The former supplement settings (`creatineMode`, `magnesiumMg`, `electrolytesEnabled`, `vitaminD3Enabled`) are unknown arguments now (use `recomp_manage_supplement`); Mounjaro on/off and the time zone are account settings, not changeable here. |
| `recomp_update_exercise` | `exerciseId`, any of `name`, `targetSets`, `repMin`, `repMax`, `restSeconds`, `notes`, `videoUrl`, `howTo` (steps array or one per line), `incrementKg` (`null` = auto), `sortOrder` | Edit a template exercise (idempotent). A rename swaps the exercise; open sets of a workout in progress follow it. Returns the exercise and the template's line-up. |
| `recomp_add_exercise` | `templateCode` or `templateId`, `name`, same fields as above | Add an exercise to a template (default 3 × 8–12, 90 s). |
| `recomp_update_food_log` | `id`, any of `mealSlot`, `label`, `servings`, per-serving `kcal`/`proteinG`/`carbsG`/`fatG`, `date` | Correct an entry (idempotent). Changing only `servings` rescales from the entry's own per-serving macros; `date` moves it. Returns `{ entry, day }` (the day's totals and remaining), plus `previousDay` when moved. |
| `recomp_update_food` | `foodId`, any of `name`, `category`, `servingLabel`, `servingGrams` (`null` clears), per-serving macros, `isStaple` | Edit a library food (idempotent; names stay unique). Logged entries keep their macros. Returns `{ food }`. |
| `recomp_update_saved_meal` | `savedMealId`, any of `name`, `defaultSlot`, `notes`, `items[]` (as in `recomp_create_saved_meal`) | Edit a recipe (idempotent); `items` replaces the whole ingredient list. Returns `{ savedMeal }` with new totals. |
| `recomp_log_cardio` | `phase` (`warmup`/`post`), `modality` (`incline_treadmill`/`stationary_bike`/`other`), `durationMin`, `speedKmh?`, `inclinePct?`, `resistance?`, `notes?`, `sessionId?`, `date?`, `createSession?` | Log a cardio block on `sessionId`, else the workout in progress (when `date` is not given or matches it), else the latest session on `date` (default today). With none, it fails unless `createSession: true`, which makes an empty completed "Cardio" session for the day (it counts towards the weekly workouts) — in one transaction with the cardio. Returns `{ cardio, attachedTo: given/active/latest_on_date/created, session, sessionCardio }`. |
| `recomp_generate_shopping_list` | `sources[]` (`staples`, `frequent`, `saved_meals`), `limit?` (frequent foods, 1–50, default 10), `savedMealIds?` (needs `saved_meals`) | Fill the list in one call (idempotent: names already on it are reused). Returns `added`, `addedItems`, `remaining` and the unchecked list by aisle. |
| `recomp_log_hydration` | `drinkType` (`water`/`coffee`/`coke_zero`/`tea`/`sparkling_water`/`electrolytes`/`other`), `amountMl` (1–3000), `label?`, `date?` | Log a drink and return `{ entry, day }` (updated daily hydration summary). |

### Delete (`destructiveHint: true`)

| Tool | Arguments | What |
| --- | --- | --- |
| `recomp_delete_food_log` | `id` | Remove one food entry (logged by mistake or twice). Not idempotent: a second call answers "no such log entry". Returns `{ deleted: true, id, entry, day }` — `entry` is what was removed, so it can be logged again. |

## Prompts

`prompts/list` offers five ready-made coaching workflows; `prompts/get` with `{ name, arguments? }` returns one user
message that tells the assistant which tools to call and how to answer. Arguments are optional strings; a
missing `date` resolves to today in the account's time zone and is written into the message. Prompts are rendered per
account: without Mounjaro they don't mention it. An unknown prompt or argument, a
non-string value, or a malformed date is a JSON-RPC error `-32602`.

| Prompt | Arguments | What it asks for |
| --- | --- | --- |
| `plan-dinner` | `date?` | Call `recomp_get_dinner_context`; propose 2–3 high-protein dinners (portions + macros) that fit the remaining protein/kcal budget (and, with Mounjaro on, the appetite window), built around favourite dinners, saved meals and the pantry (use-soon first); log only once the user picks, then offer to take the used food out of the pantry and to save a new favourite as a saved meal. |
| `weekly-review` | `date?` (last day of the week) | Call `recomp_get_weekly_checkin`, `recomp_get_metrics` (30d), `recomp_get_workouts` (and `recomp_get_mounjaro` with Mounjaro on); a concise review of weight trend and rate, body composition, intake, training, the shot cycle (with Mounjaro on), and 1–3 focus points. |
| `gym-progression-check` | `exerciseName?` | Review `recomp_get_workouts` (and `recomp_get_exercise_history`) under double progression: ready to progress (with the new weight), progressing, or stalling (with one fix). Program changes only on request. |
| `stock-pantry` | — | Read an attached supermarket receipt (paper photo, or a screenshot / PDF of a digital one such as the Jumbo app's) into `recomp_add_pantry_items` in one call, then show the result per location and anything skipped. |
| `prep-groceries` | — | Check staples (`recomp_list_foods`), `recomp_list_saved_meals` and `recomp_get_shopping_list`; suggest additions for a week of protein, then, once agreed, `recomp_generate_shopping_list` / `recomp_add_shopping_items`. |

## Code

- `src/mcp.ts` — tool and prompt definitions (thin wrappers around `food.ts`, `body.ts`, `workouts.ts`, `shopping.ts`, `pantry.ts`,
  `supplements.ts`, `dashboard.ts`, `settings.ts`), JSON-RPC dispatch, and the `/api/mcp` handler (mounted in
  `src/server.ts` before the cookie/CSRF checks). The handler resolves the Bearer token to an account
  (`resolveMcpToken` in `src/accounts.ts`) and runs the call inside that account's database (`runWithUserDb`).
- `scripts/mcp-stdio.ts` — the stdio bridge.
- `test/mcp.test.ts` — auth, protocol, every tool (reads, writes showing up in reads, corrections and the delete,
  validation errors), prompts, and the bridge end to end. `test/accounts.test.ts` covers personal tokens (isolation,
  revoking) and the Mounjaro-off tool list, descriptions, instructions and prompts.
