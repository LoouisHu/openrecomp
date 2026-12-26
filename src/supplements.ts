/**
 * Supplements & medications the user sets up themselves: each item has a dose and one or more daily slots ("Daily",
 * "AM" + "PM", or custom labels), optionally with a reminder hour. A tick is one supplement_logs row per slot per day,
 * with the name and dose as they were at that moment (so renaming or changing a dose never rewrites history).
 * Removing an item archives it: its history stays, and a past day still shows what was taken on it.
 */
import { all, get, run, toApi, tx, type Param } from './db.ts';
import { badRequest, bool, day, has, int, intOrNull, notFound, numOrNull, oneOf, str } from './http.ts';
import { nowIso } from './time.ts';

export const SUPPLEMENT_KINDS = ['supplement', 'medication'] as const;
export const SUPPLEMENT_SCHEDULES = ['daily', 'am_pm', 'custom'] as const;
export type SupplementKind = (typeof SUPPLEMENT_KINDS)[number];
export type SupplementSchedule = (typeof SUPPLEMENT_SCHEDULES)[number];
export const MAX_SLOTS = 8;

export type SupplementSlot = { id: number; label: string; remindAfterHour: number | null; sortOrder: number; active: boolean };
export type Supplement = {
  id: number;
  name: string;
  kind: SupplementKind;
  doseAmount: number | null;
  doseUnit: string | null;
  /** "5 g", "300 mg", "1 tablet", or null without a dose. */
  dose: string | null;
  schedule: SupplementSchedule;
  notes: string;
  sortOrder: number;
  active: boolean;
  archivedAt: string | null;
  legacyKey: string | null;
  createdAt: string;
  updatedAt: string;
  slots: SupplementSlot[];
};
export type DaySlot = { id: number; label: string; remindAfterHour: number | null; taken: boolean; takenAt: string | null };
export type DaySupplement = {
  id: number;
  name: string;
  kind: SupplementKind;
  doseAmount: number | null;
  doseUnit: string | null;
  dose: string | null;
  schedule: SupplementSchedule;
  notes: string;
  active: boolean;
  /** Short badge for history tables ("C", "Mg", "D3"). */
  code: string;
  slots: DaySlot[];
};

export type Preset = { key: string; name: string; kind: SupplementKind; doseAmount: number | null; doseUnit: string | null; schedule: SupplementSchedule; remindAfterHour: number | null };

/** One-tap starting points (Settings → Supplements & Medications). */
export const SUPPLEMENT_PRESETS: Preset[] = [
  { key: 'creatine', name: 'Creatine', kind: 'supplement', doseAmount: 5, doseUnit: 'g', schedule: 'daily', remindAfterHour: 18 },
  { key: 'magnesium', name: 'Magnesium', kind: 'supplement', doseAmount: 300, doseUnit: 'mg', schedule: 'daily', remindAfterHour: 20 },
  { key: 'vitamin_d3', name: 'Vitamin D3', kind: 'supplement', doseAmount: 2000, doseUnit: 'IU', schedule: 'daily', remindAfterHour: null },
  { key: 'omega_3', name: 'Omega-3', kind: 'supplement', doseAmount: 1000, doseUnit: 'mg', schedule: 'daily', remindAfterHour: null },
  { key: 'multivitamin', name: 'Multivitamin', kind: 'supplement', doseAmount: 1, doseUnit: 'tablet', schedule: 'daily', remindAfterHour: null },
  { key: 'electrolytes', name: 'Electrolytes', kind: 'supplement', doseAmount: 1, doseUnit: 'serving', schedule: 'daily', remindAfterHour: null },
];

/* ---------------- display helpers ---------------- */

const trimNum = (n: number) => String(Math.round(n * 1000) / 1000);

export function formatDose(amount: number | null, unit: string | null): string | null {
  if (amount == null && !unit) return null;
  if (amount == null) return unit;
  return unit ? `${trimNum(amount)} ${unit}` : trimNum(amount);
}

const KNOWN_CODES: Record<string, string> = { creatine: 'C', magnesium: 'Mg', electrolytes: 'E', 'vitamin d3': 'D3', 'vitamin d': 'D', 'omega-3': 'Ω3', 'omega 3': 'Ω3', multivitamin: 'MV', zinc: 'Zn', iron: 'Fe' };

/** A short badge for a name: known ones keep their familiar code, others use initials (or the first 3 letters). */
export function shortCode(name: string): string {
  const n = name.trim();
  const known = KNOWN_CODES[n.toLowerCase()];
  if (known) return known;
  const words = n.split(/[\s\-_/]+/).filter(Boolean);
  if (!words.length) return '?';
  // "Vitamin B12" → "B12": a trailing word with a digit says it best.
  const last = words[words.length - 1]!;
  if (words.length > 1 && /\d/.test(last) && last.length <= 4) return last.toUpperCase();
  if (words.length === 1) return words[0]!.slice(0, 3).replace(/^./, (c) => c.toUpperCase());
  return words
    .slice(0, 3)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

/* ---------------- reading ---------------- */

type Row = Record<string, unknown>;

const slotView = (r: Row): SupplementSlot => toApi<SupplementSlot>(r);

function supplementView(r: Row, slots: SupplementSlot[]): Supplement {
  const s = toApi<Omit<Supplement, 'slots' | 'dose'>>(r);
  return { ...s, notes: s.notes ?? '', dose: formatDose(s.doseAmount, s.doseUnit), slots };
}

function slotsBySupplement(ids: number[], activeOnly: boolean): Map<number, SupplementSlot[]> {
  const out = new Map<number, SupplementSlot[]>();
  if (!ids.length) return out;
  const rows = all(
    `SELECT id, supplement_id, label, remind_after_hour, sort_order, active FROM supplement_slots
     WHERE supplement_id IN (${ids.map(() => '?').join(', ')}) ${activeOnly ? 'AND active = 1' : ''} ORDER BY sort_order, id`,
    ...ids,
  );
  for (const r of rows) {
    const sid = Number(r.supplement_id);
    const { supplement_id: _s, ...rest } = r;
    if (!out.has(sid)) out.set(sid, []);
    out.get(sid)!.push(slotView(rest));
  }
  return out;
}

/** Every item with its active slots: active ones only, or archived ones too (after the active ones). */
export function listSupplements(includeArchived = false): Supplement[] {
  const rows = all(`SELECT * FROM supplements ${includeArchived ? '' : 'WHERE active = 1'} ORDER BY active DESC, sort_order, id`);
  const slots = slotsBySupplement(
    rows.map((r) => Number(r.id)),
    true,
  );
  return rows.map((r) => supplementView(r, slots.get(Number(r.id)) ?? []));
}

export function getSupplement(id: number): Supplement {
  const r = get('SELECT * FROM supplements WHERE id = ?', id);
  if (!r) throw notFound('no such supplement');
  return supplementView(r, slotsBySupplement([id], true).get(id) ?? []);
}

/** A supplement by name (case-insensitive; active first), or null. */
export function findSupplementByName(name: string): Supplement | null {
  const r = get<{ id: number }>('SELECT id FROM supplements WHERE name = ? COLLATE NOCASE ORDER BY active DESC, id LIMIT 1', name.trim());
  return r ? getSupplement(r.id) : null;
}

/* ---------------- writing ---------------- */

type SlotInput = { id?: number; label: string; remindAfterHour: number | null };

const hourOrNull = (v: unknown, field: string) => intOrNull(v, field, { min: 0, max: 23 });

function defaultSlots(schedule: SupplementSchedule, remindAfterHour: number | null): SlotInput[] {
  if (schedule === 'am_pm') return [
    { label: 'AM', remindAfterHour },
    { label: 'PM', remindAfterHour },
  ];
  return [{ label: 'Daily', remindAfterHour }];
}

function parseSlots(v: unknown): SlotInput[] {
  if (!Array.isArray(v)) throw badRequest('slots must be a list of { label, remindAfterHour? }');
  if (!v.length) throw badRequest('give at least one slot');
  if (v.length > MAX_SLOTS) throw badRequest(`at most ${MAX_SLOTS} slots`);
  const seen = new Set<string>();
  return v.map((raw, i) => {
    const o = (typeof raw === 'string' ? { label: raw } : raw) as Record<string, unknown>;
    if (!o || typeof o !== 'object') throw badRequest(`slots[${i}] must be { label, remindAfterHour? }`);
    const label = str(o.label, `slots[${i}].label`, 30, true);
    const key = label.toLowerCase();
    if (seen.has(key)) throw badRequest(`slot "${label}" is listed twice`);
    seen.add(key);
    const out: SlotInput = { label, remindAfterHour: hourOrNull(o.remindAfterHour, `slots[${i}].remindAfterHour`) };
    if (o.id != null) out.id = int(o.id, `slots[${i}].id`, { min: 1 });
    return out;
  });
}

const doseAmountArg = (v: unknown) => numOrNull(v, 'doseAmount', { min: 0, max: 100_000 });
const doseUnitArg = (v: unknown) => str(v, 'doseUnit', 20) || null;

export function createSupplement(input: Record<string, unknown>): Supplement {
  const name = str(input.name, 'name', 80, true);
  const kind = input.kind == null || input.kind === '' ? 'supplement' : oneOf(input.kind, 'kind', SUPPLEMENT_KINDS);
  const doseAmount = doseAmountArg(input.doseAmount);
  const doseUnit = doseUnitArg(input.doseUnit);
  const notes = str(input.notes, 'notes', 300);
  const remind = hourOrNull(input.remindAfterHour, 'remindAfterHour');
  let schedule: SupplementSchedule;
  let slots: SlotInput[];
  if (has(input, 'slots') && input.slots !== null) {
    slots = parseSlots(input.slots);
    schedule = input.schedule == null || input.schedule === '' ? 'custom' : oneOf(input.schedule, 'schedule', SUPPLEMENT_SCHEDULES);
  } else {
    schedule = input.schedule == null || input.schedule === '' ? 'daily' : oneOf(input.schedule, 'schedule', SUPPLEMENT_SCHEDULES);
    if (schedule === 'custom') throw badRequest('a custom schedule needs slots, e.g. [{ "label": "Morning" }, { "label": "Bedtime" }]');
    slots = defaultSlots(schedule, remind);
  }
  const now = nowIso();
  const id = tx(() => {
    const order = Number(get<{ n: number | null }>('SELECT MAX(sort_order) AS n FROM supplements')?.n ?? -1) + 1;
    const { lastInsertRowid } = run(
      `INSERT INTO supplements (name, kind, dose_amount, dose_unit, schedule, notes, sort_order, active, archived_at, legacy_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, NULL, NULL, ?, ?)`,
      name,
      kind,
      doseAmount,
      doseUnit,
      schedule,
      notes,
      order,
      now,
      now,
    );
    slots.forEach((sl, i) => run('INSERT INTO supplement_slots (supplement_id, label, remind_after_hour, sort_order, active) VALUES (?, ?, ?, ?, 1)', lastInsertRowid, sl.label, sl.remindAfterHour, i));
    return lastInsertRowid;
  });
  return getSupplement(id);
}

const slotHasLogs = (slotId: number) => !!get('SELECT 1 FROM supplement_logs WHERE slot_id = ? LIMIT 1', slotId);

/** Makes the item's active slots exactly `wanted` (matched by id, else by label): others are retired, never losing history. */
function syncSlots(supplementId: number, wanted: SlotInput[]): void {
  const existing = all<{ id: number; label: string; active: number }>('SELECT id, label, active FROM supplement_slots WHERE supplement_id = ? ORDER BY active DESC, sort_order, id', supplementId);
  const used = new Set<number>();
  wanted.forEach((w, i) => {
    let match = w.id != null ? existing.find((e) => e.id === w.id) : undefined;
    if (w.id != null && !match) throw badRequest(`slot ${w.id} does not belong to this item`);
    if (!match) match = existing.find((e) => !used.has(e.id) && e.label.toLowerCase() === w.label.toLowerCase());
    if (match) {
      used.add(match.id);
      run('UPDATE supplement_slots SET label = ?, remind_after_hour = ?, sort_order = ?, active = 1 WHERE id = ?', w.label, w.remindAfterHour, i, match.id);
    } else {
      run('INSERT INTO supplement_slots (supplement_id, label, remind_after_hour, sort_order, active) VALUES (?, ?, ?, ?, 1)', supplementId, w.label, w.remindAfterHour, i);
    }
  });
  for (const e of existing) {
    if (used.has(e.id)) continue;
    if (slotHasLogs(e.id)) run('UPDATE supplement_slots SET active = 0 WHERE id = ?', e.id);
    else run('DELETE FROM supplement_slots WHERE id = ?', e.id);
  }
}

/**
 * Change an item: name, kind, dose, notes, sortOrder, and its slots: `slots` sets them exactly; a new `schedule`
 * without slots uses that schedule's slots ("daily" → Daily, "am_pm" → AM + PM); `remindAfterHour` alone sets the
 * reminder on every slot.
 */
export function updateSupplement(id: number, patch: Record<string, unknown>): Supplement {
  const cur = getSupplement(id);
  const sets: string[] = [];
  const values: Param[] = [];
  const set = (col: string, v: Param) => {
    sets.push(`${col} = ?`);
    values.push(v);
  };
  if (has(patch, 'name')) set('name', str(patch.name, 'name', 80, true));
  if (has(patch, 'kind')) set('kind', oneOf(patch.kind, 'kind', SUPPLEMENT_KINDS));
  if (has(patch, 'doseAmount')) set('dose_amount', doseAmountArg(patch.doseAmount));
  if (has(patch, 'doseUnit')) set('dose_unit', doseUnitArg(patch.doseUnit));
  if (has(patch, 'notes')) set('notes', str(patch.notes, 'notes', 300));
  if (has(patch, 'sortOrder')) set('sort_order', int(patch.sortOrder, 'sortOrder', { min: 0, max: 10_000 }));
  const remindGiven = has(patch, 'remindAfterHour');
  const remind = remindGiven ? hourOrNull(patch.remindAfterHour, 'remindAfterHour') : null;
  let schedule = cur.schedule;
  let slots: SlotInput[] | null = null;
  if (has(patch, 'slots') && patch.slots !== null) {
    slots = parseSlots(patch.slots);
    schedule = has(patch, 'schedule') ? oneOf(patch.schedule, 'schedule', SUPPLEMENT_SCHEDULES) : 'custom';
  } else if (has(patch, 'schedule')) {
    schedule = oneOf(patch.schedule, 'schedule', SUPPLEMENT_SCHEDULES);
    if (schedule !== cur.schedule) {
      if (schedule === 'custom') throw badRequest('a custom schedule needs slots');
      slots = defaultSlots(schedule, remindGiven ? remind : (cur.slots[0]?.remindAfterHour ?? null));
    }
  }
  if (!slots && remindGiven) slots = cur.slots.map((s) => ({ id: s.id, label: s.label, remindAfterHour: remind }));
  if (schedule !== cur.schedule) set('schedule', schedule);
  tx(() => {
    if (sets.length || slots) run(`UPDATE supplements SET ${[...sets, 'updated_at = ?'].join(', ')} WHERE id = ?`, ...values, nowIso(), id);
    if (slots) syncSlots(id, slots);
  });
  return getSupplement(id);
}

/** Take an item off the daily list; its history stays (and it can be restored). */
export function archiveSupplement(id: number): Supplement {
  getSupplement(id);
  run('UPDATE supplements SET active = 0, archived_at = COALESCE(archived_at, ?), updated_at = ? WHERE id = ?', nowIso(), nowIso(), id);
  return getSupplement(id);
}

export function restoreSupplement(id: number): Supplement {
  getSupplement(id);
  run('UPDATE supplements SET active = 1, archived_at = NULL, updated_at = ? WHERE id = ?', nowIso(), id);
  return getSupplement(id);
}

/* ---------------- a day ---------------- */

/** Every active item, plus archived ones that were taken on `date`, each slot with whether it was ticked that day. */
export function daySupplements(date: string): DaySupplement[] {
  const rows = all(
    `SELECT * FROM supplements WHERE active = 1 OR id IN (SELECT supplement_id FROM supplement_logs WHERE log_date = ?) ORDER BY sort_order, id`,
    date,
  );
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  const marks = ids.map(() => '?').join(', ');
  const logs = all<{ supplement_id: number; slot_id: number | null; taken_at: string | null; created_at: string }>(
    `SELECT supplement_id, slot_id, taken_at, created_at FROM supplement_logs WHERE log_date = ? AND supplement_id IN (${marks})`,
    date,
    ...ids,
  );
  const taken = new Map(logs.map((l) => [`${l.supplement_id}:${l.slot_id}`, l]));
  // Active slots, and retired ones that were ticked on this day.
  const slotRows = all<{ id: number; supplement_id: number; label: string; remind_after_hour: number | null; active: number }>(
    `SELECT id, supplement_id, label, remind_after_hour, active FROM supplement_slots WHERE supplement_id IN (${marks})
       AND (active = 1 OR id IN (SELECT slot_id FROM supplement_logs WHERE log_date = ? AND slot_id IS NOT NULL)) ORDER BY sort_order, id`,
    ...ids,
    date,
  );
  return rows.map((r) => {
    const s = toApi<Omit<Supplement, 'slots' | 'dose'>>(r);
    const slots: DaySlot[] = slotRows
      .filter((sl) => sl.supplement_id === s.id)
      .map((sl) => {
        const l = taken.get(`${s.id}:${sl.id}`);
        return { id: sl.id, label: sl.label, remindAfterHour: sl.remind_after_hour, taken: !!l, takenAt: l ? (l.taken_at ?? null) : null };
      });
    return {
      id: s.id,
      name: s.name,
      kind: s.kind,
      doseAmount: s.doseAmount,
      doseUnit: s.doseUnit,
      dose: formatDose(s.doseAmount, s.doseUnit),
      schedule: s.schedule,
      notes: s.notes ?? '',
      active: s.active,
      code: shortCode(s.name),
      slots,
    };
  });
}

/** Tick (or untick) one slot of an item on a day. Without slotId, an item with a single active slot uses that one. */
export function setSupplementTaken(date: string, supplementId: number, slotId: number | null, taken: boolean): DaySupplement {
  day(date);
  const sup = getSupplement(supplementId);
  let sid = slotId;
  if (sid == null) {
    if (sup.slots.length !== 1) throw badRequest(`${sup.name} has ${sup.slots.length} slots (${sup.slots.map((s) => s.label).join(', ')}); say which one`);
    sid = sup.slots[0]!.id;
  } else if (!get('SELECT 1 FROM supplement_slots WHERE id = ? AND supplement_id = ?', sid, supplementId)) {
    throw badRequest(`slot ${sid} does not belong to ${sup.name}`);
  }
  if (taken) {
    run(
      `INSERT INTO supplement_logs (supplement_id, slot_id, log_date, taken_at, name, dose_amount, dose_unit, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (supplement_id, slot_id, log_date) DO NOTHING`,
      supplementId,
      sid,
      date,
      nowIso(),
      sup.name,
      sup.doseAmount,
      sup.doseUnit,
      nowIso(),
    );
  } else {
    run('DELETE FROM supplement_logs WHERE supplement_id = ? AND slot_id = ? AND log_date = ?', supplementId, sid, date);
  }
  const item = daySupplements(date).find((x) => x.id === supplementId);
  if (!item) throw notFound('no such supplement');
  return item;
}

/** PUT /api/supplements/log body: { date?, supplementId, slotId?, taken? (default true) }. */
export function logFromBody(b: Record<string, unknown>, today: string) {
  const date = b.date == null || b.date === '' ? today : day(b.date);
  const supplementId = int(b.supplementId, 'supplementId', { min: 1 });
  const slotId = b.slotId == null || b.slotId === '' ? null : int(b.slotId, 'slotId', { min: 1 });
  const taken = b.taken == null ? true : bool(b.taken, 'taken');
  const item = setSupplementTaken(date, supplementId, slotId, taken);
  return { date, item, items: daySupplements(date) };
}

/* ---------------- history ---------------- */

export type DayBadge = { supplementId: number; name: string; code: string; kind: SupplementKind; count: number; slots: string[] };

/** What was taken per day in [from, to]: one badge per item per day ("C", "C×2" for two slots). Days without ticks are left out. */
export function rangeSupplementLogs(from: string, to: string): Record<string, DayBadge[]> {
  const rows = all<{ log_date: string; supplement_id: number; name: string; kind: SupplementKind; label: string | null; sort_order: number }>(
    `SELECT l.log_date, l.supplement_id, s.name, s.kind, sl.label, s.sort_order
     FROM supplement_logs l JOIN supplements s ON s.id = l.supplement_id LEFT JOIN supplement_slots sl ON sl.id = l.slot_id
     WHERE l.log_date BETWEEN ? AND ? ORDER BY l.log_date, s.sort_order, s.id, sl.sort_order, sl.id`,
    from,
    to,
  );
  const out: Record<string, DayBadge[]> = {};
  for (const r of rows) {
    const list = (out[r.log_date] ??= []);
    let b = list.find((x) => x.supplementId === r.supplement_id);
    if (!b) {
      b = { supplementId: r.supplement_id, name: r.name, code: shortCode(r.name), kind: r.kind, count: 0, slots: [] };
      list.push(b);
    }
    b.count++;
    if (r.label) b.slots.push(r.label);
  }
  return out;
}
