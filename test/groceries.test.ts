/** The Shop page's grocery knowledge: reading a list, aisles, where things go at home, packs. */
import assert from 'node:assert/strict';
import test from 'node:test';

const { AISLES, guessGrocery, packs, parseList } = (await import('../static/js/groceries.js' as string)) as any;
const { SHOPPING_CATEGORIES } = await import('../src/shopping.ts');

test('a typed or pasted shopping list: items, amounts, "and", bullets and doubles', () => {
  const read = (t: string) => parseList(t).map((x: any) => (x.quantity ? `${x.quantity}|${x.name}` : x.name));
  assert.deepEqual(read('skyr x2, 500 g chicken, bananas'), ['2×|Skyr', '500 g|Chicken', 'Bananas']);
  assert.deepEqual(read('6 eggs'), ['6×|Eggs']);
  assert.deepEqual(read('2 packs of rice, 1,5 l milk and 2x 400g tomatoes'), ['2 packs|Rice', '1,5 l|Milk', '2 × 400 g|Tomatoes']);
  assert.deepEqual(read('- Skyr\n- [ ] Broccoli 2 stuks\n• melk 1 liter\n'), ['Skyr', '2 stuks|Broccoli', '1 liter|Melk']);
  assert.deepEqual(read('salt and pepper'), ['Salt and pepper'], 'one thing without a list around it');
  assert.deepEqual(read('eggs, skyr and rice'), ['Eggs', 'Skyr', 'Rice']);
  assert.deepEqual(read('eggs, skyr, and rice'), ['Eggs', 'Skyr', 'Rice']);
  assert.deepEqual(read('milk, Milk 2x'), ['2×|Milk'], 'twice is once');
  assert.deepEqual(read('0% quark, 100% peanut butter, 7up, omega-3, vitamin B12'), ['0% quark', '100% peanut butter', '7up', 'Omega-3', 'Vitamin B12'], 'a number in a name stays');
  assert.deepEqual(read(' , ;\n'), []);
  assert.equal(parseList('x'.repeat(300))[0].name.length, 120);
});

test('aisle, place at home and how long it keeps; your own foods win', () => {
  const at = (n: string) => { const g = guessGrocery(n); return `${g.aisle} ${g.place} ${g.days ?? '-'}`; };
  assert.equal(at('Bananas'), 'produce cupboard 5');
  assert.equal(at('tomatoes'), 'produce fridge 6');
  assert.equal(at('Chicken breast'), 'meat_protein fridge 2');
  assert.equal(at('Kipfilet'), 'meat_protein fridge 2');
  assert.equal(at('Halfvolle melk'), 'dairy fridge 6');
  assert.equal(at('Volkorenbrood'), 'pantry cupboard 4');
  assert.equal(at('Frozen spinach'), 'pantry freezer -');
  assert.equal(at('Sweet potatoes'), 'produce cupboard 21');
  assert.equal(at('Peanut butter'), 'pantry cupboard -', 'not with the butter');
  assert.equal(at('Chicken stock'), 'pantry cupboard -', 'not with the chicken');
  assert.equal(at('Fish oil'), 'supplements cupboard -');
  assert.equal(at('Champagne'), 'pantry cupboard -', 'ham inside another word is not ham');
  assert.equal(at('Something new'), 'pantry cupboard -');
  assert.equal(guessGrocery('Toilet paper').food, false);
  assert.equal(guessGrocery('Rice').food, true);
  assert.deepEqual(guessGrocery('Oat drink', { 'oat drink': 'dairy' }), { aisle: 'dairy', place: 'fridge', days: null, food: true });
  assert.equal(guessGrocery('constructor').aisle, 'pantry');
  assert.deepEqual(AISLES.map((a: any) => a.value).sort(), [...SHOPPING_CATEGORIES].sort(), 'every aisle the server knows');
});

test('an amount on the list becomes packs in the pantry', () => {
  const p = (q: string) => { const r = packs(q); return `${r.count}|${r.size}`; };
  assert.deepEqual(['2×', '2 × 500 g', '3 packs', '4', '1 kg', '', '6 eggs', '0'].map(p), ['2|', '2|500 g', '3|', '4|', '1|1 kg', '1|', '1|6 eggs', '1|0']);
});
