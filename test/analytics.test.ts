import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testEnv } from './helpers.ts';

testEnv();
const a = await import('../src/analytics.ts');
const { addDays, daysBetween, weekStart, isDay } = await import('../src/time.ts');

const NOW = Date.parse('2026-12-13T18:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

const FOODS = [
  { id: 1, name: 'Whey Protein Isolate', servingLabel: '1 scoop', kcal: 112, proteinG: 27, carbsG: 1, fatG: 0.3, useCount: 25, lastUsedAt: daysAgo(0), isStaple: true },
  { id: 2, name: 'Skyr (plain)', servingLabel: '200 g', kcal: 126, proteinG: 22, carbsG: 8, fatG: 0.4, useCount: 15, lastUsedAt: daysAgo(1), isStaple: true },
  { id: 3, name: 'Chicken Breast', servingLabel: '150 g', kcal: 165, proteinG: 34.5, carbsG: 0, fatG: 2.5, useCount: 10, lastUsedAt: daysAgo(2), isStaple: true },
  { id: 4, name: 'Eggs', servingLabel: '2 eggs', kcal: 156, proteinG: 12.6, carbsG: 1.1, fatG: 10.6, useCount: 8, lastUsedAt: daysAgo(3) },
  { id: 5, name: 'Basmati Rice', servingLabel: '75 g', kcal: 266, proteinG: 6, carbsG: 58, fatG: 0.6, useCount: 20, lastUsedAt: daysAgo(0) },
  { id: 6, name: 'Banana', servingLabel: '1', kcal: 105, proteinG: 1.3, carbsG: 27, fatG: 0.4, useCount: 30, lastUsedAt: daysAgo(0) },
  { id: 7, name: 'Cottage Cheese', servingLabel: '200 g', kcal: 160, proteinG: 24, carbsG: 6, fatG: 4, useCount: 0, lastUsedAt: null },
];

test('time helpers', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(daysBetween('2026-12-01', '2026-12-13'), 12);
  assert.equal(weekStart('2026-12-13'), '2026-12-07', 'Sunday belongs to the week starting Monday');
  assert.equal(weekStart('2026-12-14'), '2026-12-14');
  assert.ok(isDay('2028-02-29') && !isDay('2026-02-29') && !isDay('2026-1-1'));
});

test('fat and lean mass: only measured days, at the average weight of that week', () => {
  const start = { date: '2026-10-01', weightKg: 90, bodyFatPct: 30 };
  const entries = [
    { date: '2026-10-20', weightKg: 88, bodyFatPct: null },
    { date: '2026-10-22', weightKg: 86, bodyFatPct: 28 },
    // Lighter, but not measured: carrying 28% forward would call a quarter of this kilo muscle.
    { date: '2026-11-05', weightKg: 84, bodyFatPct: null },
    // Measured without a weigh-in that week: nothing to split.
    { date: '2026-11-20', weightKg: null, bodyFatPct: 26 },
  ];
  const list = a.bodyMeasures(entries, start);
  assert.deepEqual(list.map((m) => [m.date, m.weightKg, m.fatMassKg, m.leanMassKg]), [['2026-10-01', 90, 27, 63], ['2026-10-22', 87, 24.36, 62.64]]);
  assert.deepEqual(a.bodyMeasures(entries, null).map((m) => m.date), ['2026-10-22']);

  const points = ['2026-10-01', '2026-10-22', '2026-11-20', '2026-12-10'].map((date, value) => ({ date, value }));
  const range = (from: string) => {
    const c = a.changeSince(points, from);
    return c && [c.from.date, c.to.date, c.points.length];
  };
  assert.deepEqual(range('2026-10-01'), ['2026-10-01', '2026-12-10', 4]);
  assert.deepEqual(range('2026-11-01'), ['2026-10-22', '2026-12-10', 3], 'the last one before, when it is not too old');
  assert.equal(range('2026-12-01')![0], '2026-11-20');
  assert.equal(a.changeSince(points.slice(0, 2), '2026-12-01'), null, 'nothing new since then');
  assert.equal(a.changeSince(points.slice(0, 1), '2026-10-01'), null);
  assert.equal(a.changeSince([], '2026-10-01'), null);
});

test('7-day rolling weight average uses the weigh-ins in [d-6, d]', () => {
  const entries = [
    { date: '2026-12-01', weightKg: 115 },
    { date: '2026-12-02', weightKg: 114.6 },
    { date: '2026-12-04', weightKg: 114.4 },
    { date: '2026-12-08', weightKg: 113.8 },
    { date: '2026-12-09', weightKg: null },
  ];
  const s = a.rollingWeights(entries, '2026-12-01', '2026-12-10');
  assert.equal(s.length, 10);
  assert.deepEqual(s[0], { date: '2026-12-01', weightKg: 115, avg7: 115 });
  assert.equal(s[1]!.avg7, 114.8);
  assert.equal(s[2]!.weightKg, null, 'no weigh-in that day');
  assert.equal(s[2]!.avg7, 114.8, 'average still shown');
  assert.equal(s[3]!.avg7, Math.round(((115 + 114.6 + 114.4) / 3) * 100) / 100);
  // 12-08: window 12-02..12-08 → 114.6, 114.4, 113.8 (12-01 dropped out)
  assert.equal(s[7]!.avg7, Math.round(((114.6 + 114.4 + 113.8) / 3) * 100) / 100);
  // 12-10: window 12-04..12-10 → 114.4, 113.8
  assert.equal(s[9]!.avg7, 114.1);
  // Entries before `from` count towards the first average.
  assert.equal(a.rollingWeights(entries, '2026-12-05', '2026-12-05')[0]!.avg7, Math.round(((115 + 114.6 + 114.4) / 3) * 100) / 100);
  assert.equal(a.rollingWeights([], '2026-12-05', '2026-12-05')[0]!.avg7, null);
});

test('lean mass and body fat math', () => {
  assert.deepEqual(a.composition(115, 29), { leanMassKg: 81.65, fatMassKg: 33.35 });
  assert.deepEqual(a.composition(108, 23), { leanMassKg: 83.16, fatMassKg: 24.84 });

  const entries = [
    { date: '2026-12-01', weightKg: 115, bodyFatPct: null },
    { date: '2026-12-02', weightKg: 114, bodyFatPct: 28 },
    { date: '2026-12-03', weightKg: 113.5, bodyFatPct: null, waistCm: 118 },
    { date: '2026-12-04', weightKg: null, bodyFatPct: null },
  ];
  const s = a.compositionSeries(entries, '2026-12-01', '2026-12-04', 29);
  assert.equal(s[0]!.bodyFatPct, 29);
  assert.equal(s[0]!.bodyFatEstimated, true, 'baseline carried');
  assert.equal(s[0]!.leanMassKg, 81.65);
  assert.equal(s[1]!.bodyFatPct, 28);
  assert.equal(s[1]!.bodyFatEstimated, false, 'measured');
  assert.equal(s[1]!.leanMassKg, 82.08);
  assert.equal(s[2]!.bodyFatPct, 28, 'last known value carried forward');
  assert.equal(s[2]!.bodyFatEstimated, true);
  assert.equal(s[2]!.leanMassKg, 81.72);
  assert.equal(s[2]!.fatMassKg, 31.78);
  assert.equal(s[2]!.waistCm, 118);
  assert.equal(s[3]!.leanMassKg, null, 'no weigh-in, no lean mass');

  const latest = a.latestComposition(entries, 29);
  assert.equal(latest.date, '2026-12-03');
  assert.equal(latest.weightKg, 113.5);
  assert.equal(latest.bodyFatPct, 28);
  assert.equal(latest.bodyFatEstimated, true);
  assert.equal(latest.leanMassKg, 81.72);
  assert.equal(latest.avg7, Math.round(((115 + 114 + 113.5) / 3) * 100) / 100);
  assert.equal(latest.waistCm, 118);

  assert.equal(a.progressFraction(115, 111.5, 108), 0.5);
  assert.equal(a.progressFraction(81.65, 83.5, 83.5), 1);
  assert.equal(a.progressFraction(115, 116, 108), 0, 'clamped');
  assert.equal(a.progressFraction(null, 110, 108), null);
});

test('protein ranking prefers dense, frequent foods and skips low-protein ones', () => {
  const ranked = a.rankProteinFoods(FOODS, NOW, 10);
  const names = ranked.map((f) => f.name);
  assert.ok(!names.includes('Basmati Rice') && !names.includes('Banana'), 'low protein density excluded');
  assert.equal(names[0], 'Whey Protein Isolate');
  assert.ok(names.indexOf('Skyr (plain)') < names.indexOf('Eggs'));
  assert.ok(a.proteinDensity({ kcal: 112, proteinG: 27 }) > 24);
  assert.equal(a.proteinDensity({ kcal: 0, proteinG: 0 }), 0);
  // The library sort favours habit: rice and bananas are eaten a lot.
  const lib = a.sortLibrary(FOODS, NOW).map((f) => f.name);
  assert.ok(lib.indexOf('Banana') < lib.indexOf('Cottage Cheese'));
});

test('protein-gap solver: closes the gap near the remaining calories', () => {
  const combos = a.proteinGapCombos({ proteinGapG: 55, kcalRemaining: 300, foods: FOODS, now: NOW });
  assert.ok(combos.length >= 3 && combos.length <= 5, `got ${combos.length}`);
  for (const c of combos) {
    assert.ok(c.items.length >= 1 && c.items.length <= 2);
    assert.ok(c.items.every((i) => [0.5, 1, 1.5, 2].includes(i.servings)));
    assert.ok(c.kcal <= 300 + 150 + 0.01, `${c.label} at ${c.kcal} kcal is over budget + flex`);
    assert.equal(c.proteinG, Math.round(c.items.reduce((n, i) => n + i.proteinG, 0) * 10) / 10);
  }
  const best = combos[0]!;
  assert.equal(best.fit, 'closes_gap', JSON.stringify(best));
  assert.ok(best.proteinG >= 55);
  // No duplicate food sets.
  const keys = combos.map((c) => c.items.map((i) => i.foodId).sort().join('+'));
  assert.equal(new Set(keys).size, keys.length);
  // Low-protein foods are never suggested.
  assert.ok(!combos.some((c) => c.items.some((i) => i.name === 'Banana' || i.name === 'Basmati Rice')));
});

test('protein-gap solver: small gaps get single items; no gap → nothing', () => {
  const small = a.proteinGapCombos({ proteinGapG: 20, kcalRemaining: 400, foods: FOODS, now: NOW });
  assert.equal(small[0]!.items.length, 1);
  assert.ok(small[0]!.proteinG >= 20 && small[0]!.proteinG <= 35);
  assert.deepEqual(a.proteinGapCombos({ proteinGapG: 0, kcalRemaining: 400, foods: FOODS, now: NOW }), []);
  assert.deepEqual(a.proteinGapCombos({ proteinGapG: 30, kcalRemaining: 400, foods: [], now: NOW }), []);
  // Tight budget: still returns the leanest options, marked as over budget where needed.
  const tight = a.proteinGapCombos({ proteinGapG: 60, kcalRemaining: 50, foods: FOODS, now: NOW });
  assert.ok(tight.length > 0);
  assert.ok(tight[0]!.items.some((i) => i.name === 'Whey Protein Isolate'), 'densest food first when calories are tight');
});

const MEALS = [
  {
    id: 1,
    name: 'Chicken rice bowl',
    useCount: 12,
    lastUsedAt: daysAgo(1),
    items: [
      { foodId: 3, label: 'Chicken Breast', servings: 1, kcal: 165, proteinG: 34.5, carbsG: 0, fatG: 2.5 },
      { foodId: null, label: 'Rice', servings: 1, kcal: 130, proteinG: 3, carbsG: 28, fatG: 0.3 },
    ],
  },
  { id: 2, name: 'Pasta night', useCount: 20, lastUsedAt: daysAgo(0), items: [{ foodId: null, label: 'Pasta', servings: 1, kcal: 700, proteinG: 22, carbsG: 120, fatG: 12 }] },
  { id: 3, name: 'Empty', useCount: 0, lastUsedAt: null, items: [] },
];

test('saved meals: ranked by habit and protein density; low-protein meals left out', () => {
  const ranked = a.rankSavedMeals(MEALS, NOW);
  assert.deepEqual(ranked.map((m) => m.name), ['Chicken rice bowl'], 'pasta is 3 g protein per 100 kcal; an empty meal has none');
  assert.deepEqual(a.mealTotals(MEALS[0]!), { kcal: 295, proteinG: 37.5, carbsG: 28, fatG: 2.8 });
  assert.ok(a.savedMealScore(MEALS[0]!, NOW) > 0);
  assert.deepEqual(a.rankSavedMeals([], NOW), []);
});

test('protein-gap solver: saved meals at ½ or 1× next to foods', () => {
  // Only the meal: the gap is exactly one bowl.
  const only = a.proteinGapCombos({ proteinGapG: 37, kcalRemaining: 320, foods: [], savedMeals: MEALS, now: NOW });
  assert.equal(only.length, 1, 'one saved meal, listed once (½ or 1×, not both)');
  const m = only[0]!;
  assert.equal(m.kind, 'saved_meal');
  assert.equal(m.savedMealId, 1);
  assert.equal(m.scale, 1);
  assert.equal(m.label, 'Chicken rice bowl');
  assert.equal(m.fit, 'closes_gap');
  assert.equal(m.proteinG, 37.5);
  assert.equal(m.items.length, 2);
  assert.equal(m.items[1]!.foodId, null, 'custom ingredients carry no food id');

  const half = a.proteinGapCombos({ proteinGapG: 18, kcalRemaining: 200, foods: [], savedMeals: MEALS, now: NOW });
  assert.equal(half[0]!.scale, 0.5);
  assert.equal(half[0]!.label, '0.5× Chicken rice bowl');
  assert.equal(half[0]!.proteinG, 18.8);
  assert.equal(half[0]!.items[0]!.servings, 0.5);

  // Mixed with the library: the meal competes, food combos keep kind 'foods', at most 5 results, no duplicates.
  const mixed = a.proteinGapCombos({ proteinGapG: 37, kcalRemaining: 320, foods: FOODS, savedMeals: MEALS, now: NOW });
  assert.ok(mixed.length <= 5);
  assert.ok(mixed.some((c) => c.kind === 'saved_meal' && c.savedMealId === 1), JSON.stringify(mixed.map((c) => c.label)));
  assert.ok(mixed.filter((c) => c.kind === 'foods').every((c) => c.savedMealId === undefined && c.items.every((i) => typeof i.foodId === 'number')));
  assert.ok(!mixed.some((c) => c.label.includes('Pasta')));
  // Without saved meals the solver is unchanged.
  assert.ok(a.proteinGapCombos({ proteinGapG: 37, kcalRemaining: 320, foods: FOODS, now: NOW }).every((c) => c.kind === 'foods'));
});

const TARGETS = { proteinMin: 165, proteinTarget: 175, kcalTarget: 2000, lowKcalThreshold: 1700 };
const day = (date: string, kcal: number, proteinG: number, entries = 5) => ({ date, kcal, proteinG, entries });

test('nudges: protein gap with one-tap suggestions', () => {
  const n = a.nudges({ date: '2026-12-13', localHour: 12, totals: { kcal: 900, proteinG: 120 }, targets: TARGETS, previousDays: [], foods: FOODS, now: NOW });
  const gap = n.find((x) => x.id === 'protein-gap')!;
  assert.equal(gap.title, '55g protein left today');
  assert.ok(gap.suggestions!.length >= 1 && gap.suggestions!.length <= 3);
  assert.equal(gap.suggestions![0]!.name, 'Whey Protein Isolate');
  assert.ok(!n.some((x) => x.id === 'late-day-low-intake'), 'not late yet');
  const hit = a.nudges({ date: '2026-12-13', localHour: 21, totals: { kcal: 2000, proteinG: 180 }, targets: TARGETS, previousDays: [], foods: FOODS, now: NOW });
  assert.ok(hit.some((x) => x.id === 'protein-hit' && x.level === 'success'));
  assert.ok(!hit.some((x) => x.id === 'late-day-low-intake'));
});

test('nudges: late-day Mounjaro under-eating check', () => {
  const base = { date: '2026-12-13', targets: TARGETS, previousDays: [], foods: FOODS, now: NOW };
  // 17:00, 700 kcal (< 50% of 1700) → alert.
  const veryLow = a.nudges({ ...base, localHour: 17, totals: { kcal: 700, proteinG: 120 } });
  assert.equal(veryLow.find((x) => x.id === 'late-day-low-intake')?.level, 'alert');
  // 17:00, protein under 60% of the 165 g floor (99 g) → alert.
  const lowP = a.nudges({ ...base, localHour: 17, totals: { kcal: 1200, proteinG: 90 } });
  assert.equal(lowP.find((x) => x.id === 'late-day-low-intake')?.level, 'alert');
  // 17:00, 1200 kcal and 120 g: on track enough for the afternoon.
  assert.ok(!a.nudges({ ...base, localHour: 17, totals: { kcal: 1200, proteinG: 120 } }).some((x) => x.id === 'late-day-low-intake'));
  // 20:00 and still under 1700 kcal → warning.
  assert.equal(a.nudges({ ...base, localHour: 20, totals: { kcal: 1500, proteinG: 150 } }).find((x) => x.id === 'late-day-low-intake')?.level, 'warn');
  // Unknown hour: no late-day check.
  assert.ok(!a.nudges({ ...base, localHour: null, totals: { kcal: 0, proteinG: 0 } }).some((x) => x.id === 'late-day-low-intake'));
});

test('nudges: 2 of the last 3 days low → muscle-loss alert', () => {
  const base = { date: '2026-12-13', localHour: 9, totals: { kcal: 0, proteinG: 0 }, targets: TARGETS, foods: FOODS, now: NOW };
  const flagged = a.nudges({ ...base, previousDays: [day('2026-12-12', 1500, 170), day('2026-12-11', 2000, 150), day('2026-12-10', 2000, 180)] });
  const alert = flagged.find((x) => x.id === 'multi-day-under')!;
  assert.equal(alert.level, 'alert');
  assert.match(alert.title, /2 of the last 3 days/);
  assert.match(alert.message, /1 under 1,700 kcal, 1 under 165 g protein/);
  assert.equal(flagged[0]!.id, 'multi-day-under', 'shown first');
  // Only one low day → fine.
  assert.ok(!a.nudges({ ...base, previousDays: [day('2026-12-12', 1500, 170), day('2026-12-11', 2000, 170), day('2026-12-10', 2000, 180)] }).some((x) => x.id === 'multi-day-under'));
  // Days without entries don't count as low (not logged ≠ not eaten).
  assert.ok(!a.nudges({ ...base, previousDays: [day('2026-12-12', 0, 0, 0), day('2026-12-11', 0, 0, 0), day('2026-12-10', 1500, 100)] }).some((x) => x.id === 'multi-day-under'));
  // Older days are ignored.
  assert.ok(!a.nudges({ ...base, previousDays: [day('2026-12-09', 1000, 50), day('2026-12-08', 1000, 50)] }).some((x) => x.id === 'multi-day-under'));
  const check = a.multiDayCheck('2026-12-13', [day('2026-12-12', 1500, 100), day('2026-12-11', 1600, 100)], TARGETS);
  assert.deepEqual([check.checkedDays, check.underDays, check.lowKcalDays, check.lowProteinDays, check.flagged], [2, 2, 2, 2, true]);
});

test('nudges: shot window and supplements', () => {
  const n = a.nudges({
    date: '2026-12-13',
    localHour: 21,
    totals: { kcal: 2000, proteinG: 180 },
    targets: TARGETS,
    previousDays: [],
    foods: FOODS,
    now: NOW,
    daysSinceLastShot: 1,
    supplements: [
      { id: 1, name: 'Creatine', dose: '5 g', active: true, slots: [{ id: 11, label: 'AM', remindAfterHour: 18, taken: true }, { id: 12, label: 'PM', remindAfterHour: 18, taken: false }] },
      { id: 2, name: 'Magnesium', dose: '300 mg', active: true, slots: [{ id: 21, label: 'Daily', remindAfterHour: 20, taken: false }] },
      { id: 3, name: 'Vitamin D3', dose: null, active: true, slots: [{ id: 31, label: 'Daily', remindAfterHour: 22, taken: false }] },
      { id: 4, name: 'Old pill', dose: null, active: false, slots: [{ id: 41, label: 'Daily', remindAfterHour: 8, taken: false }] },
      { id: 5, name: 'Fish oil', dose: null, active: true, slots: [{ id: 51, label: 'Daily', remindAfterHour: null, taken: false }] },
    ],
  });
  assert.ok(n.some((x) => x.id === 'shot-window' && x.title === 'Mounjaro day 1'));
  const supp = n.filter((x) => x.id.startsWith('supplement:'));
  assert.deepEqual(
    supp.map((x) => [x.id, x.message]),
    [
      ['supplement:1:12', 'Creatine (5 g · PM) not ticked yet today.'],
      ['supplement:2:21', 'Magnesium (300 mg) not ticked yet today.'],
    ],
    'ticked, not-yet-due (22:00), archived and reminder-less slots stay quiet',
  );
});

test('nudges: without Mounjaro, no shot nudges and neutral under-eating wording', () => {
  const input = {
    date: '2026-12-13',
    localHour: 20,
    totals: { kcal: 600, proteinG: 40 },
    targets: TARGETS,
    previousDays: [day('2026-12-12', 1200, 80), day('2026-12-11', 1100, 70)],
    foods: FOODS,
    now: NOW,
    daysSinceLastShot: 1,
    hydration: { totalMl: 500, goalMl: 2500 },
  };
  const on = a.nudges(input);
  assert.ok(on.some((x) => x.id === 'shot-window'));
  assert.match(on.find((x) => x.id === 'multi-day-under')!.message, /Mounjaro/);
  const off = a.nudges({ ...input, onMounjaro: false });
  assert.ok(!off.some((x) => x.id === 'shot-window'));
  const multi = off.find((x) => x.id === 'multi-day-under')!;
  const late = off.find((x) => x.id === 'late-day-low-intake')!;
  assert.ok(multi && late, 'the calorie-safety nudges still fire');
  for (const x of off) assert.doesNotMatch(x.title + x.message, /Mounjaro|shot/i, x.id);
});

test('nudges: hydration reminder late in the day, earlier after a shot', () => {
  const base = { date: '2026-12-13', totals: { kcal: 2000, proteinG: 180 }, targets: TARGETS, previousDays: [], foods: FOODS, now: NOW };
  const has = (n: ReturnType<typeof a.nudges>) => n.find((x) => x.id === 'hydration');
  // 16:00, 1.2 of 2.5 L (under half) → a gentle info nudge.
  const low = has(a.nudges({ ...base, localHour: 16, hydration: { totalMl: 1200, goalMl: 2500 } }))!;
  assert.equal(low.level, 'info');
  assert.equal(low.title, '1.3 L to drink today');
  assert.match(low.message, / so far\. A glass/, 'the drinks card shows what comes after "so far."');
  assert.match(low.message, /1\.2 L of 2\.5 L so far/);
  // Half or more, before 16:00, unknown hour or no hydration data: nothing.
  assert.equal(has(a.nudges({ ...base, localHour: 20, hydration: { totalMl: 1250, goalMl: 2500 } })), undefined);
  assert.equal(has(a.nudges({ ...base, localHour: 15, hydration: { totalMl: 0, goalMl: 2500 } })), undefined);
  assert.equal(has(a.nudges({ ...base, localHour: null, hydration: { totalMl: 0, goalMl: 2500 } })), undefined);
  assert.equal(has(a.nudges({ ...base, localHour: 21 })), undefined);
  // Mounjaro day 0–2: from noon, under a third of the goal.
  const shot = has(a.nudges({ ...base, localHour: 12, daysSinceLastShot: 0, hydration: { totalMl: 800, goalMl: 2500 } }))!;
  assert.ok(shot);
  assert.match(shot.message, /Mounjaro day 0/);
  assert.equal(has(a.nudges({ ...base, localHour: 13, daysSinceLastShot: 2, hydration: { totalMl: 900, goalMl: 2500 } })), undefined, 'a third is enough at 13:00');
  assert.equal(has(a.nudges({ ...base, localHour: 12, daysSinceLastShot: 3, hydration: { totalMl: 0, goalMl: 2500 } })), undefined, 'day 3: back to the 16:00 rule');
  assert.equal(has(a.nudges({ ...base, localHour: 11, daysSinceLastShot: 1, hydration: { totalMl: 0, goalMl: 2500 } })), undefined, 'not before noon');
  assert.match(has(a.nudges({ ...base, localHour: 17, daysSinceLastShot: 1, hydration: { totalMl: 1000, goalMl: 2500 } }))!.message, /Mounjaro day 1/);
  // The helper on its own.
  assert.equal(a.hydrationNudge(18, { totalMl: 0, goalMl: 0 }), null);
  assert.equal(a.hydrationNudge(18, { totalMl: 3000, goalMl: 2500 }), null);
  assert.equal(a.hydrationNudge(18, { totalMl: 600, goalMl: 2500 })?.title, '1.9 L to drink today');
});

test('progressive overload: ready when every working set hits the top of the range', () => {
  const ex = { name: 'Chest Press Machine', targetSets: 3, repMin: 8, repMax: 12 };
  const set = (weightKg: number, reps: number, extra: Partial<{ isWarmup: boolean; completed: boolean }> = {}) => ({ weightKg, reps, isWarmup: false, completed: true, ...extra });
  const ready = a.progression(ex, [set(20, 10, { isWarmup: true }), set(40, 12), set(40, 12), set(40, 13)]);
  assert.equal(ready.readyToProgress, true);
  assert.equal(ready.incrementKg, 2.5);
  assert.equal(ready.topWeightKg, 40);
  assert.equal(ready.suggestedWeightKg, 42.5);
  assert.equal(ready.workingSets, 3, 'warm-up ignored');
  assert.match(ready.hint, /42\.5 kg/);

  const notYet = a.progression(ex, [set(40, 12), set(40, 11), set(40, 10)]);
  assert.equal(notYet.readyToProgress, false);
  assert.equal(notYet.suggestedWeightKg, 40);
  assert.match(notYet.hint, /12, 11, 10/);

  assert.equal(a.progression(ex, [set(40, 12), set(40, 12)]).readyToProgress, false, 'fewer than the target sets');
  assert.equal(a.progression(ex, [set(40, 12), set(40, 12), set(40, 12, { completed: false })]).readyToProgress, false, 'unfinished sets do not count');
  const first = a.progression(ex, null);
  assert.equal(first.readyToProgress, false);
  assert.equal(first.suggestedWeightKg, null);

  // +5 kg for the leg press; per-exercise override wins; settings change the defaults.
  const lp = a.progression({ name: 'Leg Press', targetSets: 3, repMin: 8, repMax: 12 }, [set(100, 12), set(100, 12), set(100, 12)]);
  assert.equal(lp.incrementKg, 5);
  assert.equal(lp.suggestedWeightKg, 105);
  assert.equal(a.defaultIncrement({ name: 'Leg Extension Machine', targetSets: 3, repMin: 10, repMax: 15 }), 2.5, 'isolation lower = small step');
  assert.equal(a.defaultIncrement({ name: 'Lat Pulldown', targetSets: 3, repMin: 8, repMax: 12, incrementKg: 4 }), 4);
  assert.equal(a.defaultIncrement({ name: 'Lat Pulldown', targetSets: 3, repMin: 8, repMax: 12 }, { upperKg: 1.25, lowerKg: 10 }), 1.25);
});

test('estimated 1RM (Epley): weight × (1 + reps/30), a single is the weight', () => {
  assert.equal(a.e1rm(100, 12), 140);
  assert.equal(a.e1rm(100, 1), 100);
  assert.equal(a.e1rm(42.5, 8), 53.83);
  assert.equal(a.e1rm(100, 30), 200);
  for (const [w, r] of [
    [null, 10],
    [100, null],
    [100, 0],
    [0, 10],
    [-5, 10],
    [Number.NaN, 10],
  ] as const) {
    assert.equal(a.e1rm(w, r), null, `${w} × ${r}`);
  }
});

test('session metrics: top weight, best e1RM and volume of done working sets only', () => {
  const set = (weightKg: number | null, reps: number | null, extra: Partial<{ isWarmup: boolean; completed: boolean }> = {}) => ({ weightKg, reps, isWarmup: false, completed: true, ...extra });
  const m = a.sessionMetrics([set(60, 10, { isWarmup: true }), set(100, 12), set(105, 6), set(100, 10), set(200, 5, { completed: false }), set(100, null)]);
  assert.equal(m.topWeightKg, 105);
  assert.equal(m.bestWeightKg, 105);
  assert.equal(m.bestE1rmKg, 140, '100 × 12 (140) beats 105 × 6 (126)');
  assert.equal(m.volumeKg, 100 * 12 + 105 * 6 + 100 * 10);
  assert.equal(m.workingSets, 3, 'warm-up, unchecked and rep-less sets ignored');
  assert.ok(a.isWorkingSet({ weightKg: 50, reps: 5 }), 'flags default to a done working set');
  assert.ok(!a.isWorkingSet({ weightKg: 50, reps: 0 }));

  const bw = a.sessionMetrics([set(null, 15), set(null, 12)]);
  assert.deepEqual([bw.topWeightKg, bw.bestE1rmKg, bw.volumeKg, bw.workingSets], [null, null, 0, 2], 'bodyweight: no load, still sets');
  assert.deepEqual(a.sessionMetrics([]), { topWeightKg: null, bestWeightKg: null, bestE1rmKg: null, volumeKg: 0, workingSets: 0 });
  assert.deepEqual(a.bests([set(80, 8), set(70, 15), set(90, 1, { isWarmup: true })]), { bestWeightKg: 80, bestE1rmKg: 105 }, '70 × 15 = 105 beats 80 × 8 = 101.33');
});

test('PR check: beats the best weight or the best estimated 1RM; no history, ties and warm-ups are no PR', () => {
  const base = { bestWeightKg: 100, bestE1rmKg: 140 };
  const heavier = a.prCheck({ weightKg: 102.5, reps: 5 }, base);
  assert.deepEqual([heavier.isPr, heavier.weightPr, heavier.e1rmPr], [true, true, false], '102.5 × 5 = 119.58 e1RM');
  const moreReps = a.prCheck({ weightKg: 100, reps: 13 }, base);
  assert.deepEqual([moreReps.isPr, moreReps.weightPr, moreReps.e1rmPr, moreReps.e1rmKg], [true, false, true, 143.33]);
  assert.equal(a.prCheck({ weightKg: 100, reps: 12 }, base).isPr, false, 'a tie is not a record');
  assert.equal(a.prCheck({ weightKg: 90, reps: 10 }, base).isPr, false);
  assert.equal(a.prCheck({ weightKg: 120, reps: 5, isWarmup: true }, base).isPr, false, 'warm-up');
  assert.equal(a.prCheck({ weightKg: 120, reps: 5, completed: false }, base).isPr, false, 'not done yet');
  assert.equal(a.prCheck({ weightKg: null, reps: 30 }, base).isPr, false, 'bodyweight');
  assert.equal(a.prCheck({ weightKg: 50, reps: 10 }, null).isPr, false, 'first time: sets the baseline');
  assert.equal(a.prCheck({ weightKg: 50, reps: 10 }, { bestWeightKg: null, bestE1rmKg: null }).isPr, false);
  // Only the weight is known (an earlier single has no other e1RM): a heavier set still counts.
  assert.equal(a.prCheck({ weightKg: 101, reps: 1 }, { bestWeightKg: 100, bestE1rmKg: null }).weightPr, true);
});

test('strength per lift: change over the window, new bests and lifts that are stuck', () => {
  const day = (n: number) => addDays('2026-10-01', n);
  const lift = (name: string, values: (number | null)[], reps = 8) => values.map((e1rmKg, i) => ({ name, date: day(i * 5), e1rmKg, reps: e1rmKg == null ? reps + i : reps }));
  const of = (list: any[], from = day(0)) => a.liftTrends(list, from)[0]!;

  const up = of(lift('Row', [50, 52, 51, 55, 54, 58]));
  assert.deepEqual([up.change, up.newBest, up.sinceBest, up.best], [{ from: 52, to: 58, pct: 12 }, true, 0, { value: 58, date: day(25) }]);
  // One bad day at the end is not a drop, and an equal best is not a new one.
  assert.equal(of(lift('Row', [50, 52, 51, 55, 58, 40])).change!.pct, 12);
  const stuck = of(lift('Press', [60, 62, 62, 61, 62, 60]));
  assert.deepEqual([stuck.change!.pct, stuck.newBest, stuck.sinceBest], [0, false, 4]);
  // Too little to compare, and the first time is no record.
  const once = of(lift('Curl', [20]));
  assert.deepEqual([once.change, once.newBest, once.sinceBest], [null, false, 0]);
  assert.deepEqual(of(lift('Curl', [20, 22])).change, { from: 20, to: 22, pct: 10 });
  // Bodyweight counts reps; once weight is added, only the weighted workouts count.
  const bw = of(lift('Pull-up', [null, null, null]));
  assert.deepEqual([bw.unit, bw.points.map((p) => p.value)], ['reps', [8, 9, 10]]);
  assert.deepEqual(of(lift('Dip', [null, 30, 33])).points.map((p) => p.value), [30, 33]);
  // The best counts from before the window too; names differ only in case; not done in the window: left out.
  const old = of(lift('Squat', [100, 80, 85]), day(3));
  assert.deepEqual([old.points.length, old.best.value, old.newBest, old.sinceBest], [2, 100, false, 2]);
  assert.equal(a.liftTrends([...lift('squat', [80]), ...lift('Squat', [85])], day(0)).length, 1);
  assert.deepEqual(a.liftTrends(lift('Squat', [80]), day(9)), []);
});

test('next workout alternates A/B', () => {
  const ts = [
    { id: 1, code: 'A', name: 'Workout A', sortOrder: 0, active: true },
    { id: 2, code: 'B', name: 'Workout B', sortOrder: 1, active: true },
  ];
  assert.equal(a.nextTemplate(ts, null)!.code, 'A');
  assert.equal(a.nextTemplate(ts, { templateId: 1, templateCode: 'A' })!.code, 'B');
  assert.equal(a.nextTemplate(ts, { templateId: 2, templateCode: 'B' })!.code, 'A');
  assert.equal(a.nextTemplate(ts, { templateId: null, templateCode: 'a' })!.code, 'B', 'by code when the template was deleted');
  assert.equal(a.nextTemplate(ts, { templateId: null, templateCode: 'Free' })!.code, 'A');
  assert.equal(a.nextTemplate([...ts, { id: 3, code: 'C', name: 'C', sortOrder: 2, active: true }], { templateId: 2, templateCode: 'B' })!.code, 'C');
  assert.equal(a.nextTemplate([{ ...ts[0]!, active: false }, ts[1]!], null)!.code, 'B');
  assert.equal(a.nextTemplate([], null), null);
});

test('Mounjaro day counter and shot-day correlation', () => {
  const shots = ['2026-12-01', '2026-12-08'];
  assert.equal(a.daysSinceShot(shots, '2026-12-08'), 0);
  assert.equal(a.daysSinceShot(shots, '2026-12-13'), 5);
  assert.equal(a.daysSinceShot(shots, '2026-12-05'), 4);
  assert.equal(a.daysSinceShot(shots, '2026-11-30'), null);
  assert.equal(a.daysSinceShot([], '2026-12-13'), null);

  const c = a.shotDayCorrelation(shots, [
    day('2026-12-01', 1400, 140),
    day('2026-12-08', 1600, 160),
    day('2026-12-02', 1800, 170),
    day('2026-12-09', 2000, 180),
    day('2026-12-03', 0, 0, 0),
    day('2026-11-28', 2500, 200),
  ]);
  assert.equal(c.length, 7);
  assert.deepEqual(c[0], { day: 0, label: 'Day 0', days: 2, avgKcal: 1500, avgProteinG: 150 });
  assert.deepEqual(c[1], { day: 1, label: 'Day 1', days: 2, avgKcal: 1900, avgProteinG: 175 });
  assert.equal(c[2]!.days, 0, 'unlogged day ignored');
  assert.equal(c[2]!.avgKcal, null);
});

test('weekly check-in: food and steps of a day that is not over stay out of the averages', () => {
  const input = {
    date: '2026-12-13',
    openDay: '2026-12-13',
    metrics: [{ date: '2026-12-13', weightKg: 80, waistCm: null, steps: 900 }, { date: '2026-12-12', weightKg: 81, waistCm: null, steps: 9000 }],
    intake: [day('2026-12-13', 400, 30), day('2026-12-12', 2000, 170)],
    workoutDates: ['2026-12-13'],
    proteinMin: 165,
    workoutsPerWeek: 3,
    baselineWaistCm: null,
  };
  const c = a.weeklyCheckin(input).current;
  assert.deepEqual([c.avgKcal, c.avgProteinG, c.daysLogged, c.proteinFloorDays, c.avgSteps], [2000, 170, 1, 1, 9000]);
  assert.deepEqual([c.avgWeightKg, c.workouts], [80.5, 1], 'the weigh-in and the workout do count');
  assert.equal(a.weeklyCheckin({ ...input, openDay: '2026-12-20' }).current.daysLogged, 2);
});

test('check-in weeks: the newest eight, or the weeks around an older one', () => {
  const newest = a.checkinWeekEnds('2026-12-13', '2026-12-13');
  assert.deepEqual([newest.length, newest[0], newest[7]], [8, '2026-10-25', '2026-12-13']);
  assert.deepEqual(a.checkinWeekEnds('2026-11-01', '2026-12-13'), newest, 'six weeks back: still the same weeks');
  const older = a.checkinWeekEnds('2026-06-07', '2026-12-13');
  assert.equal(older[4], '2026-06-07');
  assert.equal(a.checkinWeekEnds('2026-12-20', '2026-12-13')[7], '2026-12-20', 'a day ahead');
});

test('weight pace: the slope of four weeks, and how far the target range is', () => {
  const at = (n: number, kg: number) => ({ date: addDays('2026-12-13', -n), weightKg: kg });
  const losing = Array.from({ length: 28 }, (_, i) => at(27 - i, 90 - i / 14 + (i % 2 ? 0.3 : -0.3)));
  const p = a.weightPace(losing, '2026-12-13', { min: 82, max: 85 })!;
  assert.ok(Math.abs(p.kgPerWeek + 0.5) < 0.03, String(p.kgPerWeek));
  assert.equal(p.toGoKg, -3.3);
  assert.ok(p.weeksToGo === 6 || p.weeksToGo === 7, String(p.weeksToGo));
  assert.equal(a.weightPace(losing, '2026-12-13', { min: 86, max: 90 })!.toGoKg, 0);
  assert.equal(a.weightPace(losing, '2026-12-13', { min: 92, max: 95 })!.weeksToGo, null, 'moving away from it');
  assert.equal(a.weightPace(losing.slice(-10), '2026-12-13', { min: 82, max: 85 }), null, 'too short');
  assert.equal(a.weightPace([at(27, 90), at(20, 89), at(0, 88)], '2026-12-13', { min: 82, max: 85 }), null, 'too few weigh-ins');
});

test('calories used a day: what was eaten plus what the weight gave up', () => {
  const day = '2026-12-13';
  const at = (n: number, kg: number) => ({ date: addDays(day, -n), weightKg: kg });
  // Half a kilo a week down on 2,000 kcal: 550 a day more used than eaten.
  const losing = Array.from({ length: 28 }, (_, i) => at(27 - i, 90 - i / 14 + (i % 2 ? 0.3 : -0.3)));
  const food = Array.from({ length: 28 }, (_, i) => ({ date: addDays(day, i - 27), kcal: i % 2 ? 1900 : 2100 }));
  const e = a.energyUse(losing, food, day, day)!;
  assert.equal(e.kcal, 2550);
  assert.equal(e.avgKcal, 2004, '27 days: today is not over');
  assert.equal(e.daysLogged, 27);
  assert.equal(e.weighIns, 28);
  assert.ok(e.margin >= 150 && e.margin <= 200, String(e.margin));
  // Gaining on the same food: less used than eaten.
  assert.ok(a.energyUse(losing.map((w) => ({ ...w, weightKg: 180 - w.weightKg })), food, day, day)!.kcal < 1500);
  // A forgotten evening does not pull the average down.
  const half = a.energyUse(losing, food.map((f, i) => (i === 5 ? { ...f, kcal: 400 } : f)), day, day)!;
  assert.equal(half.halfDays, 1);
  assert.ok(Math.abs(half.kcal - e.kcal) <= 50);
  // Too little to go on: no number at all.
  assert.equal(a.energyUse(losing, food.slice(-10), day, day), null, 'few logged days');
  assert.equal(a.energyUse(losing, food.filter((_, i) => i % 3), day, day), null, 'a third of the days missing');
  assert.equal(a.energyUse(losing.slice(-4), food, day, day), null, 'few weigh-ins');
  assert.equal(a.energyUse(losing.map((w, i) => ({ ...w, weightKg: w.weightKg! + (i % 5) * 1.2 })), food, day, day), null, 'weight jumps around');
  assert.equal(a.energyUse([], [], day, day), null);
});

test('weekly check-in compares this week with the last', () => {
  const metrics = [];
  for (let i = 0; i < 14; i++) {
    const date = addDays('2026-12-13', -i);
    metrics.push({ date, weightKg: i < 7 ? 113 : 114, waistCm: i === 0 ? 117 : i === 9 ? 119 : null, steps: i < 7 ? 4500 : 3500 });
  }
  const intake = [];
  for (let i = 0; i < 14; i++) intake.push(day(addDays('2026-12-13', -i), i < 7 ? 2000 : 1800, i < 7 ? (i < 5 ? 170 : 150) : 140));
  const r = a.weeklyCheckin({
    date: '2026-12-13',
    metrics,
    intake,
    workoutDates: ['2026-12-08', '2026-12-10', '2026-12-12', '2026-12-03'],
    proteinMin: 165,
    workoutsPerWeek: 3,
    baselineWaistCm: 120,
  });
  assert.equal(r.current.from, '2026-12-07');
  assert.equal(r.previous.to, '2026-12-06');
  assert.equal(r.current.avgWeightKg, 113);
  assert.equal(r.previous.avgWeightKg, 114);
  assert.equal(r.deltas.avgWeightKg, -1);
  assert.equal(r.current.proteinFloorDays, 5);
  assert.equal(r.current.daysLogged, 7);
  assert.equal(r.current.workouts, 3);
  assert.equal(r.previous.workouts, 1);
  assert.equal(r.current.avgSteps, 4500);
  assert.equal(r.deltas.avgSteps, 1000);
  assert.equal(r.deltas.avgKcal, 200);
  assert.equal(r.current.latestWaistCm, 117);
  assert.equal(r.deltas.waistCm, -2, 'against the last measurement before this week');
  assert.equal(r.deltas.waistVsBaselineCm, -3);
  assert.ok(r.highlights.some((h) => h.includes('down 1.0 kg')));
  assert.ok(r.highlights.some((h) => h === '3 / 3 workouts'));
  const steady = metrics.map((m, i) => ({ ...m, weightKg: i < 7 ? 113.02 : 113, waistCm: i === 0 || i === 9 ? 117 : null }));
  const same = a.weeklyCheckin({ date: '2026-12-13', metrics: steady, intake, workoutDates: [], proteinMin: 165, workoutsPerWeek: 3, baselineWaistCm: 120 }).highlights;
  assert.ok(same.includes('7-day average weight the same') && same.includes('Waist the same'), 'not "down 0.0 kg"');
});
