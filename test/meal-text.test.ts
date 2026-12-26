/** Reading a meal in words: amounts, several foods in one line, plurals and typos, against your own library. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { amountWords, hasAll, parseMeal, servingsFor } = (await import('../static/js/meal-text.js' as string)) as any;

const foods = (
  [
    ['Skyr naturel', '200 g', 200], ['Whey shake', '1 scoop (30 g)', 30], ['Chicken breast', '150 g', 150], ['Cooked rice', '150 g', 150], ['Eggs', '2 eggs', 110], ['Banana', '1 banana', 120],
    ['Wholegrain bread', '1 slice', 35], ['Semi-skimmed milk', '1 glass (250 ml)', null], ['Peanut butter', '20 g', 20], ['Mac and cheese', '1 bowl', null], ['7 up', '1 can', 330], ['Crème fraîche', '1 tbsp', null],
    ['Rice cakes', '2 pieces', 15], ['Chocolate milk', '250 ml', 250],
  ] as [string, string, number | null][]
).map(([name, servingLabel, servingGrams], i) => ({ id: i + 1, name, servingLabel, servingGrams }));
const meals = [{ id: 1, name: 'Skyr bowl' }, { id: 2, name: 'Chicken rice bowl' }];

/** "Eggs 1.5 | ?croissant": the first guess per food with its servings. */
const read = (text: string) =>
  parseMeal(text, { foods, meals })
    .map((x: any) => {
      const it = x.options[0];
      return !it ? `?${x.text}` : it.kind === 'meal' ? it.name : `${it.name} ${servingsFor(it.food, x.amount).servings}`;
    })
    .join(' | ');

test('a whole meal in one line, with commas, "and", new lines or nothing in between', () => {
  const all = 'Eggs 1 | Skyr naturel 1 | Banana 1';
  for (const s of ['2 eggs, 200 g skyr and a banana', '2 eggs 200 grams skyr banana', '2 eggs\n200g skyr\nbanana', '2 eggs + skyr 200 g + 1 banana', 'two eggs, skyr, 200 g, one banana', 'twee eggs en 200 gram skyr met een banana']) assert.equal(read(s), all, s);
  assert.equal(read('chicken with rice'), 'Chicken breast 1 | Cooked rice 1');
  assert.equal(read('2 slices of bread with peanut butter and a glass of milk'), 'Wholegrain bread 2 | Peanut butter 1 | Semi-skimmed milk 1');
});

test('amounts: pieces, weight, volume, fractions and decimals', () => {
  for (const [s, want] of [
    ['3 eggs', 'Eggs 1.5'], ['half a banana', 'Banana 0.5'], ['1½ bananas', 'Banana 1.5'], ['1 1/2 banana', 'Banana 1.5'], ['1,5 slices bread', 'Wholegrain bread 1.5'], ['2x 150 g chicken', 'Chicken breast 2'],
    ['skyr 250g', 'Skyr naturel 1.25'], ['0.5 l milk', 'Semi-skimmed milk 2'], ['1 kg skyr', 'Skyr naturel 5'], ['2 scoops whey', 'Whey shake 2'], ['200 skyr', 'Skyr naturel 1'], ['2 skyr', 'Skyr naturel 2'],
  ]) assert.equal(read(s!), want, s);
  const cream = parseMeal('200 g creme fraiche', { foods })[0];
  assert.deepEqual(servingsFor(cream.options[0].food, cream.amount), { servings: 1, known: false }, 'no weight known: says so instead of guessing');
  assert.deepEqual(servingsFor(foods[0], null), { servings: 1, known: true });
});

test('names: plurals, typos, several candidates, names with a number or "and", saved meals', () => {
  assert.equal(read('chiken brest'), 'Chicken breast 1');
  assert.equal(read('mac and cheese'), 'Mac and cheese 1');
  assert.equal(read('7 up'), '7 up 1');
  // A number at the end belongs to the name when there is a name with it.
  const lunches = [3, 12, 1, 2].map((n) => ({ id: n, name: `Lunch ${n} tuna` }));
  const first = (text: string) => parseMeal(text, { foods, meals: lunches }).map((x: any) => x.options[0]?.name);
  assert.deepEqual(first('lunch 1'), ['Lunch 1 tuna']);
  assert.deepEqual(first('lunch 2, 2 eggs'), ['Lunch 2 tuna', 'Eggs']);
  assert.equal(read('eggs 3'), 'Eggs 1.5', 'otherwise it is an amount');
  assert.equal(read('7 eggs'), 'Eggs 3.5');
  assert.equal(read('skyr bowl'), 'Skyr bowl');
  assert.equal(read('chicken rice bowl and a banana'), 'Chicken rice bowl | Banana 1');
  assert.deepEqual(parseMeal('milk', { foods })[0].options.map((o: any) => o.name), ['Semi-skimmed milk', 'Chocolate milk']);
});

test('what is not in the library stays, and is never swapped for something else', () => {
  assert.equal(read('2 eggs and a croissant'), 'Eggs 1 | ?croissant');
  assert.equal(read('chocolate croissant'), '?chocolate croissant');
  assert.equal(read('whey shake croissant'), 'Whey shake 1 | ?croissant');
  for (const s of ['', '  ', ',', '2', 'and']) assert.ok(parseMeal(s, { foods }).every((x: any) => !x.options.length), s);
  assert.ok(parseMeal('skyr croissant '.repeat(30), { foods, meals }).length >= 1);
});

test('amounts in words', () => {
  const food = (servingLabel: string) => ({ servingLabel });
  for (const [label, n, amount, want] of [
    ['2 eggs', 1.5, null, '3 eggs'], ['250 g', 2, null, '500 g'], ['1 banana', 1, null, '1 banana'], ['1 banana', 2, null, '2 × banana'], ['1 scoop (30 g)', 2, null, '2 × scoop (30 g)'], ['bowl', 2, null, '2 × bowl'],
    ['30 g (1 scoop)', 2, null, '2 × 30 g (1 scoop)'], ['200 g', 1.25, { n: 250, unit: 'g' }, '250 g'], ['200 g', 5, { n: 1000, unit: 'g' }, '1 kg'],
  ] as [string, number, any, string][]) assert.equal(amountWords(food(label), n, amount), want);
});

test('searching a name: accents and the order of the words do not matter', () => {
  for (const [name, typed] of [['Plátano', 'platano'], ['Crème fraîche', 'creme fr'], ['Vanilla skyr', 'skyr van'], ['Jamón serrano', 'JAMÓN'], ['Eggs', ' eg ']] as const) assert.ok(hasAll(name, typed), typed);
  assert.ok(!hasAll('Vanilla skyr', 'skyr natural'));
});
