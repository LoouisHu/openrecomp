/**
 * Health: Fitbit Air / Google Health visualization — sleep duration & nightly stages breakdown,
 * resting heart rate, HRV, SpO2, steps, active zone minutes and calories burned.
 */
import { get, post, qs } from '../api.js';
import { legend, lineChart } from '../charts.js';
import { busy, card, dateDay, dateShort, empty, fixed, fmt, h, icon, plural, segmented, toast, toastError } from '../dom.js';
import { sleepText, sleepWindow } from '../wearable.js';

const RANGES = [
  { value: '14', label: '14d' },
  { value: '30', label: '30d' },
  { value: '90', label: '90d' },
];

const store = {
  get days() {
    const v = localStorage.getItem('recomp.health.days');
    return ['14', '30', '90'].includes(v) ? v : '30';
  },
  set days(v) {
    localStorage.setItem('recomp.health.days', v);
  },
  get heart() {
    const v = localStorage.getItem('recomp.health.heart');
    return ['rhr', 'hrv', 'spo2'].includes(v) ? v : 'rhr';
  },
  set heart(v) {
    localStorage.setItem('recomp.health.heart', v);
  },
  get move() {
    const v = localStorage.getItem('recomp.health.move');
    return ['steps', 'kcal', 'azm'].includes(v) ? v : 'steps';
  },
  set move(v) {
    localStorage.setItem('recomp.health.move', v);
  },
};

export default async function render(ctx) {
  const date = ctx.today;
  let data;
  let settings;
  let gh;
  let showAllNights = false;
  let showAllDays = false;

  const load = async () => {
    const [w, s, status] = await Promise.all([
      get(`/api/wearable${qs({ days: Number(store.days), date })}`),
      settings ? Promise.resolve(settings) : get('/api/settings').catch(() => null),
      get('/api/google-health').catch(() => null),
    ]);
    data = w;
    settings = s;
    gh = status;
  };

  const refresh = async () => {
    await load();
    if (ctx.alive()) draw();
  };

  function latestOf(entries, pick) {
    for (const e of entries) if (pick(e) != null) return e;
    return null;
  }

  function overviewStrip() {
    const entries = data.entries;
    const avg = data.averages;
    const lastSleep = latestOf(entries, (e) => e.sleepMinutes);
    const lastRhr = latestOf(entries, (e) => e.restingHr);
    const lastHrv = latestOf(entries, (e) => e.hrvMs);
    const lastSpo2 = latestOf(entries, (e) => e.spo2Pct);
    const lastSteps = latestOf(entries, (e) => e.steps);
    const lastBurn = latestOf(entries, (e) => e.caloriesKcal ?? e.activeZoneMin);

    const tile = (label, value, unit, sub) =>
      h(
        'div',
        { class: 'wr-tile' },
        h('div', { class: 'wr-label' }, label),
        h('div', { class: 'wr-val num' }, value, unit && h('span', { class: 'unit' }, unit)),
        sub && h('div', { class: 'wr-sub' }, sub),
      );

    const sleepSub = lastSleep
      ? [sleepWindow(lastSleep), avg.sleepMinutes != null && `avg ${sleepText(avg.sleepMinutes)}`].filter(Boolean).join(' · ')
      : 'No sleep synced yet';

    const burnVal = lastBurn?.caloriesKcal != null ? fmt(lastBurn.caloriesKcal) : lastBurn?.activeZoneMin != null ? fmt(lastBurn.activeZoneMin) : '—';
    const burnUnit = lastBurn?.caloriesKcal != null ? 'kcal' : lastBurn?.activeZoneMin != null ? 'min' : '';
    const burnSub = [
      lastBurn?.activeZoneMin != null && lastBurn?.caloriesKcal != null && `${fmt(lastBurn.activeZoneMin)} active min`,
      avg.caloriesKcal != null && `avg ${fmt(avg.caloriesKcal)} kcal`,
    ]
      .filter(Boolean)
      .join(' · ');

    return h(
      'div',
      { class: 'hl-strip' },
      tile('Last sleep', sleepText(lastSleep?.sleepMinutes), '', sleepSub),
      tile('Resting HR', lastRhr ? String(lastRhr.restingHr) : '—', lastRhr ? 'bpm' : '', avg.restingHr != null ? `avg ${avg.restingHr} bpm` : null),
      tile('HRV', lastHrv ? fixed(lastHrv.hrvMs, 0) : '—', lastHrv ? 'ms' : '', avg.hrvMs != null ? `avg ${fixed(avg.hrvMs, 0)} ms` : null),
      tile('SpO₂', lastSpo2 ? fixed(lastSpo2.spo2Pct, 1) : '—', lastSpo2 ? '%' : '', avg.spo2Pct != null ? `avg ${fixed(avg.spo2Pct, 1)}%` : null),
      tile('Steps', lastSteps ? fmt(lastSteps.steps) : '—', '', [lastSteps && dateDay(lastSteps.logDate), settings?.stepsGoal && `goal ${fmt(settings.stepsGoal)}`].filter(Boolean).join(' · ')),
      tile('Burned', burnVal, burnUnit, burnSub || null),
    );
  }

  /** Stacked sleep-stage bar for one night (Deep / REM / Light / Awake), 100% CSP-safe via CSS vars. */
  function sleepStageRow(e) {
    const deep = e.sleepDeepMin ?? 0;
    const rem = e.sleepRemMin ?? 0;
    const light = e.sleepLightMin ?? 0;
    const awake = e.sleepAwakeMin ?? 0;
    const sumStages = deep + rem + light + awake;
    const hasStages = deep > 0 || rem > 0 || light > 0;
    const pct = (n) => (sumStages > 0 ? `${Math.round((n / sumStages) * 1000) / 10}%` : '0%');
    const win = sleepWindow(e);
    const details = hasStages
      ? [deep && `Deep ${sleepText(deep)}`, rem && `REM ${sleepText(rem)}`, light && `Light ${sleepText(light)}`, awake && `Awake ${sleepText(awake)}`].filter(Boolean).join(' · ')
      : awake
        ? `Awake ${sleepText(awake)}`
        : null;

    return h(
      'div',
      { class: 'hl-night' },
      h(
        'div',
        { class: 'row between' },
        h('span', { class: 'strong' }, dateDay(e.logDate)),
        h('span', { class: 'num strong' }, sleepText(e.sleepMinutes), win && h('span', { class: 'small muted hl-win' }, ` · ${win}`)),
      ),
      hasStages &&
        h(
          'div',
          { class: 'hl-sbar', role: 'img', 'aria-label': `Sleep stages: ${details}` },
          deep > 0 && h('span', { class: 'hl-seg deep', vars: { '--w': pct(deep) } }),
          rem > 0 && h('span', { class: 'hl-seg rem', vars: { '--w': pct(rem) } }),
          light > 0 && h('span', { class: 'hl-seg light', vars: { '--w': pct(light) } }),
          awake > 0 && h('span', { class: 'hl-seg awake', vars: { '--w': pct(awake) } }),
        ),
      details && h('div', { class: 'tiny muted' }, details),
    );
  }

  function sleepCard() {
    const chrono = [...data.entries].reverse();
    const nights = data.entries.filter((e) => e.sleepMinutes != null);
    const chart = lineChart({
      from: data.from,
      to: data.to,
      unit: 'h',
      digits: 1,
      ariaLabel: 'Sleep duration trend',
      emptyText: 'Sync at least two nights of sleep to see your sleep trend.',
      emptyIcon: 'moon',
      band: { min: 7, max: 9, label: '7–9 h' },
      series: [
        {
          label: 'Sleep',
          cls: 'c-mj',
          type: 'linedots',
          spanGaps: true,
          digits: 1,
          points: chrono.map((e) => ({ date: e.logDate, value: e.sleepMinutes != null ? Math.round((e.sleepMinutes / 60) * 100) / 100 : null })),
        },
      ],
    });

    const shown = showAllNights ? nights : nights.slice(0, 7);
    const hasAnyStages = nights.some((e) => (e.sleepDeepMin ?? 0) > 0 || (e.sleepRemMin ?? 0) > 0 || (e.sleepLightMin ?? 0) > 0);
    const stageLegend =
      hasAnyStages &&
      h(
        'div',
        { class: 'hl-sleg' },
        h('span', {}, h('i', { class: 'hl-dot deep' }), 'Deep'),
        h('span', {}, h('i', { class: 'hl-dot rem' }), 'REM'),
        h('span', {}, h('i', { class: 'hl-dot light' }), 'Light'),
        h('span', {}, h('i', { class: 'hl-dot awake' }), 'Awake'),
      );

    return card(
      {
        title: 'Sleep',
        hint: data.averages.sleepMinutes != null ? `avg ${sleepText(data.averages.sleepMinutes)}` : `${plural(nights.length, 'night')}`,
        class: 'span-2',
      },
      h(
        'div',
        { class: 'stack loose' },
        chart,
        nights.length > 0 && h('div', { class: 'stack' }, stageLegend, h('div', { class: 'hl-nights' }, shown.map(sleepStageRow))),
        nights.length > 7 &&
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-ghost btn-sm',
              onclick: () => {
                showAllNights = !showAllNights;
                draw();
              },
            },
            showAllNights ? 'Show fewer nights' : `Show all ${nights.length} nights`,
          ),
      ),
    );
  }

  function heartCard() {
    const chrono = [...data.entries].reverse();
    const holder = h('div', { class: 'stack' });
    const drawChart = () => {
      const mode = store.heart;
      let chart;
      let leg;
      if (mode === 'rhr') {
        chart = lineChart({
          from: data.from,
          to: data.to,
          unit: 'bpm',
          digits: 0,
          ariaLabel: 'Resting heart rate',
          emptyText: 'Sync at least two days of resting heart rate to see the trend.',
          emptyIcon: 'heart',
          series: [{ label: 'Resting HR', cls: 'c-protein', type: 'linedots', spanGaps: true, digits: 0, points: chrono.map((e) => ({ date: e.logDate, value: e.restingHr })) }],
        });
        leg = legend([{ label: 'Resting heart rate (bpm)', cls: 'c-protein' }]);
      } else if (mode === 'hrv') {
        chart = lineChart({
          from: data.from,
          to: data.to,
          unit: 'ms',
          digits: 0,
          ariaLabel: 'Heart rate variability',
          emptyText: 'Sync at least two nights of HRV to see your recovery trend.',
          emptyIcon: 'heart',
          series: [{ label: 'HRV (RMSSD)', cls: 'c-kcal', type: 'linedots', spanGaps: true, digits: 1, points: chrono.map((e) => ({ date: e.logDate, value: e.hrvMs })) }],
        });
        leg = legend([{ label: 'HRV (ms)', cls: 'c-kcal' }]);
      } else {
        chart = lineChart({
          from: data.from,
          to: data.to,
          unit: '%',
          digits: 1,
          ariaLabel: 'Blood oxygen SpO2',
          emptyText: 'Sync at least two nights of SpO₂ to see the trend.',
          emptyIcon: 'heart',
          band: { min: 95, max: 100, label: '95–100%' },
          series: [{ label: 'SpO₂', cls: 'c-mj', type: 'linedots', spanGaps: true, digits: 1, points: chrono.map((e) => ({ date: e.logDate, value: e.spo2Pct })) }],
        });
        leg = legend([{ label: 'SpO₂ (%)', cls: 'c-mj' }, { label: 'Typical range', kind: 'band' }]);
      }
      holder.replaceChildren(chart, leg);
    };

    const ctl = segmented(
      [
        { value: 'rhr', label: 'Resting HR' },
        { value: 'hrv', label: 'HRV' },
        { value: 'spo2', label: 'SpO₂' },
      ],
      store.heart,
      (v) => {
        store.heart = v;
        drawChart();
      },
      { label: 'Heart metric', class: 'block' },
    );
    drawChart();
    return card({ title: 'Heart & recovery', hint: data.averages.restingHr != null ? `avg ${data.averages.restingHr} bpm` : null }, h('div', { class: 'stack' }, ctl, holder));
  }

  function movementCard() {
    const chrono = [...data.entries].reverse();
    const holder = h('div', { class: 'stack' });
    const drawChart = () => {
      const mode = store.move;
      let chart;
      let leg;
      if (mode === 'steps') {
        const band = settings?.stepsRangeMin && settings?.stepsRangeMax ? { min: settings.stepsRangeMin, max: settings.stepsRangeMax, label: `Goal ${fmt(settings.stepsGoal)}` } : undefined;
        chart = lineChart({
          from: data.from,
          to: data.to,
          unit: 'steps',
          digits: 0,
          ariaLabel: 'Daily steps',
          emptyText: 'Sync at least two days of steps to see your movement trend.',
          emptyIcon: 'steps',
          band,
          series: [{ label: 'Steps', cls: 'c-protein', type: 'linedots', spanGaps: true, digits: 0, points: chrono.map((e) => ({ date: e.logDate, value: e.steps })) }],
        });
        leg = legend([{ label: 'Steps', cls: 'c-protein' }, band && { label: 'Target band', kind: 'band' }].filter(Boolean));
      } else if (mode === 'kcal') {
        chart = lineChart({
          from: data.from,
          to: data.to,
          unit: 'kcal',
          digits: 0,
          ariaLabel: 'Total calories burned',
          emptyText: 'Sync at least two days of calories burned to see the trend.',
          emptyIcon: 'flame',
          series: [{ label: 'Burned', cls: 'c-kcal', type: 'linedots', spanGaps: true, digits: 0, points: chrono.map((e) => ({ date: e.logDate, value: e.caloriesKcal })) }],
        });
        leg = legend([{ label: 'Total calories burned (kcal)', cls: 'c-kcal' }]);
      } else {
        chart = lineChart({
          from: data.from,
          to: data.to,
          unit: 'min',
          digits: 0,
          ariaLabel: 'Active Zone Minutes',
          emptyText: 'Sync at least two days of Active Zone Minutes to see the trend.',
          emptyIcon: 'bolt',
          series: [{ label: 'Active Zone', cls: 'c-mj', type: 'linedots', spanGaps: true, digits: 0, points: chrono.map((e) => ({ date: e.logDate, value: e.activeZoneMin })) }],
        });
        leg = legend([{ label: 'Active Zone Minutes', cls: 'c-mj' }]);
      }
      holder.replaceChildren(chart, leg);
    };

    const ctl = segmented(
      [
        { value: 'steps', label: 'Steps' },
        { value: 'kcal', label: 'Burned' },
        { value: 'azm', label: 'Active min' },
      ],
      store.move,
      (v) => {
        store.move = v;
        drawChart();
      },
      { label: 'Activity metric', class: 'block' },
    );
    drawChart();
    return card({ title: 'Movement & burn', hint: data.averages.caloriesKcal != null ? `avg ${fmt(data.averages.caloriesKcal)} kcal` : null }, h('div', { class: 'stack' }, ctl, holder));
  }

  function historyCard() {
    if (!data.entries.length) return null;
    const shown = showAllDays ? data.entries : data.entries.slice(0, 7);
    return card(
      { title: 'Daily log', hint: `${plural(data.entries.length, 'day')} synced`, class: 'span-2' },
      h(
        'div',
        { class: 'hl-table-wrap' },
        h(
          'table',
          { class: 'hl-table num' },
          h(
            'thead',
            {},
            h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Sleep'), h('th', {}, 'RHR'), h('th', {}, 'HRV'), h('th', {}, 'Steps'), h('th', {}, 'Burned')),
          ),
          h(
            'tbody',
            {},
            shown.map((e) =>
              h(
                'tr',
                {},
                h('td', {}, dateShort(e.logDate)),
                h('td', {}, sleepText(e.sleepMinutes)),
                h('td', {}, e.restingHr != null ? `${e.restingHr}` : '—'),
                h('td', {}, e.hrvMs != null ? `${fixed(e.hrvMs, 0)}` : '—'),
                h('td', {}, e.steps != null ? fmt(e.steps) : '—'),
                h('td', {}, e.caloriesKcal != null ? fmt(e.caloriesKcal) : '—'),
              ),
            ),
          ),
        ),
      ),
      data.entries.length > 7 &&
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost btn-sm mt-2',
            onclick: () => {
              showAllDays = !showAllDays;
              draw();
            },
          },
          showAllDays ? 'Show fewer days' : `Show all ${data.entries.length} days`,
        ),
    );
  }

  function draw() {
    const connected = data.connected || gh?.connected;
    const syncBtn = connected
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-primary',
            onclick: (e) =>
              busy(e.currentTarget, async () => {
                try {
                  const r = await post('/api/google-health/sync', { days: Math.min(30, Number(store.days)) });
                  toast(r.status?.lastSyncSummary || 'Google Health synced');
                  await refresh();
                } catch (err) {
                  toastError(err);
                }
              }),
          },
          icon('refresh'),
          'Sync now',
        )
      : h('a', { class: 'btn btn-sm btn-primary', href: '/settings#google-health' }, icon('heart'), 'Connect Google Health');

    const rangeCtl = segmented(
      RANGES,
      store.days,
      async (v) => {
        store.days = v;
        try {
          await refresh();
        } catch (err) {
          toastError(err);
        }
      },
      { label: 'Health range' },
    );

    const lastSyncText = data.lastSyncAt
      ? `Fitbit Air via Google Health · auto-syncs every 30 min · last sync ${new Date(data.lastSyncAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
      : 'Fitbit Air via Google Health · sleep, heart rate, HRV, SpO₂ and movement.';

    const bodyContent =
      !data.entries.length && !connected
        ? card(
            {},
            empty(
              'heart',
              'Connect your Fitbit Air',
              'Link Google Health in Settings to automatically sync sleep stages, resting heart rate, HRV, SpO₂, steps, active zone minutes and calories burned.',
              h('a', { class: 'btn btn-primary', href: '/settings#google-health' }, 'Open Settings'),
            ),
          )
        : h('div', { class: 'stack loose' }, overviewStrip(), h('div', { class: 'grid-2' }, sleepCard(), heartCard(), movementCard(), historyCard()));

    ctx.root.replaceChildren(
      h(
        'div',
        { class: 'page-head' },
        h('h1', {}, 'Health'),
        h('span', { class: 'spacer' }),
        rangeCtl,
        syncBtn,
        h('div', { class: 'sub' }, lastSyncText),
      ),
      gh?.lastSyncError && card({ class: 'wr-err' }, h('p', { class: 'small wr-err' }, gh.lastSyncError)),
      bodyContent,
    );
  }

  await load();
  if (ctx.alive()) draw();
}
