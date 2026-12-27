/** Weekly check-in: the 7 days ending on a date against the 7 days before, as a report card. */
import { addDays, get, isDay, qs } from '../api.js';
import { card, dateShort, empty, fixed, fmt, h, icon, paceText, signed } from '../dom.js';
import { sleepText } from '../wearable.js';

export default async function render(ctx) {
  const featOn = (key, fallback = true) => (ctx.me?.features && key in ctx.me.features ? !!ctx.me.features[key] : fallback);
  const foodOn = featOn('food', true);
  const gymOn = featOn('gym', true);
  const bodyOn = featOn('body', true);
  const healthOn = featOn('health', true);
  const qd = ctx.query.get('date');
  const date = isDay(qd) && qd <= ctx.today ? qd : ctx.today;
  const [c, settings] = await Promise.all([get(`/api/checkin${qs({ date })}`), get('/api/settings')]);
  const cur = c.current;
  const prev = c.previous;

  /** good: which direction is good for this metric (-1 lower is better, 1 higher is better, 0 neutral). */
  const deltaEl = (v, unit, digits, good) => {
    if (v == null) return h('span', { class: 'delta neutral' }, 'no comparison');
    const tone = v === 0 || good === 0 ? 'neutral' : v * good > 0 ? 'good' : 'bad';
    return h('span', { class: ['delta', tone] }, `${Math.abs(v) >= 1000 ? `${v > 0 ? '+' : '−'}${fmt(Math.abs(v))}` : signed(v, digits)}${unit ? ' ' + unit : ''} vs last week`);
  };

  const tile = (label, value, unit, sub, delta) =>
    h(
      'div',
      { class: 'stat-tile stack tight' },
      h('div', { class: 'stat-label' }, label),
      h('div', { class: 'stat-value' }, value, unit && h('span', { class: 'unit' }, unit)),
      sub && h('div', { class: 'stat-sub' }, sub),
      value !== '—' && delta, // without a value there is nothing to compare
    );

  const workoutsOn = cur.workouts >= cur.workoutGoal;
  const lowFloorNote = foodOn && cur.avgKcal != null && cur.avgKcal < settings.lowKcalThreshold;

  const nav = h(
    'div',
    { class: 'row' },
    h('a', { class: 'btn btn-icon btn-sm', href: `/checkin?date=${addDays(date, -7)}`, 'aria-label': 'Previous week' }, icon('chevronLeft')),
    h('div', { class: 'grow center strong num' }, `${dateShort(cur.from)} – ${dateShort(cur.to)}`),
    date < ctx.today
      ? h('a', { class: 'btn btn-icon btn-sm', href: `/checkin?date=${addDays(date, 7) > ctx.today ? ctx.today : addDays(date, 7)}`, 'aria-label': 'Next week' }, icon('chevronRight'))
      : h('span', { class: 'btn btn-icon btn-sm btn-ghost', 'aria-hidden': 'true' }),
  );

  const pace = paceText(c.pace);
  const openToday = date === ctx.today;

  /** The weeks side by side: tap one to open it. Green: the goal was met. Rows nobody fills in are left out. */
  function weeks() {
    const rows = [
      bodyOn && ['Weight', 'kg', (w) => w.avgWeightKg, (v) => fixed(v, 1)],
      bodyOn && ['Waist', 'cm', (w) => w.latestWaistCm, (v) => fmt(v, 1)],
      foodOn && ['Protein', 'g', (w) => w.avgProteinG, (v) => fmt(v), (v) => (v >= settings.proteinMin ? 'hit' : null)],
      foodOn && ['Calories', 'kcal', (w) => w.avgKcal, (v) => String(v), (v) => (v < settings.lowKcalThreshold ? 'low' : v >= settings.kcalMin && v <= settings.kcalMax ? 'hit' : null)],
      gymOn && ['Workouts', '', (w) => w.workouts || null, (v) => String(v), (v) => (v >= settings.workoutsPerWeek ? 'hit' : null)],
      (healthOn || bodyOn) && ['Steps', '', (w) => w.avgSteps, (v) => (v >= 1000 ? `${fixed(v / 1000, 1)}k` : String(v)), (v) => (v >= settings.stepsGoal ? 'hit' : null)],
    ].filter((r) => r && c.weeks.some((w) => r[2](w) != null));
    if (!rows.length) return null;
    const cls = (w, i) => ({ on: w.to === cur.to, old: i < 2 && w.to !== cur.to });
    return card(
      { title: 'Week by week', hint: 'tap a week to open it' },
      h(
        'table',
        { class: 'ci-weeks' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { scope: 'col' }, h('small', {}, 'Week from')),
            c.weeks.map((w, i) => {
              const [day, month] = dateShort(w.from).split(' ');
              return h(
                'th',
                { scope: 'col', class: [cls(w, i)] },
                h('a', { href: `/checkin?date=${w.to}`, 'aria-current': w.to === cur.to ? 'true' : null, 'aria-label': `Week of ${dateShort(w.from)} to ${dateShort(w.to)}` }, day, h('small', {}, month)),
              );
            }),
          ),
        ),
        h(
          'tbody',
          {},
          rows.map(([label, unit, pick, text, tone]) =>
            h(
              'tr',
              {},
              h('th', { scope: 'row', title: unit || null }, label),
              c.weeks.map((w, i) => {
                const v = pick(w);
                return h('td', { class: [cls(w, i), v == null ? 'none' : tone?.(v)] }, v == null ? '–' : text(v));
              }),
            ),
          ),
        ),
      ),
      h('p', { class: 'tiny faint mt-2' }, `Averages per day; waist is the last one measured. Green: goal met.${c.weeks.some((w) => w.avgKcal != null && w.avgKcal < settings.lowKcalThreshold) ? ` Yellow: under ${fmt(settings.lowKcalThreshold)} kcal.` : ''}`),
    );
  }

  /** What the food log and the weigh-ins say together: the calories used a day, and what the own targets would do. */
  function energy() {
    const e = c.energy;
    if (!e) return null;
    const perWeek = (kcal) => ((kcal - e.kcal) * 7) / 7700;
    const speed = (kg) => (Math.abs(kg) < 0.05 ? 'about steady' : `about ${signed(kg, 1)} kg a week`);
    const goals = [['Your lowest', settings.kcalMin], ['Your target', settings.kcalTarget], ['Your highest', settings.kcalMax]];
    const change = Math.abs(e.kgPerWeek) < 0.05 ? 'your weight stayed the same' : `${e.kgPerWeek < 0 ? 'lost' : 'gained'} ${fmt(Math.abs(e.kgPerWeek), 1)} kg a week`;
    return card(
      { title: 'What your body uses', hint: 'last 4 weeks' },
      h('div', { class: 'stat-value' }, `≈ ${fmt(e.kcal)}`, h('span', { class: 'unit' }, 'kcal a day')),
      h('p', { class: 'small muted' }, `Give or take ${e.margin}. You ate ${fmt(e.avgKcal)} kcal a day and ${change}.`),
      h('p', { class: 'small strong mt-2' }, 'What your own calorie targets would do'),
      h('ul', { class: 'ci-goals' }, goals.map(([label, kcal]) => h('li', {}, h('span', {}, label, h('b', {}, `${fmt(kcal)} kcal`)), h('span', { class: 'num' }, speed(perWeek(kcal)))))),
      h(
        'p',
        { class: 'tiny faint mt-2' },
        `Worked out from ${e.daysLogged} days of food and ${e.weighIns} weigh-ins${e.halfDays ? ` (${e.halfDays} ${e.halfDays === 1 ? 'day that looks' : 'days that look'} half logged left out)` : ''}. An estimate, not advice: food you forgot to log makes it too low, and water can move your weight for a week or two.`,
      ),
    );
  }

  /** A week without anything in it gets one card that says so, not six tiles with dashes. */
  const blank = !cur.weighIns && cur.latestWaistCm == null && !cur.daysLogged && !cur.workouts && !cur.stepDays;
  const blankCard = () =>
    card(
      {},
      openToday
        ? empty('chart', 'Your week adds up here', 'Weigh in, log your food or finish a workout. Food and steps show up here the day after.', h('a', { class: 'btn btn-primary btn-sm', href: '/' }, 'Go to today'))
        : empty('calendar', 'Nothing logged in this week', 'Look at another week with the arrows above.'),
    );

  const parts = [
    h('div', { class: 'page-head' }, h('h1', {}, 'Weekly check-in'), h('div', { class: 'sub' }, `Seven days against the seven before (${dateShort(prev.from)} – ${dateShort(prev.to)}).${openToday ? " Today's food and steps count from tomorrow." : ''}`)),
    card({}, nav),
    blank && blankCard(),
    !blank &&
      c.highlights.length &&
        card(
          { title: 'Summary', class: 'accent-protein' },
          h(
            'ul',
            { class: 'ci-list' },
            pace && h('li', {}, icon('scale'), h('span', {}, h('b', {}, pace[0]), ` · ${pace[1]}`)),
            c.highlights.map((t) => h('li', {}, icon(/\bup\b/.test(t) && /weight|Waist/.test(t) ? 'trendUp' : /\bdown\b/.test(t) ? 'trendDown' : 'chevronRight'), h('span', {}, t))),
            lowFloorNote && h('li', { class: 'warn' }, icon('alert'), h('span', {}, `Average intake is under the ${fmt(settings.lowKcalThreshold)} kcal ${ctx.me?.features?.mounjaro ? 'Mounjaro floor' : 'minimum calorie floor'}: protect muscle by eating a bit more, protein first.`)),
          ),
        ),
    weeks(),
    foodOn && bodyOn && energy(),
    !blank &&
      h(
        'div',
        { class: 'grid-2' },
        bodyOn &&
          card(
            { title: 'Body' },
            h(
              'div',
              { class: 'cols-2' },
              tile('Avg weight', fixed(cur.avgWeightKg, 1), cur.avgWeightKg != null ? 'kg' : '', `${cur.weighIns} weigh-in${cur.weighIns === 1 ? '' : 's'}`, deltaEl(c.deltas.avgWeightKg, 'kg', 1, -1)),
              tile(
                'Waist',
                cur.latestWaistCm != null ? fixed(cur.latestWaistCm, 1) : '—',
                cur.latestWaistCm != null ? 'cm' : '',
                c.deltas.waistVsBaselineCm != null ? `${signed(c.deltas.waistVsBaselineCm)} cm since start` : 'Not measured this week',
                deltaEl(c.deltas.waistCm, 'cm', 1, -1),
              ),
            ),
          ),
        foodOn &&
          card(
            { title: 'Nutrition' },
            h(
              'div',
              { class: 'cols-2' },
              tile('Avg protein', fmt(cur.avgProteinG), cur.avgProteinG != null ? 'g' : '', cur.daysLogged ? `Floor (${settings.proteinMin} g) hit ${cur.proteinFloorDays}/${cur.daysLogged} days` : `Floor is ${settings.proteinMin} g`, deltaEl(c.deltas.avgProteinG, 'g', 0, 1)),
              tile('Avg calories', fmt(cur.avgKcal), cur.avgKcal != null ? 'kcal' : '', `${cur.daysLogged} day${cur.daysLogged === 1 ? '' : 's'} logged`, deltaEl(c.deltas.avgKcal, 'kcal', 0, 0)),
            ),
          ),
        (gymOn || healthOn) &&
          card(
            { title: 'Training' },
            h(
              'div',
              { class: gymOn && (healthOn || bodyOn) ? 'cols-2' : 'stack' },
              gymOn && tile('Workouts', `${cur.workouts} / ${cur.workoutGoal}`, '', workoutsOn ? 'Goal reached' : `${cur.workoutGoal - cur.workouts} to go for the goal`, deltaEl(c.deltas.workouts, '', 0, 1)),
              (healthOn || bodyOn) && tile('Avg steps', fmt(cur.avgSteps), '', `${cur.stepDays} day${cur.stepDays === 1 ? '' : 's'} logged · goal ${fmt(settings.stepsGoal)}`, deltaEl(c.deltas.avgSteps, '', 0, 1)),
            ),
          ),
        healthOn &&
          c.wearable &&
          card(
            { title: 'Sleep & recovery', hint: 'Fitbit Air' },
            h(
              'div',
              { class: 'cols-2' },
              tile('Avg sleep', sleepText(c.wearable.current.sleepMinutes), '', `${c.wearable.current.days} day${c.wearable.current.days === 1 ? '' : 's'} synced`, deltaEl(c.wearable.deltas.sleepMinutes, 'min', 0, 1)),
              tile('Resting HR', c.wearable.current.restingHr != null ? String(c.wearable.current.restingHr) : '—', c.wearable.current.restingHr != null ? 'bpm' : '', c.wearable.current.hrvMs != null ? `HRV ${fixed(c.wearable.current.hrvMs, 0)} ms` : 'Google Health', deltaEl(c.wearable.deltas.restingHr, 'bpm', 0, -1)),
            ),
          ),
      ),
  ];
  ctx.root.replaceChildren(...parts.filter(Boolean));
}
