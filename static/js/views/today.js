/**
 * Today: the daily command center. Protein first (hero ring), calories with the low-calorie floor, nudges with
 * one-tap protein adds, Mounjaro status (when tracked), hydration (one-tap drinks), steps + supplements & medications, the next workout and
 * open-ended progress charts.
 */
import { addDays, del, get, hour, patch, post, put, qs } from '../api.js';
import { legend, lineChart, ring } from '../charts.js';
import { startWorkout, workoutCard } from '../gym-store.js';
import { hydrationCard } from '../hydration.js';
import { supplementChips, supplementsEmpty } from '../supplements.js';
import { wearableCard } from '../wearable.js';
import { amountText, busy, buzz, card, clamp, confirmTap, dateDay, dateLong, empty, field, fixed, fmt, h, icon, numVal, openSheet, paceText, plural, segmented, signed, slotForHour, SLOT_LABELS, toast, toastError, unitInput } from '../dom.js';

const RANGES = [
  { value: '14d', label: '14d' },
  { value: '30d', label: '30d' },
  { value: '90d', label: '90d' },
  { value: 'all', label: 'All' },
];
const store = {
  get range() {
    return localStorage.getItem('recomp.range') || '30d';
  },
  set range(v) {
    localStorage.setItem('recomp.range', v);
  },
  get chart() {
    return localStorage.getItem('recomp.chart') || 'weight';
  },
  set chart(v) {
    localStorage.setItem('recomp.chart', v);
  },
  get comp() {
    return localStorage.getItem('recomp.comp') || 'lean';
  },
  set comp(v) {
    localStorage.setItem('recomp.comp', v);
  },
};

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
/** In the morning, for someone who weighs in regularly, the weigh-in belongs at the top of Today until it's done. */
export const weighInDue = ({ date, hour, todayKg, lastDate }) => hour < 12 && todayKg == null && lastDate != null && daysBetween(lastDate, date) <= 14;
/** A number 5% or more off the last one is more often a slip of the thumb (78.1 for 87.1) than a real change. */
export const looksOff = (value, last) => last != null && Math.abs(value - last) > last * 0.05;
/** Active supplements & medications with slots still unticked today, regardless of reminder hour. */
export const untickedSupplements = (items) =>
  (items ?? [])
    .filter((it) => it.active !== false)
    .map((it) => ({ ...it, slots: it.slots.filter((sl) => !sl.taken) }))
    .filter((it) => it.slots.length);

export default async function render(ctx) {
  const date = ctx.today;
  const featOn = (key, fallback = true) => (ctx.me?.features && key in ctx.me.features ? !!ctx.me.features[key] : fallback);
  const foodOn = featOn('food', true);
  const gymOn = featOn('gym', true);
  const bodyOn = featOn('body', true);
  const healthOn = featOn('health', true);
  const hydrationOn = featOn('hydration', true);
  const mjOn = featOn('mounjaro', true);
  let d;
  let stepsAvg = null;
  /** The weigh-in card stays at the top for the rest of this visit once it was offered there. */
  let weighInOnTop = null;

  const load = async () => {
    const [dash, metrics] = await Promise.all([
      get(`/api/dashboard${qs({ date, hour: hour(), range: store.range })}`),
      get(`/api/metrics${qs({ range: '14d', date })}`).catch(() => null),
    ]);
    d = dash;
    if (metrics) {
      const week = metrics.entries.filter((e) => e.logDate > addDays(date, -7) && e.steps != null);
      stepsAvg = week.length ? Math.round(week.reduce((n, e) => n + e.steps, 0) / week.length) : null;
    }
  };

  const refresh = async () => {
    try {
      await load();
      if (ctx.alive()) draw();
    } catch (err) {
      toastError(err);
    }
  };

  /* ---------------------------------------------------------------- actions */

  async function quickAdd(foodId, servings, name, btn) {
    const slot = slotForHour(hour());
    await busy(btn, async () => {
      const log = await post('/api/food/log', { date, mealSlot: slot, foodId, servings });
      buzz();
      toast(`${name} added to ${SLOT_LABELS[slot].toLowerCase()} · +${fmt(log.proteinG)} g protein`, {
        action: {
          label: 'Undo',
          fn: async () => {
            try {
              await del(`/api/food/log/${log.id}`);
              await refresh();
            } catch (err) {
              toastError(err);
            }
          },
        },
      });
      await refresh();
    });
  }

  /** Log a saved meal in one tap (into the current meal slot), with Undo for all its entries. */
  async function quickMeal(m, btn) {
    const slot = slotForHour(hour());
    await busy(btn, async () => {
      const r = await post(`/api/saved-meals/${m.savedMealId}/log`, { date, mealSlot: slot });
      buzz();
      toast(`${m.name} added to ${SLOT_LABELS[slot].toLowerCase()} · +${fmt(r.totals.proteinG)} g protein`, {
        action: {
          label: 'Undo',
          fn: async () => {
            try {
              await Promise.all(r.logs.map((l) => del(`/api/food/log/${l.id}`)));
              await refresh();
            } catch (err) {
              toastError(err);
            }
          },
        },
      });
      await refresh();
    });
  }

  let stepsWaiting = 0;
  async function saveMetric(patch, { quiet } = {}) {
    try {
      const m = await put(`/api/metrics/${date}`, patch);
      d.metrics = m;
      if (!stepsWaiting) d.steps.today = m.steps;
      if (!quiet) toast('Saved');
      return m;
    } catch (err) {
      toastError(err);
      return null;
    }
  }

  /* ---------------------------------------------------------------- first days of a new account */

  function firstDayCard() {
    const f = d.firstDay;
    if (!f) return null;
    const step = (done, title, sub, props) =>
      h(
        props.href ? 'a' : 'button',
        { class: ['fs-step', { done }], type: props.href ? null : 'button', ...props },
        h('span', { class: 'fs-tick' }, done && icon('check')),
        h('span', { class: 'grow' }, h('span', { class: 'fs-title' }, title, done && h('span', { class: 'sr-only' }, ' (done)')), !done && h('span', { class: 'fs-sub' }, sub)),
        !done && icon('chevronRight', 'shrink-0'),
      );
    const hide = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        onclick: confirmTap(async () => {
          await post('/api/first-day', { hide: true });
          await refresh();
        }, 'Hide this?'),
      },
      'Hide',
    );
    const allSteps = [
      (foodOn || bodyOn) && [f.numbers, 'Set your numbers', 'Your weight and your own targets. What you see now are only examples.', { onclick: () => numbersSheet(false) }],
      gymOn && !f.workout && [false, 'Pick a workout schedule', 'Full Body A/B, Upper/Lower 4-Day, PPL, Dumbbell Only and more.', { onclick: () => schedulePickerSheet() }],
      foodOn && [f.foods, 'Pick foods you often eat', 'Tap them in a list. From then on, logging one takes a single tap.', { href: '/food?starter=1' }],
      foodOn && [f.meal, 'Log your first meal', 'A food from your list, a barcode, or just the calories and protein.', { href: '/food' }],
      gymOn && [f.workout, 'Start a workout', 'Your active workout schedule is ready with demo videos. Swap any exercise.', { href: '/workouts' }],
    ].filter(Boolean);
    if (!allSteps.length || allSteps.every(([done]) => done)) return null;
    const left = allSteps.filter(([done]) => !done).length;
    return card(
      { title: `Welcome${ctx.me?.displayName ? `, ${ctx.me.displayName}` : ''}`, hint: `${left} to go`, action: hide, class: 'fs-card' },
      h('div', { class: 'fs-steps' }, allSteps.map((args) => step(...args))),
    );
  }

  const ONBOARD_PRESETS = [
    { id: 'full', title: 'Full Recomp', sub: 'Protein-first food, lifting, body trends & health.', features: { food: true, gym: true, body: true, health: true, hydration: true } },
    { id: 'gym', title: 'Gym only', sub: 'Workouts, progressive overload & PRs. Hides food & calories.', features: { food: false, gym: true, body: false, health: false, hydration: false, shop: false } },
    { id: 'food', title: 'Food & Body', sub: 'Protein & calories, weight trends & weekly check-ins.', features: { food: true, gym: false, body: true, health: false, hydration: true } },
  ];

  async function renderSchedulePicker(page, onDone) {
    page.replaceChildren(h('p', { class: 'small muted' }, 'Loading workout schedules…'));
    let schedules = [];
    try {
      schedules = (await get('/api/workouts/catalog')).schedules ?? [];
    } catch (err) {
      toastError(err);
      return onDone(null);
    }
    const list = h(
      'div',
      { class: 'list' },
      schedules.map((sc) => {
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'list-item clickable',
            onclick: () =>
              busy(btn, async () => {
                await post(`/api/workouts/schedules/${encodeURIComponent(sc.id)}/apply`, { mode: 'replace', updateWeeklyGoal: true });
                buzz();
                toast(`${sc.name} applied`);
                onDone(sc);
              }).catch(toastError),
          },
          h(
            'div',
            { class: 'li-main' },
            h('div', { class: 'row' }, h('span', { class: 'li-title' }, sc.name), h('span', { class: 'badge kcal' }, `${sc.daysPerWeek}d/wk`), h('span', { class: 'badge' }, sc.level)),
            h('div', { class: 'li-sub' }, sc.summary),
          ),
          icon('chevronRight'),
        );
        return btn;
      }),
    );
    page.replaceChildren(
      h('div', {}, h('h3', {}, 'Pick a workout schedule'), h('p', { class: 'small muted' }, 'Every exercise includes form videos and cues. You can customize or switch any time in Gym.')),
      list,
      h('button', { type: 'button', class: 'btn btn-ghost btn-block', onclick: () => onDone(null) }, 'Keep default (Full Body A/B)'),
    );
  }

  function schedulePickerSheet() {
    const page = h('div', { class: 'stack' });
    const sheet = openSheet('Workout schedule', page);
    ctx.onCleanup(() => sheet.close.force());
    renderSchedulePicker(page, async (picked) => {
      sheet.close();
      if (picked) await refresh();
    });
  }

  /**
   * First-login setup & numbers flow. On welcome, asks "What do you want to track?" first, skips irrelevant steps
   * (e.g. Gym-only skips calories/protein and goes straight to picking a workout schedule), and updates features live.
   */
  function numbersSheet(welcome = false) {
    const s = d.firstDay.start;
    const again = d.firstDay.numbers;
    const n = { weightKg: s.weightKg, targetWeightKg: again ? s.targetWeightKg : null, proteinTarget: again ? s.proteinTarget : null, kcalTarget: again ? s.kcalTarget : null };
    let activeFeatures = { food: foodOn, gym: gymOn, body: bodyOn };
    let featuresChanged = false;
    const buildQuestions = () => [
      ...(activeFeatures.body || activeFeatures.food
        ? [
            { key: 'weightKg', label: 'Weight', unit: 'kg', min: 30, max: 300, step: '0.1', title: 'What do you weigh now?', text: 'Your starting point.' },
            { key: 'targetWeightKg', label: 'Target weight', unit: 'kg', min: 30, max: 300, step: '0.1', title: 'What weight do you want to get to?', text: 'There is no deadline, and a rough number is fine.', easy: () => ['Stay where I am', n.weightKg] },
          ]
        : []),
      ...(activeFeatures.food
        ? [
            { key: 'proteinTarget', label: 'Protein', unit: 'g', min: 30, max: 400, step: '1', title: 'How much protein a day?', text: `Your own target. Not sure yet? Start with ${s.proteinTarget} g: an example, not advice.`, easy: () => [`Not sure yet, use ${s.proteinTarget} g`, s.proteinTarget] },
            { key: 'kcalTarget', label: 'Calories', unit: 'kcal', min: 800, max: 6000, step: '10', title: 'And how many calories a day?', text: `Here too, ${fmt(s.kcalTarget)} kcal is an example, not advice.`, easy: () => [`Not sure yet, use ${fmt(s.kcalTarget)} kcal`, s.kcalTarget] },
          ]
        : []),
    ];
    let questions = buildQuestions();
    const page = h('div', { class: 'stack' });
    const sheet = openSheet(welcome ? `Welcome${ctx.me?.displayName ? `, ${ctx.me.displayName}` : ''}` : 'Your numbers', page);
    ctx.onCleanup(() => sheet.close.force());

    const doneAndClose = (href) => {
      sheet.close();
      if (href) {
        if (featuresChanged) location.href = href;
        else ctx.navigate(href);
      } else if (featuresChanged) {
        location.reload();
      }
    };

    async function finish(btn) {
      await busy(btn, async () => {
        const payload = {
          date,
          weightKg: n.weightKg ?? s.weightKg,
          targetWeightKg: n.targetWeightKg ?? n.weightKg ?? s.targetWeightKg,
          proteinTarget: n.proteinTarget ?? s.proteinTarget,
          kcalTarget: n.kcalTarget ?? s.kcalTarget,
        };
        const { settings: t } = await post('/api/first-day', payload);
        buzz();
        const line = (name, value, range) => h('div', { class: 'fs-sum' }, h('span', { class: 'grow' }, name), h('b', { class: 'num' }, value), h('span', { class: 'small muted num' }, range));
        const pickSchedule = activeFeatures.gym && h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => showScheduleStep() }, icon('gym'), 'Next: pick a workout schedule');
        const more = !pickSchedule && activeFeatures.food && !d.firstDay.foods && h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => doneAndClose('/food?starter=1') }, 'Next: pick foods you often eat');
        page.replaceChildren(
          h('h3', {}, 'You are all set'),
          h(
            'div',
            {},
            line('Weight', `${fmt(t.targetWeightKg, 1)} kg`, `${fmt(t.targetWeightMin, 1)}–${fmt(t.targetWeightMax, 1)}`),
            activeFeatures.food && line('Protein a day', `${fmt(t.proteinTarget)} g`, `${fmt(t.proteinMin)}–${fmt(t.proteinMax)}`),
            activeFeatures.food && line('Calories a day', `${fmt(t.kcalTarget)} kcal`, `${fmt(t.kcalMin)}–${fmt(t.kcalMax)}`),
          ),
          h('p', { class: 'small muted' }, 'Recomp put a range around each target: anywhere in it is fine. You can change everything in Settings.'),
          ...(pickSchedule ? [pickSchedule] : []),
          ...(more ? [more] : []),
          h('button', { type: 'button', class: ['btn btn-block', pickSchedule || more ? 'btn-ghost' : 'btn-primary'], onclick: () => doneAndClose(null) }, pickSchedule || more ? 'Done' : 'Done'),
        );
        await refresh();
      });
    }

    function showScheduleStep() {
      renderSchedulePicker(page, async (picked) => {
        const nextBtn = h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => doneAndClose('/workouts') }, icon('gym'), 'Open Gym');
        page.replaceChildren(
          h('h3', {}, picked ? `${picked.name} is ready` : 'Your gym is ready'),
          h('p', { class: 'small muted' }, 'Start your first workout any time. You can swap any busy machine or adjust features later in Settings.'),
          nextBtn,
          h('button', { type: 'button', class: 'btn btn-ghost btn-block', onclick: () => doneAndClose(null) }, 'Stay on Today'),
        );
        await refresh();
      });
    }

    function question(i) {
      if (!questions.length) return showScheduleStep();
      const q = questions[i];
      const next = h('button', { type: 'submit', class: 'btn btn-primary' }, i === questions.length - 1 ? 'Save' : 'Next');
      const go = () => (i === questions.length - 1 ? finish(next) : question(i + 1));
      const answer = unitInput(q.unit, { min: q.min, max: q.max, step: q.step, value: n[q.key] ?? '', enterkeyhint: 'next' });
      const [easyText, easyValue] = q.easy?.() ?? [];
      page.replaceChildren(
        h('div', { class: 'week-dots', role: 'img', 'aria-label': `Question ${i + 1} of ${questions.length}` }, questions.map((_, k) => h('i', { class: { on: k <= i } }))),
        h('div', {}, h('h3', {}, q.title), h('p', { class: 'small muted' }, q.text)),
        h(
          'form',
          {
            class: 'stack',
            novalidate: true,
            onsubmit: (e) => {
              e.preventDefault();
              const v = numVal(answer.input);
              if (v == null || v < q.min || v > q.max) {
                toast(v == null ? 'Fill in a number first' : `${q.label}: between ${q.min} and ${fmt(q.max)} ${q.unit}`, { type: 'warn' });
                return answer.input.focus();
              }
              n[q.key] = v;
              go();
            },
          },
          field(q.label, answer),
          easyText && h('button', { type: 'button', class: 'chip fs-easy', onclick: () => ((n[q.key] = easyValue), go()) }, easyText),
          h('div', { class: 'fs-nav' }, i > 0 && h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => question(i - 1) }, 'Back'), next),
        ),
      );
      answer.input.focus();
    }

    if (!welcome) return question(0);
    const choosePreset = async (preset, btn) => {
      await busy(btn, async () => {
        const updated = await patch('/api/me', { features: preset.features });
        if (ctx.me) Object.assign(ctx.me, updated);
        try {
          localStorage.setItem('recomp.me', JSON.stringify(updated));
        } catch {
          /* ignore */
        }
        featuresChanged = true;
        activeFeatures = {
          food: updated.features?.food !== false,
          gym: updated.features?.gym !== false,
          body: updated.features?.body !== false,
        };
        questions = buildQuestions();
        if (!questions.length) showScheduleStep();
        else question(0);
      }).catch(toastError);
    };
    const presetButtons = ONBOARD_PRESETS.map((p) => {
      const btn = h(
        'button',
        { type: 'button', class: 'list-item clickable', onclick: () => choosePreset(p, btn) },
        h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, p.title), h('div', { class: 'li-sub' }, p.sub)),
        icon('chevronRight'),
      );
      return btn;
    });
    page.replaceChildren(
      h('h3', {}, 'What do you want to track?'),
      h('p', { class: 'small muted' }, 'Pick a starting mode — you can toggle any module on or off later in Settings.'),
      h('div', { class: 'list' }, presetButtons),
      h('button', { type: 'button', class: 'btn btn-ghost btn-block', onclick: () => sheet.close() }, 'Later'),
    );
    presetButtons[0]?.focus();
  }

  /** Once per account on this phone, and only while nothing was done yet. */
  function welcomeOnce() {
    const f = d.firstDay;
    const key = `recomp.welcomed.${ctx.me?.id}`;
    if (!f || f.numbers || f.foods || f.meal || f.workout || !ctx.me || localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
    numbersSheet(true);
  }

  /* ---------------------------------------------------------------- hero */

  function hero() {
    const t = d.targets;
    const tot = d.today.totals;
    const left = Math.max(0, Math.round(t.proteinTarget - tot.proteinG));
    const hit = tot.proteinG >= t.proteinMin;
    const r = ring({
      value: tot.proteinG,
      max: t.proteinMax,
      zoneMin: t.proteinMin,
      zoneMax: t.proteinMax,
      target: t.proteinTarget,
      size: 172,
      center: [
        h('div', { class: 'ring-label' }, 'Protein'),
        h('div', { class: 'ring-value' }, fmt(tot.proteinG), h('small', {}, 'g')),
        h('div', { class: 'ring-of' }, `of ${t.proteinTarget} g`),
      ],
    });
    return card(
      { class: 'accent-protein' },
      h(
        'div',
        { class: 'hero' },
        r,
        h(
          'div',
          { class: 'hero-side' },
          hit && left === 0
            ? h('div', { class: 'protein-left hit' }, 'Protein target hit!', h('small', {}, `${fmt(tot.proteinG)} g · zone ${t.proteinMin}–${t.proteinMax} g`))
            : h(
                'div',
                { class: ['protein-left', hit && 'hit'] },
                `${left} g protein left`,
                h('small', {}, hit ? `In the ${t.proteinMin}–${t.proteinMax} g zone · ${left} g to target` : `Target zone ${t.proteinMin}–${t.proteinMax} g`),
              ),
          h(
            'div',
            { class: 'btn-row' },
            h('a', { class: 'btn btn-primary btn-sm', href: '/food' }, icon('plus'), 'Log food'),
            left > 0 && h('a', { class: 'btn btn-sm', href: '/food?tab=gap' }, icon('target'), 'Fill gap'),
          ),
        ),
      ),
      h('div', { class: 'mt-2' }, kcalMeter()),
      h(
        'div',
        { class: 'macro-mini mt-2' },
        miniStat('Carbs', tot.carbsG, 'g', 'c-carbs'),
        miniStat('Fat', tot.fatG, 'g', 'c-fat'),
        miniStat('Entries', tot.entries, '', ''),
      ),
      eatNote(),
      quickRow(),
    );
  }

  function miniStat(label, value, unit, c) {
    return h('div', { class: 'stat-tile' }, h('div', { class: 'stat-label' }, label), h('div', { class: ['stat-value', c] }, fmt(value), unit && h('span', { class: 'unit' }, unit)));
  }

  function kcalMeter() {
    const t = d.targets;
    const k = d.today.totals.kcal;
    const scaleMax = Math.max(t.kcalMax * 1.15, k * 1.04);
    const x = (v) => clamp(v / scaleMax, 0, 1);
    const late = hour() >= 18;
    const status =
      k > t.kcalMax
        ? h('span', { class: 'badge danger' }, 'Over range')
        : k >= t.kcalMin
          ? h('span', { class: 'badge kcal' }, 'In range')
          : late && k < t.lowKcalThreshold
            ? h('span', { class: 'badge warn' }, `Under ${fmt(t.lowKcalThreshold)} floor`)
            : h('span', { class: 'badge' }, `${fmt(Math.max(0, t.kcalTarget - k))} left`);
    const labels = [
      { v: t.lowKcalThreshold, text: `${fmt(t.lowKcalThreshold)} floor`, c: 'floor edge-r' },
      { v: t.kcalMin, text: `${fmt(t.kcalMin)}–${fmt(t.kcalMax)}`, c: 'edge-l' },
    ];
    return h(
      'div',
      { class: 'kcal-meter' },
      h('div', { class: 'km-top' }, h('span', { class: 'km-value c-kcal' }, fmt(k)), h('span', { class: 'km-of' }, `/ ${fmt(t.kcalTarget)} kcal`), h('span', { class: 'km-status' }, status)),
      h(
        'div',
        { class: 'km-track', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': Math.round(scaleMax), 'aria-valuenow': k, 'aria-label': 'Calories' },
        h('div', { class: 'km-band', vars: { '--a': x(t.kcalMin), '--b': x(t.kcalMax) } }),
        h('div', { class: ['km-fill', k > t.kcalMax ? 'over' : late && k < t.lowKcalThreshold ? 'low' : null], vars: { '--p': x(k) } }),
        h('div', { class: 'km-tick', vars: { '--x': x(t.lowKcalThreshold) }, title: mjOn ? 'Mounjaro low-calorie floor' : 'Minimum calorie floor' }),
      ),
      h(
        'div',
        { class: 'km-labels' },
        labels.map((l) => h('span', { class: l.c, vars: { '--x': x(l.v) } }, l.text)),
      ),
    );
  }

  /* ---------------------------------------------------------------- weigh-in */

  const daysAgo = (day) => daysBetween(day, date);
  const ago = (day) => (daysAgo(day) === 1 ? 'yesterday' : `${plural(daysAgo(day), 'day')} ago`);

  /** "7-day average 87.9 kg · 0.5 kg lower than a week ago" */
  function weightTrend() {
    const avg = d.body.latest.avg7;
    if (avg == null) return null;
    const before = d.body.series.points.find((p) => p.date === addDays(d.body.latest.date, -7))?.avg7;
    const diff = before == null ? null : Math.round((avg - before) * 10) / 10;
    const change = diff == null ? '' : diff === 0 ? ' · same as a week ago' : ` · ${fixed(Math.abs(diff))} kg ${diff < 0 ? 'lower' : 'higher'} than a week ago`;
    return `7-day average ${fixed(avg)} kg${change}`;
  }

  /** A number with − and + around it and a Save button. − and + go on from the last value when the field is empty. */
  function measureRow({ unit, label, value, last, start = last, min, max, save }) {
    const field = unitInput(unit, { step: '0.1', min, max, value: value ?? '', placeholder: start == null ? '0' : fixed(start), 'aria-label': label, enterkeyhint: 'done' });
    const { input } = field;
    input.addEventListener('focus', () => input.select());
    const step = (n) => () => {
      input.value = fixed((numVal(input) ?? start ?? 0) + n);
      disarm();
    };
    const btn = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save');
    let armed = false;
    const disarm = () => {
      armed = false;
      btn.textContent = 'Save';
    };
    input.addEventListener('input', disarm);
    return h(
      'form',
      {
        class: 'measure-row',
        novalidate: true,
        onsubmit: (e) => {
          e.preventDefault();
          const v = numVal(input);
          if (v == null || v < min || v > max) {
            toast(v == null ? `Fill in your ${label.toLowerCase()} first` : `${label}: a number between ${min} and ${max} ${unit}`, { type: 'warn' });
            return input.focus();
          }
          if (looksOff(v, last) && !armed) {
            armed = true;
            btn.textContent = `Really ${fmt(v, 1)}?`;
            return;
          }
          busy(btn, () => save(Math.round(v * 10) / 10));
        },
      },
      h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': `${label} 0.1 ${unit} less`, onclick: step(-0.1) }, icon('minus')),
      field,
      h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': `${label} 0.1 ${unit} more`, onclick: step(0.1) }, icon('plus')),
      btn,
    );
  }

  async function saveMeasure(patch, text) {
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, d.metrics[k]]));
    await put(`/api/metrics/${date}`, patch);
    buzz();
    toast(text, { action: { label: 'Undo', fn: () => put(`/api/metrics/${date}`, before).then(refresh).catch(toastError) } });
    await refresh();
  }

  // Filled in with the last weigh-in: most days that is a tap or two away.
  const weightRow = () =>
    measureRow({ unit: 'kg', label: 'Weight', value: d.metrics.weightKg ?? d.body.latest.weightKg, last: d.body.latest.weightKg, start: d.body.latest.weightKg ?? d.body.baseline.weightKg, min: 30, max: 350, save: (v) => saveMeasure({ weightKg: v }, `${fixed(v)} kg saved`) });

  function weighInCard() {
    const last = d.body.latest;
    const done = d.metrics.weightKg != null;
    // Waist is a weekly thing: ask for it here when the last one is a week old, only if it's being measured at all.
    const askWaist = done && last.waistDate != null && daysAgo(last.waistDate) >= 7;
    return card(
      { title: done ? 'Weighed in' : 'Morning weigh-in', action: h('a', { class: 'small', href: '/body' }, 'Body log', icon('chevronRight', 'shrink-0')) },
      done
        ? h('div', { class: 'weigh-done' }, icon('check'), h('b', {}, `${fixed(d.metrics.weightKg)} kg`), h('span', { class: 'small muted' }, weightTrend()))
        : h('div', { class: 'stack tight' }, weightRow(), h('div', { class: 'small muted num' }, `Last: ${fixed(last.weightKg)} kg, ${ago(last.date)}`)),
      askWaist &&
        h(
          'div',
          { class: 'stack tight mt-2' },
          h('div', { class: 'label' }, 'Waist at the navel'),
          // Left empty: this appears where the Save button for the weight just was.
          measureRow({ unit: 'cm', label: 'Waist', value: null, last: last.waistCm, min: 40, max: 250, save: (v) => saveMeasure({ waistCm: v }, `Waist ${fixed(v)} cm saved`) }),
          h('div', { class: 'small muted num' }, `Last: ${fixed(last.waistCm)} cm, ${ago(last.waistDate)}. Once a week is plenty.`),
        ),
    );
  }

  /* ---------------------------------------------------------------- nudges */

  /** A reminder says its thing once, on the card it is about: protein in the hero, drinks and the shot on their own cards. */
  const ON_CARDS = ['protein-gap', 'protein-hit', 'multi-day-under', 'late-day-low-intake', 'shot-window', 'hydration'];
  const nudge = (id) => d.nudges.find((n) => n.id === id);

  const box = (level, ic, title, body) =>
    h('div', { class: ['nudge', level], role: level === 'alert' ? 'alert' : null }, h('div', { class: 'n-icon' }, icon(ic)), h('div', { class: 'n-body' }, h('div', { class: 'n-title' }, title), body));

  const syncSupps = (_item, items) => {
    if (items) d.supplements.items = items;
    if (ctx.alive()) draw();
  };

  /** Active supplements & medications still unticked today, plus any notice without its own card yet. */
  function nudges() {
    const rest = d.nudges.filter((n) => !ON_CARDS.includes(n.id) && !n.id.startsWith('supplement:'));
    const items = untickedSupplements(d.supplements.items);
    return [
      ...rest.map((n) => box(n.level, n.level === 'info' ? 'info' : 'alert', n.title, h('div', { class: 'n-msg' }, n.message))),
      items.length > 0 && box('info', 'pill', 'Still to tick today', supplementChips({ date, items, onChange: syncSupps, toastOnTick: true })),
    ];
  }

  /** One warning about eating, under the numbers it is about: several low days say more than a low day so far. */
  function eatNote() {
    const n = nudge('multi-day-under') ?? nudge('late-day-low-intake');
    if (!n) return null;
    const med = d.mounjaro?.medication || 'Mounjaro';
    const text = n.id === 'multi-day-under' ? n.message : `${mjOn ? `${med} can quiet your appetite, so go` : 'Go'} protein-first: an easy shake, skyr or quark gets you closer without feeling stuffed.`;
    return h('div', { class: ['hero-note', n.level], role: n.level === 'alert' ? 'alert' : null }, icon('alert'), h('div', {}, h('b', {}, `${n.title}. `), text));
  }

  /** One tap for something high in protein: saved meals first, then foods. */
  function quickRow() {
    const n = nudge('protein-gap');
    if (!n) return null;
    const pill = (ic, name, proteinG, title, log, c) => {
      const b = h('button', { type: 'button', class: ['chip protein-pill', c], title, onclick: () => log(b) }, icon(ic), h('span', {}, name), h('b', {}, `${fmt(proteinG)}g`));
      return b;
    };
    const pills = [
      ...(d.quickMeals ?? []).map((m) => pill('book', m.name, m.proteinG, `Saved meal: ${m.name} · ${m.items} ${m.items === 1 ? 'item' : 'items'} · ${fmt(m.kcal)} kcal`, (b) => quickMeal(m, b), 'meal-pill')),
      ...d.quickAdd.map((f) => pill('plus', f.servings !== 1 ? `${fmt(f.servings, 2)}× ${f.name}` : f.name, f.proteinG * f.servings, `${f.name} · ${amountText(f, f.servings)} · ${fmt(f.kcal * f.servings)} kcal`, (b) => quickAdd(f.foodId, f.servings, f.name, b))),
    ];
    return pills.length > 0 && h('div', { class: 'mt-2' }, h('div', { class: 'chips scroll', role: 'group', 'aria-label': 'Quick add' }, pills));
  }

  /* ---------------------------------------------------------------- Mounjaro */

  function mounjaro() {
    const m = d.mounjaro;
    if (!mjOn || !m) return null;
    const med = m.medication || 'Mounjaro';
    const last = m.lastShot;
    const title =
      m.daysSinceLastShot == null ? 'No shot logged yet' : m.daysSinceLastShot === 0 ? 'Shot day (Day 0)' : `Day ${m.daysSinceLastShot} since last shot`;
    const sub = last
      ? [`${fmt(last.doseMg, 2)} mg`, last.site, m.nextShotDue && `next ${m.nextShotDue <= date ? 'due now' : dateDay(m.nextShotDue)}`].filter(Boolean).join(' · ')
      : 'Log your injections to track appetite by shot day.';
    return h(
      'div',
      { class: 'status-strip mj' },
      h('div', { class: 'ss-icon' }, icon('syringe')),
      h('div', { class: 'ss-main' }, h('div', { class: 'ss-title' }, `${med} · `, title), h('div', { class: 'ss-sub' }, sub)),
      h('a', { class: 'btn btn-sm btn-outline', href: '/mounjaro' }, icon('plus'), 'Log shot'),
      nudge('shot-window') && h('div', { class: 'ss-tip' }, nudge('shot-window').message),
    );
  }

  /* ---------------------------------------------------------------- hydration */

  function hydration() {
    if (!d.hydration) return null;
    return hydrationCard({
      date,
      data: d.hydration,
      onChange: refresh,
      note: nudge('hydration')?.message.replace(/^.*? so far\. /, ''),
      action: h('a', { class: 'small', href: '/body' }, 'History', icon('chevronRight', 'shrink-0')),
    });
  }

  /* ---------------------------------------------------------------- workout */

  function workout() {
    const w = workoutCard(d.workouts, date);
    const dots = h(
      'div',
      { class: 'week-dots', role: 'img', 'aria-label': `${w.week.done} of ${w.week.goal} workouts this week` },
      Array.from({ length: Math.max(w.week.goal, w.week.done) }, (_, i) => h('i', { class: { on: i < w.week.done } })),
    );
    let main;
    if (w.activeSessionId) {
      main = h(
        'div',
        { class: 'workout-next' },
        h('div', { class: 'workout-badge active' }, icon('gym')),
        h('div', { class: 'grow' }, h('div', { class: 'strong' }, 'Workout in progress'), h('div', { class: 'small muted' }, 'Pick up where you left off.')),
        h('a', { class: 'btn btn-primary', href: `/workout/${w.activeSessionId}` }, icon('play'), 'Resume'),
      );
    } else if (w.next) {
      const startBtn = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-primary',
          onclick: () =>
            busy(startBtn, async () => {
              ctx.navigate(`/workout/${(await startWorkout(date, w.next.templateId)).id}`);
            }),
        },
        icon('play'),
        'Start',
      );
      main = h(
        'div',
        { class: 'workout-next' },
        h('div', { class: 'workout-badge' }, w.next.code || '•'),
        h('div', { class: 'grow' }, h('div', { class: 'strong' }, w.next.name), h('div', { class: 'small muted' }, `${w.next.exerciseCount} exercises · next in rotation`)),
        startBtn,
      );
    } else {
      main = empty('gym', 'No workout templates', 'Set up Workout A and B in the gym tab.', h('a', { class: 'btn', href: '/workouts' }, 'Open gym'));
    }
    return card(
      { title: 'Next workout', action: h('a', { class: 'small', href: '/workouts' }, 'Gym', icon('chevronRight', 'shrink-0')) },
      main,
      h(
        'div',
        { class: 'row between mt-2' },
        h('div', { class: 'row' }, dots, h('span', { class: 'small muted num' }, `${w.week.done} / ${w.week.goal} this week`)),
        w.lastCompleted && h('span', { class: 'tiny faint' }, `Last: ${w.lastCompleted.code || w.lastCompleted.name} · ${dateDay(w.lastCompleted.date)}`),
      ),
    );
  }

  /* ---------------------------------------------------------------- habits */

  function habits() {
    const st = d.steps;
    const input = h('input', { type: 'number', inputmode: 'numeric', min: 0, step: 1, placeholder: '0', value: st.today ?? '', 'aria-label': 'Steps today', autocomplete: 'off' });
    const saveSteps = async (value) => {
      // Counted at once: a quick second tap goes on from here, and only the last answer is shown.
      const before = d.steps.today;
      d.steps.today = value;
      input.value = value ?? '';
      stepsWaiting++;
      const m = await saveMetric({ steps: value }, { quiet: true });
      if (--stepsWaiting) return;
      d.steps.today = m ? m.steps : before;
      input.value = d.steps.today ?? '';
      if (m) {
        toast(m.steps == null ? 'Steps cleared' : `${fmt(m.steps)} steps saved`);
        stepsInfo.replaceChildren(...stepsText());
      }
    };
    input.addEventListener('change', () => {
      const v = input.value.trim();
      saveSteps(v === '' ? null : Math.max(0, Math.round(Number(v))));
    });
    const bump = (n) => h('button', { type: 'button', class: 'btn btn-sm', onclick: () => saveSteps(Math.max(0, (d.steps.today ?? 0) + n)) }, `+${fmt(n)}`);
    const syncStepsBtn =
      d.wearable?.connected &&
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-sm',
          title: 'Sync steps from Google Health',
          'aria-label': 'Sync steps from Google Health',
          onclick: (e) =>
            busy(e.currentTarget, async () => {
              const r = await post('/api/google-health/sync', { days: 2, stepsOnly: true });
              await refresh();
              toast(r.todaySteps != null ? `${fmt(r.todaySteps)} steps synced from Google Health` : 'No Google Health steps recorded yet today', { type: r.todaySteps != null ? 'success' : 'info' });
            }),
        },
        icon('refresh'),
        'Sync',
      );
    const stepsText = () => {
      const parts = [`Goal ${fmt(st.goal)} (${fmt(st.rangeMin)}–${fmt(st.rangeMax)})`];
      if (stepsAvg != null) parts.push(`7-day avg ${fmt(stepsAvg)}`);
      return [parts.join(' · ')];
    };
    const stepsInfo = h('div', { class: 'small muted num' }, ...stepsText());

    const suppHost = h('div', {});
    const drawSupps = () => suppHost.replaceChildren(supplementChips({ date, items: d.supplements.items, onChange: syncSupps }) ?? supplementsEmpty());
    drawSupps();

    const showWeight = bodyOn && !weighInOnTop;
    const showSteps = healthOn || bodyOn;
    return card(
      {
        title: showWeight || showSteps ? 'Daily habits' : 'Supplements & medications',
        action: bodyOn
          ? h('a', { class: 'small', href: '/body' }, 'Body log', icon('chevronRight', 'shrink-0'))
          : h('a', { class: 'small', href: '/settings#supplements' }, 'Manage', icon('chevronRight', 'shrink-0')),
      },
      h(
        'div',
        { class: 'stack' },
        showWeight && h('div', { class: 'label' }, 'Weight'),
        showWeight && weightRow(),
        showWeight && d.body.latest.date && h('div', { class: 'small muted num' }, d.metrics.weightKg != null ? `Saved for today · ${weightTrend()}` : `Last: ${fixed(d.body.latest.weightKg)} kg, ${ago(d.body.latest.date)}`),
        showSteps && h('div', { class: 'label' }, 'Steps'),
        showSteps && h('div', { class: 'steps-row' }, h('div', { class: 'input-unit' }, input, h('span', { class: 'unit' }, 'steps')), healthOn && syncStepsBtn, bump(500), bump(1000)),
        showSteps && stepsInfo,
        (showWeight || showSteps) && h('div', { class: 'label mt-1' }, 'Supplements & medications'),
        suppHost,
      ),
    );
  }

  /* ---------------------------------------------------------------- progress */

  function targetTiles() {
    const t = d.body.targets;
    const tile = (label, value, goal, inRange) => h('div', { class: ['target-tile', inRange && 'in'] }, h('div', { class: 'tt-label' }, label), h('div', { class: 'tt-value' }, value), h('div', { class: 'tt-goal' }, goal));
    /** How far the weight is from the nearest edge of the range, like the check-in counts it. */
    const fromRange = (w) => {
      if (w.current == null) return '';
      if (w.inRange) return ' · in range';
      const past = w.current > w.max !== w.baseline > w.target; // went through the range and out the other side
      return ` · ${fixed(w.current > w.max ? w.current - w.max : w.min - w.current, 1)} kg ${past ? 'past it' : 'to go'}`;
    };
    return h(
      'div',
      { class: 'target-strip' },
      tile('Weight (7d)', t.weight.current == null ? '—' : `${fixed(t.weight.current)} kg`, `Target ${fmt(t.weight.min, 1)}–${fmt(t.weight.max, 1)} kg${fromRange(t.weight)}`, t.weight.inRange),
      tile(
        t.bodyFat.estimated ? 'Body fat (est.)' : 'Body fat',
        t.bodyFat.current == null ? '—' : `${fixed(t.bodyFat.current)}%`,
        `Target ${fmt(t.bodyFat.min, 1)}–${fmt(t.bodyFat.max, 1)}%${t.bodyFat.inRange ? ' · in range' : ''}`,
        t.bodyFat.inRange,
      ),
      tile('Lean mass (est.)', t.leanMass.current == null ? '—' : `${fixed(t.leanMass.current)} kg`, `Keep ${fmt(t.leanMass.min, 1)}–${fmt(t.leanMass.max, 1)} kg`, t.leanMass.inRange),
      tile(
        'Waist',
        t.waist.deltaCm != null ? `${signed(t.waist.deltaCm)} cm` : t.waist.currentCm != null ? `${fixed(t.waist.currentCm)} cm` : '—',
        t.waist.baselineCm == null ? 'Set a baseline waist in Settings' : `Target ${signed(t.waist.maxDeltaCm, 0)} to ${signed(t.waist.minDeltaCm, 0)} cm`,
        t.waist.inRange,
      ),
    );
  }

  function progressCard() {
    const holder = h('div', { class: 'stack' });
    const drawChart = () => {
      const series = d.body.series;
      const pts = series.points;
      const t = d.body.targets;
      const base = d.body.baseline;
      let chart;
      let leg;
      const which = store.chart;
      if (which === 'weight') {
        chart = lineChart({
          from: series.from,
          to: series.to,
          unit: 'kg',
          ariaLabel: 'Weight trend',
          emptyText: 'Log your weight on two or more days to see the trend and the 7-day average.',
          emptyIcon: 'scale',
          band: { min: t.weight.min, max: t.weight.max, label: `Target ${fmt(t.weight.min, 1)}–${fmt(t.weight.max, 1)}` },
          refs: [{ value: base.weightKg, label: `Start ${fmt(base.weightKg, 1)}` }],
          series: [
            { label: 'Weigh-in', cls: 'c-text', type: 'dots', points: pts.map((p) => ({ date: p.date, value: p.weightKg })) },
            { label: '7-day avg', cls: 'c-protein', type: 'line', points: pts.map((p) => ({ date: p.date, value: p.avg7 })), digits: 2 },
          ],
        });
        leg = legend([
          { label: 'Daily weigh-in', cls: 'c-text', kind: 'dot' },
          { label: '7-day average', cls: 'c-protein' },
          { label: 'Target band', kind: 'band' },
          { label: 'Baseline', kind: 'ref' },
        ]);
        const pace = paceText(d.body.pace);
        if (pace) leg = h('div', { class: 'stack tight' }, leg, h('p', { class: 'small muted num' }, h('b', { class: 'c-protein' }, pace[0]), ` · ${pace[1]}`));
      } else if (which === 'waist') {
        const bw = t.waist.baselineCm;
        chart = lineChart({
          from: series.from,
          to: series.to,
          unit: 'cm',
          ariaLabel: 'Waist trend',
          emptyText: 'Measure your waist at the navel (weekly is plenty) to see this trend.',
          emptyIcon: 'ruler',
          band: bw != null ? { min: bw + t.waist.minDeltaCm, max: bw + t.waist.maxDeltaCm, label: `Target ${signed(t.waist.maxDeltaCm, 0)} to ${signed(t.waist.minDeltaCm, 0)} cm` } : undefined,
          refs: bw != null ? [{ value: bw, label: `Start ${fmt(bw, 1)}` }] : [],
          series: [{ label: 'Waist', cls: 'c-kcal', type: 'linedots', spanGaps: true, points: pts.map((p) => ({ date: p.date, value: p.waistCm })) }],
        });
        leg = legend([{ label: 'Waist (navel)', cls: 'c-kcal' }, bw != null && { label: 'Target band', kind: 'band' }].filter(Boolean));
      } else {
        const comp = store.comp;
        const weighDays = pts.filter((p) => p.weightKg != null);
        if (comp === 'lean') {
          chart = lineChart({
            from: series.from,
            to: series.to,
            unit: 'kg',
            ariaLabel: 'Estimated lean mass',
            emptyText: 'Lean mass is estimated from your weigh-ins and body fat %. Two weigh-ins start the line.',
            band: { min: t.leanMass.min, max: t.leanMass.max, label: `Keep ${fmt(t.leanMass.min, 1)}–${fmt(t.leanMass.max, 1)}` },
            refs: [{ value: base.leanMassKg, label: `Start ${fmt(base.leanMassKg, 1)}` }],
            series: [{ label: 'Lean mass', cls: 'c-protein', type: 'linedots', spanGaps: true, points: weighDays.map((p) => ({ date: p.date, value: p.leanMassKg, hollow: p.bodyFatEstimated })) }],
          });
        } else {
          chart = lineChart({
            from: series.from,
            to: series.to,
            unit: '%',
            ariaLabel: 'Body fat percentage',
            emptyText: 'Body fat % comes from your measurements (carried forward between them).',
            band: { min: t.bodyFat.min, max: t.bodyFat.max, label: `Target ${fmt(t.bodyFat.min, 1)}–${fmt(t.bodyFat.max, 1)}%` },
            refs: [{ value: base.bodyFatPct, label: `Start ${fmt(base.bodyFatPct, 1)}%` }],
            series: [{ label: 'Body fat', cls: 'c-mj', type: 'linedots', spanGaps: true, points: weighDays.map((p) => ({ date: p.date, value: p.bodyFatPct, hollow: p.bodyFatEstimated })) }],
          });
        }
        leg = h(
          'div',
          { class: 'row between wrap' },
          legend([
            { label: comp === 'lean' ? 'Est. lean mass' : 'Body fat %', cls: comp === 'lean' ? 'c-protein' : 'c-mj' },
            { label: 'Target band', kind: 'band' },
          ]),
          h('span', { class: 'tiny faint' }, 'Hollow dots: body fat carried forward (estimate)'),
        );
      }
      const compToggle =
        which === 'comp'
          ? segmented(
              [
                { value: 'lean', label: 'Lean mass' },
                { value: 'bf', label: 'Body fat %' },
              ],
              store.comp,
              (v) => {
                store.comp = v;
                drawChart();
              },
              { label: 'Body composition metric' },
            )
          : null;
      holder.replaceChildren(...[compToggle, chart, leg].filter(Boolean));
    };

    const rangeCtl = segmented(RANGES, store.range, async (v) => {
      store.range = v;
      holder.classList.add('faint');
      try {
        d.body.series = (await get(`/api/dashboard${qs({ date, hour: hour(), range: v })}`)).body.series;
        drawChart();
      } catch (err) {
        toastError(err);
      } finally {
        holder.classList.remove('faint');
      }
    }, { label: 'Chart range' });
    const chartCtl = segmented(
      [
        { value: 'weight', label: 'Weight' },
        { value: 'waist', label: 'Waist' },
        { value: 'comp', label: 'Body comp' },
      ],
      store.chart,
      (v) => {
        store.chart = v;
        drawChart();
      },
      { label: 'Chart', class: 'block' },
    );
    drawChart();
    return card(
      { title: 'Progress', hint: 'ongoing targets', action: rangeCtl, class: 'span-2' },
      h('div', { class: 'stack loose' }, targetTiles(), chartCtl, holder),
    );
  }

  /* ---------------------------------------------------------------- page */

  function draw() {
    weighInOnTop ??= bodyOn && weighInDue({ date, hour: hour(), todayKg: d.metrics.weightKg, lastDate: d.body.latest.date });
    const leftCards = [
      bodyOn && weighInOnTop && weighInCard(),
      firstDayCard(),
      foodOn && hero(),
      ...nudges(),
    ].filter(Boolean);
    const rightCards = [
      mjOn && mounjaro(),
      hydrationOn && hydration(),
      healthOn && wearableCard({ data: d.wearable, onSync: refresh }),
      gymOn && workout(),
      habits(),
    ].filter(Boolean);
    // Keep columns balanced when food tracking is turned off (e.g. Gym-only mode).
    if (!leftCards.length && rightCards.length > 1) leftCards.push(rightCards.shift());
    ctx.root.replaceChildren(
      h(
        'div',
        { class: 'page-head' },
        h('h1', {}, 'Today'),
        h('span', { class: 'spacer' }),
        h('a', { class: 'btn btn-sm btn-ghost', href: '/checkin' }, icon('checkin'), 'Check-in'),
        h('div', { class: 'sub' }, dateLong(date)),
      ),
      h(
        'div',
        { class: 'grid-2' },
        h('div', { class: 'col' }, ...leftCards),
        h('div', { class: 'col' }, ...rightCards),
        bodyOn && progressCard(),
      ),
    );
  }

  await load();
  draw();
  welcomeOnce();
}
