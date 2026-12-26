/**
 * Strength trends and personal records for one exercise, shared by the Gym hub and the active workout:
 * the estimated 1RM (Epley, the same formula as src/analytics.ts), the live PR check against a session's
 * baseline, and the trend sheet (top weight / est. 1RM / volume + recent sessions).
 */
import { get, qs } from './api.js';
import { lineChart, sparkline } from './charts.js';
import { card, dateDay, dateShort, empty, fmt, h, icon, openSheet, plural, segmented, skeleton } from './dom.js';

/** Estimated one-rep max: weight × (1 + reps / 30); a single is the weight itself. Null for bodyweight or no reps. */
export function e1rm(weightKg, reps) {
  if (weightKg == null || reps == null || !(weightKg > 0) || !(reps >= 1)) return null;
  return Math.round((reps === 1 ? weightKg : weightKg * (1 + reps / 30)) * 100) / 100;
}

const isWorking = (s) => s.completed !== false && !s.isWarmup && s.reps != null && s.reps > 0;

/** The higher of two bests ({ bestWeightKg, bestE1rmKg }), with more sets folded in. */
export function withSets(base, sets) {
  let bw = base?.bestWeightKg ?? null;
  let be = base?.bestE1rmKg ?? null;
  for (const s of sets) {
    if (!isWorking(s) || !(s.weightKg > 0)) continue;
    bw = bw == null ? s.weightKg : Math.max(bw, s.weightKg);
    const est = e1rm(s.weightKg, s.reps);
    if (est != null) be = be == null ? est : Math.max(be, est);
  }
  return { bestWeightKg: bw, bestE1rmKg: be };
}

/**
 * Does a done working set beat the baseline? { weight, e1rm, est } or null. The first time an exercise is done
 * sets the baseline (no history, no PR); ties are not records.
 */
export function prOf(set, baseline) {
  if (!baseline || !isWorking(set) || !(set.weightKg > 0)) return null;
  const est = e1rm(set.weightKg, set.reps);
  const weight = baseline.bestWeightKg != null && set.weightKg > baseline.bestWeightKg + 1e-9;
  const byE1rm = baseline.bestE1rmKg != null && est != null && est > baseline.bestE1rmKg + 1e-9;
  return weight || byE1rm ? { weight, e1rm: byE1rm, est } : null;
}

const METRICS = {
  top: { label: 'Top weight', key: 'topWeightKg', best: 'bestWeightKg', unit: 'kg', digits: 2, cls: 'c-protein' },
  e1rm: { label: 'Est. 1RM', key: 'bestE1rmKg', best: 'bestE1rmKg', unit: 'kg', digits: 1, cls: 'c-kcal' },
  volume: { label: 'Volume', key: 'volumeKg', best: null, unit: 'kg', digits: 0, cls: 'c-mj' },
};
let metric = 'top'; // remembered while the app is open

/**
 * What a finished exercise came to, against last time: { change: { dir, text }, record, next } or null without a
 * done working set. record: the set that beat every earlier workout (the heaviest estimated 1RM of them).
 * next: the weight to try next time, when every set reached the top of the rep range (the rule of src/analytics.ts).
 */
export function recap(ex) {
  const done = ex.sets.filter(isWorking);
  if (!done.length) return null;
  const last = (ex.previous?.sets ?? []).filter(isWorking);
  const top = (sets) => sets.reduce((m, s) => (s.weightKg == null ? m : Math.max(m ?? 0, s.weightKg)), null);
  const reps = (sets, n) => sets.slice(0, n).reduce((sum, s) => sum + s.reps, 0);
  const now = top(done);
  let change = { dir: 0, text: 'First time' };
  if (last.length) {
    const kg = Math.round(((now ?? 0) - (top(last) ?? 0)) * 100) / 100;
    const n = Math.min(done.length, last.length);
    const r = reps(done, n) - reps(last, n);
    const more = done.length - last.length;
    if (kg) change = { dir: Math.sign(kg), text: `${kg > 0 ? '+' : '−'}${fmt(Math.abs(kg), 2)} kg` };
    else if (r) change = { dir: Math.sign(r), text: `${r > 0 ? '+' : '−'}${Math.abs(r)} ${Math.abs(r) === 1 ? 'rep' : 'reps'}` };
    else if (more) change = { dir: Math.sign(more), text: `${more > 0 ? '+' : '−'}${Math.abs(more)} ${Math.abs(more) === 1 ? 'set' : 'sets'}` };
    else change = { dir: 0, text: 'Same' };
  }
  const records = done.map((set) => ({ set, pr: prOf(set, ex.pr) })).filter((x) => x.pr);
  records.sort((a, b) => Number(b.pr.weight) - Number(a.pr.weight) || (b.pr.est ?? 0) - (a.pr.est ?? 0));
  const ready = ex.repMax > 0 && now != null && ex.progression?.incrementKg > 0 && done.length >= ex.targetSets && done.every((s) => s.reps >= ex.repMax);
  return { change, record: records[0] ?? null, next: ready ? Math.round((now + ex.progression.incrementKg) * 100) / 100 : null };
}

export const setsText = (sets) => sets.map((x) => `${x.weightKg == null ? 'BW' : fmt(x.weightKg, 2)}×${x.reps ?? '—'}`).join(', ');

function trendBody(d) {
  if (!d.points.length) return empty('chart', 'No history yet', 'Complete a workout with this exercise to start its strength trend.');
  const pts = d.points;
  const chartHost = h('div', { class: 'st-chart' });
  function drawChart() {
    const m = METRICS[metric];
    const best = m.best ? d[m.best] : null;
    chartHost.replaceChildren(
      lineChart({
        from: pts[0].date,
        to: pts[pts.length - 1].date,
        unit: m.unit,
        digits: m.digits,
        height: 200,
        ariaLabel: `${d.name}: ${m.label}`,
        emptyText: 'Two sessions start the trend line.',
        refs: best != null ? [{ value: best, label: `Best ${fmt(best, m.digits)} kg` }] : [],
        series: [{ label: m.label, cls: m.cls, type: 'linedots', spanGaps: true, points: pts.map((p) => ({ date: p.date, value: p[m.key] })) }],
      }),
    );
  }
  drawChart();
  const tile = (label, value, unit) => h('div', { class: 'stat stat-tile' }, h('span', { class: 'stat-label' }, label), h('span', { class: 'stat-value' }, value, unit && h('span', { class: 'unit' }, unit)));
  const recent = pts.slice(-8).reverse();
  return h(
    'div',
    { class: 'stack st-body' },
    h('div', { class: 'cols-3' }, tile('Best weight', fmt(d.bestWeightKg, 2), 'kg'), tile('Best est. 1RM', fmt(d.bestE1rmKg, 1), 'kg'), tile('Sessions', String(pts.length))),
    segmented(
      Object.entries(METRICS).map(([value, m]) => ({ value, label: m.label })),
      metric,
      (v) => {
        metric = v;
        drawChart();
      },
      { class: 'block', label: 'Trend metric' },
    ),
    chartHost,
    h('div', { class: 'section-label' }, 'Recent sessions'),
    h(
      'div',
      { class: 'list' },
      recent.map((p) =>
        h(
          'div',
          { class: 'list-item st-row' },
          h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, dateDay(p.date)), h('div', { class: 'li-sub num' }, setsText(p.sets) || '—')),
          h('div', { class: 'st-row-figs num' }, h('strong', {}, p.topWeightKg == null ? 'BW' : `${fmt(p.topWeightKg, 2)} kg`), h('span', { class: 'tiny faint' }, p.bestE1rmKg == null ? `${fmt(p.volumeKg)} kg vol` : `1RM ~${fmt(p.bestE1rmKg, 1)}`)),
        ),
      ),
    ),
  );
}

/** Open the strength trend of an exercise in a sheet. */
export function openTrend(name) {
  const host = h('div', { class: 'st-host' }, skeleton(40, 200, 120));
  openSheet(name, host, { class: 'st-sheet' });
  get(`/api/workouts/exercises/history${qs({ name, limit: 30 })}`)
    .then((d) => host.replaceChildren(trendBody(d)))
    .catch((err) => host.replaceChildren(h('p', { class: 'small c-danger' }, err.message)));
}

/* ---------------- every lift at a glance ---------------- */

const STUCK_AFTER = 4; // workouts without a new best
const SHOWN = 6;
let showAll = false; // remembered while the app is open

const liftState = (l) => (l.change == null ? 'new' : l.change.pct <= -1 ? 'down' : l.sinceBest >= STUCK_AFTER ? 'stuck' : l.change.pct >= 1 ? 'up' : 'same');

function liftRow(l) {
  const state = liftState(l);
  const pct = l.change?.pct;
  const last = l.lastSet && `${l.lastSet.weightKg ? `${fmt(l.lastSet.weightKg, 2)} kg` : 'Bodyweight'} × ${l.lastSet.reps}`;
  const note = l.newBest
    ? h('span', { class: 'c-protein' }, 'new best')
    : l.sinceBest >= STUCK_AFTER
      ? h('span', { class: 'c-warn' }, `stuck for ${l.sinceBest} workouts`)
      : l.change == null
        ? 'first time'
        : null;
  return h(
    'button',
    { type: 'button', class: 'st-lift', onclick: () => openTrend(l.name) },
    h('span', { class: 'st-lift-main' }, h('span', { class: 'st-lift-name' }, l.name), h('span', { class: 'st-lift-sub num' }, last, last && note ? ' · ' : null, note)),
    l.points.length > 1 ? sparkline(l.points, { className: `is-${state}` }) : null,
    h('span', { class: ['st-lift-pct num', `is-${state}`] }, pct == null ? '' : !pct ? '=' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`),
  );
}

/** How strong you are getting: a row per lift, tap for its trend. null until a lift was done twice. */
export function strengthCard(strength) {
  const lifts = strength?.lifts ?? [];
  const compared = lifts.filter((l) => l.change);
  if (!compared.length) return null;
  const count = (state) => compared.filter((l) => liftState(l) === state).length;
  const [up, stuck] = [count('up'), count('stuck')];
  const first = compared.reduce((d, l) => (l.points[0].date < d ? l.points[0].date : d), compared[0].points[0].date);
  const host = h('section', { class: 'card st-card' });
  const draw = () => {
    const rows = showAll ? lifts : lifts.slice(0, SHOWN);
    const more = lifts.length > SHOWN + 1;
    host.replaceChildren(
      h('div', { class: 'card-head' }, h('h2', {}, 'Your strength'), h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, `since ${dateShort(first)}`)),
      h('p', { class: 'st-headline' }, icon('trendUp'), h('span', {}, h('b', {}, `${up} of ${compared.length}`), ` ${compared.length === 1 ? 'lift' : 'lifts'} going up`, stuck ? h('span', { class: 'muted' }, ` · ${stuck} stuck`) : null)),
      h('div', { class: 'st-lifts' }, (more ? rows : lifts).map(liftRow)),
      ...(more
        ? [
            h(
              'button',
              {
                type: 'button',
                class: 'btn btn-ghost btn-sm btn-block mt-1',
                'aria-expanded': String(showAll),
                onclick: () => {
                  showAll = !showAll;
                  draw();
                },
              },
              showAll ? 'Show fewer' : `Show ${plural(lifts.length - SHOWN, 'more lift')}`,
              icon(showAll ? 'chevronUp' : 'chevronDown'),
            ),
          ]
        : []),
      h('p', { class: 'tiny faint mt-1' }, `Counted from weight and reps together (estimated one-rep max), so an extra rep counts too. Stuck: no new best in ${STUCK_AFTER} workouts or more.`),
    );
  };
  draw();
  return host;
}
