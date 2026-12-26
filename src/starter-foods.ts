/**
 * Common foods to fill an empty library with, so the first day isn't spent typing labels. Typical values for one
 * serving, rounded: a starting point that can be changed in the library, not a food composition table.
 * [name, category, serving label, grams, kcal, protein, carbs, fat]
 */
import { createFood, listFoods, type Food, FOOD_CATEGORIES } from './food.ts';
import { tx } from './db.ts';
import { badRequest } from './http.ts';

type Row = [string, (typeof FOOD_CATEGORIES)[number], string, number, number, number, number, number];

const ROWS: Row[] = [
  ['Skyr, plain', 'dairy', '250 g', 250, 155, 27, 10, 0.5],
  ['Low-fat quark', 'dairy', '250 g', 250, 138, 22, 10, 0.3],
  ['Cottage cheese', 'dairy', '200 g', 200, 190, 24, 6, 8],
  ['Semi-skimmed milk', 'dairy', '250 ml', 250, 118, 8.5, 12, 3.8],
  ['Gouda cheese', 'dairy', '1 slice (25 g)', 25, 92, 6, 0, 7.6],
  ['Eggs', 'dairy', '2 eggs', 100, 143, 12.6, 0.7, 9.5],
  ['Chicken breast, cooked', 'meat_protein', '150 g', 150, 248, 46.5, 0, 5.4],
  ['Lean beef mince, raw', 'meat_protein', '125 g', 125, 164, 26.8, 0, 6.1],
  ['Turkey slices', 'meat_protein', '50 g', 50, 53, 10, 1, 1],
  ['Salmon fillet, raw', 'meat_protein', '125 g', 125, 260, 25, 0, 16.8],
  ['Tuna in water', 'meat_protein', '1 tin, drained (110 g)', 110, 128, 28, 0, 0.9],
  ['Prawns, cooked', 'meat_protein', '100 g', 100, 99, 24, 0.2, 0.3],
  ['Tofu', 'meat_protein', '150 g', 150, 195, 19.5, 3, 12],
  ['Rolled oats', 'pantry', '50 g', 50, 188, 6.6, 30, 3.3],
  ['Wholemeal bread', 'pantry', '2 slices', 70, 168, 7, 28, 1.9],
  ['Rice, cooked', 'pantry', '200 g', 200, 260, 5.4, 56, 0.6],
  ['Pasta, cooked', 'pantry', '200 g', 200, 316, 11.6, 62, 1.8],
  ['Potatoes, boiled', 'produce', '200 g', 200, 172, 3.8, 38, 0.2],
  ['Lentils, cooked', 'pantry', '150 g', 150, 174, 13.5, 25, 0.6],
  ['Chickpeas, tinned', 'pantry', '100 g', 100, 130, 7, 18, 2.5],
  ['Peanut butter', 'pantry', '20 g', 20, 118, 5, 3, 10],
  ['Almonds', 'pantry', '25 g', 25, 145, 5.3, 2.3, 12.5],
  ['Olive oil', 'pantry', '1 tbsp (10 g)', 10, 90, 0, 0, 10],
  ['Banana', 'produce', '1 banana', 120, 107, 1.3, 25, 0.4],
  ['Apple', 'produce', '1 apple', 150, 78, 0.4, 18, 0.3],
  ['Berries', 'produce', '100 g', 100, 45, 1, 9, 0.3],
  ['Avocado', 'produce', 'half', 70, 112, 1.4, 1.3, 10.3],
  ['Broccoli', 'produce', '200 g', 200, 68, 5.6, 8.8, 0.8],
  ['Whey protein', 'supplements', '1 scoop (30 g)', 30, 115, 24, 2, 1.5],
];

export const STARTER_FOODS = ROWS.map(([name, category, servingLabel, servingGrams, kcal, proteinG, carbsG, fatG]) => ({ name, category, servingLabel, servingGrams, kcal, proteinG, carbsG, fatG }));

/** The list, each with whether the library already has a food of that name. */
export function starterFoods() {
  const have = new Set(listFoods().map((f) => f.name.toLowerCase()));
  return STARTER_FOODS.map((f) => ({ ...f, inLibrary: have.has(f.name.toLowerCase()) }));
}

/** Adds the picked ones to the library; those already there are left as they are. */
export function addStarterFoods(names: unknown): { added: Food[] } {
  if (!Array.isArray(names) || !names.length) throw badRequest('names must be a non-empty list');
  const wanted = new Set(names.map(String));
  for (const n of wanted) if (!STARTER_FOODS.some((f) => f.name === n)) throw badRequest(`"${n.slice(0, 60)}" is not one of the common foods`);
  return tx(() => ({ added: starterFoods().filter((f) => wanted.has(f.name) && !f.inLibrary).map(({ inLibrary: _have, ...f }) => createFood(f)) }));
}
