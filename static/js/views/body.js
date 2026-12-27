/**
 * Body: daily biometrics (weight, waist, body fat, steps, supplements, fluids), the Mounjaro tracker and progress photos.
 * Routes: /body and /metrics (daily log), /progress (what changed since the start, month by month), /mounjaro, /photos — the active sub-tab comes from ctx.tab.
 */
import { addDays, api, del, get, isDay, patch, post, put, qs } from '../api.js';
import { legend, lineChart, sparkline } from '../charts.js';
import { hydrationCard, litres } from '../hydration.js';
import { supplementBadges, supplementChips, supplementsEmpty } from '../supplements.js';
import { wearableDayCard } from '../wearable.js';
import {
  bar,
  busy,
  buzz,
  card,
  clamp,
  confirmTap,
  dateDay,
  dateLong,
  dateShort,
  empty,
  field,
  fixed,
  fmt,
  h,
  icon,
  numVal,
  openSheet,
  plural,
  relDay,
  segmented,
  signed,
  skeleton,
  toast,
  toastError,
  unitInput,
} from '../dom.js';

const ALL_TABS = [
  { key: 'daily', href: '/body', label: 'Daily log', icon: 'scale' },
  { key: 'progress', href: '/progress', label: 'Progress', icon: 'chart' },
  { key: 'mounjaro', href: '/mounjaro', label: 'GLP-1 / Shots', icon: 'syringe' },
  { key: 'photos', href: '/photos', label: 'Photos', icon: 'camera' },
];

const SUBTITLES = {
  daily: 'Weigh-ins, waist, steps, supplements and medications.',
  progress: 'What changed, and how much of it is fat.',
  mounjaro: 'Shots, dose and how they shape your appetite.',
  photos: 'Private progress photos: same spot, same light.',
};

export default async function render(ctx) {
  // The Mounjaro tracker is a per-account feature (switched on by an admin).
  const TABS = ALL_TABS.filter((t) => t.key !== 'mounjaro' || !ctx.me || ctx.me.features?.mounjaro);
  const tab = TABS.some((t) => t.key === ctx.tab) ? ctx.tab : 'daily';
  const host = h('div', { class: 'stack loose bd-host' }, skeleton(200, 120));
  const head = h('div', { class: 'page-head' }, h('h1', {}, 'Body'), h('p', { class: 'sub' }, SUBTITLES[tab]));
  const nav = h(
    'nav',
    { class: 'subtabs bd-tabs', 'aria-label': 'Body sections' },
    TABS.map((t) => h('a', { href: t.href, class: { on: t.key === tab }, 'aria-current': t.key === tab ? 'page' : null }, icon(t.icon), t.label)),
  );
  if (tab === 'daily') await dailyTab(ctx, host);
  else if (tab === 'progress') await progressTab(ctx, host);
  else if (tab === 'mounjaro') await mounjaroTab(ctx, host);
  else await photosTab(ctx, host);
  ctx.root.replaceChildren(head, nav, host);
}

/** A labelled block that is NOT a <label> (so taps on chips/segments never re-target). */
function group(label, node, help) {
  return h('div', { class: 'field' }, h('span', { class: 'label' }, label), node, help && h('span', { class: 'help' }, help));
}

/* ================================================================================================ daily log */

async function dailyTab(ctx, host) {
  let settings = null;
  let allDays = false; // the table shows a week until asked for more

  async function show(date, { scroll = false } = {}) {
    const [metric, around, history, s, fluids, supps, wear] = await Promise.all([
      get(`/api/metrics/${date}`),
      get(`/api/metrics${qs({ range: '14d', date })}`),
      get(`/api/metrics${qs({ range: '30d', date: ctx.today })}`),
      settings ? Promise.resolve(settings) : get('/api/settings'),
      get(`/api/hydration${qs({ date })}`).catch(() => null),
      get(`/api/supplements/day${qs({ date })}`).catch(() => ({ items: [] })),
      get(`/api/wearable${qs({ days: 1, date })}`).catch(() => null),
    ]);
    settings = s;
    if (!ctx.alive()) return;
    host.replaceChildren(
      h(
        'div',
        { class: 'grid-2' },
        h('div', { class: 'col' }, dailyForm(date, metric, around, s, supps.items, !!wear?.connected), fluids && fluidsCard(date, fluids), wearableDayCard(wear?.today)),
        h('div', { class: 'col' }, statusCard(history.status, s), historyCard(history.entries, history.supplementLogs ?? {})),
      ),
    );
    if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** Saves what is filled in but not saved yet; the form on screen sets it. */
  let saveRest = async () => {};
  ctx.onCleanup(() => saveRest());
  async function go(date, opts) {
    await saveRest();
    ctx.setQuery({ date: date === ctx.today ? null : date });
    return show(date, opts).catch((err) => toast(err.message, { type: 'error' }));
  }

  function dailyForm(date, m, around, s, suppItems, ghConnected) {
    const dateInput = h('input', {
      type: 'date',
      value: date,
      max: ctx.today,
      'aria-label': 'Date',
      onchange: () => {
        if (isDay(dateInput.value) && dateInput.value <= ctx.today) go(dateInput.value);
      },
    });
    const prev = h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Previous day', onclick: () => go(addDays(date, -1)) }, icon('chevronLeft'));
    const next = h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Next day', disabled: date >= ctx.today, onclick: () => go(addDays(date, 1)) }, icon('chevronRight'));

    const weight = unitInput('kg', { value: m.weightKg ?? '', step: '0.1', min: 30, max: 350, placeholder: '—', 'aria-label': 'Weight in kg' });
    const waist = unitInput('cm', { value: m.waistCm ?? '', step: '0.1', min: 40, max: 250, placeholder: '—', 'aria-label': 'Waist in cm' });
    const bf = unitInput('%', { value: m.bodyFatPct ?? '', step: '0.1', min: 3, max: 70, placeholder: 'optional', 'aria-label': 'Body fat percent' });
    const steps = unitInput('steps', { value: m.steps ?? '', step: '1', min: 0, max: 150000, inputmode: 'numeric', placeholder: '—', 'aria-label': 'Steps' });
    const addSteps = (n) => {
      steps.input.value = String(Math.max(0, Math.round((numVal(steps.input) ?? 0) + n)));
    };
    const syncStepsChip =
      ghConnected &&
      h(
        'button',
        {
          type: 'button',
          class: 'chip',
          onclick: (e) =>
            busy(e.currentTarget, async () => {
              const daysAgo = Math.max(0, Math.round((Date.parse(ctx.today) - Date.parse(date)) / 86_400_000));
              await post('/api/google-health/sync', { days: Math.min(90, Math.max(2, daysAgo + 1)), stepsOnly: true });
              const fresh = await get(`/api/metrics/${date}`);
              m.steps = fresh.steps;
              steps.input.value = fresh.steps ?? '';
              toast(fresh.steps != null ? `${fmt(fresh.steps)} steps synced from Google Health` : `No Google Health steps for ${relDay(date, ctx.today)}`, { type: fresh.steps != null ? 'success' : 'info' });
            }),
        },
        icon('refresh'),
        'Sync Fitbit',
      );
    const notes = h('textarea', { rows: 2, maxlength: 1000, placeholder: 'Sleep, energy, anything worth remembering…', value: m.notes ?? '' });

    // Weekly steps average (the 7 days ending on this date), neutral wording.
    const from = addDays(date, -6);
    const stepDays = around.entries.filter((e) => e.logDate >= from && e.logDate <= date && e.steps != null);
    const avgSteps = stepDays.length ? Math.round(stepDays.reduce((n, e) => n + e.steps, 0) / stepDays.length) : null;
    const stepsHelp =
      avgSteps != null
        ? `7-day average ${fmt(avgSteps)} steps (${plural(stepDays.length, 'day')} logged). Usual range ${fmt(s.stepsRangeMin)}–${fmt(s.stepsRangeMax)}.`
        : `Any movement counts. Usual range ${fmt(s.stepsRangeMin)}–${fmt(s.stepsRangeMax)}.`;

    /** Only what you changed: the rest may have been logged somewhere else since this page opened. */
    const changed = () => {
      const st = numVal(steps.input);
      const now = { weightKg: numVal(weight.input), waistCm: numVal(waist.input), bodyFatPct: numVal(bf.input), steps: st == null ? null : Math.round(st), notes: notes.value.trim() };
      return Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== (m[k] ?? (k === 'notes' ? '' : null))));
    };
    const save = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'submit' }, icon('save'), 'Save');
    // The chips on this page save right away, so nobody expects to lose a weight by opening another page.
    saveRest = async () => {
      saveRest = async () => {};
      const body = changed();
      const names = Object.keys(body).map((k) => ({ weightKg: 'weight', waistCm: 'waist', bodyFatPct: 'body fat', steps: 'steps', notes: 'notes' })[k]);
      const wrong = [weight, waist, bf, steps].find((x) => !x.input.checkValidity());
      if (wrong) return toast(`${wrong.input.getAttribute('aria-label')} is not saved: ${wrong.input.validationMessage}`, { type: 'error' });
      if (!names.length) return;
      try {
        await put(`/api/metrics/${date}`, body);
        const before = Object.fromEntries(Object.keys(body).map((k) => [k, m[k] ?? null]));
        const undo = async () => {
          await put(`/api/metrics/${date}`, before);
          toast('Undone', { type: 'info' });
        };
        toast(`Saved your ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]} · ${relDay(date, ctx.today)}`, { action: { label: 'Undo', fn: () => busy(null, undo) } });
      } catch (err) {
        toast(`Your ${names.join(', ')} could not be saved: ${err.message}`, { type: 'error' });
      }
    };
    const form = h(
      'form',
      {
        class: 'stack',
        onsubmit: (e) => {
          e.preventDefault();
          busy(save, async () => {
            const body = changed();
            if (Object.keys(body).length) await put(`/api/metrics/${date}`, body);
            saveRest = async () => {};
            toast(`Saved · ${relDay(date, ctx.today)}`);
            await show(date);
          });
        },
      },
      h('div', { class: 'date-bar' }, prev, dateInput, next),
      h('div', { class: 'form-grid' }, group('Weight', weight), group('Waist (at navel)', waist), group('Body fat', bf, 'Only if measured'), group('Steps', h('div', { class: 'stack tight' }, steps, h('div', { class: 'chips' }, syncStepsChip, [500, 1000, 2000].map((n) => h('button', { type: 'button', class: 'chip', onclick: () => addSteps(n) }, `+${fmt(n)}`)))))),
      h('p', { class: 'small muted' }, stepsHelp),
      group('Supplements & medications', supplementChips({ date, items: suppItems, toastOnTick: true }) ?? supplementsEmpty(), suppItems.length ? 'Tap to tick; saved right away.' : null),
      group('Notes', notes),
      save,
    );
    return card({ title: `Daily log · ${relDay(date, ctx.today)}`, hint: date !== ctx.today ? dateLong(date) : null, class: 'bd-daily' }, form);
  }

  /** The day's drinks (backfill a past day here) with the week before it. */
  function fluidsCard(date, fl) {
    const reload = async () => {
      try {
        const next = await get(`/api/hydration${qs({ date })}`);
        if (ctx.alive()) el.replaceWith((el = fluidsCard(date, next)));
      } catch (err) {
        toast(err.message, { type: 'error' });
      }
    };
    const w = fl.week;
    const max = Math.max(fl.goalMl, ...w.days.map((x) => x.totalMl), 1);
    const week = h(
      'div',
      { class: 'stack tight' },
      h(
        'div',
        { class: 'hy-week', 'aria-label': 'Fluids on the 7 days before' },
        w.days.map((x) =>
          h('div', { class: ['hy-week-day', x.totalMl >= fl.goalMl && 'hit'], title: `${dateShort(x.date)} · ${litres(x.totalMl)}` }, h('i', { vars: { '--p': clamp(x.totalMl / max, 0, 1) } }), h('span', {}, dateDay(x.date).slice(0, 2))),
        ),
      ),
      h(
        'p',
        { class: 'tiny faint' },
        w.avgMl == null ? 'No drinks logged in the 7 days before.' : `7-day average ${litres(w.avgMl)} (${plural(w.daysLogged, 'day')} logged) · ${w.daysAtGoal} at the ${litres(fl.goalMl)} goal`,
      ),
    );
    let el = hydrationCard({ date, data: fl, onChange: reload, title: `Fluids · ${relDay(date, ctx.today)}` });
    el.append(week);
    return el;
  }

  function statusCard(st, s) {
    const L = st.latest;
    const T = st.targets;
    const tile = (label, value, unit, goal, sub, inRange, badge) =>
      h(
        'div',
        { class: ['target-tile', inRange && 'in'] },
        h('div', { class: 'row between' }, h('span', { class: 'tt-label' }, label), badge),
        h('div', { class: 'tt-value' }, value, value !== '—' && h('span', { class: 'unit faint small' }, ` ${unit}`)),
        sub && h('div', { class: 'tt-goal' }, sub),
        h('div', { class: 'tt-goal' }, goal),
      );
    const waistDelta = T.waist.deltaCm;
    return card(
      { title: 'Where you are', hint: L.date ? `as of ${dateShort(L.date)}` : null },
      L.date == null && L.waistCm == null
        ? empty('scale', 'No weigh-ins yet', 'Log your weight above to see body composition and progress toward your targets.')
        : h(
            'div',
            { class: 'target-strip bd-status' },
            tile('Weight', fixed(L.avg7 ?? L.weightKg), 'kg', `Target ${fmt(T.weight.min, 1)}–${fmt(T.weight.max, 1)} kg`, L.avg7 != null && L.weightKg != null ? `7-day avg · last ${fixed(L.weightKg)}` : null, T.weight.inRange),
            tile('Body fat', fixed(L.bodyFatPct), '%', `Target ${fmt(T.bodyFat.min, 1)}–${fmt(T.bodyFat.max, 1)}%`, null, T.bodyFat.inRange, L.bodyFatEstimated && L.bodyFatPct != null ? h('span', { class: 'badge' }, 'est.') : null),
            tile('Lean mass', fixed(L.leanMassKg), 'kg', `Target ${fmt(T.leanMass.min, 1)}–${fmt(T.leanMass.max, 1)} kg`, 'estimated', T.leanMass.inRange),
            tile(
              'Waist',
              fixed(L.waistCm),
              'cm',
              T.waist.baselineCm != null ? `Target ${signed(T.waist.maxDeltaCm, 1)} to ${signed(T.waist.minDeltaCm, 1)} cm` : 'Set a baseline waist in Settings',
              waistDelta != null ? `${signed(waistDelta, 1)} cm vs baseline` : L.waistDate ? `measured ${dateShort(L.waistDate)}` : null,
              T.waist.inRange,
            ),
          ),
    );
  }

  function historyCard(metricEntries, supplementLogs) {
    // Days with only supplement ticks (no weigh-in or steps) get a row too, without a delete button.
    const known = new Set(metricEntries.map((e) => e.logDate));
    const extra = Object.keys(supplementLogs)
      .filter((d) => !known.has(d))
      .map((d) => ({ logDate: d, weightKg: null, waistCm: null, bodyFatPct: null, steps: null, suppOnly: true }));
    const entries = [...metricEntries, ...extra].sort((a, b) => (a.logDate < b.logDate ? 1 : -1));
    if (!entries.length) return card({ title: 'Last days' }, empty('calendar', 'Nothing logged yet', 'Your daily entries show up here.'));
    const WEEK = 7;
    const rows = entries.map((e) =>
      h(
        'tr',
        { class: 'bd-row', tabindex: '0', title: 'Edit this day', onclick: () => go(e.logDate, { scroll: true }), onkeydown: (ev) => ev.key === 'Enter' && go(e.logDate, { scroll: true }) },
        h('td', {}, h('span', { class: 'strong' }, dateShort(e.logDate)), h('span', { class: 'faint tiny bd-dow' }, dateDay(e.logDate).slice(0, 3))),
        h('td', { class: 'r' }, fixed(e.weightKg)),
        h('td', { class: 'r' }, fixed(e.waistCm)),
        h('td', { class: 'r' }, fixed(e.bodyFatPct)),
        h('td', { class: 'r' }, fmt(e.steps)),
        h('td', {}, supplementBadges(supplementLogs[e.logDate])),
        h(
          'td',
          { class: 'r' },
          !e.suppOnly &&
          h(
            'button',
            {
              class: 'btn btn-ghost btn-icon btn-sm',
              type: 'button',
              'aria-label': `Delete ${dateShort(e.logDate)}`,
              onclick: stop(
                confirmTap(async () => {
                  await del(`/api/metrics/${e.logDate}`);
                  toast(`Deleted ${dateShort(e.logDate)}`);
                  await show(currentDate());
                }, 'Delete?'),
              ),
            },
            icon('trash'),
          ),
        ),
      ),
    );
    const body = h('tbody', {}, allDays ? rows : rows.slice(0, WEEK));
    const all = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        onclick: () => {
          allDays = true;
          body.replaceChildren(...rows);
          all.remove();
        },
      },
      'Show 30 days',
      icon('chevronDown'),
    );
    return card(
      { title: 'Last days', hint: 'tap a row to edit', class: 'bd-history' },
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', { class: 'r' }, 'kg'), h('th', { class: 'r' }, 'Waist'), h('th', { class: 'r' }, 'BF%'), h('th', { class: 'r' }, 'Steps'), h('th', {}, 'Supps'), h('th', {}))),
          body,
        ),
      ),
      h('div', { class: 'row between mt-1' }, !allDays && rows.length > WEEK ? all : h('span'), h('a', { class: 'btn btn-ghost btn-sm', href: '/progress' }, 'Every month', icon('chevronRight'))),
    );
  }

  const currentDate = () => {
    const d = ctx.query.get('date');
    return isDay(d) && d <= ctx.today ? d : ctx.today;
  };

  await show(currentDate());
}

/* ================================================================================================ progress */

const PERIODS = [
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'all', label: 'Since the start' },
];
let period = 'all'; // remembered while the app is open
const STEADY = 0.3; // kg: less than a body fat measurement can tell

const monthName = (m) => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));

/** What a tape can measure besides the waist (src/tape.ts), in the order you go down the body. */
const TAPE = { neck: 'Neck', shoulders: 'Shoulders', chest: 'Chest', upperArm: 'Upper arm', hips: 'Hips', thigh: 'Thigh', calf: 'Calf' };

/** Fill in one round of measuring, for any day. Empty fields are left as they are not measured. */
async function tapeSheet(ctx, date, onSaved) {
  let r = await get(`/api/measurements/${date}`).catch(toastError);
  if (!r?.values) return;
  openSheet('Tape measure', (close) => {
    const inputs = {};
    const fields = h('div', { class: 'form-grid' });
    const drawFields = () =>
      fields.replaceChildren(
        ...Object.entries({ waist: 'Waist (at navel)', ...TAPE }).map(([part, label]) => {
          const last = r.last[part];
          inputs[part] = unitInput('cm', { value: r.values[part] ?? '', step: '0.1', min: 10, max: 250, placeholder: '—', 'aria-label': `${label} in cm` });
          return group(label, inputs[part], last ? `Last ${fixed(last.value)} · ${dateShort(last.date)}` : null);
        }),
      );
    drawFields();
    const day = h('input', {
      type: 'date',
      value: date,
      max: ctx.today,
      onchange: () => {
        if (!isDay(day.value) || day.value > ctx.today) return;
        const typed = Object.keys(inputs).filter((k) => numVal(inputs[k].input) !== r.values[k]).map((k) => [k, inputs[k].input.value]);
        busy(save, async () => {
          r = await get(`/api/measurements/${day.value}`);
          drawFields();
          for (const [k, v] of typed) if (v) inputs[k].input.value = v; // the numbers were right, only the day was not
        });
      },
    });
    const save = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('save'), 'Save');
    return h(
      'form',
      {
        class: 'stack',
        onsubmit: (e) => {
          e.preventDefault();
          const body = Object.fromEntries(Object.keys(inputs).map((k) => [k, numVal(inputs[k].input)]).filter(([k, v]) => v !== r.values[k]));
          if (!Object.keys(body).length) return toast('Nothing filled in yet', { type: 'warn' });
          busy(save, async () => {
            await put(`/api/measurements/${r.date}`, body);
            toast(`Saved · ${relDay(r.date, ctx.today)}`);
            close();
            await onSaved();
          });
        },
      },
      field('Day', day),
      fields,
      h('p', { class: 'small muted' }, 'Fill in what you like. Measure the same side at the same spot each time, relaxed, before training. Once every few weeks is enough.'),
      save,
    );
  });
}

/** One part over time; a day opens it to correct it. */
function tapeHistory(ctx, t, onSaved) {
  openSheet(TAPE[t.part], (close) =>
    h(
      'div',
      { class: 'stack' },
      t.points.length > 1 ? lineChart({ from: t.points[0].date, to: t.last.date, unit: 'cm', height: 180, ariaLabel: `${TAPE[t.part]} from ${fixed(t.points[0].value)} to ${fixed(t.last.value)} cm`, series: [{ label: TAPE[t.part], cls: 'c-protein', type: 'linedots', spanGaps: true, points: t.points }] }) : h('p', { class: 'small muted' }, 'A line comes here after your second time.'),
      h('div', { class: 'list' }, [...t.points].reverse().map((p, i, list) =>
        h(
          'button',
          { type: 'button', class: 'list-item clickable bd-tape', 'aria-label': `Change ${dateLong(p.date)}`, onclick: () => (close(), tapeSheet(ctx, p.date, onSaved)) },
          h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, dateLong(p.date))),
          list[i + 1] ? h('span', { class: 'small muted num' }, signed(Math.round((p.value - list[i + 1].value) * 10) / 10)) : null,
          h('div', { class: 'li-end strong num' }, `${fixed(p.value)} cm`),
          icon('edit', 'bd-chev'),
        ))),
    ),
  );
}

async function progressTab(ctx, host) {
  const load = () => get(`/api/progress${qs({ range: period, date: ctx.today })}`);
  let d = await load();

  const changed = (kg, what) => (Math.abs(kg) < STEADY ? `${what} steady` : `${fixed(Math.abs(kg))} kg ${kg < 0 ? 'less' : 'more'} ${what}`);

  /** The question of a recomposition: how much of the change is fat, and how much is not. */
  function fatCard() {
    const c = d.composition;
    if (!c) {
      const missing = d.measured < 2;
      return card(
        { title: 'Fat and muscle' },
        empty(
          'body',
          missing ? 'Measure your body fat twice' : 'No two measurements in this period',
          missing ? 'With two measurements a few weeks apart you see here how much of your change is fat. Fill it in at Body fat in the daily log.' : 'Choose a longer period, or measure your body fat again.',
          missing ? h('a', { class: 'btn', href: '/body' }, 'To the daily log') : null,
        ),
      );
    }
    const top = Math.max(c.from.weightKg, c.to.weightKg);
    const row = (m, label) =>
      h(
        'div',
        { class: 'bd-split-row' },
        h('div', { class: 'row between' }, h('span', { class: 'small muted' }, label), h('span', { class: 'small num' }, h('b', {}, `${fixed(m.weightKg)} kg`), ` · ${fixed(m.bodyFatPct)}% fat`)),
        h(
          'div',
          { class: 'bd-split', vars: { '--w': m.weightKg / top } },
          h('div', { class: 'lean', vars: { '--p': m.leanMassKg / m.weightKg } }, `${fixed(m.leanMassKg)} kg`),
          h('div', { class: 'fat' }, `${fixed(m.fatMassKg)} kg`),
        ),
      );
    const since = (key) => c.points.map((p) => ({ date: p.date, value: Math.round((p[key] - c.from[key]) * 100) / 100 }));
    return card(
      { title: 'Fat and muscle', hint: `${dateShort(c.from.date)} to ${dateShort(c.to.date)}` },
      h('p', { class: 'bd-headline' }, changed(c.fatKg, 'fat'), ', ', changed(c.leanKg, 'lean mass')),
      h('div', { class: 'stack' }, row(c.from, dateShort(c.from.date)), row(c.to, dateShort(c.to.date))),
      c.points.length > 2
        ? h(
            'div',
            { class: 'mt-2' },
            lineChart({
              from: c.from.date,
              to: c.to.date,
              unit: 'kg',
              height: 170,
              ariaLabel: `Change since ${dateShort(c.from.date)}: fat ${signed(c.fatKg)} kg, lean mass ${signed(c.leanKg)} kg`,
              refs: [{ value: 0, label: 'Start' }],
              series: [
                { label: 'Lean mass', cls: 'c-protein', type: 'linedots', spanGaps: true, points: since('leanMassKg') },
                { label: 'Fat', cls: 'c-fat', type: 'linedots', spanGaps: true, points: since('fatMassKg') },
              ],
            }),
          )
        : null,
      legend([
        { label: 'Lean mass (muscle, water, bone)', cls: 'c-protein' },
        { label: 'Fat', cls: 'c-fat' },
      ]),
      h('p', { class: 'tiny faint mt-1' }, `Only days with a measured body fat % count${c.fromSettings ? ', starting with your baseline in Settings' : ''}. Such a measurement can be a few percent off, so look at the direction.`),
    );
  }

  /** From where you started to the target, and where on that way you are. */
  function targetsCard() {
    const t = d.status.targets;
    /* Counted to the nearest edge of the range, like Today and the check-in count it. */
    const row = (label, now, start, min, max, unit, date) => {
      if (now == null || start == null || min == null || max == null) return null;
      const inRange = now >= min && now <= max;
      const left = now > max ? now - max : min - now;
      const way = now > max ? start - max : min - start; // from where you started to that same edge
      const text = inRange ? 'In your target range' : `${fixed(left)}${unit} ${way > 0 ? 'to go' : 'past your range'}`;
      return h(
        'div',
        { class: 'bd-way' },
        h('div', { class: 'row between' }, h('span', { class: 'strong' }, label), h('span', { class: 'num' }, h('b', {}, `${fixed(now)}${unit}`), date ? h('span', { class: 'tiny faint' }, ` ${dateShort(date)}`) : null)),
        bar(inRange || way <= 0 ? 1 : Math.max(0, 1 - left / way), inRange ? 'protein' : ''),
        h('div', { class: 'row between tiny muted num' }, h('span', {}, `Start ${fixed(start)}`), h('span', { class: inRange ? 'c-protein' : null }, text), h('span', {}, min === max ? `Target ${fmt(min, 1)}` : `Target ${fmt(min, 1)}–${fmt(max, 1)}`)),
      );
    };
    const latest = d.status.latest;
    const { baselineCm: waist, minDeltaCm, maxDeltaCm } = t.waist;
    const rows = [
      row('Weight', t.weight.current, t.weight.baseline, t.weight.min, t.weight.max, ' kg'),
      row('Body fat', latest.bodyFatPct, t.bodyFat.baseline, t.bodyFat.min, t.bodyFat.max, '%', d.composition?.to.date),
      row('Waist', t.waist.currentCm, waist, waist == null ? null : waist + minDeltaCm, waist == null ? null : waist + maxDeltaCm, ' cm', latest.waistDate),
    ].filter(Boolean);
    if (latest.date == null || !rows.length) return null;
    return card({ title: 'On the way to your targets', action: h('a', { class: 'small', href: '/settings' }, 'Change', icon('chevronRight', 'shrink-0')) }, h('div', { class: 'stack loose' }, rows));
  }

  function trendCard(title, data, unit, cls, label, emptyText) {
    const c = data;
    return card(
      { title, action: c ? h('span', { class: 'bd-change num' }, `${signed(c.change)} ${unit}`) : null },
      c
        ? h('div', {}, lineChart({ from: c.from.date, to: d.to, unit, height: 170, ariaLabel: `${title}: ${signed(c.change)} ${unit}`, series: [{ label, cls, type: c.points.length > 40 ? 'line' : 'linedots', spanGaps: true, points: c.points }] }))
        : h('p', { class: 'small muted' }, emptyText),
    );
  }

  /* ---------------- with a tape: arms, chest, thighs… ---------------- */
  const reload = async () => {
    d = await load();
    if (ctx.alive()) draw();
  };

  function tapeCard() {
    const measure = h('button', { type: 'button', class: 'btn btn-sm', onclick: () => tapeSheet(ctx, ctx.today, reload) }, icon('ruler'), 'Measure');
    return card(
      { title: 'Tape measure', action: d.tape.length ? measure : null },
      d.tape.length
        ? h('div', { class: 'list' }, d.tape.map((t) =>
            h(
              'button',
              { type: 'button', class: 'list-item clickable bd-tape', onclick: () => tapeHistory(ctx, t, reload) },
              h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, TAPE[t.part]), h('div', { class: 'li-sub' }, t.change ? `${signed(t.change.cm)} cm since ${dateShort(t.change.from)}` : `Measured ${dateShort(t.last.date)}`)),
              t.points.length > 1 ? sparkline(t.points) : null,
              h('div', { class: 'li-end strong num' }, `${fixed(t.last.value)} cm`),
              icon('chevronRight', 'bd-chev'),
            )))
        : h('div', { class: 'stack' }, h('p', { class: 'small muted' }, 'The scale can’t tell where it goes. Measure your chest, arms and thighs now and then and you see muscle come where you train it.'), h('div', {}, measure)),
    );
  }

  const openMonths = new Map(); // month → its days, once loaded
  function monthsCard() {
    if (!d.months.length) return card({ title: 'Month by month' }, empty('calendar', 'Nothing logged yet', 'Every month with weigh-ins, food or workouts gets a row here.'));
    const body = h('tbody', {});
    const draw = () =>
      body.replaceChildren(
        ...d.months.flatMap((m) => {
          const days = openMonths.get(m.month);
          const toggle = async () => {
            if (days) openMonths.delete(m.month);
            else {
              const end = addDays(`${m.month}-01`, 31).slice(0, 7) + '-01';
              const last = addDays(end, -1);
              const r = await get(`/api/metrics${qs({ range: '90d', date: last < ctx.today ? last : ctx.today })}`);
              openMonths.set(m.month, r.entries.filter((e) => e.logDate.startsWith(m.month)));
            }
            draw();
            body.querySelector(`[data-month="${m.month}"]`)?.focus({ preventScroll: true });
          };
          const [name, year] = monthName(m.month).split(' ');
          return [
            h(
              'tr',
              { class: 'bd-row', tabindex: '0', role: 'button', 'aria-expanded': String(!!days), 'data-month': m.month, onclick: () => toggle().catch((err) => toast(err.message, { type: 'error' })), onkeydown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle().catch((err) => toast(err.message, { type: 'error' }))) },
              h('td', {}, h('span', { class: 'strong' }, name.slice(0, 3)), h('span', { class: 'faint tiny bd-dow' }, year)),
              h('td', { class: 'r' }, h('span', { class: 'strong' }, fixed(m.weightKg)), m.weightChangeKg == null ? null : h('span', { class: 'faint tiny bd-dow' }, signed(m.weightChangeKg))),
              h('td', { class: 'r' }, fixed(m.waistCm)),
              h('td', { class: 'r' }, fixed(m.bodyFatPct)),
              h('td', { class: 'r' }, fmt(m.stepsAvg)),
              h('td', { class: 'r bd-wide' }, fmt(m.kcalAvg)),
              h('td', { class: 'r bd-wide' }, fmt(m.proteinAvg)),
              h('td', { class: 'r' }, m.workouts || '—'),
              h('td', { class: 'r' }, icon(days ? 'chevronUp' : 'chevronDown', 'bd-chev')),
            ),
            ...(days ?? []).map((e) =>
              h(
                'tr',
                { class: 'bd-row bd-day', tabindex: '0', title: 'Open this day', onclick: () => ctx.navigate(`/body${qs({ date: e.logDate })}`), onkeydown: (ev) => ev.key === 'Enter' && ctx.navigate(`/body${qs({ date: e.logDate })}`) },
                h('td', {}, dateShort(e.logDate)),
                h('td', { class: 'r' }, fixed(e.weightKg)),
                h('td', { class: 'r' }, fixed(e.waistCm)),
                h('td', { class: 'r' }, fixed(e.bodyFatPct)),
                h('td', { class: 'r' }, fmt(e.steps)),
                h('td', { class: 'bd-wide' }),
                h('td', { class: 'bd-wide' }),
                h('td', {}),
                h('td', {}),
              ),
            ),
          ];
        }),
      );
    draw();
    return card(
      { title: 'Month by month', hint: 'tap for the days', class: 'bd-history' },
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { class: 'r' }, 'kg'), h('th', { class: 'r' }, 'Waist'), h('th', { class: 'r' }, 'Fat %'), h('th', { class: 'r' }, 'Steps'), h('th', { class: 'r bd-wide' }, 'kcal'), h('th', { class: 'r bd-wide' }, 'Protein'), h('th', { class: 'r' }, 'Gym'), h('th', {}))),
          body,
        ),
      ),
      h('p', { class: 'tiny faint mt-1' }, 'Weight and steps are averages, waist and fat % the last measurement, gym the number of workouts.'),
    );
  }

  const holder = h('div', { class: 'grid-2' });
  function draw() {
    holder.replaceChildren(
      h('div', { class: 'col' }, fatCard(), targetsCard()),
      h('div', { class: 'col' }, trendCard('Weight', d.weight, 'kg', 'c-text', '7-day average', 'Weigh yourself on two or more days to see a line here.'), trendCard('Waist', d.waist, 'cm', 'c-kcal', 'Waist', 'Measure your waist at the navel now and then to see a line here.'), tapeCard()),
      h('div', { class: 'span-2' }, monthsCard()),
    );
  }
  draw();
  host.replaceChildren(
    segmented(
      PERIODS,
      period,
      async (v) => {
        period = v;
        try {
          d = await load();
          if (ctx.alive()) draw();
        } catch (err) {
          toast(err.message, { type: 'error' });
        }
      },
      { label: 'Period', class: 'block' },
    ),
    holder,
  );
}

/* ================================================================================================ GLP-1 / Shots */

const GLP1_PRESETS = [
  { name: 'Mounjaro', doses: [2.5, 5, 7.5, 10, 12.5, 15] },
  { name: 'Zepbound', doses: [2.5, 5, 7.5, 10, 12.5, 15] },
  { name: 'Ozempic', doses: [0.25, 0.5, 1, 2] },
  { name: 'Wegovy', doses: [0.25, 0.5, 1, 1.7, 2.4] },
  { name: 'Retatrutide', doses: [1, 2, 4, 6, 8, 12] },
];
const DEFAULT_DOSES = [0.5, 1, 2.5, 5, 7.5, 10];
const dosesForMed = (med) => GLP1_PRESETS.find((p) => p.name.toLowerCase() === String(med || '').toLowerCase())?.doses ?? DEFAULT_DOSES;
const SITES = ['Abdomen Left', 'Abdomen Right', 'Thigh Left', 'Thigh Right', 'Upper Arm'];

async function mounjaroTab(ctx, host) {
  async function show() {
    const data = await get(`/api/mounjaro${qs({ date: ctx.today })}`);
    if (!ctx.alive()) return;
    const med = data.medication || 'Mounjaro';
    const doses = dosesForMed(med);
    const last = data.status.lastShot;
    const nextSite = last && SITES.includes(last.site) ? SITES[(SITES.indexOf(last.site) + 1) % SITES.length] : null;
    host.replaceChildren(
      statusStrip(data.status, med),
      h(
        'div',
        { class: 'grid-2' },
        h(
          'div',
          { class: 'col' },
          card(
            { title: `Log ${med} shot`, class: 'accent-mj' },
            shotForm({ injectedAt: ctx.today, doseMg: last?.doseMg ?? doses[0], site: nextSite, appetiteScore: null, sideEffectScore: null, notes: '' }, ctx.today, 'Log injection', async (payload) => {
              await post('/api/mounjaro', payload);
              toast(`Logged ${fmt(payload.doseMg, 2)} mg`);
              await show();
            }, doses),
          ),
        ),
        h('div', { class: 'col' }, correlationCard(data.correlation), historyCard(data.logs, doses)),
      ),
    );
  }

  function openMedPicker(current) {
    const input = h('input', { type: 'text', maxlength: 40, value: current, placeholder: 'e.g. Mounjaro, Ozempic, Wegovy…' });
    const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('check'), 'Save medication');
    const sheet = openSheet(
      'GLP-1 / Shot medication',
      h(
        'form',
        {
          class: 'stack',
          onsubmit: (e) => {
            e.preventDefault();
            const val = input.value.trim() || 'Mounjaro';
            busy(saveBtn, async () => {
              await patch('/api/settings', { glp1Medication: val });
              sheet.close();
              toast(`Switched to ${val}`);
              await show();
            }).catch(toastError);
          },
        },
        h('p', { class: 'small muted' }, 'Pick your medication so dose presets and appetite nudges match what you use.'),
        h(
          'div',
          { class: 'chips' },
          GLP1_PRESETS.map((p) =>
            h(
              'button',
              {
                type: 'button',
                class: { chip: true, 'on-mj': p.name.toLowerCase() === current.toLowerCase() },
                onclick: () => {
                  input.value = p.name;
                  input.focus();
                },
              },
              p.name,
            ),
          ),
        ),
        field('Medication name', input, 'Shown on Today, Body and shot-window nudges.'),
        saveBtn,
      ),
    );
  }

  function statusStrip(st, med) {
    const d = st.daysSinceLastShot;
    const last = st.lastShot;
    const title = d == null ? `${med} · No shot logged yet` : d === 0 ? `${med} · Shot day (Day 0)` : `${med} · Day ${d} since last shot`;
    const sub = last
      ? [`Last ${fmt(last.doseMg, 2)} mg`, last.site || null, dateDay(last.injectedAt)].filter(Boolean).join(' · ') + (st.nextShotDue ? ` · next due ${relDay(st.nextShotDue, ctx.today)}` : '')
      : 'Log your first injection below to start the day counter.';
    return h(
      'div',
      { class: 'status-strip mj' },
      h('div', { class: 'ss-icon' }, icon('syringe')),
      h('div', { class: 'ss-main' }, h('div', { class: 'ss-title' }, title), h('div', { class: 'ss-sub' }, sub)),
      h(
        'div',
        { class: 'row shrink-0' },
        st.totalShots ? h('span', { class: 'badge mj' }, plural(st.totalShots, 'shot')) : null,
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => openMedPicker(med) }, icon('edit'), 'Medication'),
      ),
    );
  }

  function correlationCard(rows) {
    const any = rows.some((r) => r.avgKcal != null);
    const maxK = Math.max(1, ...rows.map((r) => r.avgKcal ?? 0));
    const maxP = Math.max(1, ...rows.map((r) => r.avgProteinG ?? 0));
    return card(
      { title: 'Intake by day since shot', class: 'bd-corr' },
      h('p', { class: 'small muted mb-1' }, 'Average calories and protein on each day after an injection. Appetite is often lowest on days 0–2: plan easy, protein-dense food then.'),
      any
        ? h(
            'div',
            { class: 'bd-corr-list' },
            rows.map((r) =>
              h(
                'div',
                { class: 'bd-corr-row' },
                h('div', { class: 'bd-corr-day' }, h('b', {}, r.label), h('span', { class: 'tiny faint' }, plural(r.days, 'day'))),
                h(
                  'div',
                  { class: 'bd-corr-bars' },
                  h('div', { class: 'bd-corr-line' }, bar(r.avgKcal != null ? r.avgKcal / maxK : 0, null, 'thin'), h('span', { class: 'c-kcal num' }, r.avgKcal != null ? `${fmt(r.avgKcal)} kcal` : '—')),
                  h('div', { class: 'bd-corr-line' }, bar(r.avgProteinG != null ? r.avgProteinG / maxP : 0, 'protein', 'thin'), h('span', { class: 'c-protein num' }, r.avgProteinG != null ? `${fmt(r.avgProteinG)} g` : '—')),
                ),
              ),
            ),
          )
        : empty('chart', 'No pattern yet', 'Log food and shots for a couple of weeks to see how intake changes across the week.'),
    );
  }

  function historyCard(logs, doses) {
    if (!logs.length) return card({ title: 'Injection history' }, empty('syringe', 'No injections yet', 'Each shot you log appears here.'));
    return card(
      { title: 'Injection history', hint: plural(logs.length, 'shot') },
      h(
        'div',
        { class: 'list' },
        logs.map((l) =>
          h(
            'div',
            { class: 'list-item' },
            h('div', { class: 'bd-dose' }, fmt(l.doseMg, 2), h('small', {}, 'mg')),
            h(
              'div',
              { class: 'li-main' },
              h('div', { class: 'li-title' }, `${dateDay(l.injectedAt)}${l.site ? ` · ${l.site}` : ''}`),
              h('div', { class: 'li-sub' }, [l.appetiteScore != null ? `Appetite ${l.appetiteScore}/5` : null, l.sideEffectScore != null ? `Side effects ${l.sideEffectScore}/5` : null].filter(Boolean).join(' · ') || 'No scores'),
              l.notes && h('div', { class: 'li-sub bd-notes' }, l.notes),
            ),
            h(
              'div',
              { class: 'row shrink-0' },
              h(
                'button',
                {
                  class: 'btn btn-ghost btn-icon btn-sm',
                  type: 'button',
                  'aria-label': 'Edit injection',
                  onclick: () => {
                    const sheet = openSheet('Edit injection', (close) =>
                      shotForm(l, ctx.today, 'Save changes', async (payload) => {
                        await patch(`/api/mounjaro/${l.id}`, payload);
                        close();
                        toast('Injection updated');
                        await show();
                      }, doses),
                    );
                    return sheet;
                  },
                },
                icon('edit'),
              ),
              h(
                'button',
                {
                  class: 'btn btn-ghost btn-icon btn-sm',
                  type: 'button',
                  'aria-label': 'Delete injection',
                  onclick: confirmTap(async () => {
                    await del(`/api/mounjaro/${l.id}`);
                    toast('Injection deleted');
                    await show();
                  }, 'Del?'),
                },
                icon('trash'),
              ),
            ),
          ),
        ),
      ),
    );
  }

  await show();
}

/** The injection form (create and edit). */
function shotForm(init, today, submitLabel, onSubmit, doses = DEFAULT_DOSES) {
  const state = { dose: init.doseMg ?? null, site: init.site || null, appetite: init.appetiteScore ?? null, side: init.sideEffectScore ?? null };
  const date = h('input', { type: 'date', value: init.injectedAt ?? today, max: today, required: true, 'aria-label': 'Injection date' });
  const custom = unitInput('mg', { step: '0.25', min: 0.25, max: 30, placeholder: 'Custom', 'aria-label': 'Custom dose in mg', value: state.dose != null && !doses.includes(state.dose) ? state.dose : '' });
  const doseChips = doses.map((d) =>
    h(
      'button',
      {
        type: 'button',
        class: { chip: true, 'on-mj': state.dose === d && !custom.input.value },
        onclick: () => {
          state.dose = d;
          custom.input.value = '';
          for (const [i, c] of doseChips.entries()) c.classList.toggle('on-mj', doses[i] === d);
        },
      },
      `${fmt(d, 2)} mg`,
    ),
  );
  custom.input.addEventListener('input', () => {
    state.dose = numVal(custom.input); // emptied again: no dose, not the one that stood there
    for (const c of doseChips) c.classList.remove('on-mj');
  });
  const siteChips = SITES.map((site) =>
    h(
      'button',
      {
        type: 'button',
        class: { chip: true, 'on-mj': state.site === site },
        onclick: () => {
          state.site = state.site === site ? null : site;
          for (const [i, c] of siteChips.entries()) c.classList.toggle('on-mj', SITES[i] === state.site);
        },
      },
      site,
    ),
  );
  const scale = (key) =>
    segmented(
      [1, 2, 3, 4, 5].map((v) => ({ value: v, label: String(v) })),
      state[key],
      (v) => (state[key] = Number(v)),
      { class: 'scale block lg', label: key === 'appetite' ? 'Appetite suppression' : 'Side effects' },
    );
  const notes = h('textarea', { rows: 2, maxlength: 1000, placeholder: 'Optional', value: init.notes ?? '' });
  const submit = h('button', { class: 'btn btn-mj btn-lg btn-block', type: 'submit' }, icon('syringe'), submitLabel);
  return h(
    'form',
    {
      class: 'stack',
      onsubmit: (e) => {
        e.preventDefault();
        const dose = custom.input.value ? numVal(custom.input) : state.dose;
        if (!dose || dose <= 0) return void toast('Pick a dose first', { type: 'warn' });
        busy(submit, () =>
          onSubmit({ injectedAt: date.value || today, doseMg: dose, site: state.site ?? '', appetiteScore: state.appetite, sideEffectScore: state.side, notes: notes.value.trim() }),
        );
      },
    },
    group('Date', date),
    group('Dose', h('div', { class: 'stack tight' }, h('div', { class: 'chips' }, doseChips), custom)),
    group('Injection site', h('div', { class: 'chips' }, siteChips), 'Rotating sites helps; the next one in rotation is preselected.'),
    group('Appetite suppression', scale('appetite'), '1 = none · 5 = very strong'),
    group('Side effects', scale('side'), '1 = none · 5 = severe'),
    group('Notes', notes),
    submit,
  );
}

/* ================================================================================================ photos */

const POSES = ['front', 'side', 'back', 'other'];
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_EDGE = 2560;

async function photosTab(ctx, host) {
  const objectUrls = new Set();
  let openDialog = null;
  ctx.onCleanup(() => {
    for (const u of objectUrls) URL.revokeObjectURL(u);
    objectUrls.clear();
    if (openDialog?.open) openDialog.close();
    if (!fileBlob || sending) return;
    const left = [fileBlob, dateInput.value || ctx.today, pose, notes.value.trim()];
    toast('Your photo was not saved yet', { type: 'warn', ms: 12_000, action: { label: 'Save it', fn: () => (toast('Saving your photo…', { type: 'info' }), send(...left).then(() => toast('Photo saved'), toastError)) } });
  });

  let photos = [];
  let weights = new Map();
  let compare = false;
  let picked = [];
  const gridHost = h('div', { class: 'stack' });

  async function load() {
    const [p, m] = await Promise.all([get('/api/photos'), get(`/api/metrics${qs({ range: 'all', date: ctx.today })}`).catch(() => ({ entries: [] }))]);
    // Newest day first; within a day, front · side · back · other, so the grid and the lightbox share one order.
    photos = p.photos.sort((a, b) => b.logDate.localeCompare(a.logDate) || POSES.indexOf(a.pose) - POSES.indexOf(b.pose) || b.id - a.id);
    weights = new Map(m.entries.filter((e) => e.weightKg != null).map((e) => [e.logDate, e.weightKg]));
    picked = picked.filter((id) => photos.some((x) => x.id === id));
  }

  /** The weight on that day, or the nearest weigh-in within 3 days. */
  function weightNear(date) {
    if (weights.has(date)) return { kg: weights.get(date), date, exact: true };
    for (let i = 1; i <= 3; i++) {
      for (const d of [addDays(date, -i), addDays(date, i)]) if (weights.has(d)) return { kg: weights.get(d), date: d, exact: false };
    }
    return null;
  }
  const weightLabel = (date) => {
    const w = weightNear(date);
    return w ? `${w.exact ? '' : '≈'}${fixed(w.kg)} kg` : '— kg';
  };

  /* ---------- upload */
  let fileBlob = null;
  let sending = false;
  let previewUrl = null;
  let pose = 'front';
  const preview = h('div', { class: 'bd-preview', hidden: true });
  const accept = 'image/jpeg,image/png,image/webp';
  const camInput = h('input', { type: 'file', accept, capture: 'environment', hidden: true, onchange: () => pick(camInput) });
  const fileInput = h('input', { type: 'file', accept, hidden: true, onchange: () => pick(fileInput) });
  const dateInput = h('input', { type: 'date', value: ctx.today, max: ctx.today, 'aria-label': 'Photo date' });
  const notes = h('input', { type: 'text', maxlength: 500, placeholder: 'Optional notes', 'aria-label': 'Notes' });
  const upload = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'submit', disabled: true }, icon('arrowUp'), 'Upload photo');

  async function setFile(out) {
    if (out.size > MAX_BYTES) return void toast('That photo is over 10 MB. Try a smaller one.', { type: 'error' });
    fileBlob = out;
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      objectUrls.delete(previewUrl);
    }
    previewUrl = URL.createObjectURL(out);
    objectUrls.add(previewUrl);
    preview.replaceChildren(
      h('img', { src: previewUrl, alt: 'Selected photo preview' }),
      h('button', { class: 'btn btn-sm bd-preview-x', type: 'button', 'aria-label': 'Remove photo', onclick: clearPick }, icon('x')),
      h('span', { class: 'badge bd-preview-size' }, `${fmt(out.size / 1024 / 1024, 1)} MB`),
    );
    preview.hidden = false;
    upload.disabled = false;
  }

  async function pick(input) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.type && !/^image\/(jpeg|png|webp)$/.test(file.type)) return void toast('Use a JPEG, PNG or WebP photo', { type: 'error' });
    let out = file;
    try {
      out = await downscale(file);
    } catch {
      out = file;
    }
    await setFile(out);
  }
  function clearPick() {
    fileBlob = null;
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      objectUrls.delete(previewUrl);
      previewUrl = null;
    }
    preview.hidden = true;
    preview.replaceChildren();
    upload.disabled = true;
  }

  /** In-app progress-photo camera sheet (like the barcode scanner): live preview, front/rear flip, self-timer, optional ghost of last photo. */
  function openPhotoCamera() {
    if (!navigator.mediaDevices?.getUserMedia) return void camInput.click();
    const CAM_KEY = 'recomp.photoCam';
    const DELAYS = [0, 3, 5, 10];
    let prefs = { facing: 'environment', delay: 0, ghost: false };
    try {
      const p = JSON.parse(localStorage.getItem(CAM_KEY) ?? '{}');
      if (p.facing === 'user' || p.facing === 'environment') prefs.facing = p.facing;
      if (DELAYS.includes(Number(p.delay))) prefs.delay = Number(p.delay);
      if (typeof p.ghost === 'boolean') prefs.ghost = p.ghost;
    } catch {
      /* private mode */
    }
    const savePrefs = () => {
      try {
        localStorage.setItem(CAM_KEY, JSON.stringify(prefs));
      } catch {
        /* ignore */
      }
    };

    const prevPosePhoto = photos.find((p) => p.pose === pose) ?? null;
    let stream = null;
    let gen = 0;
    let closed = false;
    let countTimer = 0;
    let counting = false;

    const video = h('video', { class: ['bd-cam-video', prefs.facing === 'user' && 'mirror'], muted: true, autoplay: true, playsinline: true, 'aria-label': 'Camera preview' });
    video.muted = true;
    const ghostImg = prevPosePhoto ? h('img', { class: 'bd-cam-ghost', src: prevPosePhoto.url, alt: '', hidden: !prefs.ghost }) : null;
    const countEl = h('div', { class: 'bd-cam-count num', hidden: true, 'aria-live': 'assertive' });
    const flashEl = h('div', { class: 'bd-cam-flash', 'aria-hidden': 'true' });
    const camBox = h('div', { class: 'bd-cam-box' }, video, ghostImg, h('div', { class: 'bd-cam-guide', 'aria-hidden': 'true' }), countEl, flashEl);
    const statusEl = h('div', { class: 'small muted bd-cam-status', role: 'status' }, 'Starting camera…');

    const flipBtn = h('button', { type: 'button', class: 'chip', onclick: () => flip() }, icon('refresh'), h('span', {}, prefs.facing === 'user' ? 'Front' : 'Rear'));
    const timerBtn = h('button', { type: 'button', class: ['chip', prefs.delay > 0 && 'on'], onclick: () => cycleDelay() }, icon('timer'), h('span', {}, prefs.delay ? `${prefs.delay}s` : 'Timer off'));
    const ghostBtn = prevPosePhoto
      ? h(
          'button',
          {
            type: 'button',
            class: ['chip', prefs.ghost && 'on'],
            'aria-pressed': String(prefs.ghost),
            onclick: () => {
              prefs.ghost = !prefs.ghost;
              savePrefs();
              ghostImg.hidden = !prefs.ghost;
              ghostBtn.classList.toggle('on', prefs.ghost);
              ghostBtn.setAttribute('aria-pressed', String(prefs.ghost));
            },
          },
          icon('columns'),
          'Ghost guide',
        )
      : null;

    const shutter = h('button', { type: 'button', class: 'btn btn-primary btn-lg btn-block', disabled: true, onclick: () => onShutter() });
    const fallbackBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        onclick: () => {
          sheet.close();
          camInput.click();
        },
      },
      'Use device camera instead',
    );

    function syncButtons() {
      flipBtn.lastChild.textContent = prefs.facing === 'user' ? 'Front' : 'Rear';
      timerBtn.lastChild.textContent = prefs.delay ? `${prefs.delay}s` : 'Timer off';
      timerBtn.classList.toggle('on', prefs.delay > 0);
      if (counting) {
        shutter.className = 'btn btn-danger btn-lg btn-block';
        shutter.replaceChildren(icon('x'), 'Cancel countdown');
      } else {
        shutter.className = 'btn btn-primary btn-lg btn-block';
        shutter.replaceChildren(icon('camera'), prefs.delay ? `Take photo (${prefs.delay}s)` : 'Take photo');
      }
    }
    syncButtons();

    function stopStream() {
      for (const t of stream?.getTracks() ?? []) t.stop();
      stream = null;
      video.srcObject = null;
    }
    function cancelCountdown() {
      clearTimeout(countTimer);
      countTimer = 0;
      counting = false;
      countEl.hidden = true;
      syncButtons();
    }
    const status = (text, err = false) => {
      statusEl.className = ['small bd-cam-status', err ? 'c-danger' : 'muted'].join(' ');
      statusEl.textContent = text;
    };

    async function startStream() {
      const myGen = ++gen;
      cancelCountdown();
      stopStream();
      shutter.disabled = true;
      status('Starting camera…');
      video.classList.toggle('mirror', prefs.facing === 'user');
      let nextStream = null;
      try {
        try {
          nextStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: prefs.facing }, width: { ideal: 1920 }, height: { ideal: 2560 } },
            audio: false,
          });
        } catch (err) {
          if (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError') {
            nextStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } else {
            throw err;
          }
        }
        if (closed || myGen !== gen) {
          for (const t of nextStream.getTracks()) t.stop();
          return;
        }
        stream = nextStream;
        video.srcObject = stream;
        await video.play().catch(() => {});
        shutter.disabled = false;
        status(`Framing ${pose} photo · tap below to capture.`);
      } catch (err) {
        stopStream();
        const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
        status(denied ? 'Camera access was blocked. Allow camera access or use the device camera below.' : 'Could not open the camera. You can use the device camera below.', true);
      }
    }

    function flip() {
      prefs.facing = prefs.facing === 'user' ? 'environment' : 'user';
      savePrefs();
      syncButtons();
      startStream();
    }
    function cycleDelay() {
      if (counting) cancelCountdown();
      prefs.delay = DELAYS[(DELAYS.indexOf(prefs.delay) + 1) % DELAYS.length];
      savePrefs();
      syncButtons();
    }

    async function captureNow() {
      if (!stream || !video.videoWidth || !video.videoHeight) return;
      shutter.disabled = true;
      flashEl.classList.add('on');
      buzz([18]);
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const scale = Math.min(1, MAX_EDGE / Math.max(vw, vh));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vw * scale);
      canvas.height = Math.round(vh * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      if (!blob || closed) {
        shutter.disabled = false;
        flashEl.classList.remove('on');
        return;
      }
      const file = new File([blob], 'photo.jpg', { type: 'image/jpeg' });
      sheet.close();
      await setFile(file);
    }

    function onShutter() {
      if (counting) return cancelCountdown();
      if (!prefs.delay) return void captureNow();
      counting = true;
      let left = prefs.delay;
      syncButtons();
      const step = () => {
        if (closed || !counting) return;
        if (left <= 0) {
          counting = false;
          countEl.hidden = true;
          return void captureNow();
        }
        countEl.textContent = String(left);
        countEl.hidden = false;
        if (left <= 3) buzz(10);
        left -= 1;
        countTimer = setTimeout(step, 1000);
      };
      step();
    }

    const sheet = openSheet(
      `Take ${cap(pose)} photo`,
      h(
        'div',
        { class: 'stack bd-cam-sheet' },
        camBox,
        statusEl,
        h('div', { class: 'chips bd-cam-tools' }, flipBtn, timerBtn, ghostBtn),
        shutter,
        h('div', { class: 'center' }, fallbackBtn),
      ),
      {
        onClose: () => {
          closed = true;
          cancelCountdown();
          stopStream();
          if (openDialog === sheet.dialog) openDialog = null;
        },
      },
    );
    openDialog = sheet.dialog;
    startStream();
  }

  async function send(blob, date, which, text) {
    const fd = new FormData();
    fd.append('date', date);
    fd.append('pose', which);
    fd.append('notes', text);
    const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
    fd.append('file', blob, `photo.${ext}`);
    const small = await previewOf(blob);
    if (small) fd.append('preview', small, 'preview.jpg');
    await api('POST', '/api/photos', fd);
  }

  /** Front, side, back: the first one that day still needs, null when it has all three. */
  const missingPose = (date) => ['front', 'side', 'back'].find((x) => !photos.some((p) => p.logDate === date && p.pose === x)) ?? null;
  const poseHost = h('div', {});
  function setPose(value) {
    pose = value;
    poseHost.replaceChildren(segmented(POSES.map((p) => ({ value: p, label: cap(p) })), pose, (v) => (pose = v), { class: 'block', label: 'Pose' }));
  }

  const uploadForm = h(
    'form',
    {
      class: 'stack',
      onsubmit: (e) => {
        e.preventDefault();
        if (!fileBlob) return;
        busy(upload, async () => {
          const date = dateInput.value || ctx.today;
          sending = true;
          await send(fileBlob, date, pose, notes.value.trim()).finally(() => (sending = false));
          clearPick();
          notes.value = '';
          await load();
          drawGrid();
          const next = pose === 'other' ? null : missingPose(date);
          if (next) setPose(next);
          toast(next ? `Photo saved. Next: ${next}` : 'Photo saved');
        }).then(() => (upload.disabled = !fileBlob));
      },
    },
    camInput,
    fileInput,
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openPhotoCamera() }, icon('camera'), 'Take photo'),
      h('button', { class: 'btn', type: 'button', onclick: () => fileInput.click() }, icon('image'), 'Choose file'),
    ),
    preview,
    group('Pose', poseHost),
    h('div', { class: 'form-grid' }, group('Date', dateInput), group('Notes', notes)),
    upload,
  );

  /* ---------- grid, compare, lightbox */
  function drawGrid() {
    if (!ctx.alive()) return;
    const compareBtn = h(
      'button',
      {
        class: ['btn btn-sm', compare ? 'btn-primary' : 'btn-outline'],
        type: 'button',
        disabled: photos.length < 2,
        onclick: () => {
          compare = !compare;
          if (!compare) picked = [];
          drawGrid();
        },
      },
      icon('columns'),
      compare ? 'Done' : 'Compare',
    );
    if (!photos.length) {
      gridHost.replaceChildren(card({ title: 'Your photos' }, empty('camera', 'No progress photos yet', 'Same spot, same light, every 2–4 weeks: front, side and back. Only you can see them.')));
      return;
    }
    const groups = [];
    for (const p of photos) {
      const g = groups[groups.length - 1];
      if (g && g.date === p.logDate) g.items.push(p);
      else groups.push({ date: p.logDate, items: [p] });
    }
    // One fixed column per pose (front, side, back, plus "other" only when there is one), so every front
    // photo sits straight above the previous front, and so on. Gaps keep an empty slot to hold the line.
    const cols = POSES.filter((x) => x !== 'other' || photos.some((p) => p.pose === 'other'));
    const gridVars = { '--cols': cols.length };
    const rowsOf = (items) => {
      const by = cols.map((c) => items.filter((p) => p.pose === c));
      const n = Math.max(...by.map((b) => b.length));
      const cells = [];
      for (let r = 0; r < n; r++) for (const b of by) cells.push(b[r] ?? null);
      return cells;
    };
    const thumb = (p) => {
      if (!p) return h('div', { class: 'bd-slot', 'aria-hidden': 'true' });
      const sel = picked.indexOf(p.id);
      return h(
        'button',
        {
          type: 'button',
          class: { 'bd-thumb': true, sel: sel >= 0 },
          'aria-label': `${cap(p.pose)} photo, ${dateDay(p.logDate)}`,
          onclick: () => {
            if (compare) {
              if (sel >= 0) picked.splice(sel, 1);
              else {
                picked.push(p.id);
                if (picked.length > 2) picked.shift();
              }
              drawGrid();
            } else openLightbox(photos.indexOf(p));
          },
        },
        h('img', { src: p.previewUrl ?? p.url, alt: '', loading: 'lazy', decoding: 'async', onload: p.previewUrl ? null : (e) => keepPreview(p, e.currentTarget) }),
        sel >= 0 && h('span', { class: 'bd-pick' }, String(sel + 1)),
      );
    };
    const panel = compare ? comparePanel() : null;
    gridHost.replaceChildren(
      ...(panel ? [panel] : []),
      card(
        { title: 'Your photos', hint: plural(photos.length, 'photo'), action: compareBtn },
        compare && h('p', { class: 'small muted mb-1' }, picked.length < 2 ? `Pick ${2 - picked.length} photo${picked.length === 1 ? '' : 's'} to compare.` : 'Tap another photo to swap the newest pick.'),
        h('div', { class: 'bd-grid bd-grid-head', vars: gridVars, 'aria-hidden': 'true' }, cols.map((c) => h('span', {}, cap(c)))),
        h(
          'div',
          { class: 'stack loose' },
          groups.map((g) =>
            h(
              'div',
              { class: 'bd-photo-group' },
              h('div', { class: 'row between bd-photo-date' }, h('b', {}, dateDay(g.date)), h('span', { class: 'small muted num' }, weightLabel(g.date))),
              h('div', { class: 'bd-grid', vars: gridVars }, rowsOf(g.items).map(thumb)),
            ),
          ),
        ),
      ),
    );
  }

  function comparePanel() {
    if (picked.length < 2) return null;
    const [a, b] = picked.map((id) => photos.find((p) => p.id === id)).sort((x, y) => x.logDate.localeCompare(y.logDate) || x.id - y.id);
    const days = Math.round((Date.parse(b.logDate) - Date.parse(a.logDate)) / 86_400_000);
    const wa = weightNear(a.logDate);
    const wb = weightNear(b.logDate);
    const fig = (p) =>
      h(
        'figure',
        { class: 'bd-cmp-fig' },
        h('img', { src: p.url, alt: `${cap(p.pose)}, ${dateDay(p.logDate)}` }),
        h('figcaption', {}, h('b', {}, dateDay(p.logDate)), h('span', { class: 'muted num' }, `${cap(p.pose)} · ${weightLabel(p.logDate)}`)),
      );
    return card(
      { title: 'Side by side', class: 'bd-cmp' },
      h('div', { class: 'bd-cmp-grid' }, fig(a), fig(b)),
      h(
        'div',
        { class: 'row wrap bd-cmp-sum' },
        h('span', { class: 'badge kcal' }, days === 0 ? 'Same day' : `${plural(days, 'day')} apart`),
        wa && wb ? h('span', { class: ['badge', wb.kg - wa.kg <= 0 ? 'protein' : 'warn'] }, `${signed(wb.kg - wa.kg, 1)} kg`) : h('span', { class: 'small faint' }, 'Log weights on photo days to see the change.'),
      ),
    );
  }

  function openLightbox(index) {
    let i = index;
    const img = h('img', { class: 'bd-lb-img', alt: '' });
    const title = h('div', { class: 'bd-lb-title' });
    const note = h('div', { class: 'bd-lb-notes' });
    const prevBtn = h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Newer photo', onclick: () => step(-1) }, icon('chevronLeft'));
    const nextBtn = h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Older photo', onclick: () => step(1) }, icon('chevronRight'));
    const dlg = h('dialog', { class: 'lightbox bd-lb', 'aria-label': 'Photo viewer' });
    // A new button for every photo: "Delete?" asked for one photo never deletes the next.
    const delHost = h('div', {});
    const delBtn = (p) => h(
      'button',
      {
        class: 'btn btn-danger btn-sm',
        type: 'button',
        onclick: confirmTap(async () => {
          await del(`/api/photos/${p.id}`);
          toast('Photo deleted');
          dlg.close();
          await load();
          drawGrid();
        }, 'Delete?'),
      },
      icon('trash'),
      'Delete',
    );
    function step(d) {
      const n = clamp(i + d, 0, photos.length - 1);
      if (n !== i) show(n);
    }
    function show(n) {
      i = n;
      const p = photos[i];
      img.src = p.url;
      img.alt = `${cap(p.pose)} photo, ${dateDay(p.logDate)}`;
      title.replaceChildren(h('b', {}, dateLong(p.logDate)), h('span', { class: 'muted num' }, `${cap(p.pose)} · ${weightLabel(p.logDate)} · ${i + 1}/${photos.length}`));
      note.textContent = p.notes || '';
      note.hidden = !p.notes;
      delHost.replaceChildren(delBtn(p));
      prevBtn.disabled = i === 0;
      nextBtn.disabled = i === photos.length - 1;
    }
    let startX = null;
    img.addEventListener('pointerdown', (e) => (startX = e.clientX));
    img.addEventListener('pointerup', (e) => {
      if (startX == null) return;
      const dx = e.clientX - startX;
      startX = null;
      if (Math.abs(dx) > 50) step(dx > 0 ? -1 : 1);
    });
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'ArrowRight') step(1);
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (openDialog === dlg) openDialog = null;
    });
    dlg.append(
      h('div', { class: 'bd-lb-top' }, h('button', { class: 'btn btn-ghost btn-icon', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('x')), title, delHost),
      h('div', { class: 'bd-lb-stage' }, img),
      h('div', { class: 'bd-lb-bottom' }, prevBtn, note, nextBtn),
    );
    document.body.append(dlg);
    openDialog = dlg;
    dlg.showModal();
    show(i);
  }

  await load();
  setPose(missingPose(ctx.today) ?? 'front');
  host.replaceChildren(h('div', { class: 'grid-2' }, h('div', { class: 'col' }, card({ title: 'Add a photo', class: 'bd-upload' }, uploadForm)), h('div', { class: 'col' }, gridHost)));
  drawGrid();
}

const PREVIEW_EDGE = 640;
/** A small JPEG of a photo (a file, or an <img> that has loaded) for the overview; null when the browser cannot make one. */
async function previewOf(source) {
  let bmp = null;
  try {
    if (source instanceof Blob) bmp = await createImageBitmap(source, { imageOrientation: 'from-image' });
    const from = bmp ?? source;
    const [w, ht] = bmp ? [bmp.width, bmp.height] : [source.naturalWidth, source.naturalHeight];
    const scale = Math.min(1, PREVIEW_EDGE / Math.max(w, ht));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(ht * scale);
    const g = canvas.getContext('2d');
    g.fillStyle = '#000'; // a see-through PNG
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(from, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  } catch {
    return null;
  } finally {
    bmp?.close?.();
  }
}

let previewQueue = Promise.resolve();
const previewAsked = new Set(); // photos done or tried since the app opened
/** A photo from before there were previews: now that it is loaded anyway, store a small copy for next time. One by one. */
function keepPreview(p, img) {
  if (previewAsked.has(p.url)) return;
  previewAsked.add(p.url);
  previewQueue = previewQueue.then(async () => {
    const blob = await previewOf(img);
    if (!blob) return;
    const data = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
    if (data) Object.assign(p, await api('PUT', `/api/photos/${p.id}/preview`, { version: new URL(p.url, location.origin).searchParams.get('v'), data }));
  }).catch(() => {}); // only a convenience: the photo itself is shown
}

/** Wrap a click handler so the row underneath does not also get the click. */
const stop = (fn) => (ev) => {
  ev.stopPropagation();
  fn(ev);
};

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Photos are re-encoded as JPEG with a long edge of at most 2560 px, small ones too: that drops the place (GPS) the camera put in. */
async function downscale(file) {
  if (typeof createImageBitmap !== 'function') return file;
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const long = Math.max(bmp.width, bmp.height);
  if (long <= MAX_EDGE && file.size <= 8 * 1024 * 1024 && file.type !== 'image/jpeg') {
    bmp.close?.();
    return file;
  }
  const scale = Math.min(1, MAX_EDGE / long);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', long <= MAX_EDGE ? 0.92 : 0.88));
  return blob ? new File([blob], 'photo.jpg', { type: 'image/jpeg' }) : file;
}
