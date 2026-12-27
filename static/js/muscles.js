/**
 * Muscle maps, like the placard on a gym machine: a front and back body figure with the main muscles an exercise
 * trains in solid red and the helpers in a lighter red. Exercises are matched by name (first rule that fits), so
 * swaps and new exercises are covered without storing anything.
 */
import { fmt, h, openSheet, s } from './dom.js';

export const MUSCLES = {
  chest: 'Chest',
  frontDelts: 'Front delts',
  sideDelts: 'Side delts',
  rearDelts: 'Rear delts',
  traps: 'Traps',
  lats: 'Lats',
  upperBack: 'Upper back',
  lowerBack: 'Lower back',
  biceps: 'Biceps',
  triceps: 'Triceps',
  forearms: 'Forearms',
  abs: 'Abs',
  obliques: 'Obliques',
  glutes: 'Glutes',
  quads: 'Quads',
  hamstrings: 'Hamstrings',
  adductors: 'Inner thighs',
  calves: 'Calves',
};

/** [name pattern, main muscles, helper muscles]: the first match wins, so specific rules come first. */
const RULES = [
  [/romanian|\brdl\b|stiff.?leg|good.?morning/, ['hamstrings', 'glutes'], ['lowerBack']],
  [/deadlift/, ['glutes', 'hamstrings', 'lowerBack'], ['quads', 'traps', 'forearms']],
  [/back extension|hyperextension/, ['glutes', 'hamstrings'], ['lowerBack']],
  [/hip thrust|glute bridge|glute drive/, ['glutes'], ['hamstrings']],
  [/leg curl|hamstring curl|nordic/, ['hamstrings'], ['calves']],
  [/leg extension/, ['quads'], []],
  [/hack squat|leg press|squat|lunge|step.?up|pendulum/, ['quads', 'glutes'], ['adductors', 'hamstrings']],
  [/abduct/, ['glutes'], []],
  [/adduct/, ['adductors'], []],
  [/calf|calves/, ['calves'], []],
  [/\bdips?\b|dip machine/, ['triceps'], ['chest', 'frontDelts']],
  [/reverse fly|rear delt|reverse pec/, ['rearDelts'], ['upperBack', 'traps']],
  [/face pull/, ['rearDelts', 'upperBack'], ['traps']],
  [/incline.*(press|bench)/, ['chest', 'frontDelts'], ['triceps']],
  [/chest press|bench press|push.?up|pec press|floor press/, ['chest'], ['frontDelts', 'triceps']],
  [/\bfly\b|flye|pec deck|crossover/, ['chest'], ['frontDelts']],
  [/pullover/, ['lats'], ['chest', 'triceps']],
  [/pulldown|pull.?up|chin.?up/, ['lats'], ['biceps', 'upperBack', 'rearDelts', 'forearms']],
  [/upright row/, ['sideDelts', 'traps'], ['biceps']],
  [/\brows?\b/, ['upperBack', 'lats'], ['rearDelts', 'biceps', 'forearms']],
  [/lateral raise|side raise|lateral delt/, ['sideDelts'], ['traps', 'frontDelts']],
  [/front raise/, ['frontDelts'], ['sideDelts']],
  [/shoulder press|overhead press|military press|arnold/, ['frontDelts', 'sideDelts'], ['triceps', 'traps']],
  [/shrug/, ['traps'], ['forearms']],
  [/tricep|pushdown|push.?down|skull|kickback|french press|close.?grip/, ['triceps'], []],
  [/hammer/, ['biceps', 'forearms'], []],
  [/wrist|grip|farmer/, ['forearms'], []],
  [/curl/, ['biceps'], ['forearms']],
  [/twist|woodchop|oblique|side bend|pallof/, ['obliques'], ['abs']],
  [/crunch|\babs?\b|sit.?up|plank|leg raise|knee raise|core|rollout/, ['abs'], ['obliques']],
];

/** { main: [...], also: [...] } for an exercise name, or null when no rule fits. */
export function musclesFor(name) {
  const n = String(name ?? '').toLowerCase();
  for (const [re, main, also] of RULES) if (re.test(n)) return { main, also: also.filter((m) => !main.includes(m)) };
  return null;
}

const EQUIPMENT_RULES = [
  [/\b(barbell|ez[\s-]?bar|smith|landmine|trap bar|romanian deadlift|conventional deadlift|hip thrust|overhead press|front squat|back squat|skull crusher)\b/, 'Barbell'],
  [/\b(dumbbell|db|goblet|bulgarian|arnold|hammer curl|incline curl|concentration curl)\b/, 'Dumbbell'],
  [/\b(cable|pulldown|pushdown|push-down|face pull|rope|crossover|pallof|woodchop)\b/, 'Cable'],
  [/\b(machine|hack squat|leg press|leg curl|leg extension|pec deck|pendulum|calf raise|abduct|adduct|assisted|lifefitness|hammer strength|preacher)\b/, 'Machine'],
  [/\b(pull[\s-]?ups?|chin[\s-]?ups?|push[\s-]?ups?|dips?|plank|hanging|bodyweight|nordic|back extension|hyperextension|ab wheel|rollout|crunch)\b/, 'Bodyweight'],
];

/** Guess the training method / equipment for an exercise name (or keep an explicit catalog value). */
export function equipmentOf(name, explicit = null) {
  if (explicit) return explicit;
  const n = String(name ?? '').toLowerCase();
  for (const [re, eq] of EQUIPMENT_RULES) if (re.test(n)) return eq;
  return null;
}

/**
 * Find exercises from `candidates` that hit the same primary muscles as `exerciseName`, ranking alternative
 * equipment / training methods first (e.g. Machine Chest Press → Dumbbell / Barbell / Cable / Bodyweight).
 */
export function alternativesFor(exerciseName, candidates, opts = {}) {
  const target = musclesFor(exerciseName);
  const currentEquipment = equipmentOf(exerciseName, opts.equipment ?? null);
  if (!target?.main.length) return { currentEquipment, muscles: null, items: [] };
  const targetMain = new Set(target.main);
  const targetAlso = new Set(target.also);
  const selfLower = String(exerciseName ?? '').trim().toLowerCase();
  const preferDifferent = opts.preferDifferent !== false;

  const scored = [];
  for (const cand of candidates ?? []) {
    const cName = String(cand?.name ?? '').trim();
    if (!cName || cName.toLowerCase() === selfLower) continue;
    const cm = musclesFor(cName);
    if (!cm?.main.length) continue;
    const sharedMain = cm.main.filter((m) => targetMain.has(m)).length;
    if (!sharedMain) continue;
    const exactMain = sharedMain === targetMain.size && cm.main.length === targetMain.size;
    const sharedAlso = cm.also.filter((m) => targetAlso.has(m) || targetMain.has(m)).length;
    const eq = equipmentOf(cName, cand.equipment ?? null);
    const differentEquipment = Boolean(currentEquipment && eq && eq !== currentEquipment);
    scored.push({ ...cand, equipment: eq ?? cand.equipment ?? null, differentEquipment, sharedMain, exactMain, sharedAlso });
  }

  scored.sort((a, b) => {
    if (preferDifferent && a.differentEquipment !== b.differentEquipment) return a.differentEquipment ? -1 : 1;
    if (a.exactMain !== b.exactMain) return a.exactMain ? -1 : 1;
    if (a.sharedMain !== b.sharedMain) return b.sharedMain - a.sharedMain;
    if (a.sharedAlso !== b.sharedAlso) return b.sharedAlso - a.sharedAlso;
    return a.name.localeCompare(b.name);
  });

  return { currentEquipment, muscles: target, items: scored };
}

/** The groups people plan by; a set counts once per group. */
const GROUPS = [
  ['Chest', ['chest']],
  ['Back', ['lats', 'upperBack']],
  ['Shoulders', ['frontDelts', 'sideDelts', 'rearDelts']],
  ['Biceps', ['biceps']],
  ['Triceps', ['triceps']],
  ['Abs', ['abs', 'obliques']],
  ['Glutes', ['glutes']],
  ['Quads', ['quads']],
  ['Hamstrings', ['hamstrings']],
  ['Calves', ['calves']],
];
/** Sets a week: from here a muscle counts as well trained, and from half of it as trained somewhat. */
export const WEEK_SETS = 10;

/**
 * Sets a week per muscle group from { weeks, exercises: [{ name, sets }] } (GET /api/workouts recentSets):
 * a set counts fully for its main muscles and half for the helpers. Exercises without a rule are in `unknown`.
 */
export function muscleBalance({ weeks, exercises }) {
  const groups = GROUPS.map(([label, keys]) => ({ label, keys, perWeek: 0, from: [] }));
  const unknown = [];
  for (const ex of exercises) {
    const m = musclesFor(ex.name);
    if (!m) {
      unknown.push(ex.name);
      continue;
    }
    for (const g of groups) {
      const share = g.keys.some((k) => m.main.includes(k)) ? 1 : g.keys.some((k) => m.also.includes(k)) ? 0.5 : 0;
      if (!share) continue;
      g.perWeek += (ex.sets * share) / weeks;
      g.from.push({ name: ex.name, perWeek: (ex.sets * share) / weeks, half: share < 1 });
    }
  }
  for (const g of groups) g.from.sort((a, b) => b.perWeek - a.perWeek);
  return { groups, unknown };
}

/* ---------------------------------------------------------------- the figure
 * Each figure is 100 × 200. Paths are drawn for the left half (x < 50) and mirrored; [key, d] with key null for
 * parts that are not muscles (head, hands, knees, feet).
 */
const FRONT = [
  ['traps', 'M45.6 26.5C43.4 30 38.8 32.3 33.2 33.4L44.6 33.6C45.4 31.4 45.8 28.8 45.6 26.5Z'],
  ['sideDelts', 'M31.2 33.7C27.1 34.6 25 37.5 24.3 41.5 23.8 45 24 49 25 52.5 26 48 27.2 43.6 29 40.1 29.9 38 30.6 35.7 31.2 33.7Z'],
  ['frontDelts', 'M37.6 34.1C35.4 33.5 33.2 33.4 31.6 33.7 31 35.8 30.2 38.2 29.4 40.3 27.6 43.8 26.4 48.1 25.5 52.4 27.9 50.2 29.8 46.8 31.2 43.4 32.6 39.8 34.9 36.6 37.6 34.1Z'],
  ['chest', 'M49.3 35.6V55.2C45 57.6 39.6 57.7 35.7 54.7 33.2 52.2 32.3 48.2 32.8 44.6 34.2 39.8 37.6 35.8 42 35.2 45 34.9 47.5 35.1 49.3 35.6Z'],
  ['biceps', 'M25.6 54.2C23.2 58.5 21.8 64.2 21.8 70 21.8 74.4 22.8 77.4 24.6 78.9 27.5 77 29.4 72.2 29.9 66.4 30.3 61.4 29.9 57.1 28.9 53.6 27.7 53.5 26.6 53.7 25.6 54.2Z'],
  ['forearms', 'M21.6 80.9C19.6 86 18.2 92.8 17.7 99.6 17.4 103.6 17.7 107.2 18.4 109.8H22C23.6 103.8 25.4 96.8 26.5 90.2 27.1 86.2 26.8 82.6 25.6 80.6 24.2 80 22.7 80.2 21.6 80.9Z'],
  [null, 'M18.2 111.8C16.7 114.8 16.1 118.8 16.9 122.6 17.9 125.4 20.6 125.5 21.6 122.9 22.4 119.4 22.6 115.5 22.1 111.8Z'],
  ['abs', 'M43.6 58.8H48.9V66.6H43.4C43.3 64 43.4 61.3 43.6 58.8Z'],
  ['abs', 'M43.4 67.6H48.9V75.8H43.3Z'],
  ['abs', 'M43.3 76.8H48.9V85.2H43.4Z'],
  ['abs', 'M43.5 86.2H48.9V97.6C46.6 96.6 44.6 93.6 43.8 90Z'],
  ['obliques', 'M42.2 58.6C39 59.1 36.4 58.4 34.7 57 34.3 64.4 34.7 72.2 35.7 79.6 36.6 85.8 38.6 91 42.4 95.2 42.3 83 42.1 70.6 42.2 58.6Z'],
  ['quads', 'M35.4 98C33.1 108 32.9 119.8 34.6 130.8 35.6 136.8 37 141 39 143.6 41.6 142.2 43.6 140 44.6 136.8 46.1 128.2 46.7 118.2 46.1 110 45.6 105.8 44.2 102.8 42.2 101 39.8 99.9 37.4 99 35.4 98Z'],
  ['adductors', 'M47.4 103.6C48.5 105.6 49.1 107.8 49.1 110.2L48.7 123.8C48 127.8 47 130.8 46 133 47 124.8 47.4 116 47 108Z'],
  [null, 'M37.8 146.8C37.8 144.6 39.3 143.9 41 144 42.8 144.1 44.4 145 44.3 147.2 44.2 149.3 42.6 150 41 150 39.3 150 37.8 149 37.8 146.8Z'],
  ['calves', 'M37.1 151.4C35.3 158.2 35.1 166.2 36.3 173.6 37.1 178.8 38.1 182.8 39.6 185.8H42.6C43.6 178.8 45 170 45 162 45 157 44 153.6 42.8 151.6 41 150.9 38.9 150.8 37.1 151.4Z'],
  [null, 'M39.4 187.6C37.7 190.6 37 193.6 38.5 195.8H45.1C45.6 192.9 44.7 189.9 43.1 187.6Z'],
];
const BACK = [
  ['traps', 'M50 22.5V71C47.2 65 43.3 55.5 40.4 48.2 38.2 43 35.2 38.2 31.6 35.2 36.5 33.4 41.2 31.6 44.6 28.6 46.6 26.8 48.2 24.8 50 22.5Z'],
  ['sideDelts', 'M31 34.6C27 35.4 25 38.3 24.3 42.1 23.8 45.5 24 49.3 25 52.5 25.6 48 26.3 44 27.8 40.6 28.8 38.3 29.8 36.3 31 34.6Z'],
  ['rearDelts', 'M31.6 35.8C30.1 37.4 28.9 39.2 28.1 41 26.6 44.4 25.9 48.2 25.4 52.3 27.8 49 30.2 45.2 33.6 42.7 35.1 41.7 36.6 41.2 38.2 41 36.4 38.8 34.3 36.9 31.6 35.8Z'],
  ['upperBack', 'M39.2 45.4C36.6 43.4 35 43 33.8 43.6 31.8 45.2 31 48.6 31.7 52 33.2 55 36.6 57.4 40.6 58.9 43 59.9 45 61 46.2 62.5 44.6 56.8 42.1 50.7 39.2 45.4Z'],
  ['lats', 'M31.7 54.2C32 61.2 33.4 69 35.4 76.8 36.9 82.6 38.8 87.4 41 90.8 42 88.4 43.1 85.6 43.9 82.8 44.6 77.4 45.6 70.2 46.4 64.4 44.2 62.4 41.6 60.9 38.6 59.8 35.9 58.7 33.6 56.7 31.7 54.2Z'],
  ['lowerBack', 'M47.9 72.2C46.6 75.4 45.6 79 45.1 83 44.4 88 44.2 93 44.8 97.4 46 98.9 47.6 99.8 49.3 100.3V72.8Z'],
  ['triceps', 'M25.2 54.3C22.9 58.6 21.6 64 21.7 69.9 21.8 74.4 23 77.6 25 79.2 27.8 77.3 29.6 72.9 30.2 67.4 30.6 62.4 30.3 57.6 29.3 53.8 27.8 53.6 26.4 53.8 25.2 54.3Z'],
  ['forearms', 'M21.6 80.9C19.6 86 18.2 92.8 17.7 99.6 17.4 103.6 17.7 107.2 18.4 109.8H22C23.6 103.8 25.4 96.8 26.5 90.2 27.1 86.2 26.8 82.6 25.6 80.6 24.2 80 22.7 80.2 21.6 80.9Z'],
  [null, 'M18.2 111.8C16.7 114.8 16.1 118.8 16.9 122.6 17.9 125.4 20.6 125.5 21.6 122.9 22.4 119.4 22.6 115.5 22.1 111.8Z'],
  ['obliques', 'M35.3 79C35.9 85.4 36.6 91.4 37.3 96.6 38.7 95.2 40.1 93.6 41.1 92.2 38.6 88.4 36.8 84.2 35.3 79Z'],
  ['glutes', 'M49.3 101.6V120.4C46 122.8 41 122.8 37.6 120.4 35 117.8 34.1 113.4 34.6 108.8 35.3 104.4 37.6 100.8 41.1 99.3 44.1 98.5 47.1 99.4 49.3 101.6Z'],
  ['hamstrings', 'M36.1 123.8C34.6 130.8 34.5 137.8 35.6 143.8 36.4 147.8 37.6 150.4 39.3 151.9H42.5C44.6 147.4 46 141 46.4 134 46.6 129.6 46 126 45 123.6 42 124.5 38.9 124.5 36.1 123.8Z'],
  ['adductors', 'M47.3 122.6C48.5 125 49 128 48.9 131 48.5 135 47.6 138 46.6 140.4 47.1 135 47.2 128 46.9 124Z'],
  ['calves', 'M37.1 155.2C35.1 160.2 34.9 167 36.1 173 37.1 176.6 38.7 178.6 40.7 179.1 42.7 178.1 44.7 175.6 45.5 171.1 46.3 166 45.7 160 44.1 155.6 41.9 154.2 39.3 154.2 37.1 155.2Z'],
  [null, 'M38.6 180.6C38.4 184 38.7 186.4 39.4 188H42.7C43.1 185.4 43.2 183 42.7 180.4Z'],
  [null, 'M39 189.6C38 191.6 38 194 39.3 195.8H44.4C44.8 193.8 44.3 191.4 43.1 189.6Z'],
];

function bodyGroup(parts, x, main, also, little) {
  const cls = (key) => (key ? ['mm-m', main.has(key) ? 'p' : also.has(key) ? 's' : little.has(key) ? 'l' : ''].filter(Boolean).join(' ') : 'mm-b');
  const half = (mirror, silhouette) =>
    s(
      'g',
      mirror ? { transform: 'translate(100 0) scale(-1 1)' } : {},
      parts.map(([key, d]) => s('path', { d, class: silhouette ? 'mm-sil' : cls(key) })),
    );
  const head = (c) => [s('ellipse', { cx: 50, cy: 13.5, rx: 7.4, ry: 9.4, class: c }), s('path', { d: 'M45.4 21.5H54.6L55.4 31.5H44.6Z', class: c })];
  // A silhouette (the same shapes, thickly outlined) underneath closes the gaps, so it reads as one body.
  return s('g', { transform: `translate(${x} 0)` }, head('mm-sil'), half(false, true), half(true, true), head('mm-b'), half(false), half(true));
}

/** Front and back figure side by side; `mini` drops the FRONT/BACK captions. */
export function muscleFigure(m, { mini = false } = {}) {
  const main = new Set(m?.main ?? []);
  const also = new Set(m?.also ?? []);
  const little = new Set(m?.little ?? []);
  return s(
    'svg',
    { viewBox: mini ? '0 0 208 200' : '0 0 208 212', class: ['mm-fig', mini && 'mini'].filter(Boolean).join(' '), role: 'img', 'aria-label': m?.label ?? describe(m) },
    bodyGroup(FRONT, 0, main, also, little),
    bodyGroup(BACK, 108, main, also, little),
    !mini && s('text', { x: 50, y: 209, class: 'mm-cap', 'text-anchor': 'middle' }, 'FRONT'),
    !mini && s('text', { x: 158, y: 209, class: 'mm-cap', 'text-anchor': 'middle' }, 'BACK'),
  );
}

const names = (keys) => keys.map((k) => MUSCLES[k] ?? k).join(', ');
function describe(m) {
  if (!m) return 'Muscle map';
  return `Trains ${names(m.main)}${m.also.length ? `; also ${names(m.also)}` : ''}`;
}

/**
 * Lighter sets to do before the first heavy one: [{ kg, reps }], or [] when there is no need. Only for the exercise
 * that is the first in the workout to use its muscles, from 30 kg up, and not once a warm-up set is logged.
 * `exercises`: the workout in order. Two steps, half the weight and three quarters: the plans
 * ask for one or two light sets.
 */
export function warmUpFor(ex, exercises) {
  const plan = ex.sets.find((s) => !s.isWarmup)?.weightKg;
  if (!(plan >= 30) || ex.sets.some((s) => s.isWarmup)) return [];
  const mine = musclesFor(ex.name)?.main;
  const before = exercises.slice(0, exercises.indexOf(ex));
  const used = new Set(before.flatMap((e) => { const m = musclesFor(e.name); return m ? [...m.main, ...m.also] : []; }));
  if (mine ? mine.some((m) => used.has(m)) : before.length) return [];
  const step = plan >= 60 ? 5 : 2.5;
  return [[0.5, 8], [0.75, 4]].map(([part, reps]) => ({ kg: Math.round((plan * part) / step) * step, reps }));
}

/** The muscle map sheet: big figure plus a legend. */
export function openMuscles(name) {
  const m = musclesFor(name);
  if (!m) return null;
  return openSheet(
    name,
    h(
      'div',
      { class: 'stack mm-sheet' },
      h('div', { class: 'mm-big' }, muscleFigure(m)),
      h(
        'div',
        { class: 'mm-legend' },
        h('div', { class: 'mm-leg-row' }, h('span', { class: 'mm-swatch p', 'aria-hidden': 'true' }), h('span', { class: 'muted' }, 'Main'), h('strong', {}, names(m.main))),
        m.also.length ? h('div', { class: 'mm-leg-row' }, h('span', { class: 'mm-swatch s', 'aria-hidden': 'true' }), h('span', { class: 'muted' }, 'Also'), h('span', {}, names(m.also))) : null,
      ),
    ),
  );
}

/** Small placard for an exercise card: mini figure + muscle names; tap for the big map. null when unknown. */
export function muscleStrip(name) {
  const m = musclesFor(name);
  if (!m) return null;
  return h(
    'button',
    { type: 'button', class: 'mm-strip', 'aria-label': `${describe(m)}. Show muscle map`, onclick: () => openMuscles(name) },
    muscleFigure(m, { mini: true }),
    h('span', { class: 'mm-strip-text' }, h('span', { class: 'mm-main' }, names(m.main)), m.also.length ? h('span', { class: 'mm-also' }, `+ ${names(m.also)}`) : null),
  );
}

/* ---------------------------------------------------------------- the balance */

const nsets = (n) => fmt(n, n < 10 ? 1 : 0);
const level = (g) => (g.perWeek >= WEEK_SETS ? 'p' : g.perWeek >= WEEK_SETS / 2 ? 's' : g.perWeek > 0 ? 'l' : '');
/** The figure with every muscle as strongly coloured as it is trained. */
function balanceFigure(groups, opts) {
  const at = (l) => groups.filter((g) => level(g) === l).flatMap((g) => g.keys);
  return muscleFigure({ main: at('p'), also: at('s'), little: at('l'), label: 'How much each muscle was trained' }, opts);
}

function openBalance({ groups, unknown }, weeks) {
  const max = Math.max(WEEK_SETS * 1.2, ...groups.map((g) => g.perWeek));
  const row = (g) => {
    const from = h(
      'div',
      { class: 'mm-from', hidden: true },
      g.from.length ? g.from.map((f) => h('div', { class: 'mm-from-row' }, h('span', { class: 'grow' }, f.name), f.half && h('span', { class: 'faint' }, 'half'), h('span', { class: 'num' }, nsets(f.perWeek)))) : 'No exercise for this in the last weeks.',
    );
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'mm-row',
        'aria-expanded': 'false',
        onclick: () => {
          from.hidden = !from.hidden;
          btn.setAttribute('aria-expanded', String(!from.hidden));
        },
      },
      h('span', { class: 'mm-row-name' }, g.label),
      h('span', { class: ['mm-track', level(g)], vars: { '--p': g.perWeek / max, '--goal': WEEK_SETS / max } }, h('i', {}), h('b', {})),
      h('span', { class: 'mm-row-n num' }, nsets(g.perWeek)),
    );
    return h('div', {}, btn, from);
  };
  return openSheet(
    'Muscles trained',
    h(
      'div',
      { class: 'stack mm-sheet' },
      h('p', { class: 'small muted' }, `Sets a week, ${weeks >= 4 ? 'average of the last four weeks' : 'since you started'}. Tap a muscle to see where they come from.`),
      h('div', { class: 'mm-big mm-balance' }, balanceFigure(groups)),
      h('div', { class: 'mm-rows' }, groups.map(row)),
      h('p', { class: 'small muted' }, `The line is at ${WEEK_SETS} sets, a common rule of thumb for growing a muscle; less is usually enough to keep it. A set counts half for the muscles that only help.`),
      unknown.length > 0 && h('p', { class: 'small muted' }, `Not counted, because the app doesn't know their muscles: ${unknown.join(', ')}.`),
    ),
  );
}

/** Gym page: which muscles got the most and the least work, tap for all of them. null before the first workout. */
export function balanceCard(recent) {
  if (!recent?.exercises.length) return null;
  const b = muscleBalance(recent);
  const sorted = [...b.groups].sort((x, y) => y.perWeek - x.perWeek);
  if (!sorted[0].perWeek) return null;
  const line = (label, list) => h('div', { class: 'mm-line' }, h('span', { class: 'label' }, label), list.map((g) => h('div', { class: 'row' }, h('span', { class: 'grow' }, g.label), h('span', { class: 'num strong' }, nsets(g.perWeek)))));
  return h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Muscles trained'), h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, 'sets a week')),
    h('button', { type: 'button', class: 'mm-card', 'aria-label': 'Muscles trained: show all muscles', onclick: () => openBalance(b, recent.weeks) }, balanceFigure(b.groups, { mini: true }), h('span', { class: 'mm-lines' }, line('Most', sorted.slice(0, 2)), line('Least', sorted.slice(-2).reverse()))),
  );
}
