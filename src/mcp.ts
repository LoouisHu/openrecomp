/*
 * Recomp as an MCP server (Model Context Protocol), so an AI assistant can read the day's numbers and log things
 * from chat. Streamable HTTP, stateless: every JSON-RPC message is one POST /api/mcp answered with plain JSON (no
 * sessions, no SSE stream). Protected by a Bearer token: a personal token (Settings → AI assistants, users.db
 * mcp_tokens) works on that account's data; the legacy RECOMP_MCP_TOKEN on the primary admin's. With neither
 * configured, the address answers 404.
 * Every tool is a thin wrapper around the same domain functions the app's JSON API uses. See docs/mcp.md.
 */
import fs from 'node:fs';
import { multiDayCheck, rankProteinFoods, sortLibrary } from './analytics.ts';
import { type FeatureKey, mcpEnabled, resolveMcpToken } from './accounts.ts';
import { bearer, clearFailures, lockedFor, recordFailure } from './auth.ts';
import * as body from './body.ts';
import { config } from './config.ts';
import { checkin, dashboard } from './dashboard.ts';
import { featureOn, mounjaroOn, runWithUserDb, tx } from './db.ts';
import * as food from './food.ts';
import * as googleHealth from './google-health.ts';
import * as hydration from './hydration.ts';
import { badRequest, bool, clientIp, day, has, HttpError, int, json, notFound, oneOf, readBody, send, str, type Req, type Res } from './http.ts';
import { baselineComposition, FIELDS as SETTINGS_FIELDS, getSettings, updateSettings, type FieldSpec, type Settings } from './settings.ts';
import * as pantry from './pantry.ts';
import * as shopping from './shopping.ts';
import * as supplements from './supplements.ts';
import { addDays, currentTimeZone, localDay, localHour } from './time.ts';
import * as workouts from './workouts.ts';

export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const MAX_BODY = 512 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store' };

/* ================================================================================================================
 * Tool definitions
 * ============================================================================================================== */

type Args = Record<string, unknown>;
type JsonSchema = Record<string, unknown>;
type ContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
const RAW_CONTENT = Symbol('mcpRawContent');
type RawContentResult = { [RAW_CONTENT]: ContentBlock[] };
const rawContent = (content: ContentBlock[]): RawContentResult => ({ [RAW_CONTENT]: content });
const isRawContent = (v: unknown): v is RawContentResult => !!v && typeof v === 'object' && RAW_CONTENT in v;
type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
  run: (args: Args) => unknown;
  /** Only for accounts with Mounjaro tracking on (hidden from tools/list and refused otherwise). */
  mounjaroOnly?: boolean;
  /** The description for accounts without Mounjaro tracking, when the usual one mentions it. */
  plainDescription?: string;
};

const r1 = (n: number) => Math.round(n * 10) / 10;

/* ---------------- argument helpers (bad input throws a 400 HttpError → isError: true) ---------------- */

/** `date` or the user's today (RECOMP_TZ). */
const dateArg = (a: Args, key = 'date') => (a[key] == null || a[key] === '' ? localDay() : day(a[key], key));
/** `hour` or the user's current hour (RECOMP_TZ). */
const hourArg = (a: Args) => (a.hour == null || a.hour === '' ? localHour() : int(a.hour, 'hour', { min: 0, max: 23 }));
const boolArg = (a: Args, key: string, fallback: boolean) => (a[key] == null ? fallback : bool(a[key], key));
const idArg = (a: Args, key: string) => int(a[key], key, { min: 1 });

/* ---------------- schema helpers ---------------- */

const S = {
  date: (what = 'Day') => ({ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: `${what} as YYYY-MM-DD. Default: today in the user's time zone.` }),
  hour: { type: 'integer', minimum: 0, maximum: 23, description: "The user's local hour (0–23), for time-of-day nudges. Default: now in the user's time zone." },
  slot: { type: 'string', enum: [...food.MEAL_SLOTS] },
  macro: (what: string, max = 1000) => ({ type: 'number', minimum: 0, maximum: max, description: what }),
};
const obj = (properties: Record<string, unknown>, required: string[] = []): JsonSchema => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const WRITE = (idempotent: boolean) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: idempotent }) as const;

function tool(
  name: string,
  title: string,
  hints: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean },
  description: string,
  inputSchema: JsonSchema,
  run: (a: Args) => unknown,
  extra: { mounjaroOnly?: boolean; plainDescription?: string } = {},
): Tool {
  return { name, title, description, inputSchema, annotations: { title, ...hints, openWorldHint: false }, run, ...extra };
}

/* ---------------- shared views ---------------- */

const compactFood = (f: food.Food) => ({
  id: f.id,
  name: f.name,
  category: f.category,
  servingLabel: f.servingLabel,
  servingGrams: f.servingGrams,
  kcal: f.kcal,
  proteinG: f.proteinG,
  carbsG: f.carbsG,
  fatG: f.fatG,
  isStaple: f.isStaple,
  useCount: f.useCount,
  lastUsedAt: f.lastUsedAt,
});
const compactPantry = (p: pantry.PantryItem) => ({ id: p.id, name: p.name, count: p.count, size: p.size, location: p.location, category: p.category, expiresOn: p.expiresOn, daysLeft: p.daysLeft, status: p.status });
const compactLog = (l: food.FoodLog) => ({ id: l.id, label: l.label, servings: l.servings, kcal: l.kcal, proteinG: l.proteinG, carbsG: l.carbsG, fatG: l.fatG, foodId: l.foodId, savedMealId: l.savedMealId });

const compactDaySupplement = (x: supplements.DaySupplement) => ({ id: x.id, name: x.name, kind: x.kind, dose: x.dose, active: x.active, slots: x.slots.map((sl) => ({ id: sl.id, label: sl.label, taken: sl.taken, remindAfterHour: sl.remindAfterHour })) });

/* ---------------- supplements & medications ---------------- */

/** An item by supplementId, or by name (case-insensitive). */
function supplementArg(a: Args): supplements.Supplement {
  if (a.supplementId != null) return supplements.getSupplement(idArg(a, 'supplementId'));
  const name = str(a.name, 'name', 80);
  if (!name) throw badRequest('give supplementId or name');
  const found = supplements.findSupplementByName(name);
  if (!found) {
    const known = supplements.listSupplements().map((x) => x.name);
    throw badRequest(`no supplement or medication named "${name}"${known.length ? `; known: ${known.join(', ')}` : '; add it first with recomp_manage_supplement'}`);
  }
  return found;
}

function logSupplement(a: Args) {
  const date = dateArg(a);
  const sup = supplementArg(a);
  let slotId: number | null = null;
  if (a.slotId != null) slotId = idArg(a, 'slotId');
  else if (a.slot != null && a.slot !== '') {
    const label = str(a.slot, 'slot', 30);
    const slot = sup.slots.find((x) => x.label.toLowerCase() === label.toLowerCase());
    if (!slot) throw badRequest(`${sup.name} has no slot "${label}"; its slots: ${sup.slots.map((x) => x.label).join(', ')}`);
    slotId = slot.id;
  }
  const taken = boolArg(a, 'taken', true);
  const item = supplements.setSupplementTaken(date, sup.id, slotId, taken);
  return { date, item: compactDaySupplement(item), day: supplements.daySupplements(date).map(compactDaySupplement) };
}

function manageSupplement(a: Args) {
  const action = oneOf(a.action, 'action', ['create', 'update', 'archive', 'restore'] as const);
  const { action: _a, supplementId: _id, ...fields } = a;
  if (action === 'create') return { supplement: supplements.createSupplement(fields) };
  const sup = a.supplementId != null ? supplements.getSupplement(idArg(a, 'supplementId')) : supplementArg({ name: a.name });
  if (action === 'archive') return { supplement: supplements.archiveSupplement(sup.id) };
  if (action === 'restore') return { supplement: supplements.restoreSupplement(sup.id) };
  // Update: with supplementId, `name` renames; without it, `name` picked the item, so a rename goes in `newName`.
  const patch: Args = { ...fields };
  if (a.supplementId == null) delete patch.name;
  if (patch.newName != null) patch.name = patch.newName;
  delete patch.newName;
  if (!Object.keys(patch).length) throw badRequest('give at least one field to change');
  return { supplement: supplements.updateSupplement(sup.id, patch) };
}

const SUPPLEMENT_SLOT_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: supplements.MAX_SLOTS,
  items: obj({ id: { type: 'integer', minimum: 1, description: 'An existing slot to keep (renamed if label differs).' }, label: { type: 'string', maxLength: 30 }, remindAfterHour: { type: ['integer', 'null'], minimum: 0, maximum: 23 } }, ['label']),
  description: 'The daily slots exactly, e.g. [{ "label": "Morning" }, { "label": "Bedtime", "remindAfterHour": 21 }]. Slots left out are retired (their history stays).',
};

/** Where the day stands against the targets, after a write. */
function dayStatus(date: string) {
  const s = getSettings();
  const totals = food.dayTotals(date);
  return { date, totals, remaining: { kcal: Math.round(s.kcalTarget - totals.kcal), proteinG: r1(s.proteinTarget - totals.proteinG) }, targets: { kcalTarget: s.kcalTarget, proteinTarget: s.proteinTarget } };
}

function today(a: Args) {
  const date = dateArg(a);
  const hour = hourArg(a);
  const { firstDay: _firstDay, ...d } = dashboard(date, '14d', hour);
  // The chart series is for drawing; the assistant gets the latest numbers (with the 7-day average) instead.
  const { series: _series, pace: _pace, ...bodyNow } = d.body;
  const quickAdd = d.quickAdd.map(({ servings: _servings, ...f }) => f);
  // The one-tap drinks are buttons for the page.
  const { quick: _quick, ...hydrationNow } = d.hydration;
  return { timeZone: currentTimeZone(), ...d, body: bodyNow, quickAdd, hydration: hydrationNow };
}

function dinnerContext(a: Args) {
  const date = dateArg(a);
  const hour = hourArg(a);
  const now = Date.now();
  const s = getSettings();
  const logs = food.logsForDay(date);
  const totals = food.totalsOf(logs);
  const foods = food.listFoods();
  const library = sortLibrary(foods, now);
  const mjOn = mounjaroOn();
  const mj = mjOn ? body.mounjaroStatus(date) : null;
  const previousDays = food.intakeByDay(addDays(date, -3), addDays(date, -1));
  const under = multiDayCheck(date, previousDays, s);
  const nudges = dashboard(date, '14d', hour, now).nudges;
  const gap = food.proteinGap(date, now);
  const since = mj?.daysSinceLastShot ?? null;
  const appetite =
    !mj
      ? null
      : since == null
      ? 'No Mounjaro shot logged.'
      : since <= 2
        ? `Mounjaro day ${since}: appetite is usually at its lowest. Favour easy, protein-dense, not-too-large meals.`
        : since <= 4
          ? `Mounjaro day ${since}: appetite usually returning.`
          : `Mounjaro day ${since}: appetite usually close to normal${since >= 7 ? ' (a shot is due)' : ''}.`;
  // What dinner was on the last week's days, to avoid repeating the same thing every night.
  const recentDinners = [1, 2, 3, 4, 5, 6, 7]
    .map((i) => addDays(date, -i))
    .map((d) => ({ date: d, items: food.logsForDay(d).filter((l) => l.mealSlot === 'dinner').map((l) => l.label) }))
    .filter((d) => d.items.length);
  const shop = shopping.listShopping();
  const stock = pantry.listPantry(date);
  return {
    date,
    hour,
    timeZone: currentTimeZone(),
    budget: {
      consumed: totals,
      targets: { kcalMin: s.kcalMin, kcalTarget: s.kcalTarget, kcalMax: s.kcalMax, proteinMin: s.proteinMin, proteinTarget: s.proteinTarget, proteinMax: s.proteinMax, lowKcalThreshold: s.lowKcalThreshold },
      remaining: {
        proteinG: r1(Math.max(0, s.proteinTarget - totals.proteinG)),
        proteinToMinG: r1(Math.max(0, s.proteinMin - totals.proteinG)),
        kcal: Math.round(s.kcalTarget - totals.kcal),
        kcalToMin: Math.max(0, Math.round(s.kcalMin - totals.kcal)),
        kcalToMax: Math.round(s.kcalMax - totals.kcal),
      },
      kcalStatus: totals.kcal < s.kcalMin ? 'under' : totals.kcal > s.kcalMax ? 'over' : 'in_range',
      proteinStatus: totals.proteinG < s.proteinMin ? 'under' : totals.proteinG > s.proteinMax ? 'over' : 'in_range',
    },
    ...(mj
      ? {
          mounjaro: {
            daysSinceLastShot: since,
            dayLabel: mj.dayLabel,
            lastShot: mj.lastShot ? { injectedAt: mj.lastShot.injectedAt, doseMg: mj.lastShot.doseMg, appetiteScore: mj.lastShot.appetiteScore, sideEffectScore: mj.lastShot.sideEffectScore } : null,
            nextShotDue: mj.nextShotDue,
            appetite,
          },
        }
      : {}),
    underEating: { ...under, warning: under.flagged ? `${under.underDays} of the last ${under.checkedDays} logged days were below the floors (${s.lowKcalThreshold} kcal / ${s.proteinMin} g protein): make dinner substantial and protein-first.` : null },
    warnings: nudges.filter((n) => n.level === 'alert' || n.level === 'warn').map((n) => ({ id: n.id, level: n.level, title: n.title, message: n.message })),
    loggedToday: food.groupBySlot(logs).map((g) => ({ slot: g.slot, totals: g.totals, entries: g.entries.map(compactLog) })),
    recentDinners,
    favoriteDinners: food.favoriteDinners(date),
    pantry: {
      useSoon: stock.useSoon.map(compactPantry),
      items: stock.items.map(compactPantry),
    },
    topFoods: library.slice(0, 12).map((f) => ({ ...compactFood(f), score: f.score })),
    highProteinFoods: rankProteinFoods(foods, now, 10).map(compactFood),
    staples: foods.filter((f) => f.isStaple).map(compactFood),
    library: library.map(compactFood),
    savedMeals: food.listSavedMeals().map((m) => ({ id: m.id, name: m.name, defaultSlot: m.defaultSlot, notes: m.notes, useCount: m.useCount, totals: m.totals, items: m.items.map((i) => ({ label: i.label, servings: i.servings, kcal: i.kcal, proteinG: i.proteinG })) })),
    shoppingList: shop.items.filter((i) => !i.checked).map((i) => ({ id: i.id, name: i.name, category: i.category, quantity: i.quantity })),
    proteinGapCombos: gap.combos,
    supplements: supplements.daySupplements(date).map(compactDaySupplement),
  };
}

/* ---------------- the tools ---------------- */

/* ---------------- settings ---------------- */

/** JSON Schema for one settings field, from the same bounds the app's PATCH /api/settings checks. */
function settingSchema(spec: FieldSpec): JsonSchema {
  if (spec.kind === 'bool') return { type: 'boolean' };
  if (spec.kind === 'enum') return { type: 'string', enum: spec.values };
  if (spec.kind === 'day') return { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD; null clears.' };
  if (spec.kind === 'str') return { type: 'string', maxLength: spec.maxLen, description: `Default "${spec.fallback}".` };
  return { type: spec.nullable ? [spec.kind === 'int' ? 'integer' : 'number', 'null'] : spec.kind === 'int' ? 'integer' : 'number', minimum: spec.min, maximum: spec.max };
}

/** Each target with its range: [target, min, max]. A target outside its own range is almost always a mistake. */
const SETTING_RANGES: [keyof Settings, keyof Settings, keyof Settings][] = [
  ['kcalTarget', 'kcalMin', 'kcalMax'],
  ['proteinTarget', 'proteinMin', 'proteinMax'],
  ['stepsGoal', 'stepsRangeMin', 'stepsRangeMax'],
  ['targetWeightKg', 'targetWeightMin', 'targetWeightMax'],
  ['targetBodyFatPct', 'targetBodyFatMin', 'targetBodyFatMax'],
  ['targetLeanMassKg', 'targetLeanMassMin', 'targetLeanMassMax'],
  ['targetWaistDeltaCm', 'targetWaistDeltaMin', 'targetWaistDeltaMax'],
];

function settingsUpdate(a: Args) {
  const keys = Object.keys(a);
  if (!keys.length) throw badRequest('give at least one setting to change');
  const before = getSettings();
  const after = updateSettings(a);
  const changed: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of keys as (keyof Settings)[]) if (before[k] !== after[k]) changed[k] = { from: before[k], to: after[k] };
  const warnings = SETTING_RANGES.filter(([t, lo, hi]) => (after[t] as number) < (after[lo] as number) || (after[t] as number) > (after[hi] as number)).map(
    ([t, lo, hi]) => `${t} (${after[t]}) is outside its range ${lo}–${hi} (${after[lo]}–${after[hi]}); move the range too.`,
  );
  return { changed, warnings, settings: { ...after, baselineComposition: baselineComposition(after), timeZone: currentTimeZone() } };
}

/* ---------------- workout template exercises ---------------- */

const EXERCISE_PROPS = {
  name: { type: 'string', maxLength: 80, description: 'Exercise name. Renaming swaps the exercise: history (previous sets, suggested weight) is by name, and the not-yet-done sets of a workout in progress follow the new name.' },
  targetSets: { type: 'integer', minimum: 1, maximum: 10 },
  repMin: { type: 'integer', minimum: 1, maximum: 100, description: 'Bottom of the rep range (double progression: add weight once every set reaches repMax).' },
  repMax: { type: 'integer', minimum: 1, maximum: 100 },
  restSeconds: { type: 'integer', minimum: 0, maximum: 900 },
  notes: { type: 'string', maxLength: 300, description: 'Short cue shown under the name, e.g. "Weight per dumbbell."' },
  videoUrl: { type: 'string', maxLength: 500, description: "Demo video link (YouTube plays inside the app); '' clears." },
  howTo: {
    anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'array', items: { type: 'string', maxLength: 300 }, maxItems: 20 }],
    description: 'Setup and execution steps: an array of steps, or one string with a step per line.',
  },
  incrementKg: { type: ['number', 'null'], minimum: 0.25, maximum: 40, description: 'Weight step when progressing; null = automatic (2.5 kg upper body, 5 kg legs).' },
  sortOrder: { type: 'integer', minimum: 0, maximum: 1000, description: 'Position in the template (0 = first).' },
};

/** The tool arguments as the app's exercise API takes them (howTo steps joined, one per line). */
function exerciseBody(a: Args): Record<string, unknown> {
  const b: Record<string, unknown> = { ...a };
  delete b.exerciseId;
  delete b.templateId;
  delete b.templateCode;
  if (Array.isArray(b.howTo)) b.howTo = b.howTo.map((x) => String(x).trim()).filter(Boolean).join('\n');
  return b;
}

/** A template by id or code (case-insensitive). */
function templateArg(a: Args) {
  if (a.templateId != null) return workouts.getTemplate(idArg(a, 'templateId'));
  const code = str(a.templateCode, 'templateCode', 12, true);
  const t = workouts.listTemplates().find((x) => x.code.toLowerCase() === code.toLowerCase());
  if (!t) throw badRequest(`no template with code "${code}"`);
  return t;
}

/** The exercise as the assistant needs it after a change. */
const exerciseView = (e: workouts.TemplateExercise) => {
  const t = workouts.getTemplate(e.templateId);
  return { exercise: e, template: { id: t.id, code: t.code, name: t.name, exercises: t.exercises.map((x) => ({ id: x.id, name: x.name, sets: x.targetSets, reps: `${x.repMin}–${x.repMax}`, restSeconds: x.restSeconds })) } };
};

/* ---------------- food edits ---------------- */

/** Saved-meal ingredients, as recomp_create_saved_meal and recomp_update_saved_meal take them. */
const MEAL_ITEMS = {
  type: 'array',
  minItems: 1,
  maxItems: 50,
  items: obj({
    foodId: { type: 'integer', minimum: 1 },
    label: { type: 'string', maxLength: 120 },
    servings: { type: 'number', minimum: 0.05, maximum: 50, description: 'Default 1.' },
    kcal: S.macro('kcal per serving', 10_000),
    proteinG: S.macro('Protein grams per serving', 10_000),
    carbsG: S.macro('Carb grams per serving', 10_000),
    fatG: S.macro('Fat grams per serving', 10_000),
  }),
};

/** The fields of `a` other than `idKey`; at least one is required for an update. */
function changes(a: Args, idKey: string): Args {
  const { [idKey]: _id, ...rest } = a;
  if (!Object.keys(rest).length) throw badRequest(`give at least one field to change besides ${idKey}`);
  return rest;
}

function updateFoodLog(a: Args) {
  const id = idArg(a, 'id');
  const before = food.getLog(id);
  const entry = food.updateLog(id, changes(a, 'id'));
  // Moved to another day: show both days.
  return { entry, day: dayStatus(entry.logDate), ...(before.logDate !== entry.logDate ? { previousDay: dayStatus(before.logDate) } : {}) };
}

function deleteFoodLog(a: Args) {
  const id = idArg(a, 'id');
  const entry = food.getLog(id);
  food.deleteLog(id);
  return { deleted: true, id, entry: { ...compactLog(entry), logDate: entry.logDate, mealSlot: entry.mealSlot }, day: dayStatus(entry.logDate) };
}

/* ---------------- workout history and cardio ---------------- */

/** The session cardio goes on: the given one, the workout in progress, the latest on the day, or a new (completed) one. */
function cardioSession(a: Args): { session: workouts.Session; attachedTo: 'given' | 'active' | 'latest_on_date' | 'created' } {
  if (a.sessionId != null) return { session: workouts.getSessionRow(idArg(a, 'sessionId')), attachedTo: 'given' };
  const date = dateArg(a);
  const active = workouts.activeSessionRow();
  if (active && (a.date == null || a.date === '' || active.sessionDate === date)) return { session: active, attachedTo: 'active' };
  const latest = workouts.latestSessionOn(date);
  if (latest) return { session: latest, attachedTo: 'latest_on_date' };
  if (!boolArg(a, 'createSession', false)) throw badRequest(`no workout in progress and no workout session on ${date}; give sessionId, or createSession: true to log standalone cardio`);
  if (active) throw new HttpError(409, 'a workout is in progress on another day; finish it first, or give its sessionId', { activeSessionId: active.id });
  return { session: workouts.createCardioSession(date), attachedTo: 'created' };
}

function logCardio(a: Args) {
  for (const k of ['phase', 'modality', 'durationMin']) if (a[k] == null) throw badRequest(`${k} is required`);
  // One transaction: a session created for this cardio is rolled back if the cardio itself is refused.
  const { session, attachedTo, cardio } = tx(() => {
    const at = cardioSession(a);
    return { ...at, cardio: workouts.addCardio(at.session.id, { phase: a.phase, modality: a.modality, durationMin: a.durationMin, speedKmh: a.speedKmh, inclinePct: a.inclinePct, resistance: a.resistance, notes: a.notes }) };
  });
  const entries = workouts.sessionDetail(session.id).cardio;
  return {
    cardio,
    attachedTo,
    session: { id: session.id, date: session.sessionDate, templateCode: session.templateCode, templateName: session.templateName, completed: session.completedAt != null },
    sessionCardio: { entries: entries.length, totalMin: r1(entries.reduce((t, c) => t + c.durationMin, 0)) },
  };
}

/* ---------------- shopping ---------------- */

function generateShopping(a: Args) {
  if (!Array.isArray(a.sources) || !a.sources.length) throw badRequest('sources must be a non-empty list of staples, frequent, saved_meals');
  let savedMealIds: number[] | undefined;
  if (a.savedMealIds != null) {
    if (!Array.isArray(a.savedMealIds)) throw badRequest('savedMealIds must be a list of saved meal ids');
    savedMealIds = a.savedMealIds.map((x, i) => int(x, `savedMealIds[${i}]`, { min: 1 }));
    for (const id of savedMealIds) food.getSavedMeal(id);
    if (!a.sources.includes('saved_meals')) throw badRequest('savedMealIds needs "saved_meals" in sources');
  }
  const r = shopping.generate({ sources: a.sources, ...(has(a, 'limit') ? { limit: a.limit } : {}), ...(savedMealIds ? { savedMealIds } : {}) });
  return {
    added: r.added,
    addedItems: r.addedItems.map((i) => ({ id: i.id, name: i.name, category: i.category })),
    remaining: r.remaining,
    groups: r.groups.map((g) => ({ ...g, items: g.items.filter((i) => !i.checked) })).filter((g) => g.items.length),
  };
}

const TOOLS: Tool[] = [
  tool(
    'recomp_get_today',
    "Today's dashboard",
    READ,
    "The full dashboard for a day: macro targets, kcal and protein consumed and remaining (with under/in_range/over status), totals per meal slot, steps vs goal, the day's supplements & medications with which slots are ticked, smart nudges (protein gap ideas, under-eating and Mounjaro warnings, supplement reminders), Mounjaro day since the last shot, the next suggested workout and this week's count, the latest weigh-in with its 7-day rolling average, body composition and progress towards the targets.",
    obj({ date: S.date(), hour: S.hour }),
    today,
    {
      plainDescription:
        "The full dashboard for a day: macro targets, kcal and protein consumed and remaining (with under/in_range/over status), totals per meal slot, steps vs goal, the day's supplements & medications with which slots are ticked, smart nudges (protein gap ideas, under-eating warnings, supplement reminders), the next suggested workout and this week's count, the latest weigh-in with its 7-day rolling average, body composition and progress towards the targets.",
    },
  ),
  tool(
    'recomp_get_dinner_context',
    'Dinner planning context',
    READ,
    'Everything needed to answer "what should I make for dinner?" in one call: the remaining protein and calorie budget, Mounjaro day and expected appetite, any under-eating warnings, everything already logged today by meal slot, recent dinners (for variety), favoriteDinners (the dishes and foods the user eats most at dinner over the last 120 days: their go-to meals), the pantry (what is in the fridge, freezer and cupboard, soonest to expire first, with pantry.useSoon for what expires within 2 days or already has), the most-used and high-protein foods, staples, the full personal food library (compact), saved meals/recipes with macros, the unchecked shopping list, and protein-gap combos from the library, and the day\'s supplements & medications. Suggest meals that close the protein gap within the calorie budget, built around the user\'s favourite dishes and what is in the pantry (use-soon items first).',
    obj({ date: S.date(), hour: S.hour }),
    dinnerContext,
    { plainDescription: 'Everything needed to answer "what should I make for dinner?" in one call: the remaining protein and calorie budget, any under-eating warnings, everything already logged today by meal slot, recent dinners (for variety), favoriteDinners (the dishes and foods the user eats most at dinner over the last 120 days: their go-to meals), the pantry (what is in the fridge, freezer and cupboard, soonest to expire first, with pantry.useSoon for what expires within 2 days or already has), the most-used and high-protein foods, staples, the full personal food library (compact), saved meals/recipes with macros, the unchecked shopping list, and protein-gap combos from the library, and the day\'s supplements & medications. Suggest meals that close the protein gap within the calorie budget, built around the user\'s favourite dishes and what is in the pantry (use-soon items first).' },
  ),
  tool(
    'recomp_get_food_day',
    'Food log for a day',
    READ,
    'Every food log entry of a day grouped by meal slot (breakfast, lunch, dinner, snack) with per-slot totals, the day totals, targets, remaining kcal and protein, protein-gap combos, and yesterday\'s totals. Entry ids can be referenced later.',
    obj({ date: S.date() }),
    (a) => {
      const { library: _l, savedMeals: _m, usual: _u, week: _w, ...page } = food.foodPage(dateArg(a));
      return page;
    },
  ),
  tool(
    'recomp_list_foods',
    'Food library',
    READ,
    'The personal food library (per-serving macros), most-used and recently used first. Use the food ids with recomp_log_food (foodId) to log them.',
    obj({ query: { type: 'string', maxLength: 60, description: 'Only foods whose name contains this text (case-insensitive).' }, staplesOnly: { type: 'boolean', description: 'Only foods starred as staples. Default false.' } }),
    (a) => {
      const q = str(a.query, 'query', 60);
      const staplesOnly = boolArg(a, 'staplesOnly', false);
      const foods = food.smartLibrary(Date.now(), q).filter((f) => !staplesOnly || f.isStaple);
      return { count: foods.length, foods: foods.map((f) => ({ ...compactFood(f), score: f.score })) };
    },
  ),
  tool(
    'recomp_list_saved_meals',
    'Saved meals',
    READ,
    'All saved meals/recipes with their ingredients (servings and macros per item) and macro totals, most used first. Log one with recomp_log_saved_meal.',
    obj({}),
    () => {
      const meals = food.listSavedMeals();
      return { count: meals.length, savedMeals: meals };
    },
  ),
  tool(
    'recomp_get_metrics',
    'Body metrics',
    READ,
    'Daily biometrics over a range: weight, 7-day rolling weight average, waist, body fat % (measured or carried forward), estimated lean body mass and fat mass per day, plus every logged entry (steps, notes), supplementLogs (supplements & medications ticked per day), today\'s entry and progress towards the weight, body fat, lean mass and waist targets.',
    obj({ range: { type: 'string', enum: [...body.RANGES], description: 'Default 30d.' }, date: S.date('Last day of the range') }),
    (a) => body.metricsPage(a.range == null ? '30d' : oneOf(a.range, 'range', body.RANGES), dateArg(a)),
  ),
  tool(
    'recomp_get_workouts',
    'Workouts',
    READ,
    'The next suggested workout (alternating A/B templates), the workout in progress if any, every template with its exercises, the previous session\'s sets, the suggested weight and a readyToProgress flag per exercise, completed workouts this week vs the goal, and recent session history (working sets, volume, cardio minutes).',
    obj({ historyLimit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many past sessions. Default 10.' } }),
    (a) => {
      const limit = a.historyLimit == null ? 10 : int(a.historyLimit, 'historyLimit', { min: 1, max: 100 });
      const { strength: _strength, ...page } = workouts.workoutsPage(localDay());
      return { ...page, history: workouts.history(limit) };
    },
  ),
  tool(
    'recomp_get_exercise_history',
    'Exercise history',
    READ,
    'The history of one exercise (name as in recomp_get_workouts, case-insensitive): per completed session, oldest first, the working sets (weight and reps), the top weight, the best estimated one-rep max (Epley: weight × (1 + reps/30)) and the volume, plus the all-time best weight and estimated 1RM. Use it to judge progress, stalls and when to add weight.',
    obj({ exerciseName: { type: 'string', minLength: 1, maxLength: 80 }, limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many of the latest sessions. Default 20.' } }, ['exerciseName']),
    (a) => workouts.exerciseHistorySummary(str(a.exerciseName, 'exerciseName', 80, true), a.limit == null ? 20 : int(a.limit, 'limit', { min: 1, max: 100 })),
  ),
  tool(
    'recomp_get_mounjaro',
    'Mounjaro',
    READ,
    'Mounjaro (tirzepatide) injections: status (days since the last shot, Day label, next shot due), every logged shot (dose, site, appetite and side-effect scores), and average calories and protein per day since a shot (Day 0–6) to show how the shot cycle affects intake.',
    obj({ date: S.date() }),
    (a) => body.mounjaroPage(dateArg(a)),
    { mounjaroOnly: true },
  ),
  tool(
    'recomp_get_hydration',
    'Hydration',
    READ,
    'Daily fluid intake: total ml, goal, remaining ml, split by drink type (water, coffee, coke_zero, tea, sparkling_water, electrolytes, other), every entry for the day, and the 7-day average before that date.',
    obj({ date: S.date() }),
    (a) => hydration.hydrationPage(dateArg(a)),
  ),
  tool(
    'recomp_get_shopping_list',
    'Shopping list',
    READ,
    'The shopping list grouped by aisle (meat_protein, dairy, produce, pantry, supplements). Item ids can be checked off with recomp_toggle_shopping_item.',
    obj({ includeChecked: { type: 'boolean', description: 'Include items already checked off. Default false.' } }),
    (a) => {
      const includeChecked = boolArg(a, 'includeChecked', false);
      const list = shopping.listShopping();
      const keep = (i: shopping.ShoppingItem) => includeChecked || !i.checked;
      return { remaining: list.remaining, groups: list.groups.map((g) => ({ ...g, items: g.items.filter(keep) })).filter((g) => g.items.length) };
    },
  ),
  tool(
    'recomp_get_pantry',
    'Pantry (fridge, freezer, cupboard)',
    READ,
    'What food the user has at home: every pantry item with count, pack size, location (fridge, freezer, cupboard), best-before day and daysLeft, soonest to expire first (items without a date last), grouped by location, plus useSoon (expiring within 2 days or already past). Ids work with recomp_use_pantry_item and recomp_update_pantry_item.',
    obj({ location: { type: 'string', enum: [...pantry.PANTRY_LOCATIONS], description: 'Only this location.' } }),
    (a) => {
      const loc = a.location == null || a.location === '' ? null : oneOf(a.location, 'location', pantry.PANTRY_LOCATIONS);
      const p = pantry.listPantry();
      const keep = (i: pantry.PantryItem) => !loc || i.location === loc;
      return {
        today: localDay(),
        total: p.items.filter(keep).length,
        useSoon: p.useSoon.filter(keep).map(compactPantry),
        groups: p.groups.filter((g) => !loc || g.location === loc).map((g) => ({ location: g.location, label: g.label, items: g.items.map(compactPantry) })),
      };
    },
  ),
  tool(
    'recomp_get_weekly_checkin',
    'Weekly check-in',
    READ,
    'The 7 days ending on `date` against the 7 days before: average weight and its change, average kcal and protein, days on the protein floor, workouts done vs the weekly goal, waist change, average steps, plus short highlight sentences. Food and steps of today are left out while the day isn\'t over.',
    obj({ date: S.date('Last day of the week') }),
    (a) => checkin(dateArg(a)),
  ),
  tool(
    'recomp_get_settings',
    'Settings and targets',
    READ,
    'The user profile and targets: height, baseline stats (weight, body fat, waist, lean/fat mass), daily kcal and protein ranges, the low-calorie warning floor, target milestones (weight, body fat, lean mass, waist change), steps and workout goals and progression increments, plus the time zone (supplements & medications: recomp_get_supplements) used for "today".',
    obj({}),
    () => {
      const s = getSettings();
      return { ...s, baselineComposition: baselineComposition(s), timeZone: currentTimeZone() };
    },
  ),

  /* ---------------- writes ---------------- */

  tool(
    'recomp_log_food',
    'Log food',
    WRITE(false),
    'Log a food or meal entry. Either give foodId (macros come from the library food unless overridden) or a label with per-serving macros; a new label is learned into the food library unless saveToLibrary is false. Macros are PER SERVING; the entry stores servings × macros. Returns the entry and the day\'s new totals and remaining budget.',
    obj(
      {
        mealSlot: S.slot,
        label: { type: 'string', maxLength: 120, description: 'What was eaten. Required without foodId.' },
        foodId: { type: 'integer', minimum: 1, description: 'A food from recomp_list_foods.' },
        servings: { type: 'number', minimum: 0.05, maximum: 50, description: 'Default 1.' },
        kcal: S.macro('kcal per serving', 10_000),
        proteinG: S.macro('Protein grams per serving'),
        carbsG: S.macro('Carb grams per serving'),
        fatG: S.macro('Fat grams per serving'),
        date: S.date(),
        saveToLibrary: { type: 'boolean', description: 'Learn a new label into the food library. Default true.' },
        category: { type: 'string', enum: [...food.FOOD_CATEGORIES], description: 'Library category when a new food is learned. Default other.' },
        servingLabel: { type: 'string', maxLength: 60, description: 'Serving description when a new food is learned, e.g. "1 bowl (350 g)".' },
      },
      ['mealSlot'],
    ),
    (a) => {
      if (a.mealSlot == null) throw badRequest('mealSlot is required');
      const date = dateArg(a);
      const entry = food.logFood({ ...a, date });
      return { entry, day: dayStatus(date) };
    },
  ),
  tool(
    'recomp_log_saved_meal',
    'Log saved meal',
    WRITE(false),
    "Log every item of a saved meal/recipe at once, optionally scaled (servings 0.5 = half, 2 = double). The slot defaults to the meal's default slot.",
    obj({ savedMealId: { type: 'integer', minimum: 1 }, mealSlot: S.slot, servings: { type: 'number', minimum: 0.1, maximum: 10, description: 'Scale factor. Default 1.' }, date: S.date() }, ['savedMealId']),
    (a) => {
      const date = dateArg(a);
      const r = food.logSavedMeal(idArg(a, 'savedMealId'), { date, ...(has(a, 'mealSlot') ? { mealSlot: a.mealSlot } : {}), ...(has(a, 'servings') ? { scale: a.servings } : {}) });
      return { ...r, day: dayStatus(date) };
    },
  ),
  tool(
    'recomp_add_food',
    'Add food to library',
    WRITE(false),
    'Add a food to the personal food library with per-serving macros. Names must be unique (case-insensitive).',
    obj(
      {
        name: { type: 'string', maxLength: 120 },
        category: { type: 'string', enum: [...food.FOOD_CATEGORIES], description: 'Default other.' },
        servingLabel: { type: 'string', maxLength: 60, description: 'e.g. "1 cup (250 g)". Default "1 serving".' },
        servingGrams: { type: 'number', minimum: 0, maximum: 5000 },
        kcal: S.macro('kcal per serving', 10_000),
        proteinG: S.macro('Protein grams per serving'),
        carbsG: S.macro('Carb grams per serving'),
        fatG: S.macro('Fat grams per serving'),
        isStaple: { type: 'boolean', description: 'Star as a staple (goes on the shopping list via "Generate → staples"). Default false.' },
      },
      ['name', 'kcal', 'proteinG'],
    ),
    (a) => {
      for (const k of ['kcal', 'proteinG']) if (!has(a, k)) throw badRequest(`${k} is required`);
      return { food: food.createFood(a) };
    },
  ),
  tool(
    'recomp_create_saved_meal',
    'Create saved meal',
    WRITE(false),
    'Create a saved meal/recipe from items. Each item is a library foodId and/or a label with PER-SERVING macros, times servings.',
    obj(
      {
        name: { type: 'string', maxLength: 120 },
        defaultSlot: { ...S.slot, description: 'Default snack.' },
        notes: { type: 'string', maxLength: 500, description: 'Recipe notes or method.' },
        items: MEAL_ITEMS,
      },
      ['name', 'items'],
    ),
    (a) => ({ savedMeal: food.createSavedMeal({ name: a.name, items: a.items, ...(has(a, 'defaultSlot') ? { defaultSlot: a.defaultSlot } : {}), ...(has(a, 'notes') ? { notes: a.notes } : {}) }) }),
  ),
  tool(
    'recomp_log_metrics',
    'Log daily metrics',
    WRITE(true),
    "Set a day's biometrics: weight, waist, body fat, steps, notes (upsert). Only the fields given change; null clears a number. Supplement and medication ticks: recomp_log_supplement.",
    obj({
      date: S.date(),
      weightKg: { type: ['number', 'null'], minimum: 30, maximum: 350 },
      waistCm: { type: ['number', 'null'], minimum: 40, maximum: 250 },
      bodyFatPct: { type: ['number', 'null'], minimum: 3, maximum: 70 },
      steps: { type: ['integer', 'null'], minimum: 0, maximum: 150000 },
      notes: { type: 'string', maxLength: 1000 },
    }),
    (a) => {
      const date = dateArg(a);
      const { date: _d, ...fields } = a;
      return { metric: body.putMetric(date, fields) };
    },
  ),
  tool(
    'recomp_log_mounjaro',
    'Log Mounjaro shot',
    WRITE(false),
    'Log a Mounjaro (tirzepatide) injection. Returns the shot and the updated day counter.',
    obj(
      {
        injectedAt: S.date('Injection day'),
        doseMg: { type: 'number', minimum: 0.25, maximum: 30, description: 'Dose in mg, e.g. 5.' },
        site: { type: 'string', maxLength: 60, description: 'e.g. "abdomen left", "thigh right".' },
        appetiteScore: { type: 'integer', minimum: 1, maximum: 5, description: '1 = no appetite, 5 = normal/hungry.' },
        sideEffectScore: { type: 'integer', minimum: 1, maximum: 5, description: '1 = none, 5 = severe.' },
        notes: { type: 'string', maxLength: 1000 },
      },
      ['doseMg'],
    ),
    (a) => {
      const injectedAt = dateArg(a, 'injectedAt');
      const shot = body.createShot({ ...a, injectedAt });
      return { shot, status: body.mounjaroStatus(localDay() > injectedAt ? localDay() : injectedAt) };
    },
    { mounjaroOnly: true },
  ),
  tool(
    'recomp_add_shopping_items',
    'Add to shopping list',
    WRITE(true),
    'Add items to the shopping list. An item whose name is already on the list is reused (and unchecked) instead of duplicated.',
    obj(
      {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: obj({ name: { type: 'string', maxLength: 120 }, category: { type: 'string', enum: [...shopping.SHOPPING_CATEGORIES], description: 'Aisle. Default pantry.' }, quantity: { type: 'string', maxLength: 60, description: 'e.g. "2 tubs", "500 g".' } }, ['name']),
        },
      },
      ['items'],
    ),
    (a) => {
      if (!Array.isArray(a.items) || !a.items.length) throw badRequest('items must be a non-empty list');
      if (a.items.length > 50) throw badRequest('at most 50 items');
      const results = tx(() =>
        (a.items as unknown[]).map((x, i) => {
          if (!x || typeof x !== 'object' || Array.isArray(x)) throw badRequest(`items[${i}] must be an object`);
          const r = shopping.addItem(x as Args);
          return { ...r.item, added: r.added };
        }),
      );
      return { items: results, remaining: shopping.listShopping().remaining };
    },
  ),
  tool(
    'recomp_toggle_shopping_item',
    'Check off shopping item',
    WRITE(true),
    'Check (bought) or uncheck a shopping list item by id.',
    obj({ id: { type: 'integer', minimum: 1 }, checked: { type: 'boolean', description: 'Default true.' } }, ['id']),
    (a) => ({ item: shopping.updateItem(idArg(a, 'id'), { checked: boolArg(a, 'checked', true) }) }),
  ),
  tool(
    'recomp_add_pantry_items',
    'Add to pantry',
    WRITE(false),
    `Put food the user bought into the pantry, e.g. everything on a supermarket receipt (a photo of a paper receipt, or a screenshot / PDF of a digital one such as the Jumbo app's). From a receipt: one item per product line; skip anything that isn't food or drink (bags, deposit / statiegeld, discounts / korting / bonus lines, totals, payment lines); use a readable product name without the store brand prefix (expand receipt abbreviations, keep the user's language); count = the number of packs (a line like "2 x" or a quantity column), size = the pack size when known ("500 g", "1 L", "6 x 330 ml"); boughtOn = the receipt date. Estimate expiresOn from typical shelf life when no date is given: fresh meat and fish 2–3 days, minced meat 1–2, fresh dairy (milk, yoghurt, skyr, quark) 7–10, cheese 21–30, eggs 21, soft fruit and leafy greens 3–5, most vegetables and fruit 5–7, potatoes and onions 21, bread 3–4; leave it out for frozen, tinned, dry and long-life food. Choose location: chilled food in the fridge, frozen in the freezer, the rest in the cupboard. The same product (name + size + location) already in the pantry is topped up, not duplicated (counts add, the earliest date is kept). Only use when the user asks to add food to the pantry. Afterwards, show what was added per location and anything you skipped or were unsure about.`,
    obj(
      {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: pantry.MAX_BATCH,
          items: obj(
            {
              name: { type: 'string', maxLength: 120 },
              count: { type: 'integer', minimum: 1, maximum: pantry.MAX_COUNT, description: 'Number of packs/pieces. Default 1.' },
              size: { type: 'string', maxLength: 40, description: 'Pack size, e.g. "500 g", "1 L", "6 x 330 ml".' },
              location: { type: 'string', enum: [...pantry.PANTRY_LOCATIONS], description: 'Default: fridge for meat/protein, dairy and produce, else cupboard.' },
              category: { type: 'string', enum: [...shopping.SHOPPING_CATEGORIES], description: 'Aisle, used when it goes back on the shopping list. Default pantry.' },
              boughtOn: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD (the receipt date). Default today.' },
              expiresOn: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Best-before / use-by day, YYYY-MM-DD. Leave out for long-life food.' },
            },
            ['name'],
          ),
        },
      },
      ['items'],
    ),
    (a) => {
      const r = pantry.addPantryItems(a.items);
      return { added: r.added, merged: r.merged, items: r.items.map((i) => ({ ...compactPantry(i), merged: i.merged })), total: pantry.listPantry().total };
    },
  ),
  tool(
    'recomp_use_pantry_item',
    'Use from pantry',
    WRITE(false),
    'Take food out of the pantry after the user ate or used it, or threw it away: amount (default 1) comes off the count, and the last one removes the item. With addToShoppingList, a used-up item goes on the shopping list. Use after logging a meal made from pantry food, when the user agrees.',
    obj(
      {
        id: { type: 'integer', minimum: 1, description: 'Pantry item id (recomp_get_pantry or pantry in recomp_get_dinner_context).' },
        amount: { type: 'integer', minimum: 1, maximum: pantry.MAX_COUNT, description: 'How many packs/pieces. Default 1.' },
        addToShoppingList: { type: 'boolean', description: 'When used up, put it on the shopping list. Default false.' },
      },
      ['id'],
    ),
    (a) => {
      const r = pantry.usePantryItem(idArg(a, 'id'), a);
      return { item: r.item && compactPantry(r.item), usedUp: r.usedUp, name: r.removed.name, shoppingItem: r.shoppingItem && { id: r.shoppingItem.id, name: r.shoppingItem.name, category: r.shoppingItem.category } };
    },
  ),
  tool(
    'recomp_update_pantry_item',
    'Update pantry item',
    WRITE(true),
    'Correct a pantry item by id: only the fields given change (expiresOn null clears the date). To take some out, use recomp_use_pantry_item instead.',
    obj(
      {
        id: { type: 'integer', minimum: 1 },
        name: { type: 'string', maxLength: 120 },
        count: { type: 'integer', minimum: 1, maximum: pantry.MAX_COUNT },
        size: { type: 'string', maxLength: 40 },
        location: { type: 'string', enum: [...pantry.PANTRY_LOCATIONS] },
        category: { type: 'string', enum: [...shopping.SHOPPING_CATEGORIES] },
        boughtOn: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        expiresOn: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      },
      ['id'],
    ),
    (a) => {
      const { id: _id, ...rest } = a;
      return { item: compactPantry(pantry.updatePantryItem(idArg(a, 'id'), rest)) };
    },
  ),
  tool(
    'recomp_update_settings',
    'Update settings and targets',
    WRITE(true),
    'Change the profile or targets (supplements & medications: recomp_manage_supplement): only the fields given change, the same as the app\'s Settings screen (same names and bounds as recomp_get_settings). Targets come with a range: when moving a target (e.g. targetWeightKg), move its Min/Max too (targetWeightMin/targetWeightMax). Only use when the user asks to change a setting. Returns what changed (from → to), warnings for a target outside its own range, and the new settings.',
    obj(Object.fromEntries(Object.entries(SETTINGS_FIELDS).map(([k, spec]) => [k, settingSchema(spec)]))),
    settingsUpdate,
  ),
  tool(
    'recomp_update_exercise',
    'Update a workout exercise',
    WRITE(true),
    "Change an exercise of a workout template (A/B), by its id from recomp_get_workouts: only the fields given change, the same as editing it on the app's Gym screen. Rename to swap it for another exercise (give the new video, how-to steps, rep range and rest with it). Only use when the user asks to change their program. Returns the exercise and its template's new line-up.",
    obj({ exerciseId: { type: 'integer', minimum: 1, description: 'Template exercise id (templates[].exercises[].id in recomp_get_workouts).' }, ...EXERCISE_PROPS }, ['exerciseId']),
    (a) => exerciseView(workouts.updateExercise(idArg(a, 'exerciseId'), exerciseBody(a))),
  ),
  tool(
    'recomp_add_exercise',
    'Add a workout exercise',
    WRITE(false),
    'Add an exercise to a workout template (templateCode "A"/"B" or templateId), at the end unless sortOrder is given. Defaults: 3 sets of 8–12, 90 s rest. Only use when the user asks to change their program. Returns the exercise and its template\'s new line-up.',
    obj({ templateId: { type: 'integer', minimum: 1 }, templateCode: { type: 'string', maxLength: 12, description: 'e.g. "A" or "B".' }, ...EXERCISE_PROPS }, ['name']),
    (a) => {
      const t = templateArg(a);
      return exerciseView(workouts.addExercise(t.id, exerciseBody(a)));
    },
  ),
  tool(
    'recomp_update_food_log',
    'Correct a food log entry',
    WRITE(true),
    'Correct a logged entry by its id (from recomp_get_food_day or a log result): only the fields given change. Macros are PER SERVING (the entry stores servings × macros); changing only servings rescales the entry. date moves it to another day. Returns the entry and the day\'s new totals and remaining budget (and the old day\'s when moved).',
    obj(
      {
        id: { type: 'integer', minimum: 1, description: 'Food log entry id.' },
        mealSlot: S.slot,
        label: { type: 'string', minLength: 1, maxLength: 120 },
        servings: { type: 'number', minimum: 0.05, maximum: 50 },
        kcal: S.macro('kcal per serving', 10_000),
        proteinG: S.macro('Protein grams per serving'),
        carbsG: S.macro('Carb grams per serving'),
        fatG: S.macro('Fat grams per serving'),
        date: { ...S.date('Day to move the entry to'), description: 'Move the entry to this day (YYYY-MM-DD).' },
      },
      ['id'],
    ),
    updateFoodLog,
  ),
  tool(
    'recomp_delete_food_log',
    'Delete a food log entry',
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    'Delete one food log entry by its id, e.g. something logged by mistake or twice. Only use when the user asks to remove an entry; to fix the amount or macros use recomp_update_food_log instead. Returns the deleted entry and the day\'s new totals and remaining budget.',
    obj({ id: { type: 'integer', minimum: 1, description: 'Food log entry id.' } }, ['id']),
    deleteFoodLog,
  ),
  tool(
    'recomp_update_food',
    'Edit a library food',
    WRITE(true),
    'Edit a food in the personal library by its id (from recomp_list_foods): only the fields given change. Macros are per serving. Entries already logged keep their macros. Names stay unique (case-insensitive).',
    obj(
      {
        foodId: { type: 'integer', minimum: 1 },
        name: { type: 'string', minLength: 1, maxLength: 120 },
        category: { type: 'string', enum: [...food.FOOD_CATEGORIES] },
        servingLabel: { type: 'string', maxLength: 60 },
        servingGrams: { type: ['number', 'null'], minimum: 0, maximum: 5000, description: 'null clears.' },
        kcal: S.macro('kcal per serving', 10_000),
        proteinG: S.macro('Protein grams per serving'),
        carbsG: S.macro('Carb grams per serving'),
        fatG: S.macro('Fat grams per serving'),
        isStaple: { type: 'boolean', description: 'Starred as a staple (goes on the shopping list via staples).' },
      },
      ['foodId'],
    ),
    (a) => ({ food: food.updateFood(idArg(a, 'foodId'), changes(a, 'foodId')) }),
  ),
  tool(
    'recomp_update_saved_meal',
    'Edit a saved meal',
    WRITE(true),
    'Edit a saved meal/recipe by its id (from recomp_list_saved_meals): only the fields given change. items, when given, REPLACES the whole ingredient list (each a library foodId and/or a label with PER-SERVING macros, times servings). Returns the meal with its new totals.',
    obj({ savedMealId: { type: 'integer', minimum: 1 }, name: { type: 'string', minLength: 1, maxLength: 120 }, defaultSlot: S.slot, notes: { type: 'string', maxLength: 500 }, items: MEAL_ITEMS }, ['savedMealId']),
    (a) => ({ savedMeal: food.updateSavedMeal(idArg(a, 'savedMealId'), changes(a, 'savedMealId')) }),
  ),
  tool(
    'recomp_log_cardio',
    'Log cardio',
    WRITE(false),
    'Log a cardio block (warm-up or post-workout). Without sessionId it goes on the workout in progress, else on the latest workout session of date (default today); with none, it fails unless createSession is true, which logs it on a new, empty, completed session for that day (note: that counts as a workout in the weekly count). Returns the cardio entry, which session it went on, and the session\'s cardio total.',
    obj(
      {
        phase: { type: 'string', enum: [...workouts.CARDIO_PHASES], description: 'warmup = before lifting, post = after.' },
        modality: { type: 'string', enum: [...workouts.CARDIO_MODALITIES] },
        durationMin: { type: 'number', minimum: 0, maximum: 300 },
        speedKmh: { type: 'number', minimum: 0, maximum: 30 },
        inclinePct: { type: 'number', minimum: -10, maximum: 40 },
        resistance: { type: 'number', minimum: 0, maximum: 100, description: 'Bike resistance level.' },
        notes: { type: 'string', maxLength: 300 },
        sessionId: { type: 'integer', minimum: 1, description: 'Workout session id (history[].id or activeSession in recomp_get_workouts).' },
        date: S.date('Day of the session to attach to'),
        createSession: { type: 'boolean', description: 'With no session to attach to, create a completed one for the day. Default false.' },
      },
      ['phase', 'modality', 'durationMin'],
    ),
    logCardio,
  ),
  tool(
    'recomp_generate_shopping_list',
    'Generate shopping list',
    WRITE(true),
    'Fill the shopping list in one call from: "staples" (foods starred as staples), "frequent" (the most-logged foods of the last 14 days, up to limit, default 10) and/or "saved_meals" (the ingredients of the given savedMealIds, default all saved meals). Names already on the list are reused (and unchecked), not duplicated. Returns what was added and the unchecked list by aisle.',
    obj(
      {
        sources: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', enum: ['staples', 'frequent', 'saved_meals'] } },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many frequent foods. Default 10.' },
        savedMealIds: { type: 'array', maxItems: 50, items: { type: 'integer', minimum: 1 }, description: 'Only these saved meals (with "saved_meals" in sources).' },
      },
      ['sources'],
    ),
    generateShopping,
  ),
  tool(
    'recomp_log_hydration',
    'Log drink',
    WRITE(false),
    'Log a drink (water, coffee, coke_zero, tea, sparkling_water, electrolytes, or other) in ml. Returns the entry and the updated hydration totals for that day.',
    obj(
      {
        drinkType: { type: 'string', enum: [...hydration.DRINK_TYPES], description: 'Drink type.' },
        amountMl: { type: 'integer', minimum: 1, maximum: hydration.MAX_DRINK_ML, description: 'Volume in ml (e.g. 250, 330, 500).' },
        label: { type: 'string', maxLength: 60, description: 'Optional note/label (e.g. "Espresso", "Coke Zero can").' },
        date: S.date(),
      },
      ['drinkType', 'amountMl'],
    ),
    (a) => {
      if (a.drinkType == null) throw badRequest('drinkType is required');
      if (a.amountMl == null) throw badRequest('amountMl is required');
      const date = dateArg(a);
      const entry = hydration.logDrink({ ...a, date });
      return { entry, day: hydration.daySummary(date) };
    },
  ),
  tool(
    'recomp_get_supplements',
    'Supplements & medications',
    READ,
    "The user's own supplements and medications: each with its dose, kind (supplement or medication), schedule and daily slots (Daily, AM/PM or custom labels, with an optional reminder hour), and for the given day which slots are ticked. Archived items are listed separately (includeArchived). Ids are used by recomp_log_supplement and recomp_manage_supplement.",
    obj({ date: S.date(), includeArchived: { type: 'boolean', description: 'Also list archived items. Default false.' } }),
    (a) => {
      const date = dateArg(a);
      const all = supplements.listSupplements(boolArg(a, 'includeArchived', false));
      return { date, day: supplements.daySupplements(date).map(compactDaySupplement), items: all.filter((x) => x.active), ...(boolArg(a, 'includeArchived', false) ? { archived: all.filter((x) => !x.active) } : {}), presets: supplements.SUPPLEMENT_PRESETS };
    },
  ),
  tool(
    'recomp_log_supplement',
    'Tick a supplement or medication',
    WRITE(true),
    'Tick (or with taken: false, untick) a supplement or medication for a day, by supplementId or name. An item with several slots (e.g. AM and PM) needs slot (its label) or slotId. Returns the item and the whole day.',
    obj({
      date: S.date(),
      supplementId: { type: 'integer', minimum: 1 },
      name: { type: 'string', maxLength: 80, description: 'Item name (case-insensitive), instead of supplementId.' },
      slot: { type: 'string', maxLength: 30, description: 'Slot label, e.g. "AM", "PM", "Daily".' },
      slotId: { type: 'integer', minimum: 1 },
      taken: { type: 'boolean', description: 'Default true; false unticks.' },
    }),
    logSupplement,
  ),
  tool(
    'recomp_manage_supplement',
    'Set up a supplement or medication',
    WRITE(false),
    'Create, update, archive or restore one of the user\'s supplements or medications. create: name (required), kind, doseAmount + doseUnit (g, mg, µg, IU, ml, tablet, capsule…), schedule (daily → one "Daily" slot, am_pm → "AM" + "PM", custom → give slots), remindAfterHour (0–23, a reminder nudge from that hour when not ticked), notes. update: supplementId (or name to pick it; then newName renames) and only the fields to change; slots sets the slots exactly. archive takes it off the daily list keeping its history; restore brings it back. Only use when the user asks to change their supplements or medications.',
    obj(
      {
        action: { type: 'string', enum: ['create', 'update', 'archive', 'restore'] },
        supplementId: { type: 'integer', minimum: 1 },
        name: { type: 'string', maxLength: 80 },
        newName: { type: 'string', maxLength: 80, description: 'update only, when the item was picked by name.' },
        kind: { type: 'string', enum: [...supplements.SUPPLEMENT_KINDS] },
        doseAmount: { type: ['number', 'null'], minimum: 0, maximum: 100000 },
        doseUnit: { type: ['string', 'null'], maxLength: 20 },
        schedule: { type: 'string', enum: [...supplements.SUPPLEMENT_SCHEDULES] },
        remindAfterHour: { type: ['integer', 'null'], minimum: 0, maximum: 23 },
        slots: SUPPLEMENT_SLOT_SCHEMA,
        notes: { type: 'string', maxLength: 300 },
      },
      ['action'],
    ),
    manageSupplement,
  ),
  tool(
    'recomp_list_photos',
    'Progress photos',
    READ,
    "List the user's saved progress photos (metadata only: id, logDate, pose, mimeType, notes, createdAt), newest first. Optionally filter by pose (front, side, back, other). Call recomp_get_photo with an id to view the actual photo image.",
    obj({
      pose: { type: 'string', enum: [...body.POSES], description: 'Only photos with this pose.' },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum photos to return. Default 50.' },
    }),
    (a) => {
      const pose = a.pose == null || a.pose === '' ? null : oneOf(a.pose, 'pose', body.POSES);
      const limit = a.limit == null ? 50 : int(a.limit, 'limit', { min: 1, max: 100 });
      const photos = body
        .listPhotos()
        .filter((p) => !pose || p.pose === pose)
        .slice(0, limit)
        .map(({ id, logDate, pose: pPose, mimeType, notes, createdAt }) => ({ id, logDate, pose: pPose, mimeType, notes, createdAt }));
      return { count: photos.length, photos };
    },
  ),
  tool(
    'recomp_get_photo',
    'Get a progress photo',
    READ,
    'Fetch one progress photo by id (from recomp_list_photos): returns its metadata and the image so the assistant can view it directly. Only reads photos belonging to this account.',
    obj({ id: { type: 'integer', minimum: 1, description: 'Progress photo id from recomp_list_photos.' } }, ['id']),
    (a) => {
      const p = body.getPhoto(idArg(a, 'id'));
      let data: Buffer;
      try {
        data = fs.readFileSync(body.photoFilePath(p));
      } catch {
        throw notFound('photo file is missing');
      }
      return rawContent([
        { type: 'text', text: JSON.stringify({ id: p.id, logDate: p.logDate, pose: p.pose, mimeType: p.mimeType, notes: p.notes, bytes: data.length, createdAt: p.createdAt }, null, 2) },
        { type: 'image', data: data.toString('base64'), mimeType: p.mimeType },
      ]);
    },
  ),
  tool(
    'recomp_get_wearable',
    'Wearable recovery and sleep (Fitbit Air / Google Health)',
    READ,
    'Daily wearable data synced from Google Health (Fitbit Air): sleep duration and stages (deep, REM, light, awake), resting heart rate, HRV, SpO2, active zone minutes, calories burned, and steps, with averages over the range.',
    obj({
      days: { type: 'integer', minimum: 1, maximum: 90, description: 'How many days up to date. Default 14.' },
      date: S.date('Last day of the range'),
    }),
    (a) => {
      const days = a.days == null ? 14 : int(a.days, 'days', { min: 1, max: 90 });
      return googleHealth.wearablePage(days, dateArg(a));
    },
  ),
  tool(
    'recomp_list_workout_catalog',
    'Browse workout schedules and exercise library',
    READ,
    'Browse the built-in 52-exercise library (with demo videos, cues, target rep ranges, and equipment) and curated workout schedules (Full Body A/B, Upper/Lower 4-Day, PPL, Barbell Foundations, Dumbbell Only, 2-Day Minimalist, Glutes & Lower). Filter exercises by category, equipment, or query.',
    obj({
      category: { type: 'string', description: 'Filter exercises by category (e.g. "Chest", "Back", "Legs", "Shoulders", "Arms", "Core").' },
      equipment: { type: 'string', description: 'Filter exercises by equipment (e.g. "Barbell", "Dumbbell", "Machine", "Cable", "Bodyweight").' },
      query: { type: 'string', maxLength: 60, description: 'Search exercise names or notes (case-insensitive).' },
      includeSchedules: { type: 'boolean', description: 'Include the 8 curated workout schedules. Default true.' },
    }),
    (a) => {
      const cat = workouts.workoutCatalog();
      const category = typeof a.category === 'string' ? a.category.trim().toLowerCase() : '';
      const equipment = typeof a.equipment === 'string' ? a.equipment.trim().toLowerCase() : '';
      const query = typeof a.query === 'string' ? a.query.trim().toLowerCase() : '';
      const exercises = cat.exercises.filter((e) => {
        if (category && e.category.toLowerCase() !== category) return false;
        if (equipment && e.equipment.toLowerCase() !== equipment) return false;
        if (query && !`${e.name} ${e.notes} ${e.category} ${e.equipment}`.toLowerCase().includes(query)) return false;
        return true;
      });
      const includeSchedules = boolArg(a, 'includeSchedules', true);
      return {
        categories: cat.categories,
        equipment: cat.equipment,
        exerciseCount: exercises.length,
        exercises,
        ...(includeSchedules ? { schedules: cat.schedules } : {}),
      };
    },
  ),
  tool(
    'recomp_apply_workout_schedule',
    'Apply curated workout schedule',
    WRITE(false),
    'Install one of the curated workout schedules (from recomp_list_workout_catalog) as the user\'s active templates. mode "replace" (default) swaps the active schedule while keeping past workout history intact; mode "add" appends the days alongside existing templates. Only call when the user asks to switch or add a schedule.',
    obj(
      {
        scheduleId: { type: 'string', maxLength: 60, description: 'Schedule id from recomp_list_workout_catalog (e.g. "upper-lower-4", "ppl-3", "full-body-ab").' },
        mode: { type: 'string', enum: ['replace', 'add'], description: 'Default "replace".' },
        updateWeeklyGoal: { type: 'boolean', description: 'Update workoutsPerWeek setting to match the schedule. Default true.' },
      },
      ['scheduleId'],
    ),
    (a) => workouts.applySchedule(str(a.scheduleId, 'scheduleId', 60, true), { mode: a.mode, updateWeeklyGoal: a.updateWeeklyGoal }),
  ),
  tool(
    'recomp_log_workout',
    'Log workout session',
    WRITE(false),
    'Log a strength workout session with exercises and sets in one call (completed by default). Pass templateCode (e.g. "A" or "B") to link sets to an active template, or omit it for a custom session. Every set takes reps (required), optional weightKg (null for bodyweight), and optional isWarmup.',
    obj(
      {
        date: S.date('Session day'),
        templateCode: { type: 'string', maxLength: 20, description: 'Optional active template code like "A", "B", "U1".' },
        name: { type: 'string', maxLength: 80, description: 'Optional session title when not using a template.' },
        notes: { type: 'string', maxLength: 1000 },
        complete: { type: 'boolean', description: 'Mark the session finished immediately. Default true.' },
        exercises: {
          type: 'array',
          minItems: 1,
          maxItems: 30,
          items: obj(
            {
              name: { type: 'string', maxLength: 80 },
              sets: {
                type: 'array',
                minItems: 1,
                maxItems: 20,
                items: obj(
                  {
                    weightKg: { type: ['number', 'null'], minimum: 0, maximum: 1000 },
                    reps: { type: 'integer', minimum: 1, maximum: 500 },
                    isWarmup: { type: 'boolean', description: 'Default false.' },
                  },
                  ['reps'],
                ),
              },
            },
            ['name', 'sets'],
          ),
        },
      },
      ['exercises'],
    ),
    (a) => {
      const detail = workouts.logWorkout({ ...a, date: dateArg(a) });
      return {
        session: detail.session,
        summary: detail.summary,
        exercises: detail.exercises.map((e) => ({ name: e.name, sets: e.sets.map((s) => ({ weightKg: s.weightKg, reps: s.reps, isWarmup: s.isWarmup })), readyToProgress: e.readyToProgress })),
        week: workouts.workoutsThisWeek(detail.session.sessionDate),
      };
    },
  ),
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Which module must be enabled for a tool to appear in tools/list (shopping/pantry stay visible when either food or shop is on). */
const TOOL_FEATURE: Partial<Record<string, FeatureKey | 'foodOrShop'>> = {
  recomp_get_dinner_context: 'food',
  recomp_get_food_day: 'food',
  recomp_list_foods: 'food',
  recomp_list_saved_meals: 'food',
  recomp_log_food: 'food',
  recomp_log_saved_meal: 'food',
  recomp_add_food: 'food',
  recomp_create_saved_meal: 'food',
  recomp_update_food_log: 'food',
  recomp_delete_food_log: 'food',
  recomp_update_food: 'food',
  recomp_update_saved_meal: 'food',
  recomp_get_shopping_list: 'foodOrShop',
  recomp_get_pantry: 'foodOrShop',
  recomp_add_shopping_items: 'foodOrShop',
  recomp_toggle_shopping_item: 'foodOrShop',
  recomp_add_pantry_items: 'foodOrShop',
  recomp_use_pantry_item: 'foodOrShop',
  recomp_update_pantry_item: 'foodOrShop',
  recomp_generate_shopping_list: 'foodOrShop',
  recomp_get_workouts: 'gym',
  recomp_get_exercise_history: 'gym',
  recomp_update_exercise: 'gym',
  recomp_add_exercise: 'gym',
  recomp_log_cardio: 'gym',
  recomp_list_workout_catalog: 'gym',
  recomp_apply_workout_schedule: 'gym',
  recomp_log_workout: 'gym',
  recomp_get_metrics: 'body',
  recomp_log_metrics: 'body',
  recomp_list_photos: 'body',
  recomp_get_photo: 'body',
  recomp_get_wearable: 'health',
  recomp_get_hydration: 'hydration',
  recomp_log_hydration: 'hydration',
  recomp_get_mounjaro: 'mounjaro',
  recomp_log_mounjaro: 'mounjaro',
};

function toolVisible(t: Tool): boolean {
  if (t.mounjaroOnly && !mounjaroOn()) return false;
  const req = TOOL_FEATURE[t.name];
  if (!req) return true;
  if (req === 'foodOrShop') return featureOn('food') || featureOn('shop');
  return featureOn(req);
}

/** The tools this account sees: disabled modules are left out and Mounjaro is never mentioned when off. */
export function listTools() {
  const mjOn = mounjaroOn();
  return TOOLS.filter(toolVisible).map(({ run: _run, mounjaroOnly: _m, plainDescription, ...t }) => (!mjOn && plainDescription ? { ...t, description: plainDescription } : t));
}

/* ================================================================================================================
 * Prompts: ready-made coaching workflows (prompts/list, prompts/get)
 * ============================================================================================================== */

type PromptArg = { name: string; description: string; required: boolean };
type Prompt = { name: string; title: string; description: string; arguments: PromptArg[]; render: (a: Record<string, string>) => string };

const DATE_ARG = (what: string): PromptArg => ({ name: 'date', description: `${what} as YYYY-MM-DD. Default: today in the user's time zone.`, required: false });
/** The coaching preamble; Mounjaro is only mentioned for accounts that track it. */
const coach = () =>
  `You are coaching the user's body recomposition in Recomp: protein first, calories in range, A/B strength training with double progression${mounjaroOn() ? ', on Mounjaro (tirzepatide)' : ''}. Use the Recomp tools for real numbers; never guess them.`;

/** A prompt's `date` argument (YYYY-MM-DD) or the user's today. */
function promptDate(a: Record<string, string>): string {
  if (a.date == null || a.date === '') return localDay();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date) || Number.isNaN(Date.parse(a.date + 'T00:00:00Z'))) throw new RpcError(-32602, 'date must be YYYY-MM-DD');
  return a.date;
}

const PROMPTS: Prompt[] = [
  {
    name: 'plan-dinner',
    title: 'Plan dinner',
    description: "2–3 high-protein dinner ideas that fit what's left of today's protein and calorie budget (and, on Mounjaro, the appetite window).",
    arguments: [DATE_ARG('Day to plan dinner for')],
    render: (a) => {
      const date = promptDate(a);
      const mj = mounjaroOn();
      return `${coach()}

Plan dinner for ${date}.

1. Call recomp_get_dinner_context with { "date": "${date}" }.
2. From budget.remaining, work out the protein still needed (to target and to the floor) and the calories left (to target and to the max). Read ${mj ? 'mounjaro.appetite and ' : ''}any underEating / warnings.
3. Propose 2–3 dinner options. For each: what it is, portions, and estimated kcal / protein / carbs / fat, and where it leaves the day against the targets. Build them around the dishes I like (favoriteDinners.dishes and .foods, savedMeals) and what is in the pantry, using pantry.useSoon first; then library foods (highProteinFoods, staples, topFoods). Say what each option uses from the pantry and what I'd still need to buy. Avoid repeating recentDinners exactly, but a favourite with a twist is fine.
4. ${mj ? 'Fit the appetite window: on Mounjaro days 0–2 favour smaller, easy, protein-dense meals (or a main plus a protein snack later); if' : 'If'} under-eating was flagged, make dinner substantial enough to reach the calorie and protein floors.
5. Keep it short. Offer to log the chosen option (recomp_log_saved_meal or recomp_log_food in the dinner slot), but do not log anything until the user picks one. Once it's logged, offer to take what it used out of the pantry (recomp_use_pantry_item), and if it's a dish I'll make again that isn't a saved meal yet, offer to save it (recomp_create_saved_meal).`;
    },
  },
  {
    name: 'weekly-review',
    title: 'Weekly review',
    description: 'A concise recomposition review of the week: weight trend, body composition, intake and training (and the Mounjaro cycle when tracked), with 1–3 focus points for next week.',
    arguments: [DATE_ARG('Last day of the week to review')],
    render: (a) => {
      const date = promptDate(a);
      const mj = mounjaroOn();
      return `${coach()}

Give my weekly review for the 7 days ending ${date}.

1. Call recomp_get_weekly_checkin with { "date": "${date}" }, recomp_get_metrics with { "date": "${date}", "range": "30d" }, ${mj ? `recomp_get_workouts, and recomp_get_mounjaro with { "date": "${date}" }` : 'and recomp_get_workouts'}.
2. Review, briefly and with the numbers:
   - Weight: the 7-day average and its change vs the week before; judge the rate (for recomposition about 0.25–1% of body weight per week down is healthy; faster risks muscle).
   - Body composition: waist change, body fat and estimated lean mass trend, progress towards the targets.
   - Intake: average kcal and protein vs the targets, days on the protein floor, any under-eating.
   - Training: workouts done vs the weekly goal, exercises marked readyToProgress, anything that stalled.${mj ? '\n   - Mounjaro: how intake moved across the shot cycle (Day 0–6) and whether the low-appetite days are the problem.' : ''}
3. End with 1–3 concrete focus points for next week. No filler; if data is missing (no weigh-ins, nothing logged), say so plainly.`;
    },
  },
  {
    name: 'gym-progression-check',
    title: 'Gym progression check',
    description: 'Which exercises are ready to add weight, which are stalling, and what to adjust — from the A/B templates and set history.',
    arguments: [{ name: 'exerciseName', description: 'Only check this exercise (as named in the workout templates). Default: every exercise.', required: false }],
    render: (a) => {
      const ex = (a.exerciseName ?? '').trim().slice(0, 80);
      const scope = ex
        ? `Check the progression of "${ex}".

1. Call recomp_get_exercise_history with { "exerciseName": ${JSON.stringify(ex)} } and recomp_get_workouts (for its template, rep range, suggested weight and readyToProgress).`
        : `Check the progression of every exercise in my workout templates.

1. Call recomp_get_workouts. For any exercise that looks stalled or unclear, call recomp_get_exercise_history with its name.`;
      return `${coach()}

${scope}
2. Double progression: once every working set reaches the top of the rep range, add weight (the exercise's increment, or 2.5 kg upper body / 5 kg legs) and drop back to the bottom of the range.
3. Sort exercises into:
   - Ready to progress: give the new weight for next session.
   - Progressing: reps or estimated 1RM going up; keep going.
   - Stalling: same weight and reps (or a falling estimated 1RM) for 3+ sessions; suggest one fix (a deload of about 10%, a rep-range change, more rest, or an exercise swap) and mention calories/protein${mounjaroOn() ? ' or the Mounjaro low-appetite days' : ''} if intake may be the cause.
4. Keep it to a short list. Only change the program (recomp_update_exercise / recomp_add_exercise) if I ask you to.`;
    },
  },
  {
    name: 'prep-groceries',
    title: 'Prep groceries',
    description: "Build this week's grocery list from staples, saved meals and what's already on the list, aiming for protein-dense food.",
    arguments: [],
    render: () => `${coach()}

Help me prepare this week's groceries.

1. Call recomp_list_foods with { "staplesOnly": true }, recomp_list_saved_meals, and recomp_get_shopping_list.
2. Show what is already on the list (by aisle) and what is missing: staples not on it, and the ingredients of saved meals I am likely to make this week. Make sure there are enough protein sources (meat/fish, dairy like skyr or cottage cheese, eggs, protein powder) for about a week of protein targets.
3. Suggest the additions with quantities, then ask before changing anything. Once I agree, use recomp_generate_shopping_list (sources "staples", "frequent" and/or "saved_meals", with savedMealIds for the meals I picked) and recomp_add_shopping_items for anything else, then show the final list.`,
  },
  {
    name: 'stock-pantry',
    title: 'Stock pantry from a receipt',
    description: 'Read a supermarket receipt (photo of a paper one, or a screenshot / PDF of a digital one like the Jumbo app) into the pantry, with estimated best-before days.',
    arguments: [],
    render: () => `${coach()}

I'm adding a supermarket receipt to my pantry (it's attached; if it isn't, ask me for a photo, screenshot or PDF of it).

1. Read every product line. Skip anything that isn't food or drink (bags, deposit / statiegeld, discounts / korting / bonus lines, totals, payment). Turn each product into: a readable name (no store brand prefix, abbreviations expanded), count (packs), size (pack size), and location (fridge, freezer or cupboard). Use the receipt date as boughtOn and estimate expiresOn from typical shelf life (see recomp_add_pantry_items), none for frozen, tinned, dry and long-life food.
2. Call recomp_add_pantry_items with all of them in one call.
3. Show the result per location in a short list with the estimated dates, and list anything you skipped or couldn't read so I can fix it. Mention what to use first.`,
  },
];

const PROMPT_BY_NAME = new Map(PROMPTS.map((p) => [p.name, p]));

export function listPrompts() {
  return PROMPTS.map(({ render: _render, ...p }) => p);
}

function getPrompt(params: Args) {
  const name = params.name;
  const p = typeof name === 'string' ? PROMPT_BY_NAME.get(name) : undefined;
  if (!p) throw new RpcError(-32602, `Unknown prompt: ${String(name).slice(0, 80)}`);
  const raw = params.arguments ?? {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new RpcError(-32602, 'arguments must be an object');
  const args: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!p.arguments.some((x) => x.name === k)) throw new RpcError(-32602, `unknown argument: ${k.slice(0, 40)}; expected: ${p.arguments.map((x) => x.name).join(', ') || 'none'}`);
    if (v == null) continue;
    if (typeof v !== 'string') throw new RpcError(-32602, `${k} must be a string`);
    args[k] = v;
  }
  return { description: p.description, messages: [{ role: 'user', content: { type: 'text', text: p.render(args) } }] };
}

/* ================================================================================================================
 * JSON-RPC 2.0
 * ============================================================================================================== */

type JsonRpcId = string | number | null;
type JsonRpcResponse = { jsonrpc: '2.0'; id: JsonRpcId; result?: unknown; error?: { code: number; message: string; data?: unknown } };

const ok = (id: JsonRpcId, result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });
const fail = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });

function callTool(params: Args): unknown {
  const name = params.name;
  const t = typeof name === 'string' ? TOOL_BY_NAME.get(name) : undefined;
  if (!t) throw new RpcError(-32602, `Unknown tool: ${String(name).slice(0, 80)}`);
  const text = (data: unknown, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], ...(isError ? { isError: true } : {}) });
  if (t.mounjaroOnly && !mounjaroOn()) return text({ error: 'Mounjaro tracking is not enabled for this account.' }, true);
  const args = params.arguments ?? {};
  if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new RpcError(-32602, 'arguments must be an object');
  const props = (t.inputSchema.properties ?? {}) as Record<string, unknown>;
  const unknown = Object.keys(args).filter((k) => !(k in props));
  if (unknown.length) return text({ error: `unknown argument(s): ${unknown.join(', ').slice(0, 200)}; expected: ${Object.keys(props).join(', ') || 'none'}` }, true);
  try {
    const out = t.run(args as Args);
    return isRawContent(out) ? { content: out[RAW_CONTENT] } : text(out);
  } catch (err) {
    if (err instanceof HttpError) return text({ error: err.message, ...err.extra }, true);
    console.error('[recomp] mcp tool failed', t.name, err);
    return text({ error: 'the tool failed on the server' }, true);
  }
}

class RpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** One JSON-RPC message → its response, or null for a notification (no id). */
export function handleMessage(msg: unknown): JsonRpcResponse | null {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return fail(null, -32600, 'Invalid Request');
  const m = msg as Args;
  // Responses from the client (to server requests we never make) need no answer either.
  if (typeof m.method !== 'string' && ('result' in m || 'error' in m)) return null;
  const isNotification = !('id' in m);
  const id = (typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null) as JsonRpcId;
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return isNotification ? null : fail(id, -32600, 'Invalid Request');
  // Notifications (notifications/initialized, notifications/cancelled, …) need no answer.
  if (isNotification) return null;
  const params = (m.params && typeof m.params === 'object' && !Array.isArray(m.params) ? m.params : {}) as Args;
  try {
    switch (m.method) {
      case 'initialize': {
        const asked = params.protocolVersion;
        const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? (asked as string) : DEFAULT_PROTOCOL_VERSION;
        return ok(id, {
          protocolVersion,
          capabilities: { tools: {}, prompts: {} },
          serverInfo: { name: 'recomp', title: 'Recomp', version: config.build },
          instructions: `Recomp is the user's personal body recomposition tracker (protein-first eating, A/B lifting, biometrics, progress photos, supplements & medications${mounjaroOn() ? ', Mounjaro' : ''}). Days are YYYY-MM-DD in the user's time zone; tools default to today. Macros for logging are per serving. Prefer recomp_get_dinner_context for meal ideas (it includes the user's favourite dinners and the pantry) and recomp_get_today for a status overview. Use recomp_list_photos and recomp_get_photo to view saved progress photos. To add a supermarket receipt to the pantry, read it and call recomp_add_pantry_items. Only use write tools when the user asks to log, add, change or delete something. Prompts (plan-dinner, weekly-review, gym-progression-check, prep-groceries, stock-pantry) are ready-made coaching workflows.`,
        });
      }
      case 'ping':
        return ok(id, {});
      case 'tools/list':
        return ok(id, { tools: listTools() });
      case 'tools/call':
        return ok(id, callTool(params));
      case 'resources/list':
        return ok(id, { resources: [] });
      case 'prompts/list':
        return ok(id, { prompts: listPrompts() });
      case 'prompts/get':
        return ok(id, getPrompt(params));
      default:
        return fail(id, -32601, `Method not found: ${m.method.slice(0, 80)}`);
    }
  } catch (err) {
    if (err instanceof RpcError) return fail(id, err.code, err.message);
    console.error('[recomp] mcp request failed', m.method, err);
    return fail(id, -32603, 'Internal error');
  }
}

/* ================================================================================================================
 * HTTP: POST /api/mcp
 * ============================================================================================================== */

export async function handleMcp(req: Req, res: Res, method: string): Promise<void> {
  if (!mcpEnabled()) return json(res, 404, { error: 'not found' }, NO_STORE);
  const key = 'mcp:' + clientIp(req);
  if (lockedFor(key) > 0) return json(res, 429, { error: 'too many wrong tokens; wait 10 minutes' }, { ...NO_STORE, 'Retry-After': '600' });
  const user = resolveMcpToken(bearer(req.headers.authorization));
  if (!user) {
    recordFailure(key);
    req.resume();
    return json(res, 401, { error: 'unauthorized' }, { ...NO_STORE, 'WWW-Authenticate': 'Bearer' });
  }
  clearFailures(key);
  return runWithUserDb(user, () => handleMcpRequest(req, res, method));
}

async function handleMcpRequest(req: Req, res: Res, method: string): Promise<void> {
  // Stateless Streamable HTTP: no server-initiated SSE stream (GET) and no sessions to end (DELETE).
  if (method !== 'POST') return json(res, 405, { error: 'use POST' }, { ...NO_STORE, Allow: 'POST' });

  let raw: string;
  try {
    raw = (await readBody(req, MAX_BODY)).toString('utf8');
  } catch (err) {
    if (err instanceof HttpError && err.status === 413) return json(res, 413, fail(null, -32600, 'Request too large'), NO_STORE);
    throw err;
  }
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return json(res, 400, fail(null, -32700, 'Parse error'), NO_STORE);
  }
  // A batch (2025-03-26) is answered with an array of the non-notification responses.
  if (Array.isArray(msg)) {
    if (!msg.length) return json(res, 400, fail(null, -32600, 'Invalid Request'), NO_STORE);
    const out = msg.slice(0, 50).map(handleMessage).filter((r): r is JsonRpcResponse => r !== null);
    return out.length ? json(res, 200, out, NO_STORE) : send(res, 202, '', 'text/plain; charset=utf-8', NO_STORE);
  }
  const out = handleMessage(msg);
  if (!out) return send(res, 202, '', 'text/plain; charset=utf-8', NO_STORE);
  return json(res, 200, out, NO_STORE);
}
