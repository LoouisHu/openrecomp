/** The shopping list: by aisle, with one-tap generation from staples, frequent foods or saved meals. */
import { all, get, run, toApi, tx } from './db.ts';
import { listSavedMeals } from './food.ts';
import { badRequest, bool, has, int, notFound, oneOf, str } from './http.ts';
import { addDays, localDay, nowIso } from './time.ts';

export const SHOPPING_CATEGORIES = ['meat_protein', 'dairy', 'produce', 'pantry', 'supplements'] as const;
export type ShoppingItem = {
  id: number;
  name: string;
  category: (typeof SHOPPING_CATEGORIES)[number];
  quantity: string;
  checked: boolean;
  sourceFoodId: number | null;
  isDefaultStaple: boolean;
  sortOrder: number;
  createdAt: string;
};

const CATEGORY_LABELS: Record<ShoppingItem['category'], string> = {
  meat_protein: 'Meat & protein',
  dairy: 'Dairy & eggs',
  produce: 'Produce',
  pantry: 'Pantry',
  supplements: 'Supplements',
};

export function listShopping() {
  const items = all('SELECT * FROM shopping_items ORDER BY checked, sort_order, id').map((r) => toApi<ShoppingItem>(r));
  return {
    items,
    groups: SHOPPING_CATEGORIES.map((c) => ({ category: c, label: CATEGORY_LABELS[c], items: items.filter((i) => i.category === c) })).filter((g) => g.items.length),
    remaining: items.filter((i) => !i.checked).length,
  };
}

/** What your own foods say about the aisle: names (lower case) from the library and the pantry → category. For the Shop page's guesses. */
export function knownAisles(): Record<string, ShoppingItem['category']> {
  const rows = all<{ name: string; category: string }>("SELECT name, category FROM foods WHERE category != 'other' UNION ALL SELECT name, category FROM pantry_items");
  return Object.fromEntries(rows.map((r) => [r.name.toLowerCase(), shoppingCategory(r.category)]));
}

export function getItem(id: number): ShoppingItem {
  const r = get('SELECT * FROM shopping_items WHERE id = ?', id);
  if (!r) throw notFound('no such shopping item');
  return toApi<ShoppingItem>(r);
}

function nextOrder(): number {
  return Number(get<{ n: number | null }>('SELECT MAX(sort_order) AS n FROM shopping_items')?.n ?? -1) + 1;
}

/** Add an item; an item with the same name is reused (and unchecked) instead of duplicated. */
export function addItem(body: Record<string, unknown>, extra: { sourceFoodId?: number | null; isDefaultStaple?: boolean } = {}): { item: ShoppingItem; added: boolean } {
  const name = str(body.name, 'name', 120, true);
  const category = has(body, 'category') ? oneOf(body.category, 'category', SHOPPING_CATEGORIES) : 'pantry';
  const quantity = str(body.quantity, 'quantity', 60);
  const existing = get<{ id: number; checked: number }>('SELECT id, checked FROM shopping_items WHERE name = ? COLLATE NOCASE', name);
  if (existing) {
    run('UPDATE shopping_items SET checked = 0, quantity = CASE WHEN ? != \'\' THEN ? ELSE quantity END WHERE id = ?', quantity, quantity, existing.id);
    return { item: getItem(existing.id), added: existing.checked === 1 };
  }
  const { lastInsertRowid } = run(
    'INSERT INTO shopping_items (name, category, quantity, checked, source_food_id, is_default_staple, sort_order, created_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)',
    name,
    category,
    quantity,
    extra.sourceFoodId ?? null,
    extra.isDefaultStaple ? 1 : 0,
    nextOrder(),
    nowIso(),
  );
  return { item: getItem(lastInsertRowid), added: true };
}

export function updateItem(id: number, body: Record<string, unknown>): ShoppingItem {
  getItem(id);
  if (has(body, 'name')) run('UPDATE shopping_items SET name = ? WHERE id = ?', str(body.name, 'name', 120, true), id);
  if (has(body, 'category')) run('UPDATE shopping_items SET category = ? WHERE id = ?', oneOf(body.category, 'category', SHOPPING_CATEGORIES), id);
  if (has(body, 'quantity')) run('UPDATE shopping_items SET quantity = ? WHERE id = ?', str(body.quantity, 'quantity', 60), id);
  if (has(body, 'checked')) run('UPDATE shopping_items SET checked = ? WHERE id = ?', bool(body.checked, 'checked') ? 1 : 0, id);
  if (has(body, 'sortOrder')) run('UPDATE shopping_items SET sort_order = ? WHERE id = ?', int(body.sortOrder, 'sortOrder', { min: 0, max: 100_000 }), id);
  return getItem(id);
}

export function deleteItem(id: number): void {
  if (!run('DELETE FROM shopping_items WHERE id = ?', id).changes) throw notFound('no such shopping item');
}

export function clearChecked(): { removed: number } {
  return { removed: run('DELETE FROM shopping_items WHERE checked = 1').changes };
}

/**
 * Fill the list from:
 * - "staples": foods you starred as staples in the library (nothing if you starred none);
 * - "frequent": the foods you logged most often in the last 14 days (`limit`, default 10);
 * - "saved_meals": the foods in the given saved meals (`savedMealIds`, default: all).
 * `sources` may list several. With `skipAtHome`, what is in the pantry (and not past its date) is left out and named
 * in `atHome`.
 */
export function generate(body: Record<string, unknown>) {
  const raw = body.sources ?? body.source ?? 'staples';
  const sources = (Array.isArray(raw) ? raw : [raw]).map((s) => oneOf(s, 'source', ['staples', 'frequent', 'saved_meals'] as const));
  if (!sources.length) throw badRequest('source is required');
  const limit = has(body, 'limit') ? int(body.limit, 'limit', { min: 1, max: 50 }) : 10;
  type Want = { name: string; category: string; foodId: number | null; staple: boolean };
  const wants: Want[] = [];
  for (const source of sources) {
    if (source === 'staples') {
      const staples = all<{ id: number; name: string; category: string }>('SELECT id, name, category FROM foods WHERE is_staple = 1 ORDER BY name');
      for (const f of staples) wants.push({ name: f.name, category: f.category, foodId: f.id, staple: true });
    } else if (source === 'frequent') {
      const rows = all<{ id: number; name: string; category: string }>(
        `SELECT f.id, f.name, f.category FROM food_logs l JOIN foods f ON f.id = l.food_id
         WHERE l.log_date >= ? GROUP BY f.id ORDER BY COUNT(*) DESC, f.name LIMIT ?`,
        addDays(localDay(), -14),
        limit,
      );
      for (const f of rows) wants.push({ name: f.name, category: f.category, foodId: f.id, staple: false });
    } else {
      const ids = Array.isArray(body.savedMealIds) ? new Set(body.savedMealIds.map(Number)) : null;
      for (const meal of listSavedMeals().filter((m) => !ids || ids.has(m.id))) {
        for (const it of meal.items) {
          const food = it.foodId != null ? get<{ category: string }>('SELECT category FROM foods WHERE id = ?', it.foodId) : undefined;
          wants.push({ name: it.label, category: food?.category ?? 'pantry', foodId: it.foodId, staple: false });
        }
      }
    }
  }
  const home = has(body, 'skipAtHome') && bool(body.skipAtHome, 'skipAtHome') ? atHome() : null;
  const added: ShoppingItem[] = [];
  const skipped: string[] = [];
  tx(() => {
    const seen = new Set<string>();
    for (const w of wants) {
      const key = w.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (home?.has(sameFood(w.name))) {
        skipped.push(w.name);
        continue;
      }
      const r = addItem({ name: w.name, category: shoppingCategory(w.category) }, { sourceFoodId: w.foodId, isDefaultStaple: w.staple });
      if (r.added) added.push(r.item);
    }
  });
  return { added: added.length, addedItems: added, ...(home ? { atHome: skipped } : {}), ...listShopping() };
}

/** "Chicken breasts" and "chicken breast" are the same food; "rice" and "rice cakes" are not. */
export const sameFood = (name: string): string =>
  name
    .toLowerCase()
    .split(/[^\p{L}\p{N}%]+/u)
    .filter(Boolean)
    .map((w) => (w.length > 3 ? w.replace(/(?<=o)es$|(?<!s)s$/, '') : w))
    .sort()
    .join(' ');

function atHome(): Set<string> {
  return new Set(all<{ name: string }>('SELECT name FROM pantry_items WHERE expires_on IS NULL OR expires_on >= ?', localDay()).map((r) => sameFood(r.name)));
}

export type ShoppingCategory = 'meat_protein' | 'dairy' | 'produce' | 'pantry' | 'supplements';

/** Food category → shopping-list aisle. */
export function shoppingCategory(c: string): ShoppingCategory {
  return c === 'meat_protein' || c === 'dairy' || c === 'produce' || c === 'supplements' ? c : 'pantry';
}
