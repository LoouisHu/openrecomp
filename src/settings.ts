/** The single settings row (per account database): profile and ongoing targets. Supplements live in supplements.ts. */
import { currentUser, get, OWNER_DB_FILE, run, snake, toApi, tx } from './db.ts';
import { badRequest, has } from './http.ts';
import { isDay, nowIso } from './time.ts';

export type Settings = {
  heightCm: number;
  baselineDate: string | null;
  baselineWeightKg: number;
  baselineBodyFatPct: number;
  baselineWaistCm: number | null;
  kcalMin: number;
  kcalTarget: number;
  kcalMax: number;
  proteinMin: number;
  proteinTarget: number;
  proteinMax: number;
  lowKcalThreshold: number;
  targetWeightKg: number;
  targetWeightMin: number;
  targetWeightMax: number;
  targetBodyFatPct: number;
  targetBodyFatMin: number;
  targetBodyFatMax: number;
  targetLeanMassKg: number;
  targetLeanMassMin: number;
  targetLeanMassMax: number;
  targetWaistDeltaCm: number;
  targetWaistDeltaMin: number;
  targetWaistDeltaMax: number;
  stepsGoal: number;
  stepsRangeMin: number;
  stepsRangeMax: number;
  workoutsPerWeek: number;
  progressionUpperKg: number;
  progressionLowerKg: number;
  hydrationGoalMl: number;
  glp1Medication: string;
  updatedAt: string;
};

/**
 * Neutral starting settings for every new account: middle-of-the-road targets that are valid for every check,
 * meant to be adjusted in Settings (or on the first-day setup card). Supplements start empty.
 */
export const NEW_USER_SETTINGS: Omit<Settings, 'updatedAt'> = {
  heightCm: 175,
  baselineDate: null,
  baselineWeightKg: 80,
  baselineBodyFatPct: 25,
  baselineWaistCm: null,
  kcalMin: 1800,
  kcalTarget: 2000,
  kcalMax: 2200,
  proteinMin: 110,
  proteinTarget: 130,
  proteinMax: 150,
  lowKcalThreshold: 1500,
  targetWeightKg: 75,
  targetWeightMin: 73,
  targetWeightMax: 77,
  targetBodyFatPct: 20,
  targetBodyFatMin: 18,
  targetBodyFatMax: 22,
  targetLeanMassKg: 60,
  targetLeanMassMin: 58,
  targetLeanMassMax: 62,
  targetWaistDeltaCm: -5,
  targetWaistDeltaMin: -7,
  targetWaistDeltaMax: -3,
  stepsGoal: 7000,
  stepsRangeMin: 5000,
  stepsRangeMax: 9000,
  workoutsPerWeek: 3,
  progressionUpperKg: 2.5,
  progressionLowerKg: 5,
  hydrationGoalMl: 2500,
  glp1Medication: 'Mounjaro',
};

export const DEFAULT_SETTINGS: Omit<Settings, 'updatedAt'> = NEW_USER_SETTINGS;

/** Starter settings for a brand-new account database. */
export function defaultSettingsForCurrentUser(): Omit<Settings, 'updatedAt'> {
  void currentUser;
  void OWNER_DB_FILE;
  return NEW_USER_SETTINGS;
}

export type FieldSpec =
  | { kind: 'num' | 'int'; min: number; max: number; nullable?: boolean }
  | { kind: 'day'; nullable: true }
  | { kind: 'bool' }
  | { kind: 'enum'; values: string[] }
  | { kind: 'str'; maxLen: number; fallback: string };

/** What PATCH /api/settings (and the MCP tool recomp_update_settings) accepts, with sane bounds. */
export const FIELDS: Record<keyof Omit<Settings, 'updatedAt'>, FieldSpec> = {
  heightCm: { kind: 'num', min: 100, max: 250 },
  baselineDate: { kind: 'day', nullable: true },
  baselineWeightKg: { kind: 'num', min: 30, max: 300 },
  baselineBodyFatPct: { kind: 'num', min: 3, max: 70 },
  baselineWaistCm: { kind: 'num', min: 40, max: 250, nullable: true },
  kcalMin: { kind: 'int', min: 800, max: 6000 },
  kcalTarget: { kind: 'int', min: 800, max: 6000 },
  kcalMax: { kind: 'int', min: 800, max: 6000 },
  proteinMin: { kind: 'int', min: 30, max: 400 },
  proteinTarget: { kind: 'int', min: 30, max: 400 },
  proteinMax: { kind: 'int', min: 30, max: 400 },
  lowKcalThreshold: { kind: 'int', min: 500, max: 5000 },
  targetWeightKg: { kind: 'num', min: 30, max: 300 },
  targetWeightMin: { kind: 'num', min: 30, max: 300 },
  targetWeightMax: { kind: 'num', min: 30, max: 300 },
  targetBodyFatPct: { kind: 'num', min: 3, max: 70 },
  targetBodyFatMin: { kind: 'num', min: 3, max: 70 },
  targetBodyFatMax: { kind: 'num', min: 3, max: 70 },
  targetLeanMassKg: { kind: 'num', min: 20, max: 200 },
  targetLeanMassMin: { kind: 'num', min: 20, max: 200 },
  targetLeanMassMax: { kind: 'num', min: 20, max: 200 },
  targetWaistDeltaCm: { kind: 'num', min: -60, max: 60 },
  targetWaistDeltaMin: { kind: 'num', min: -60, max: 60 },
  targetWaistDeltaMax: { kind: 'num', min: -60, max: 60 },
  stepsGoal: { kind: 'int', min: 0, max: 100_000 },
  stepsRangeMin: { kind: 'int', min: 0, max: 100_000 },
  stepsRangeMax: { kind: 'int', min: 0, max: 100_000 },
  workoutsPerWeek: { kind: 'int', min: 0, max: 14 },
  progressionUpperKg: { kind: 'num', min: 0.25, max: 20 },
  progressionLowerKg: { kind: 'num', min: 0.25, max: 40 },
  hydrationGoalMl: { kind: 'int', min: 500, max: 10_000 },
  glp1Medication: { kind: 'str', maxLen: 40, fallback: 'Mounjaro' },
};

/**
 * Columns of the settings row that are no longer settings (the fixed supplement setup before migration 7, now in
 * supplements.ts). They stay in the table untouched (nothing is dropped), get a neutral value in a new row (two of
 * them are NOT NULL without a default) and are left out of what getSettings() returns.
 */
const LEGACY_COLUMNS: Record<string, string | number> = { creatine_mode: 'single_5g', magnesium_mg: 0, electrolytes_enabled: 0, vitamin_d3_enabled: 0 };
/** In the row, but not in what getSettings() returns: the columns above, and the reminder hours (their own call, reminders.ts). */
const HIDDEN_KEYS = ['creatineMode', 'magnesiumMg', 'electrolytesEnabled', 'vitaminD3Enabled', 'shotReminderHour', 'proteinReminderHour'];

export function ensureSettings(defaults = defaultSettingsForCurrentUser()): void {
  if (get('SELECT id FROM settings WHERE id = 1')) return;
  const keys = Object.keys(defaults) as (keyof typeof defaults)[];
  const cols = [...keys.map(snake), ...Object.keys(LEGACY_COLUMNS), 'updated_at'];
  const values = keys.map((k) => {
    const v = defaults[k];
    return typeof v === 'boolean' ? (v ? 1 : 0) : v;
  });
  run(`INSERT INTO settings (id, ${cols.join(', ')}) VALUES (1, ${cols.map(() => '?').join(', ')})`, ...values, ...Object.values(LEGACY_COLUMNS), nowIso());
}

export function getSettings(): Settings {
  let row = get('SELECT * FROM settings WHERE id = 1');
  if (!row) {
    ensureSettings();
    row = get('SELECT * FROM settings WHERE id = 1')!;
  }
  const s = toApi<Settings & { id?: number }>(row) as Record<string, unknown>;
  delete s.id;
  for (const k of HIDDEN_KEYS) delete s[k];
  return s as Settings;
}

export function updateSettings(body: Record<string, unknown>): Settings {
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [key, spec] of Object.entries(FIELDS) as [keyof typeof FIELDS, FieldSpec][]) {
    if (!has(body, key)) continue;
    const v = body[key];
    let value: string | number | null;
    if (spec.kind === 'bool') {
      if (typeof v !== 'boolean' && v !== 0 && v !== 1) throw badRequest(`${key} must be true or false`);
      value = v ? 1 : 0;
    } else if (spec.kind === 'enum') {
      if (typeof v !== 'string' || !spec.values.includes(v)) throw badRequest(`${key} must be one of: ${spec.values.join(', ')}`);
      value = v;
    } else if (spec.kind === 'day') {
      if (v === null || v === '') value = null;
      else if (!isDay(v)) throw badRequest(`${key} must be a date like 2026-12-13`);
      else value = v;
    } else if (spec.kind === 'str') {
      if (v === null || v === '') value = spec.fallback;
      else if (typeof v !== 'string') throw badRequest(`${key} must be text`);
      else {
        const clean = v.trim().replace(/\s+/g, ' ');
        if (clean.length > spec.maxLen) throw badRequest(`${key} is too long (max ${spec.maxLen} characters)`);
        value = clean || spec.fallback;
      }
    } else {
      if ((v === null || v === '') && spec.nullable) value = null;
      else {
        const n = typeof v === 'string' ? Number(v) : v;
        if (typeof n !== 'number' || !Number.isFinite(n)) throw badRequest(`${key} must be a number`);
        if (spec.kind === 'int' && !Number.isInteger(n)) throw badRequest(`${key} must be a whole number`);
        if (n < spec.min || n > spec.max) throw badRequest(`${key} must be between ${spec.min} and ${spec.max}`);
        value = n;
      }
    }
    sets.push(`${snake(key)} = ?`);
    values.push(value);
  }
  getSettings(); // makes sure the row exists
  return tx(() => {
    if (sets.length) run(`UPDATE settings SET ${sets.join(', ')}, updated_at = ? WHERE id = 1`, ...values, nowIso());
    const s = getSettings();
    if (s.kcalMin > s.kcalMax) throw badRequest('kcalMin must not be above kcalMax');
    if (s.proteinMin > s.proteinMax) throw badRequest('proteinMin must not be above proteinMax');
    if (s.stepsRangeMin > s.stepsRangeMax) throw badRequest('stepsRangeMin must not be above stepsRangeMax');
    return s;
  });
}

/** Lean and fat mass at the baseline. */
export function baselineComposition(s: Settings): { leanMassKg: number; fatMassKg: number } {
  return {
    leanMassKg: Math.round(s.baselineWeightKg * (1 - s.baselineBodyFatPct / 100) * 100) / 100,
    fatMassKg: Math.round(s.baselineWeightKg * (s.baselineBodyFatPct / 100) * 100) / 100,
  };
}
