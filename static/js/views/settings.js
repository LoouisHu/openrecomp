/** Settings: daily targets, goals, training and the baseline in one form; then supplements & medications, account, password, AI assistant tokens, Android app and export. */
import { del, get, patch, post } from '../api.js';
import { busy, card, confirmTap, field, h, icon, inWords, numVal, openSheet, segmented, toast, toastError } from '../dom.js';

/**
 * The numbers form. `ranges`: [label, unit, step, lowest, target, highest], one row each. `fields`: [key, label, unit, step, help?].
 */
const GROUPS = [
  {
    title: 'Daily targets',
    hint: 'protein first',
    ranges: [
      ['Protein', 'g', 1, 'proteinMin', 'proteinTarget', 'proteinMax'],
      ['Calories', 'kcal', 10, 'kcalMin', 'kcalTarget', 'kcalMax'],
      ['Steps', 'a day', 100, 'stepsRangeMin', 'stepsGoal', 'stepsRangeMax'],
    ],
    fields: [
      ['lowKcalThreshold', 'Low-calorie floor', 'kcal', 10, 'Warn when intake stays below this.'],
      ['hydrationGoalMl', 'Hydration goal', 'ml', 50, 'Water, coffee, tea and Coke Zero all count.'],
    ],
  },
  {
    title: 'Where you want to get',
    hint: 'no deadline',
    ranges: [
      ['Weight', 'kg', 0.1, 'targetWeightMin', 'targetWeightKg', 'targetWeightMax'],
      ['Body fat', '%', 0.1, 'targetBodyFatMin', 'targetBodyFatPct', 'targetBodyFatMax'],
      ['Lean mass', 'kg', 0.1, 'targetLeanMassMin', 'targetLeanMassKg', 'targetLeanMassMax'],
      ['Waist', 'cm, since the baseline', 0.5, 'targetWaistDeltaMin', 'targetWaistDeltaCm', 'targetWaistDeltaMax'],
    ],
  },
  {
    title: 'Training',
    fields: [
      ['workoutsPerWeek', 'Workouts per week', '/wk', 1],
      ['progressionUpperKg', 'Weight jump, upper body', 'kg', 0.25],
      ['progressionLowerKg', 'Weight jump, legs', 'kg', 0.25],
    ],
  },
  {
    title: 'Your baseline',
    hint: 'where you started',
    fields: [
      ['heightCm', 'Height', 'cm', 0.5],
      ['baselineDate', 'Baseline date', 'date'],
      ['baselineWeightKg', 'Baseline weight', 'kg', 0.1],
      ['baselineBodyFatPct', 'Baseline body fat', '%', 0.1],
      ['baselineWaistCm', 'Baseline waist (navel)', 'cm', 0.1, 'Optional; needed for the waist goal.'],
    ],
  },
];
const RANGES = GROUPS.flatMap((g) => g.ranges ?? []);
/** Fields that may be left empty. */
const OPTIONAL = new Set(['baselineDate', 'baselineWaistCm']);

/** Visual metadata for the target cards & stepper tiles (kept outside GROUPS so field-coverage tests stay exact). */
const GOAL_META = {
  proteinTarget: { icon: 'bolt', accent: 'mint', bump: 5, bands: [5, 10, 15, 20], unitShort: 'g' },
  kcalTarget: { icon: 'flame', accent: 'blue', bump: 50, bands: [50, 100, 150, 200], unitShort: 'kcal' },
  stepsGoal: { icon: 'steps', accent: 'mint', bump: 500, bands: [500, 1000, 1500, 2000], unitShort: '' },
  targetWeightKg: { icon: 'scale', accent: 'blue', bump: 0.5, bands: [0.5, 1, 1.5, 2], unitShort: 'kg' },
  targetBodyFatPct: { icon: 'body', accent: 'amber', bump: 0.5, bands: [0.5, 1, 1.5, 2], unitShort: '%' },
  targetLeanMassKg: { icon: 'gym', accent: 'mint', bump: 0.5, bands: [0.5, 1, 1.5, 2], unitShort: 'kg' },
  targetWaistDeltaCm: { icon: 'body', accent: 'mj', bump: 0.5, bands: [0.5, 1, 1.5, 2], unitShort: 'cm' },
};
const STEP_META = {
  lowKcalThreshold: { icon: 'flame', accent: 'amber', bump: 50 },
  hydrationGoalMl: { icon: 'drop', accent: 'blue', bump: 250 },
  workoutsPerWeek: { icon: 'gym', accent: 'mint', bump: 1 },
  progressionUpperKg: { icon: 'gym', accent: 'blue', bump: 0.5 },
  progressionLowerKg: { icon: 'gym', accent: 'blue', bump: 1 },
};
const round2 = (n) => Math.round(n * 100) / 100;
const signed = (n, u = '') => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(round2(n))}${u}`;

const TABLES = ['food_logs', 'foods', 'saved_meals', 'saved_meal_items', 'daily_metrics', 'wearable_daily', 'body_measurements', 'mounjaro_logs', 'workout_sessions', 'workout_sets', 'workout_cardio', 'workout_templates', 'template_exercises', 'shopping_items', 'pantry_items', 'progress_photos', 'hydration_logs', 'supplements', 'supplement_slots', 'supplement_logs', 'settings'];

/** A section that is seldom needed: one line until you open it. */
const fold = (title, hint, ...children) => h('details', { class: 'card st-fold' }, h('summary', {}, h('h2', {}, title, hint && h('span', { class: 'hint' }, hint)), icon('chevronDown')), ...children);

export default async function render(ctx) {
  // The app info (Android APK) and Google Health status are optional: a failure there never blocks the settings page.
  const [settings, app, me, tokens, supps, gh] = await Promise.all([
    get('/api/settings'),
    get('/api/app').catch(() => null),
    ctx.me ? Promise.resolve(ctx.me) : get('/api/me'),
    get('/api/me/mcp-tokens').catch(() => null),
    get('/api/supplements?archived=1').catch(() => null),
    get('/api/google-health').catch(() => null),
  ]);
  if (!ctx.alive()) return;
  const ghFlag = ctx.query?.get('gh');
  if (ghFlag) {
    if (ghFlag === 'connected') toast('Google Health connected and synced');
    else if (ghFlag === 'cancelled') toast('Google Health connection cancelled', { type: 'info' });
    else toast(ctx.query.get('ghMsg') || 'Could not connect Google Health', { type: 'error' });
    history.replaceState(null, '', '/settings#google-health');
  }
  let s = settings;
  const inputs = new Map();
  const featOn = (key, fallback = true) => (me?.features && key in me.features ? !!me.features[key] : fallback);
  const foodOn = featOn('food', true);
  const gymOn = featOn('gym', true);
  const bodyOn = featOn('body', true);
  const healthOn = featOn('health', true);
  const hydrationOn = featOn('hydration', true);

  /** What the input holds, as the API wants it; undefined for a number that is not filled in. */
  const read = (key) => {
    const input = inputs.get(key);
    if (!input) return undefined;
    const raw = input.value.trim();
    if (raw === '') return OPTIONAL.has(key) ? null : undefined;
    return input.type === 'date' ? raw : Number(raw.replace(',', '.'));
  };
  const show = (key, v = s[key]) => (inputs.get(key).value = v ?? '');
  const changes = () => Object.fromEntries([...inputs.keys()].map((key) => [key, read(key)]).filter(([key, v]) => v !== undefined && v !== s[key]));

  const names = {}; // key → what the screen calls it, for messages
  const openers = new Map(); // hidden range key → callback to expand its drawer on validation error
  const refreshers = []; // live context / band summary updaters

  const valOrSaved = (key) => {
    const v = read(key);
    return typeof v === 'number' && !Number.isNaN(v) ? v : s[key];
  };
  const makeInput = (key, name, unit, step, props) => {
    names[key] = name;
    const input =
      unit === 'date'
        ? h('input', { type: 'date', value: s[key] ?? '', name: key })
        : h('input', { type: 'number', inputmode: 'decimal', step: step ?? 'any', value: s[key] ?? '', name: key, autocomplete: 'off', ...props });
    input.addEventListener('input', drawBar);
    // A number cannot be left empty: it goes back to what it was.
    input.addEventListener('change', () => read(key) === undefined && (show(key), drawBar()));
    inputs.set(key, input);
    return input;
  };
  const stepButton = (dir, label, fn) =>
    h('button', { type: 'button', class: 'st-step-btn', 'aria-label': label, onclick: () => fn(dir) }, icon(dir < 0 ? 'minus' : 'plus'));

  const numField = ([key, label, unit, step, help]) => {
    const sm = STEP_META[key];
    if (sm) {
      const input = makeInput(key, label, unit, step, { class: 'st-stepper-in', 'aria-label': `${label} (${unit})` });
      const bump = (dir) => {
        const cur = valOrSaved(key) ?? 0;
        const next = Math.max(0, round2(cur + dir * sm.bump));
        show(key, next);
        drawBar();
      };
      const miniEl = h(
        'div',
        { class: ['st-mini', `st-acc-${sm.accent}`] },
        h(
          'div',
          { class: 'st-mini-head' },
          h('span', { class: 'st-ico-dot' }, icon(sm.icon)),
          h('div', { class: 'st-mini-title' }, label),
        ),
        h(
          'div',
          { class: 'st-stepper' },
          stepButton(-1, `Decrease ${label} by ${sm.bump} ${unit}`, bump),
          h('div', { class: 'st-stepper-mid' }, input, h('span', { class: 'st-unit' }, unit)),
          stepButton(1, `Increase ${label} by ${sm.bump} ${unit}`, bump),
        ),
        help && h('p', { class: 'st-mini-help' }, help),
      );
      refreshers.push(() => {
        const v = read(key);
        miniEl.classList.toggle('is-dirty', v !== undefined && v !== s[key]);
      });
      return miniEl;
    }
    const input = makeInput(key, label, unit, step);
    return field(label, unit === 'date' ? input : h('div', { class: 'input-unit' }, input, h('span', { class: 'unit' }, unit)), help);
  };

  /** Live human context under each goal name (macro share, delta from baseline, estimated km, etc.). */
  function goalContext(targetKey) {
    const t = valOrSaved(targetKey);
    if (typeof t !== 'number') return { text: '', warn: false };
    if (targetKey === 'proteinTarget') {
      const kcal = valOrSaved('kcalTarget');
      const tw = valOrSaved('targetWeightKg');
      const parts = [];
      if (kcal > 0) parts.push(`${Math.round(((t * 4) / kcal) * 100)}% of kcal`);
      if (tw > 0) parts.push(`${(t / tw).toFixed(1)} g/kg goal`);
      return { text: parts.join(' · '), warn: false };
    }
    if (targetKey === 'kcalTarget') {
      const low = valOrSaved('kcalMin');
      const floor = valOrSaved('lowKcalThreshold');
      if (typeof floor === 'number' && typeof low === 'number' && floor >= low) {
        return { text: `Floor (${floor}) is at or above range low`, warn: true };
      }
      return { text: typeof floor === 'number' ? `Safety floor ${floor} kcal` : '', warn: false };
    }
    if (targetKey === 'stepsGoal') {
      return { text: `~${(t * 0.00078).toFixed(1)} km / day`, warn: false };
    }
    if (targetKey === 'targetWeightKg') {
      const base = valOrSaved('baselineWeightKg');
      const bf = valOrSaved('targetBodyFatPct');
      const parts = [];
      if (typeof base === 'number') parts.push(`${signed(t - base, ' kg')} vs baseline`);
      if (typeof bf === 'number' && bf > 0 && bf < 100) {
        const lean = round2(t * (1 - bf / 100));
        parts.push(`~${lean} kg lean at ${bf}% BF`);
      }
      return { text: parts.join(' · '), warn: false };
    }
    if (targetKey === 'targetBodyFatPct') {
      const base = valOrSaved('baselineBodyFatPct');
      return { text: typeof base === 'number' ? `${signed(t - base, '%')} vs baseline` : '', warn: false };
    }
    if (targetKey === 'targetLeanMassKg') {
      const bw = valOrSaved('baselineWeightKg');
      const bbf = valOrSaved('baselineBodyFatPct');
      if (typeof bw === 'number' && typeof bbf === 'number') {
        const baseLbm = round2(bw * (1 - bbf / 100));
        return { text: `${signed(t - baseLbm, ' kg')} vs baseline (${baseLbm} kg)`, warn: false };
      }
      return { text: '', warn: false };
    }
    if (targetKey === 'targetWaistDeltaCm') {
      const bw = valOrSaved('baselineWaistCm');
      return { text: typeof bw === 'number' ? `→ ${round2(bw + t)} cm from ${bw} cm` : 'cm vs baseline', warn: false };
    }
    return { text: '', warn: false };
  }

  const byHand = new Set(); // ends of a range typed in: those stay where they are
  /** One goal card: crisp primary target stepper + compact range pill with expandable Lowest/Highest & ± chips. */
  function rangeRow([label, unit, step, low, target, high], opts = {}) {
    const compact = !!opts.compact;
    const meta = GOAL_META[target] ?? { icon: 'bolt', accent: 'mint', bump: step, bands: [], unitShort: unit };
    const minus = s[low] < 0 || target === 'targetWaistDeltaCm' ? { inputmode: 'text' } : {};
    const targetIn = makeInput(target, `${label}, target`, unit, step, { class: 'st-stepper-in', 'aria-label': `${label}, target (${unit})`, ...minus });
    const lowIn = makeInput(low, `${label}, lowest`, unit, step, { 'aria-label': `${label}, lowest (${unit})`, ...minus });
    const highIn = makeInput(high, `${label}, highest`, unit, step, { 'aria-label': `${label}, highest (${unit})`, ...minus });

    const shiftBand = () => {
      const cur = read(target);
      if (typeof cur !== 'number' || Number.isNaN(cur)) return;
      for (const key of [low, high]) if (!byHand.has(key)) show(key, round2(s[key] + cur - s[target]));
    };
    for (const key of [low, high]) inputs.get(key).addEventListener('input', () => byHand.add(key));
    targetIn.addEventListener('input', () => {
      shiftBand();
      drawBar();
    });
    targetIn.addEventListener('change', () => {
      shiftBand();
      drawBar();
    });

    const bumpTarget = (dir) => {
      const cur = valOrSaved(target) ?? 0;
      const next = round2(cur + dir * meta.bump);
      show(target, target === 'targetWaistDeltaCm' ? next : Math.max(0, next));
      shiftBand();
      drawBar();
    };

    const subEl = h('span', { class: 'st-goal-sub' });
    const bandText = h('span', { class: 'st-band-text' });
    const syncBtn =
      target === 'targetLeanMassKg'
        ? h(
            'button',
            {
              type: 'button',
              class: 'st-sync-btn',
              hidden: true,
              onclick: () => {
                const tw = valOrSaved('targetWeightKg');
                const bf = valOrSaved('targetBodyFatPct');
                if (typeof tw !== 'number' || typeof bf !== 'number') return;
                const implied = round2(tw * (1 - bf / 100));
                show(target, implied);
                shiftBand();
                drawBar();
              },
            },
            '',
          )
        : null;
    const bandChips = meta.bands.map((d) =>
      h(
        'button',
        {
          type: 'button',
          class: 'st-band-chip',
          dataset: { band: String(d) },
          onclick: () => {
            const cur = valOrSaved(target) ?? 0;
            const lo = round2(cur - d);
            const hi = round2(cur + d);
            show(low, target === 'targetWaistDeltaCm' ? lo : Math.max(0, lo));
            show(high, hi);
            byHand.add(low);
            byHand.add(high);
            drawBar();
          },
        },
        `±${d}${meta.unitShort ? ` ${meta.unitShort}` : ''}`,
      ),
    );

    const drawer = h(
      'div',
      { class: 'st-band-drawer', hidden: true },
      meta.bands.length ? h('div', { class: 'st-band-presets' }, h('span', { class: 'st-band-label' }, 'Band width'), h('div', { class: 'st-band-chips' }, bandChips)) : null,
      h(
        'div',
        { class: 'st-band-inputs' },
        h('label', { class: 'st-band-field' }, h('span', {}, 'Lowest'), h('div', { class: 'input-unit' }, lowIn, h('span', { class: 'unit' }, meta.unitShort || unit))),
        h('label', { class: 'st-band-field' }, h('span', {}, 'Highest'), h('div', { class: 'input-unit' }, highIn, h('span', { class: 'unit' }, meta.unitShort || unit))),
      ),
    );
    const toggleBtn = h(
      'button',
      {
        type: 'button',
        class: 'st-band-toggle',
        'aria-expanded': 'false',
        onclick: () => setOpen(drawer.hidden),
      },
      h('span', {}, compact ? 'Range' : 'Adjust range'),
      icon('chevronDown'),
    );
    const setOpen = (open) => {
      drawer.hidden = !open;
      toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      toggleBtn.classList.toggle('is-open', open);
    };
    const openAll = () => {
      opts.onOpenParent?.();
      setOpen(true);
    };
    openers.set(low, openAll);
    openers.set(high, openAll);
    if (opts.onOpenParent) openers.set(target, opts.onOpenParent);

    const goalEl = h(
      'div',
      { class: ['st-goal', compact && 'st-goal-compact', `st-acc-${meta.accent}`], role: 'group', 'aria-label': label },
      h(
        'div',
        { class: 'st-goal-top' },
        h(
          'div',
          { class: 'st-goal-info' },
          h('span', { class: 'st-ico-dot' }, icon(meta.icon)),
          h('div', { class: 'st-goal-titles' }, h('div', { class: 'st-goal-name' }, label), subEl, syncBtn),
        ),
        h(
          'div',
          { class: 'st-stepper' },
          stepButton(-1, `Decrease ${label} by ${meta.bump} ${unit}`, bumpTarget),
          h('div', { class: 'st-stepper-mid' }, targetIn, meta.unitShort && h('span', { class: 'st-unit' }, meta.unitShort)),
          stepButton(1, `Increase ${label} by ${meta.bump} ${unit}`, bumpTarget),
        ),
      ),
      h('div', { class: 'st-band-bar' }, bandText, toggleBtn),
      drawer,
    );

    const refresh = () => {
      const ctxInfo = goalContext(target);
      subEl.textContent = ctxInfo.text || unit;
      subEl.classList.toggle('is-warn', ctxInfo.warn);
      if (syncBtn) {
        const tw = valOrSaved('targetWeightKg');
        const bf = valOrSaved('targetBodyFatPct');
        const cur = valOrSaved(target);
        const implied = typeof tw === 'number' && typeof bf === 'number' ? round2(tw * (1 - bf / 100)) : null;
        const mismatch = implied !== null && typeof cur === 'number' && Math.abs(implied - cur) >= 1;
        syncBtn.hidden = !mismatch;
        if (mismatch) syncBtn.textContent = `Match weight & body fat (${implied} kg)`;
      }
      const lo = valOrSaved(low);
      const t = valOrSaved(target);
      const hi = valOrSaved(high);
      const u = meta.unitShort ? ` ${meta.unitShort}` : '';
      const dLo = typeof lo === 'number' && typeof t === 'number' ? round2(t - lo) : null;
      const dHi = typeof hi === 'number' && typeof t === 'number' ? round2(hi - t) : null;
      const sym = dLo !== null && dHi !== null && Math.abs(dLo - dHi) < 0.001 ? ` · ±${dLo}` : '';
      bandText.textContent = compact ? `±${dLo ?? ''} (${lo} – ${hi}${u})` : `Target zone ${lo} – ${hi}${u}${sym}`;
      const bad = typeof lo === 'number' && typeof hi === 'number' && typeof t === 'number' && (lo > hi || t < lo || t > hi);
      bandText.classList.toggle('is-warn', bad);
      for (const chip of bandChips) {
        const d = Number(chip.dataset.band);
        chip.classList.toggle('is-active', dLo !== null && dHi !== null && Math.abs(dLo - d) < 0.001 && Math.abs(dHi - d) < 0.001);
      }
      const dirty = [low, target, high].some((k) => {
        const v = read(k);
        return v !== undefined && v !== s[k];
      });
      goalEl.classList.toggle('is-dirty', dirty);
    };
    refreshers.push(refresh);
    return goalEl;
  }

  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-lg grow' });
  const undoBtn = h('button', { type: 'button', class: 'btn btn-lg', onclick: reset }, 'Undo');
  const errorEl = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const bar = h('div', { class: 'fab-row st-save', hidden: true }, errorEl, undoBtn, saveBtn);

  /** The save bar is only there when there is something to save. */
  function drawBar() {
    const changed = changes();
    const n = Object.keys(changed).length;
    for (const [key, input] of inputs) input.classList.toggle('st-changed', key in changed);
    for (const fn of refreshers) fn();
    bar.hidden = !n;
    saveBtn.replaceChildren(icon('save'), `Save ${n === 1 ? '1 change' : `${n} changes`}`);
    if (!n) errorEl.hidden = true;
  }
  function reset() {
    for (const key of inputs.keys()) show(key);
    byHand.clear();
    drawBar();
  }

  const renderBodyGoals = (ranges) => {
    const [weightRow, ...extraRows] = ranges;
    const extraSummary = h('span', { class: 'st-body-sum' });
    const extraDetails = h(
      'details',
      { class: 'st-body-fold' },
      h(
        'summary',
        {},
        h('div', { class: 'st-body-fold-head' }, h('span', { class: 'st-body-fold-title' }, 'Body composition & waist'), extraSummary),
        icon('chevronDown'),
      ),
      h(
        'div',
        { class: 'st-goals st-goals-nested' },
        extraRows.map((r) => rangeRow(r, { compact: true, onOpenParent: () => (extraDetails.open = true) })),
      ),
    );
    refreshers.push(() => {
      const bf = valOrSaved('targetBodyFatPct');
      const lbm = valOrSaved('targetLeanMassKg');
      const w = valOrSaved('targetWaistDeltaCm');
      extraSummary.textContent = `Body fat ${bf}% · Lean ${lbm} kg · Waist ${signed(w, ' cm')}`;
    });
    return h('div', { class: 'st-goals' }, rangeRow(weightRow, { compact: true }), extraDetails);
  };

  const rangeHidden = (target) => {
    if (target === 'proteinTarget' || target === 'kcalTarget') return !foodOn;
    if (target === 'stepsGoal') return !(healthOn || bodyOn);
    return false;
  };
  const fieldHidden = (key) => {
    if (key === 'lowKcalThreshold') return !foodOn;
    if (key === 'hydrationGoalMl') return !hydrationOn;
    return false;
  };
  const groupHidden = (title) => {
    if (title === 'Daily targets') return !foodOn && !healthOn && !bodyOn && !hydrationOn;
    if (title === 'Where you want to get' || title === 'Your baseline') return !bodyOn;
    if (title === 'Training') return !gymOn;
    return false;
  };

  const form = h(
    'form',
    {
      class: 'st-form',
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        busy(saveBtn, save);
      },
    },
    GROUPS.map((g) => {
      const hasSteps = g.fields?.some(([k]) => k in STEP_META);
      const isBodyGoals = g.title === 'Where you want to get';
      const el = card(
        { title: g.title, hint: g.hint },
        g.ranges &&
          (isBodyGoals
            ? renderBodyGoals(g.ranges)
            : h(
                'div',
                { class: 'st-goals' },
                g.ranges.map((r) => {
                  const row = rangeRow(r);
                  if (rangeHidden(r[4])) row.hidden = true;
                  return row;
                }),
              )),
        g.fields &&
          h(
            'div',
            { class: [hasSteps ? 'st-mini-grid' : 'form-grid', g.ranges && 'st-more'] },
            g.fields.map((f) => {
              const node = numField(f);
              if (fieldHidden(f[0])) node.hidden = true;
              return node;
            }),
          ),
      );
      if (groupHidden(g.title)) el.hidden = true;
      return el;
    }),
    bar,
  );
  // Refresh live goal context once all baseline & companion fields exist in `inputs`.
  for (const fn of refreshers) fn();

  function fail(message, key) {
    errorEl.textContent = message;
    errorEl.hidden = false;
    openers.get(key)?.();
    const input = inputs.get(key);
    if (input) {
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }
  /** The first changed range that is upside down or leaves its target out: [message, key], or null. */
  function wrongRange(body) {
    for (const [label, , , low, target, high] of RANGES) {
      if (![low, target, high].some((key) => key in body)) continue;
      const [a, t, b] = [low, target, high].map((key) => read(key) ?? s[key]);
      if (a > b) return [`${label}: the lowest number is above the highest.`, low];
      if (t < a || t > b) return [`${label}: the target is not between the lowest and the highest.`, target];
    }
    return null;
  }
  async function save() {
    errorEl.hidden = true;
    const body = changes();
    if (!Object.keys(body).length) return;
    const wrong = wrongRange(body);
    if (wrong) return fail(...wrong);
    try {
      s = await patch('/api/settings', body);
      byHand.clear();
      drawBar();
      toast('Settings saved');
    } catch (err) {
      // "ProteinMin must be between 30 and 400": in the words of this page, at the field itself.
      const key = Object.keys(body).find((k) => err.message.toLowerCase().startsWith(k.toLowerCase()));
      if (!key) throw err;
      fail(`${names[key]}${err.message.slice(key.length)}`, key);
    }
  }
  // Going to another page with something typed but not saved: say so, and still offer to save it.
  ctx.onCleanup(() => {
    const body = changes();
    if (!Object.keys(body).length || wrongRange(body)) return;
    toast('Your new settings were not saved', { type: 'warn', action: { label: 'Save', fn: () => patch('/api/settings', body).then(() => toast('Settings saved'), toastError) } });
  });

  const tableSel = h('select', { 'aria-label': 'Table' }, h('option', { value: '' }, 'All tables (one file)'), TABLES.map((t) => h('option', { value: t }, t.replace(/_/g, ' '))));
  const csvLink = h('a', { class: 'btn', href: '/api/export?format=csv', download: true, dataset: { native: '' } }, icon('download'), 'Download CSV');
  tableSel.addEventListener('change', () => {
    csvLink.href = tableSel.value ? `/api/export?format=csv&table=${encodeURIComponent(tableSel.value)}` : '/api/export?format=csv';
  });
  const build = document.getElementById('app')?.dataset.build ?? '';

  const dataCard = fold(
    'Your data',
    'download it',
    h(
      'div',
      { class: 'stack' },
      h('p', { class: 'small muted' }, 'Download everything as a JSON backup, or as CSV for a spreadsheet.'),
      h('a', { class: 'btn', href: '/api/export?format=json', download: true, dataset: { native: '' } }, icon('download'), 'Full JSON backup'),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, tableSel), csvLink),
    ),
  );
  ctx.root.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, 'Settings'), h('div', { class: 'sub' }, 'Dial in your targets — ranges shift along automatically.')),
    h('div', { class: 'grid-2' }, h('div', { class: 'col' }, form), h('div', { class: 'col' }, featuresCard(ctx, me), supplementsCard(supps), healthOn && googleHealthCard(gh), accountCard(ctx, me, build), passwordCard(me), tokensCard(tokens), isIos() ? iosCard() : androidCard(app?.android), dataCard)),
  );
  // A link such as /settings#supplements: the page is only there now.
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
}

/* ---------------------------------------------------------------- supplements & medications */

const UNITS = ['g', 'mg', 'µg', 'IU', 'ml', 'tablet', 'capsule', 'drop', 'serving'];
const SCHEDULES = [
  { value: 'daily', label: 'Once a day' },
  { value: 'am_pm', label: 'AM + PM' },
  { value: 'custom', label: 'Custom' },
];
const hourText = (hr) => `${String(hr).padStart(2, '0')}:00`;

/** "5 g · AM, PM · reminder 18:00". */
function itemSummary(item) {
  const slots = item.slots.map((sl) => sl.label);
  const reminders = [...new Set(item.slots.map((sl) => sl.remindAfterHour).filter((x) => x != null))];
  return [item.dose, slots.length > 1 || (slots[0] && slots[0].toLowerCase() !== 'daily') ? slots.join(', ') : null, reminders.length ? `reminder ${reminders.map(hourText).join(' / ')}` : null]
    .filter(Boolean)
    .join(' · ');
}

/** "Supplements & medications": quick-add presets, the active list (and archived ones on request), add/edit in a sheet. */
function supplementsCard(data) {
  if (!data) return null;
  let items = data.items;
  const presets = data.presets ?? [];
  let showArchived = false;
  const presetRow = h('div', { class: 'chips' });
  const reminders = reminderRow();
  const list = h('div', { class: 'list' });
  const archivedToggle = h('input', {
    type: 'checkbox',
    onchange: () => {
      showArchived = archivedToggle.checked;
      paint();
    },
  });

  const archivedLabel = h('label', { class: 'check small' }, archivedToggle, 'Show archived');

  const reload = async () => {
    try {
      items = (await get('/api/supplements?archived=1')).items;
      paint();
      await reminders.refresh();
    } catch (err) {
      toastError(err);
    }
  };

  function paint() {
    archivedLabel.hidden = !showArchived && items.every((x) => x.active);
    const activeNames = new Set(items.filter((x) => x.active).map((x) => x.name.toLowerCase()));
    presetRow.replaceChildren(
      ...presets
        .filter((p) => !activeNames.has(p.name.toLowerCase()))
        .map((p) =>
          h(
            'button',
            {
              type: 'button',
              class: 'chip chip-add',
              onclick: async (e) => {
                const btn = e.currentTarget;
                await busy(btn, async () => {
                  const archived = items.find((x) => !x.active && x.name.toLowerCase() === p.name.toLowerCase());
                  if (archived) await post(`/api/supplements/${archived.id}/restore`, {});
                  else await post('/api/supplements', { name: p.name, kind: p.kind, doseAmount: p.doseAmount, doseUnit: p.doseUnit, schedule: p.schedule, remindAfterHour: p.remindAfterHour });
                  toast(`${p.name} added`);
                  await reload();
                });
              },
            },
            icon('plus'),
            p.name,
          ),
        ),
      h('button', { type: 'button', class: 'chip chip-add', onclick: () => editSheet(null, 'supplement') }, icon('plus'), 'Custom supplement'),
      h('button', { type: 'button', class: 'chip chip-add', onclick: () => editSheet(null, 'medication') }, icon('plus'), 'Medication'),
    );
    const shown = items.filter((x) => x.active || showArchived);
    if (!shown.length) {
      list.replaceChildren(h('p', { class: 'small muted' }, 'Nothing set up yet: tap a suggestion above, or add your own.'), ...reminders.rows);
      return;
    }
    list.replaceChildren(
      ...shown.map((item) =>
        h(
          'div',
          { class: ['list-item', !item.active && 'supp-archived'] },
          h(
            'div',
            { class: 'li-main' },
            h('div', { class: 'li-title' }, item.name, ' ', item.kind === 'medication' && h('span', { class: 'badge mj' }, 'medication'), !item.active && h('span', { class: 'badge' }, 'archived')),
            h('div', { class: 'li-sub' }, itemSummary(item) || 'No dose set'),
          ),
          item.active
            ? h(
                'div',
                { class: 'row' },
                h('button', { type: 'button', class: 'btn btn-sm', onclick: () => editSheet(item) }, icon('edit'), 'Edit'),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn-sm btn-ghost',
                    'aria-label': `Archive ${item.name}`,
                    onclick: confirmTap(async () => {
                      await post(`/api/supplements/${item.id}/archive`, {});
                      toast(`${item.name} archived; its history stays`);
                      await reload();
                    }, 'Archive?'),
                  },
                  icon('trash'),
                ),
              )
            : h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-sm',
                  onclick: async (e) => {
                    await busy(e.currentTarget, async () => {
                      await post(`/api/supplements/${item.id}/restore`, {});
                      toast(`${item.name} restored`);
                      await reload();
                    });
                  },
                },
                icon('refresh'),
                'Restore',
              ),
        ),
      ),
      ...reminders.rows,
    );
  }

  /** Add (item = null) or edit one item. */
  function editSheet(item, kindForNew = 'supplement') {
    let kind = item?.kind ?? kindForNew;
    let schedule = item?.schedule ?? 'daily';
    const name = h('input', { type: 'text', maxlength: 80, required: true, value: item?.name ?? '', placeholder: kind === 'medication' ? 'e.g. Metformin' : 'e.g. Zinc', autocomplete: 'off' });
    const dose = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: 0, value: item?.doseAmount ?? '', placeholder: 'optional', 'aria-label': 'Dose amount', autocomplete: 'off' });
    const unit = h('select', { 'aria-label': 'Dose unit' }, h('option', { value: '' }, '—'), [...new Set([...UNITS, ...(item?.doseUnit ? [item.doseUnit] : [])])].map((u) => h('option', { value: u, selected: u === item?.doseUnit }, u)));
    const notes = h('input', { type: 'text', maxlength: 300, value: item?.notes ?? '', placeholder: 'optional, e.g. with food' });
    const hourOptions = () => [h('option', { value: '' }, 'No reminder'), ...Array.from({ length: 24 }, (_, hr) => h('option', { value: String(hr) }, `From ${hourText(hr)}`))];
    const remindSel = (value) => {
      const sel = h('select', { 'aria-label': 'Reminder' }, hourOptions());
      sel.value = value == null ? '' : String(value);
      return sel;
    };
    const firstHour = item?.slots?.[0]?.remindAfterHour ?? null;
    const remind = remindSel(firstHour);

    // Custom slots: one row per slot (label + reminder).
    const slotRows = [];
    const slotList = h('div', { class: 'stack tight' });
    const addSlotRow = (sl = { label: '', remindAfterHour: null }) => {
      const label = h('input', { type: 'text', maxlength: 30, value: sl.label, placeholder: 'e.g. Morning', 'aria-label': 'Slot name' });
      const rem = remindSel(sl.remindAfterHour);
      const row = { id: sl.id, label, rem };
      const el = h(
        'div',
        { class: 'row' },
        h('div', { class: 'grow' }, label),
        rem,
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost btn-icon btn-sm',
            'aria-label': 'Remove slot',
            onclick: () => {
              slotRows.splice(slotRows.indexOf(row), 1);
              el.remove();
            },
          },
          icon('x'),
        ),
      );
      row.el = el;
      slotRows.push(row);
      slotList.append(el);
    };
    if (item?.schedule === 'custom') item.slots.forEach((sl) => addSlotRow(sl));
    else addSlotRow({ label: 'Morning', remindAfterHour: null });
    const customBox = h('div', { class: 'stack tight', hidden: schedule !== 'custom' }, slotList, h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: () => addSlotRow() }, icon('plus'), 'Add slot'));
    const remindField = field('Reminder', remind, 'From this hour, when it is not ticked yet: on Today, and as a notification if you turn those on below the list.');
    remindField.hidden = schedule === 'custom';

    const errorEl = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('save'), item ? 'Save' : 'Add');
    openSheet(item ? `Edit ${item.name}` : kind === 'medication' ? 'Add medication' : 'Add supplement', (close) =>
      h(
        'form',
        {
          class: 'stack',
          novalidate: true,
          onsubmit: (e) => {
            e.preventDefault();
            errorEl.hidden = true;
            const body = { name: name.value.trim(), kind, doseAmount: numVal(dose), doseUnit: unit.value || null, notes: notes.value.trim(), schedule };
            if (!body.name) {
              errorEl.textContent = 'Give it a name.';
              errorEl.hidden = false;
              return;
            }
            const hr = remind.value === '' ? null : Number(remind.value);
            if (schedule === 'custom') {
              const slots = slotRows.map((r) => ({ ...(r.id ? { id: r.id } : {}), label: r.label.value.trim(), remindAfterHour: r.rem.value === '' ? null : Number(r.rem.value) })).filter((x) => x.label);
              if (!slots.length) {
                errorEl.textContent = 'Add at least one slot.';
                errorEl.hidden = false;
                return;
              }
              body.slots = slots;
            } else if (item && item.schedule === schedule) {
              // Same schedule: keep the slots (and their history), only the reminder may change.
              body.slots = item.slots.map((sl) => ({ id: sl.id, label: sl.label, remindAfterHour: hr }));
            } else body.remindAfterHour = hr;
            busy(saveBtn, async () => {
              try {
                if (item) await patch(`/api/supplements/${item.id}`, body);
                else await post('/api/supplements', body);
                close.force();
                toast(item ? 'Saved' : `${body.name} added`);
                await reload();
              } catch (err) {
                errorEl.textContent = inWords(err.message);
                errorEl.hidden = false;
              }
            });
          },
        },
        field('Name', name),
        h(
          'div',
          { class: 'field' },
          h('span', { class: 'label' }, 'Kind'),
          segmented(
            [
              { value: 'supplement', label: 'Supplement' },
              { value: 'medication', label: 'Medication' },
            ],
            kind,
            (v) => (kind = v),
            { class: 'block', label: 'Kind' },
          ),
        ),
        h('div', { class: 'form-grid' }, field('Dose', dose), field('Unit', unit)),
        h(
          'div',
          { class: 'field' },
          h('span', { class: 'label' }, 'When'),
          segmented(
            SCHEDULES,
            schedule,
            (v) => {
              schedule = v;
              customBox.hidden = v !== 'custom';
              remindField.hidden = v === 'custom';
            },
            { class: 'block', label: 'Schedule' },
          ),
        ),
        customBox,
        remindField,
        field('Notes', notes),
        errorEl,
        saveBtn,
      ),
    );
    name.focus();
  }

  paint();
  return card(
    { title: 'Supplements & medications', hint: 'tick them on Today', id: 'supplements', action: archivedLabel },
    h('div', { class: 'stack' }, h('p', { class: 'small muted' }, 'Quick add:'), presetRow, list),
  );
}

/** An iPhone or iPad (an iPad says it is a Mac, but a Mac has no touch screen). */
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** iPhone and iPad: how to get the app on the home screen; nothing once it was opened from there. */
function iosCard() {
  if (navigator.standalone) return null;
  return fold(
    'On your home screen',
    'opens like an app',
    h(
      'ol',
      { class: 'st-steps small' },
      h('li', {}, 'Open this page in Safari and tap Share (the square with an arrow up).'),
      h('li', {}, 'Choose “Add to Home Screen”, then Add.'),
      h('li', {}, 'Open Recomp from its icon. It can ask you to sign in once more.'),
    ),
  );
}

/** "Android App": a download link for the newest published APK (only when one is available). */
function androidCard(android) {
  if (!android?.latestUrl) return null;
  const mb = Number(android.bytes) > 0 ? ` · ${(android.bytes / 1024 / 1024).toFixed(1)} MB` : '';
  return fold(
    'Android App',
    `version ${android.version}`,
    h(
      'div',
      { class: 'stack' },
      h('p', { class: 'small muted' }, 'Install Recomp on Android: it opens this site full screen, signed in like the browser. Allow installs from your browser when Android asks.'),
      h('a', { class: 'btn btn-block', href: android.latestUrl, download: true, dataset: { native: '' } }, icon('download'), `Get Android App (APK v${android.version})`),
      h('p', { class: 'tiny faint center' }, `Version ${android.version}${mb}`),
    ),
  );
}

/* ---------------------------------------------------------------- features */

const CORE_MODULES = ['food', 'gym', 'body', 'health'];
const FEATURE_PRESETS = [
  { id: 'full', label: 'Full Recomp', features: { food: true, gym: true, body: true, health: true, hydration: true } },
  { id: 'gym', label: 'Gym only', features: { food: false, gym: true, body: false, health: false, hydration: false, shop: false } },
  { id: 'food', label: 'Food & Body', features: { food: true, gym: false, body: true, health: false, hydration: true } },
];

/** Per-account modular feature toggles + one-tap presets. */
function featuresCard(ctx, me) {
  const cur = () => ({
    food: me.features?.food !== false,
    gym: me.features?.gym !== false,
    body: me.features?.body !== false,
    health: me.features?.health !== false,
    hydration: me.features?.hydration !== false,
    shop: !!me.features?.shop,
    mounjaro: !!me.features?.mounjaro,
  });
  const saveFeatures = async (patchObj, message) => {
    const updated = await patch('/api/me', { features: patchObj });
    Object.assign(me, updated);
    if (ctx.me) Object.assign(ctx.me, updated);
    try {
      localStorage.setItem('recomp.me', JSON.stringify(updated));
    } catch {
      /* ignore */
    }
    toast(message);
    location.reload();
  };

  const state = cur();
  const presetMatches = (p) => Object.entries(p.features).every(([k, v]) => state[k] === v);
  const presetRow = h(
    'div',
    { class: 'st-preset-row' },
    h('span', { class: 'st-band-label' }, 'Quick setup'),
    h(
      'div',
      { class: 'st-band-chips' },
      FEATURE_PRESETS.map((p) => {
        const btn = h(
          'button',
          {
            type: 'button',
            class: ['st-band-chip', presetMatches(p) && 'is-active'],
            onclick: () => busy(btn, () => saveFeatures(p.features, `${p.label} enabled`)),
          },
          p.label,
        );
        return btn;
      }),
    ),
  );

  const row = ({ feature, iconName, accent, title, desc, onMsg, offMsg }) => {
    const input = h('input', {
      type: 'checkbox',
      class: 'st-switch-in',
      checked: !!state[feature],
      onchange: async () => {
        const next = { ...cur(), [feature]: input.checked };
        if (!CORE_MODULES.some((k) => next[k])) {
          input.checked = true;
          return toast('Keep at least one core module on (Food, Gym, Body or Health)', { type: 'warn' });
        }
        input.disabled = true;
        try {
          await saveFeatures({ [feature]: input.checked }, input.checked ? onMsg : offMsg);
        } catch (err) {
          input.checked = !input.checked;
          toastError(err);
        } finally {
          input.disabled = false;
        }
      },
    });
    return h(
      'label',
      { class: ['st-feat-row', `st-acc-${accent}`] },
      h('span', { class: 'st-ico-dot' }, icon(iconName)),
      h('div', { class: 'st-feat-copy' }, h('span', { class: 'st-feat-title' }, title), h('span', { class: 'st-feat-desc' }, desc)),
      h('span', { class: 'st-switch' }, input, h('span', { class: 'st-switch-track', 'aria-hidden': 'true' })),
    );
  };

  return card(
    { title: 'Features', hint: 'pick what you track', id: 'features' },
    h(
      'div',
      { class: 'st-feat-list' },
      presetRow,
      row({
        feature: 'food',
        iconName: 'food',
        accent: 'mint',
        title: 'Food & Macros',
        desc: 'Protein-first food log, barcode scanner, saved meals and calorie bands.',
        onMsg: 'Food & Macros enabled',
        offMsg: 'Food & Macros hidden (data kept)',
      }),
      row({
        feature: 'gym',
        iconName: 'gym',
        accent: 'blue',
        title: 'Gym & Lifting',
        desc: 'A/B workouts, demo videos, rest timer, PRs and progressive overload.',
        onMsg: 'Gym & Lifting enabled',
        offMsg: 'Gym & Lifting hidden (data kept)',
      }),
      row({
        feature: 'body',
        iconName: 'scale',
        accent: 'amber',
        title: 'Body & Photos',
        desc: 'Weigh-ins, 7-day trend average, measurements and progress photos.',
        onMsg: 'Body & Photos enabled',
        offMsg: 'Body & Photos hidden (data kept)',
      }),
      row({
        feature: 'health',
        iconName: 'heart',
        accent: 'blue',
        title: 'Health & Wearables',
        desc: 'Steps, sleep, resting heart rate, HRV and Fitbit / Google Health sync.',
        onMsg: 'Health & Wearables enabled',
        offMsg: 'Health & Wearables hidden (data kept)',
      }),
      row({
        feature: 'hydration',
        iconName: 'drop',
        accent: 'blue',
        title: 'Hydration',
        desc: 'One-tap daily water, coffee and drink tracker on Today.',
        onMsg: 'Hydration enabled',
        offMsg: 'Hydration hidden (data kept)',
      }),
      row({
        feature: 'shop',
        iconName: 'cart',
        accent: 'mint',
        title: 'Shop & Pantry',
        desc: 'Grocery list and fridge/cupboard pantry tracker in the menu.',
        onMsg: 'Shop & Pantry shown in menu',
        offMsg: 'Shop & Pantry hidden from menu',
      }),
      row({
        feature: 'mounjaro',
        iconName: 'syringe',
        accent: 'mj',
        title: 'GLP-1 / Mounjaro',
        desc: 'Weekly shots (Mounjaro, Ozempic, Wegovy), sites and appetite trends.',
        onMsg: 'GLP-1 / Mounjaro tracking enabled',
        offMsg: 'GLP-1 / Mounjaro tracking hidden (data kept)',
      }),
    ),
  );
}

/* ---------------------------------------------------------------- account */

/** Signed-in account: display name, email (for password resets), time zone; and sign out. */
function accountCard(ctx, me, build) {
  const displayName = h('input', { type: 'text', value: me.displayName, maxlength: 80, autocomplete: 'name' });
  const email = h('input', { type: 'email', value: me.email ?? '', maxlength: 254, autocomplete: 'email', autocapitalize: 'off', spellcheck: 'false' });
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const listId = 'tz-list';
  const timeZone = h('input', { type: 'text', value: me.timeZone, list: listId, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-block' }, icon('save'), 'Save account');
  const form = h(
    'form',
    {
      class: 'stack',
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        busy(saveBtn, async () => {
          const body = {};
          if (displayName.value.trim() !== me.displayName) body.displayName = displayName.value.trim();
          if (email.value.trim() !== (me.email ?? '')) body.email = email.value.trim() || null;
          if (timeZone.value.trim() !== me.timeZone) body.timeZone = timeZone.value.trim();
          if (!Object.keys(body).length) return toast('Nothing changed', { type: 'info' });
          const updated = await patch('/api/me', body);
          Object.assign(me, updated);
          if (ctx.me) Object.assign(ctx.me, updated);
          toast('Account saved');
        });
      },
    },
    h('p', { class: 'small muted' }, `Signed in as `, h('strong', {}, me.username), me.role === 'admin' ? ' (admin)' : ''),
    h('div', { class: 'form-grid' }, field('Display name', displayName), field('Email', email, 'Used for password reset links.')),
    field('Time zone', timeZone, 'Decides when your day starts for reminders and assistants.'),
    h('datalist', { id: listId }, zones.map((z) => h('option', { value: z }))),
    saveBtn,
  );
  return card(
    { title: 'Account' },
    h(
      'div',
      { class: 'stack' },
      form,
      h('form', { method: 'post', action: '/logout' }, h('button', { type: 'submit', class: 'btn btn-danger btn-block' }, icon('logout'), 'Sign out')),
      build && h('p', { class: 'tiny faint center' }, `Build ${build}`),
    ),
  );
}

/** Change password: signs out your other devices (this one stays signed in). */
function passwordCard(me) {
  const current = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const next = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true });
  const repeat = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true });
  const errorEl = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const btn = h('button', { type: 'submit', class: 'btn btn-block' }, icon('key'), 'Change password');
  const fail = (msg) => {
    errorEl.textContent = msg;
    errorEl.hidden = false;
  };
  const form = h(
    'form',
    {
      class: 'stack',
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        errorEl.hidden = true;
        if (next.value.length < 8) return fail('The new password needs at least 8 characters.');
        if (next.value !== repeat.value) return fail('The two new passwords are not the same.');
        busy(btn, async () => {
          try {
            await post('/api/me/password', { currentPassword: current.value, newPassword: next.value });
          } catch (err) {
            fail(err.message);
            throw err;
          }
          form.reset();
          toast('Password changed. Other devices are signed out.');
        });
      },
    },
    h('input', { type: 'text', autocomplete: 'username', hidden: true, value: me.username }),
    field('Current password', current),
    h('div', { class: 'form-grid' }, field('New password', next, 'At least 8 characters.'), field('Repeat new password', repeat)),
    errorEl,
    btn,
  );
  return fold('Password', 'change it', form);
}

/** Ready-to-paste setup instruction for Claude Code, Codex, Cursor, T3 Code, etc. (uses live server URL). */
function mcpSetupPrompt(mcpUrl, token = null) {
  const url = mcpUrl || `${location.origin}/api/mcp`;
  const authLine = token ? `Authorization: Bearer ${token}` : 'Authorization: Bearer <MY_TOKEN>';
  const step1 = token
    ? '1. Use the Bearer token above (keep it secret and never commit it to git).'
    : `1. Ask me for my personal Open Recomp MCP token (starts with \`rcmp_\`, made under ${url.replace(/\/api\/mcp$/, '/settings')} → AI assistants). Keep it secret and never commit it anywhere.`;
  return [
    'Connect the Open Recomp MCP server to my AI assistant setup.',
    '',
    'Details:',
    '- Server name: openrecomp',
    '- Transport: Streamable HTTP (stateless JSON-RPC POST, no SSE)',
    `- Endpoint URL: ${url}`,
    `- Auth header: ${authLine}`,
    '',
    'Steps:',
    step1,
    `2. Add the \`openrecomp\` MCP server using native Streamable HTTP (URL + Bearer header) for this client. (If this client only supports stdio MCP servers, set up a tiny local bridge forwarding JSON-RPC POSTs with that Bearer header to ${url}.)`,
    '3. Verify the connection by calling `tools/list` or `recomp_get_today` (or `recomp_get_workouts`) and confirm it returns my live data.',
  ].join('\n');
}

/** Personal tokens for AI assistants (MCP): made here, shown once, revocable. */
function tokensCard(data) {
  if (!data) return null;
  let tokens = data.tokens;
  const list = h('div', { class: 'list' });
  const paint = () => {
    if (!tokens.length) {
      list.replaceChildren(h('p', { class: 'small muted' }, 'No tokens yet.'));
      return;
    }
    list.replaceChildren(
      ...tokens.map((t) =>
        h(
          'div',
          { class: 'list-item' },
          h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, t.label), h('div', { class: 'li-sub' }, `Made ${t.createdAt.slice(0, 10)} · ${t.lastUsedAt ? `last used ${t.lastUsedAt.slice(0, 10)}` : 'not used yet'}`)),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-sm btn-danger',
              onclick: confirmTap(async () => {
                await del(`/api/me/mcp-tokens/${t.id}`);
                tokens = tokens.filter((x) => x.id !== t.id);
                paint();
                toast('Token revoked');
              }, 'Revoke?'),
            },
            icon('trash'),
            'Revoke',
          ),
        ),
      ),
    );
  };
  const copyPromptBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-outline btn-block',
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(mcpSetupPrompt(data.mcpUrl));
          toast('AI setup prompt copied');
        } catch {
          toast('Could not access clipboard', { type: 'warn' });
        }
      },
    },
    icon('sparkles'),
    'Copy AI setup prompt',
  );
  const label = h('input', { type: 'text', maxlength: 60, placeholder: 'e.g. Claude', 'aria-label': 'Token name' });
  const addBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, icon('plus'), 'New token');
  const form = h(
    'form',
    {
      class: 'row',
      onsubmit: (e) => {
        e.preventDefault();
        busy(addBtn, async () => {
          const r = await post('/api/me/mcp-tokens', { label: label.value.trim() });
          tokens = [{ id: r.id, label: r.label, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, revokedAt: null }, ...tokens];
          label.value = '';
          paint();
          showToken({ ...r, mcpUrl: r.mcpUrl || data.mcpUrl });
        });
      },
    },
    h('div', { class: 'grow' }, label),
    addBtn,
  );
  paint();
  return fold(
    'AI assistants',
    'MCP',
    h(
      'div',
      { class: 'stack' },
      h('p', { class: 'small muted' }, 'Let an AI assistant read and log your data: create a token below, then paste the setup prompt into Claude Code, Codex, Cursor, or any MCP client. Endpoint: ', h('code', {}, data.mcpUrl)),
      copyPromptBtn,
      list,
      form,
    ),
  );
}

function showToken(r) {
  const input = h('input', { type: 'text', class: 'token-value', value: r.token, readOnly: true, 'aria-label': 'Token', onfocus: (e) => e.currentTarget.select() });
  const copyPromptBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-primary btn-block',
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(mcpSetupPrompt(r.mcpUrl, r.token));
          toast('AI setup prompt copied (includes token)');
        } catch {
          input.focus();
          input.select();
        }
      },
    },
    icon('sparkles'),
    'Copy AI setup prompt (with token)',
  );
  const copyBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-block',
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(r.token);
          toast('Token copied');
        } catch {
          input.focus();
          input.select();
        }
      },
    },
    icon('copy'),
    'Copy token only',
  );
  openSheet(
    `Token: ${r.label}`,
    h(
      'div',
      { class: 'stack' },
      h('p', { class: 'small muted' }, 'Shown once — anyone with this token can access your Open Recomp data. Paste the setup prompt straight into Claude Code, Codex, Cursor, or another agent.'),
      input,
      copyPromptBtn,
      copyBtn,
    ),
  );
}

/** Reminders as a real notification, switched on per phone (src/reminders.ts, sw.js), and the hours for shot day and protein. */
function reminderRow() {
  const text = h('span', { class: 'li-sub' });
  const buttons = h('span', { class: 'row' });
  const row = h('div', { class: 'list-item set-remind' }, icon('bell'), h('span', { class: 'li-main' }, h('span', { class: 'li-title' }, 'Reminders on this device'), text), buttons);
  /** One line with an hour to pick; it saves by itself. */
  function hourRow(key, title, sub) {
    const subEl = h('div', { class: 'li-sub' }, sub);
    const select = h('select', { 'aria-label': `${title} reminder`, onchange: save }, h('option', { value: '' }, 'No reminder'), Array.from({ length: 24 }, (_, hr) => h('option', { value: String(hr) }, `From ${hourText(hr)}`)));
    const el = h('div', { class: 'list-item set-hour', hidden: true }, h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, title), subEl), select);
    let saved = '';
    async function save() {
      select.disabled = true;
      try {
        await patch('/api/reminders', { [key]: select.value === '' ? null : Number(select.value) });
        toast(select.value === '' ? `${title}: no reminder` : `${title}: reminder from ${hourText(Number(select.value))}`);
        await refresh();
      } catch (err) {
        select.value = saved;
        toastError(err);
      } finally {
        select.disabled = false;
      }
    }
    /** undefined: not for this account. */
    const show = (hour, text = sub) => {
      el.hidden = hour === undefined;
      select.value = saved = String(hour ?? '');
      subEl.textContent = text;
    };
    return { el, show };
  }
  const shot = hourRow('shotHour', 'Shot day', 'Seven days after your last shot');
  const protein = hourRow('proteinHour', 'Protein', 'When you are still short');
  const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!can) {
    text.textContent = /iPhone|iPad/.test(navigator.userAgent) ? 'On an iPhone, add Recomp to your home screen first and open it from there.' : 'This browser cannot show them.';
  }
  const sub = async () => (await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription()) ?? null;
  const button = (label, fn, cls = 'btn btn-sm') => h('button', { type: 'button', class: cls, onclick: (e) => busy(e.currentTarget, fn) }, label);
  const draw = (on, planned) => {
    const plan = planned.map((x) => `${x.what} ${hourText(x.hour)}`).join(', ');
    if (!plan) text.textContent = 'Nothing has a reminder hour yet. Set one with Edit or Quick add above.';
    else text.textContent = on ? `When it is not done by then: ${plan}.` : `A notification when it is not done by then: ${plan}.`;
    buttons.replaceChildren(...(on ? [button('Test', test), button('Turn off', turnOff)] : plan ? [button('Turn on', turnOn, 'btn btn-sm btn-primary')] : []));
  };
  async function refresh() {
    const s = can ? await sub().catch(() => null) : null;
    const { on, planned, shotHour, proteinHour, proteinMin } = await get(`/api/reminders?endpoint=${encodeURIComponent(s?.endpoint ?? '')}`);
    shot.show(shotHour);
    protein.show(proteinHour, `When you are still under ${proteinMin} g`);
    if (can) draw(on && Notification.permission === 'granted', planned);
  }

  async function turnOn() {
    if ((await Notification.requestPermission()) !== 'granted') return toast('Notifications are blocked for Recomp. Allow them in the site settings of your browser.', { type: 'warn' });
    const { publicKey } = await get('/api/reminders');
    await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }); // the same as in app.js, in case that did not happen yet
    const reg = await navigator.serviceWorker.ready;
    await (await sub())?.unsubscribe(); // one that belongs to another account, or to an older key
    const made = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
    await post('/api/reminders/on', { endpoint: made.endpoint });
    await refresh();
    toast('Reminders are on');
  }
  async function turnOff() {
    const s = await sub();
    if (s) {
      await post('/api/reminders/off', { endpoint: s.endpoint });
      await s.unsubscribe();
    }
    await refresh();
    toast('Reminders are off on this device', { type: 'info' });
  }
  async function test() {
    const { sent } = await post('/api/reminders/test', { endpoint: (await sub())?.endpoint });
    toast(sent ? 'Sent: it should be there in a moment' : 'It could not be sent. Try again in a minute.', { type: sent ? 'success' : 'warn' });
  }
  refresh().catch(() => can && (row.hidden = true)); // no answer: the rest of the page still works
  return { rows: [shot.el, protein.el, row], refresh };
}

/* ---------------------------------------------------------------- Google Health / Fitbit Air */

function googleHealthCard(initial) {
  if (!initial) return null;
  let st = initial;
  const host = h('div', { class: 'stack' });

  const formatSyncTime = (iso) => {
    if (!iso) return 'Not synced yet';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ');
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  function paint() {
    if (!st.configured) {
      host.replaceChildren(
        h('p', { class: 'small muted' }, 'Sync steps, sleep, resting heart rate, HRV, SpO₂, active zone minutes and calories burned from your Fitbit Air via Google Health.'),
        h('p', { class: 'small muted' }, 'To turn this on, set ', h('code', {}, 'RECOMP_GOOGLE_HEALTH_CLIENT_ID'), ' and ', h('code', {}, 'RECOMP_GOOGLE_HEALTH_CLIENT_SECRET'), ' on the server with this redirect URI:'),
        h('code', { class: 'gh-callback' }, st.callbackUrl),
      );
      return;
    }
    if (!st.connected) {
      host.replaceChildren(
        h('p', { class: 'small muted' }, 'Sync steps, sleep, resting heart rate, HRV, SpO₂, active zone minutes and calories burned from your Fitbit Air through Google Health.'),
        h('a', { class: 'btn btn-primary', href: '/api/google-health/connect', dataset: { native: '' } }, icon('heart'), 'Connect Google Health'),
      );
      return;
    }

    const syncWeight = h('input', {
      type: 'checkbox',
      checked: !!st.syncWeight,
      onchange: async () => {
        syncWeight.disabled = true;
        try {
          st = await patch('/api/google-health', { syncWeight: syncWeight.checked });
          toast(st.syncWeight ? 'Weight import on (empty days only)' : 'Weight import off');
        } catch (err) {
          syncWeight.checked = !syncWeight.checked;
          toastError(err);
        } finally {
          syncWeight.disabled = false;
        }
      },
    });

    const runSync = (days) => async (e) => {
      await busy(e.currentTarget, async () => {
        const r = await post('/api/google-health/sync', { days });
        st = r.status;
        paint();
        toast(st.lastSyncSummary || 'Google Health synced');
      });
    };

    const disconnectBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm btn-danger',
        onclick: confirmTap(async () => {
          await post('/api/google-health/disconnect', {});
          st = await get('/api/google-health');
          paint();
          toast('Google Health disconnected', { type: 'info' });
        }, 'Disconnect?'),
      },
      'Disconnect',
    );

    host.replaceChildren(
      h(
        'div',
        { class: 'row between' },
        h('span', { class: 'badge ok' }, 'Connected'),
        h('span', { class: 'small muted' }, `Last sync: ${formatSyncTime(st.lastSyncAt)}`),
      ),
      st.lastSyncSummary && h('p', { class: 'small muted' }, st.lastSyncSummary),
      st.lastSyncError && h('p', { class: 'small wr-err' }, st.lastSyncError),
      h('label', { class: 'check small' }, syncWeight, 'Also fill empty days with Google Health weight'),
      h(
        'div',
        { class: 'gh-actions' },
        h('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: runSync(7) }, icon('refresh'), 'Sync now'),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: runSync(30) }, 'Backfill 30 days'),
        st.lastSyncError && h('a', { class: 'btn btn-sm', href: '/api/google-health/connect', dataset: { native: '' } }, 'Reconnect'),
        disconnectBtn,
      ),
    );
  }

  paint();
  return card({ id: 'google-health', title: 'Google Health', hint: 'Fitbit Air' }, host);
}
