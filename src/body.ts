/** Daily biometrics (weight, waist, body fat, steps), progress photos and Mounjaro shots. Supplement ticks: supplements.ts. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compositionSeries, daysSinceShot, energyUse, latestComposition, progressFraction, shotDayCorrelation, type WeighIn, weightPace } from './analytics.ts';
import { config } from './config.ts';
import { all, get, photosDir, run, toApi, type Param } from './db.ts';
import { intakeByDay } from './food.ts';
import { badRequest, day, has, HttpError, int, intOrNull, notFound, num, numOrNull, oneOf, str } from './http.ts';
import { baselineComposition, getSettings } from './settings.ts';
import { rangeSupplementLogs } from './supplements.ts';
import { addDays, localDay, nowIso } from './time.ts';

/* ---------------- ranges ---------------- */

export const RANGES = ['14d', '30d', '90d', 'all'] as const;
export type Range = (typeof RANGES)[number];

export function parseRange(v: string | null | undefined, fallback: Range = '30d'): Range {
  return (RANGES as readonly string[]).includes(v ?? '') ? (v as Range) : fallback;
}

/** First day of a chart range ending on `to`. "all" starts at the first measurement (or baseline date). */
export function rangeStart(range: Range, to: string): string {
  if (range !== 'all') return addDays(to, -(Number.parseInt(range, 10) - 1));
  const first = get<{ d: string | null }>('SELECT MIN(log_date) AS d FROM daily_metrics WHERE weight_kg IS NOT NULL OR waist_cm IS NOT NULL OR body_fat_pct IS NOT NULL')?.d;
  const baseline = getSettings().baselineDate;
  const candidates = [first, baseline].filter((d): d is string => !!d && d <= to);
  const start = candidates.length ? candidates.sort()[0]! : addDays(to, -29);
  // Keep "all" at least two weeks wide so a chart has room.
  return start > addDays(to, -13) ? addDays(to, -13) : start;
}

/* ---------------- daily metrics ---------------- */

export type DailyMetric = {
  logDate: string;
  weightKg: number | null;
  waistCm: number | null;
  bodyFatPct: number | null;
  steps: number | null;
  notes: string;
  updatedAt: string | null;
};

export function emptyMetric(date: string): DailyMetric {
  return { logDate: date, weightKg: null, waistCm: null, bodyFatPct: null, steps: null, notes: '', updatedAt: null };
}

/**
 * The columns a day shows. The old supplement ticks (creatine_am, magnesium, …) stay in the table as they were but are
 * no longer read: since migration 7 ticks live in supplement_logs (supplements.ts).
 */
const METRIC_COLUMNS = 'log_date, weight_kg, waist_cm, body_fat_pct, steps, notes, updated_at';

export function getMetric(date: string): DailyMetric {
  const r = get(`SELECT ${METRIC_COLUMNS} FROM daily_metrics WHERE log_date = ?`, date);
  return r ? toApi<DailyMetric>(r) : emptyMetric(date);
}

export function metricsBetween(from: string, to: string): DailyMetric[] {
  return all(`SELECT ${METRIC_COLUMNS} FROM daily_metrics WHERE log_date BETWEEN ? AND ? ORDER BY log_date`, from, to).map((r) => toApi<DailyMetric>(r));
}

/** Upsert one day. Fields left out keep their value; null clears a number. */
export function putMetric(date: string, body: Record<string, unknown>): DailyMetric {
  const cur = getMetric(date);
  const next: DailyMetric = { ...cur };
  if (has(body, 'weightKg')) next.weightKg = numOrNull(body.weightKg, 'weightKg', { min: 30, max: 350 });
  if (has(body, 'waistCm')) next.waistCm = numOrNull(body.waistCm, 'waistCm', { min: 40, max: 250 });
  if (has(body, 'bodyFatPct')) next.bodyFatPct = numOrNull(body.bodyFatPct, 'bodyFatPct', { min: 3, max: 70 });
  if (has(body, 'steps')) next.steps = intOrNull(body.steps, 'steps', { min: 0, max: 150_000 });
  if (has(body, 'notes')) next.notes = str(body.notes, 'notes', 1000);
  run(
    `INSERT INTO daily_metrics (log_date, weight_kg, waist_cm, body_fat_pct, steps, notes, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (log_date) DO UPDATE SET weight_kg = excluded.weight_kg, waist_cm = excluded.waist_cm, body_fat_pct = excluded.body_fat_pct,
       steps = excluded.steps, notes = excluded.notes, updated_at = excluded.updated_at`,
    date,
    next.weightKg,
    next.waistCm,
    next.bodyFatPct,
    next.steps,
    next.notes,
    nowIso(),
  );
  return getMetric(date);
}

export function deleteMetric(date: string): void {
  if (!run('DELETE FROM daily_metrics WHERE log_date = ?', date).changes) throw notFound('nothing logged on that day');
}

/** Body fat % known before `date`: the last measurement, else the baseline. */
function bodyFatBefore(date: string): number {
  const r = get<{ v: number }>('SELECT body_fat_pct AS v FROM daily_metrics WHERE log_date < ? AND body_fat_pct IS NOT NULL ORDER BY log_date DESC LIMIT 1', date);
  return r?.v ?? getSettings().baselineBodyFatPct;
}

const toWeighIn = (m: DailyMetric): WeighIn => ({ date: m.logDate, weightKg: m.weightKg, bodyFatPct: m.bodyFatPct, waistCm: m.waistCm });

/** Chart series for [range ending at `to`]: weight, 7-day average, body fat, lean/fat mass, waist. */
export function bodySeries(range: Range, to: string) {
  const from = rangeStart(range, to);
  const entries = metricsBetween(addDays(from, -6), to);
  return { range, from, to, points: compositionSeries(entries.map(toWeighIn), from, to, bodyFatBefore(from)) };
}

/** The pace of the weight over the four weeks up to `date`, against the target range. */
export function currentPace(date: string) {
  const s = getSettings();
  return weightPace(metricsBetween(addDays(date, -27), date).map(toWeighIn), date, { min: s.targetWeightMin, max: s.targetWeightMax });
}

/** The calories used a day over the four weeks up to `date`, from the own food log and weigh-ins. */
export function currentEnergy(date: string) {
  const from = addDays(date, -27);
  return energyUse(metricsBetween(from, date).map(toWeighIn), intakeByDay(from, date), date, localDay());
}

/** The latest weigh-in up to `date`, with body composition and progress towards the targets. */
export function bodyStatus(date: string) {
  const s = getSettings();
  const recent = metricsBetween(addDays(date, -400), date);
  const latest = latestComposition(recent.map(toWeighIn), s.baselineBodyFatPct);
  const base = baselineComposition(s);
  const currentWeight = latest.avg7 ?? latest.weightKg;
  const pct = progressFraction;
  const waistDelta = latest.waistCm != null && s.baselineWaistCm != null ? Math.round((latest.waistCm - s.baselineWaistCm) * 10) / 10 : null;
  return {
    latest,
    baseline: { date: s.baselineDate, weightKg: s.baselineWeightKg, bodyFatPct: s.baselineBodyFatPct, waistCm: s.baselineWaistCm, ...base },
    targets: {
      weight: { current: currentWeight, baseline: s.baselineWeightKg, target: s.targetWeightKg, min: s.targetWeightMin, max: s.targetWeightMax, toGo: currentWeight == null ? null : Math.round((currentWeight - s.targetWeightKg) * 10) / 10, progress: pct(s.baselineWeightKg, currentWeight, s.targetWeightKg), inRange: currentWeight != null && currentWeight >= s.targetWeightMin && currentWeight <= s.targetWeightMax },
      bodyFat: { current: latest.bodyFatPct, estimated: latest.bodyFatEstimated, baseline: s.baselineBodyFatPct, target: s.targetBodyFatPct, min: s.targetBodyFatMin, max: s.targetBodyFatMax, toGo: latest.bodyFatPct == null ? null : Math.round((latest.bodyFatPct - s.targetBodyFatPct) * 10) / 10, progress: pct(s.baselineBodyFatPct, latest.bodyFatPct, s.targetBodyFatPct), inRange: latest.bodyFatPct != null && latest.bodyFatPct >= s.targetBodyFatMin && latest.bodyFatPct <= s.targetBodyFatMax },
      leanMass: { current: latest.leanMassKg, baseline: base.leanMassKg, target: s.targetLeanMassKg, min: s.targetLeanMassMin, max: s.targetLeanMassMax, toGo: latest.leanMassKg == null ? null : Math.round((s.targetLeanMassKg - latest.leanMassKg) * 10) / 10, progress: pct(base.leanMassKg, latest.leanMassKg, s.targetLeanMassKg), inRange: latest.leanMassKg != null && latest.leanMassKg >= s.targetLeanMassMin && latest.leanMassKg <= s.targetLeanMassMax },
      waist: { currentCm: latest.waistCm, baselineCm: s.baselineWaistCm, deltaCm: waistDelta, targetDeltaCm: s.targetWaistDeltaCm, minDeltaCm: s.targetWaistDeltaMin, maxDeltaCm: s.targetWaistDeltaMax, progress: waistDelta == null ? null : pct(0, waistDelta, s.targetWaistDeltaCm), inRange: waistDelta != null && waistDelta >= s.targetWaistDeltaMin && waistDelta <= s.targetWaistDeltaMax },
    },
  };
}

export function metricsPage(range: Range, date: string) {
  const series = bodySeries(range, date);
  return {
    ...series,
    entries: metricsBetween(series.from, date).reverse(),
    /** Supplements & medications ticked per day in the range: { "2026-12-13": [{ code: "C", count: 1, … }] }. */
    supplementLogs: rangeSupplementLogs(series.from, date),
    today: getMetric(date),
    status: bodyStatus(date),
  };
}

/* ---------------- progress photos ---------------- */

export const POSES = ['front', 'side', 'back', 'other'] as const;
export type Photo = { id: number; logDate: string; filename: string; mimeType: string; pose: (typeof POSES)[number]; notes: string; createdAt: string; url: string; /** A small copy for the overview; null when there is none (yet). */ previewUrl: string | null };

/** JPEG, PNG or WebP by their first bytes; anything else is refused. */
export function detectImage(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

/** A short mark that differs for every photo ever stored (from its random file name), without giving the name away. */
export const photoVersion = (p: Pick<Photo, 'filename'>): string => crypto.createHash('sha256').update(`photo:${p.filename}`).digest('hex').slice(0, 16);

/**
 * Photo ids count from 1 in every account, so /api/photos/1/file means another photo per account: the version in the
 * address keeps a browser that two people use from showing one account's picture in the other.
 */
const photoView = (r: Record<string, unknown>): Photo => {
  const p = toApi<Omit<Photo, 'url' | 'previewUrl'>>(r);
  const url = `/api/photos/${p.id}/file?v=${photoVersion(p)}`;
  return { ...p, url, previewUrl: SAFE_NAME.test(p.filename) && fs.existsSync(previewFilePath(p)) ? `${url}&size=small` : null };
};

export function listPhotos(): Photo[] {
  return all('SELECT * FROM progress_photos ORDER BY log_date DESC, id DESC').map(photoView);
}

export function getPhoto(id: number): Photo {
  const r = get('SELECT * FROM progress_photos WHERE id = ?', id);
  if (!r) throw notFound('no such photo');
  return photoView(r);
}

export function savePhoto(input: { date: unknown; pose: unknown; notes: unknown; data: Buffer; preview?: Buffer | null }): Photo {
  const date = day(input.date);
  const pose = oneOf(input.pose || 'front', 'pose', POSES);
  const notes = str(input.notes, 'notes', 500);
  if (!input.data.length) throw badRequest('the photo is empty');
  if (input.data.length > config.maxPhotoBytes) throw new HttpError(413, 'photo too large (max 10 MB)');
  const kind = detectImage(input.data);
  if (!kind) throw badRequest('only JPEG, PNG or WebP photos are accepted');
  const dir = photosDir();
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${date}-${pose}-${crypto.randomBytes(8).toString('hex')}.${kind.ext}`;
  fs.writeFileSync(path.join(dir, filename), input.data, { mode: 0o600 });
  const { lastInsertRowid } = run('INSERT INTO progress_photos (log_date, filename, mime_type, pose, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)', date, filename, kind.mime, pose, notes, nowIso());
  // The photo itself counts: without a (good) preview the overview shows the photo.
  if (input.preview && isPreview(input.preview)) writePreview({ filename }, input.preview);
  return getPhoto(lastInsertRowid);
}

/* A small copy for the overview, made by the browser (there is no image library here). It lives next to the photo. */
const MAX_PREVIEW_BYTES = 400 * 1024;
const isPreview = (data: Buffer): boolean => data.length <= MAX_PREVIEW_BYTES && detectImage(data)?.ext === 'jpg';
const writePreview = (p: Pick<Photo, 'filename'>, data: Buffer): void => fs.writeFileSync(previewFilePath(p), data, { mode: 0o600 });

/** The preview of a photo stored earlier. `version` (photoVersion) says which photo it was made from: ids alone repeat across accounts. */
export function setPhotoPreview(id: number, version: unknown, data: Buffer): Photo {
  const p = getPhoto(id);
  if (version !== photoVersion(p)) throw new HttpError(409, 'this preview belongs to another photo');
  if (!isPreview(data)) throw badRequest('a preview must be a JPEG of at most 400 kB');
  writePreview(p, data);
  return getPhoto(id);
}

const SAFE_NAME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z]+-[0-9a-f]{16}\.(jpg|png|webp)$/;

/** The file on disk for a photo, checked to be a plain name inside the photos folder. */
export function photoFilePath(p: Pick<Photo, 'filename'>): string {
  if (!SAFE_NAME.test(p.filename)) throw notFound('no such photo');
  const dir = path.resolve(photosDir());
  const file = path.resolve(dir, p.filename);
  if (path.dirname(file) !== dir) throw notFound('no such photo');
  return file;
}
export const previewFilePath = (p: Pick<Photo, 'filename'>): string => photoFilePath(p).replace(/\.\w+$/, '.small.jpg');

export function updatePhoto(id: number, body: Record<string, unknown>): Photo {
  getPhoto(id);
  if (has(body, 'pose')) run('UPDATE progress_photos SET pose = ? WHERE id = ?', oneOf(body.pose, 'pose', POSES), id);
  if (has(body, 'notes')) run('UPDATE progress_photos SET notes = ? WHERE id = ?', str(body.notes, 'notes', 500), id);
  if (has(body, 'date')) run('UPDATE progress_photos SET log_date = ? WHERE id = ?', day(body.date), id);
  return getPhoto(id);
}

export function deletePhoto(id: number): void {
  const p = getPhoto(id);
  run('DELETE FROM progress_photos WHERE id = ?', id);
  for (const file of [previewFilePath(p), photoFilePath(p)]) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* already gone, or never made */
    }
  }
}

/** A data URL or plain base64 → bytes. */
export function decodeBase64Image(v: unknown): Buffer {
  if (typeof v !== 'string' || !v) throw badRequest('data must be a base64 image (or data: URL)');
  const m = /^data:([a-z/+.-]+);base64,(.*)$/is.exec(v);
  const b64 = (m ? m[2]! : v).replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64)) throw badRequest('data is not valid base64');
  return Buffer.from(b64, 'base64');
}

export type MultipartPart = { name: string; filename: string | null; contentType: string | null; data: Buffer };

/** A small multipart/form-data parser (enough for one photo plus a few text fields). */
export function parseMultipart(body: Buffer, contentType: string): MultipartPart[] {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = m?.[1] ?? m?.[2];
  if (!boundary || boundary.length > 200) throw badRequest('multipart body without a boundary');
  const delim = Buffer.from(`--${boundary}`);
  const parts: MultipartPart[] = [];
  let pos = body.indexOf(delim);
  while (pos >= 0) {
    pos += delim.length;
    if (body.subarray(pos, pos + 2).toString() === '--') break;
    if (body.subarray(pos, pos + 2).toString() === '\r\n') pos += 2;
    const headerEnd = body.indexOf('\r\n\r\n', pos);
    if (headerEnd < 0) break;
    const headers = body.subarray(pos, headerEnd).toString('utf8');
    const next = body.indexOf(delim, headerEnd + 4);
    if (next < 0) break;
    let end = next;
    if (body[end - 2] === 0x0d && body[end - 1] === 0x0a) end -= 2;
    const disp = /content-disposition:[^\r\n]*/i.exec(headers)?.[0] ?? '';
    const name = /\bname="([^"]*)"/i.exec(disp)?.[1] ?? '';
    const filename = /\bfilename="([^"]*)"/i.exec(disp)?.[1] ?? null;
    const ctype = /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim() ?? null;
    parts.push({ name, filename, contentType: ctype, data: body.subarray(headerEnd + 4, end) });
    pos = next;
    if (parts.length > 20) throw badRequest('too many parts');
  }
  return parts;
}

/* ---------------- Mounjaro ---------------- */

export type MounjaroLog = { id: number; injectedAt: string; doseMg: number; site: string; appetiteScore: number | null; sideEffectScore: number | null; notes: string; createdAt: string };

export function listShots(): MounjaroLog[] {
  return all('SELECT * FROM mounjaro_logs ORDER BY injected_at DESC, id DESC').map((r) => toApi<MounjaroLog>(r));
}

function shotFields(body: Record<string, unknown>, partial: boolean): Record<string, Param> {
  const f: Record<string, Param> = {};
  if (!partial || has(body, 'injectedAt') || has(body, 'date')) f.injected_at = day(body.injectedAt ?? body.date, 'injectedAt');
  if (!partial || has(body, 'doseMg')) f.dose_mg = num(body.doseMg, 'doseMg', { min: 0.25, max: 30 });
  if (has(body, 'site')) f.site = str(body.site, 'site', 60);
  else if (!partial) f.site = '';
  if (has(body, 'appetiteScore')) f.appetite_score = body.appetiteScore == null || body.appetiteScore === '' ? null : int(body.appetiteScore, 'appetiteScore', { min: 1, max: 5 });
  if (has(body, 'sideEffectScore')) f.side_effect_score = body.sideEffectScore == null || body.sideEffectScore === '' ? null : int(body.sideEffectScore, 'sideEffectScore', { min: 1, max: 5 });
  if (has(body, 'notes')) f.notes = str(body.notes, 'notes', 1000);
  else if (!partial) f.notes = '';
  return f;
}

export function getShot(id: number): MounjaroLog {
  const r = get('SELECT * FROM mounjaro_logs WHERE id = ?', id);
  if (!r) throw notFound('no such shot');
  return toApi<MounjaroLog>(r);
}

export function createShot(body: Record<string, unknown>): MounjaroLog {
  const f = shotFields(body, false);
  f.created_at = nowIso();
  const cols = Object.keys(f);
  const { lastInsertRowid } = run(`INSERT INTO mounjaro_logs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...Object.values(f));
  return getShot(lastInsertRowid);
}

export function updateShot(id: number, body: Record<string, unknown>): MounjaroLog {
  getShot(id);
  const f = shotFields(body, true);
  const cols = Object.keys(f);
  if (cols.length) run(`UPDATE mounjaro_logs SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...Object.values(f), id);
  return getShot(id);
}

export function deleteShot(id: number): void {
  if (!run('DELETE FROM mounjaro_logs WHERE id = ?', id).changes) throw notFound('no such shot');
}

/** Day counter for `date`: Day 0 is the injection day. */
export function mounjaroStatus(date: string) {
  const shots = listShots();
  const past = shots.filter((s) => s.injectedAt <= date);
  const last = past[0] ?? null;
  const since = daysSinceShot(past.map((s) => s.injectedAt), date);
  return {
    daysSinceLastShot: since,
    dayLabel: since == null ? null : `Day ${since}`,
    lastShot: last,
    nextShotDue: last ? addDays(last.injectedAt, 7) : null,
    totalShots: shots.length,
  };
}

export function mounjaroPage(date: string) {
  const shots = listShots();
  const first = shots.length ? shots[shots.length - 1]!.injectedAt : null;
  // Today is not finished: half a day of food would pull the average of its day after the shot down.
  const intake = first ? intakeByDay(first, date).filter((d) => d.date !== localDay()) : [];
  return { status: mounjaroStatus(date), logs: shots, correlation: shotDayCorrelation(shots.map((s) => s.injectedAt), intake) };
}
