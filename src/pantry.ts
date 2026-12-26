/**
 * The pantry: what's in the fridge, freezer and cupboard, with a count, pack size and a best-before day. Filled from
 * a supermarket receipt (Claude reads it and calls recomp_add_pantry_items) or by hand; dinner ideas use it, soonest
 * to expire first. Using the last one removes the item (and can put it back on the shopping list).
 */
import { all, get, run, toApi, tx } from './db.ts';
import { badRequest, bool, has, int, notFound, oneOf, str, day } from './http.ts';
import { addItem as addShoppingItem, deleteItem as deleteShoppingItem, getItem as getShoppingItem, SHOPPING_CATEGORIES, type ShoppingItem } from './shopping.ts';
import { daysBetween, localDay, nowIso } from './time.ts';

export const PANTRY_LOCATIONS = ['fridge', 'freezer', 'cupboard'] as const;
export type PantryLocation = (typeof PANTRY_LOCATIONS)[number];
type Category = (typeof SHOPPING_CATEGORIES)[number];

/** Days left at or under which an item counts as "use soon". */
export const USE_SOON_DAYS = 2;
export const MAX_COUNT = 99;
export const MAX_BATCH = 100;

export type PantryItem = {
  id: number;
  name: string;
  category: Category;
  location: PantryLocation;
  count: number;
  size: string;
  boughtOn: string;
  expiresOn: string | null;
  createdAt: string;
  /** Days until expiresOn (negative: past it); null without a date. */
  daysLeft: number | null;
  status: 'expired' | 'use_soon' | 'ok' | 'no_date';
};

const LOCATION_LABELS: Record<PantryLocation, string> = { fridge: 'Fridge', freezer: 'Freezer', cupboard: 'Cupboard' };

function view(r: Record<string, unknown>, today: string): PantryItem {
  const p = toApi<Omit<PantryItem, 'daysLeft' | 'status'>>(r);
  const daysLeft = p.expiresOn ? daysBetween(today, p.expiresOn) : null;
  const status = daysLeft == null ? 'no_date' : daysLeft < 0 ? 'expired' : daysLeft <= USE_SOON_DAYS ? 'use_soon' : 'ok';
  return { ...p, daysLeft, status };
}

/** Everything, soonest to expire first (items without a date last), grouped by location. */
export function listPantry(today = localDay()) {
  const items = all("SELECT * FROM pantry_items ORDER BY expires_on IS NULL, expires_on, name COLLATE NOCASE, id").map((r) => view(r, today));
  return {
    items,
    groups: PANTRY_LOCATIONS.map((l) => ({ location: l, label: LOCATION_LABELS[l], items: items.filter((i) => i.location === l) })).filter((g) => g.items.length),
    useSoon: items.filter((i) => i.status === 'use_soon' || i.status === 'expired'),
    total: items.length,
  };
}

export function getPantryItem(id: number, today = localDay()): PantryItem {
  const r = get('SELECT * FROM pantry_items WHERE id = ?', id);
  if (!r) throw notFound('no such pantry item');
  return view(r, today);
}

/** Where an item lives when nobody said: fresh food in the fridge, the rest in the cupboard. */
export const defaultLocation = (category: Category): PantryLocation => (category === 'meat_protein' || category === 'dairy' || category === 'produce' ? 'fridge' : 'cupboard');

const dayOrNull = (v: unknown, field: string) => (v == null || v === '' ? null : day(v, field));

/**
 * Add an item. The same product already in the same place (same name and pack size) is topped up instead of
 * duplicated: the counts add up, the earliest best-before day is kept (eat the oldest first) and boughtOn moves on.
 */
export function addPantryItem(body: Record<string, unknown>, today = localDay()): { item: PantryItem; merged: boolean } {
  const name = str(body.name, 'name', 120, true).replace(/\s+/g, ' ');
  const category = has(body, 'category') ? oneOf(body.category, 'category', SHOPPING_CATEGORIES) : 'pantry';
  const location = has(body, 'location') ? oneOf(body.location, 'location', PANTRY_LOCATIONS) : defaultLocation(category);
  const count = has(body, 'count') ? int(body.count, 'count', { min: 1, max: MAX_COUNT }) : 1;
  const size = str(body.size, 'size', 40);
  const boughtOn = dayOrNull(body.boughtOn, 'boughtOn') ?? today;
  const expiresOn = dayOrNull(body.expiresOn, 'expiresOn');
  if (expiresOn && expiresOn < boughtOn) throw badRequest(`expiresOn (${expiresOn}) is before boughtOn (${boughtOn})`);

  const same = get<{ id: number; count: number; expires_on: string | null; bought_on: string }>(
    'SELECT id, count, expires_on, bought_on FROM pantry_items WHERE name = ? COLLATE NOCASE AND size = ? COLLATE NOCASE AND location = ?',
    name,
    size,
    location,
  );
  if (same) {
    const keep = [same.expires_on, expiresOn].filter((d): d is string => !!d).sort()[0] ?? null;
    run(
      'UPDATE pantry_items SET count = ?, expires_on = ?, bought_on = ? WHERE id = ?',
      Math.min(MAX_COUNT, same.count + count),
      keep,
      boughtOn > same.bought_on ? boughtOn : same.bought_on,
      same.id,
    );
    return { item: getPantryItem(same.id, today), merged: true };
  }
  const { lastInsertRowid } = run(
    'INSERT INTO pantry_items (name, category, location, count, size, bought_on, expires_on, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    name,
    category,
    location,
    count,
    size,
    boughtOn,
    expiresOn,
    nowIso(),
  );
  return { item: getPantryItem(lastInsertRowid, today), merged: false };
}

/** Several items in one go (a whole receipt): all or nothing. */
export function addPantryItems(items: unknown, today = localDay()): { items: (PantryItem & { merged: boolean })[]; added: number; merged: number } {
  if (!Array.isArray(items) || !items.length) throw badRequest('items must be a non-empty list');
  if (items.length > MAX_BATCH) throw badRequest(`at most ${MAX_BATCH} items at once`);
  const out = tx(() =>
    items.map((x, i) => {
      if (!x || typeof x !== 'object' || Array.isArray(x)) throw badRequest(`items[${i}] must be an object`);
      try {
        const r = addPantryItem(x as Record<string, unknown>, today);
        return { ...r.item, merged: r.merged };
      } catch (err) {
        if (err instanceof Error && 'status' in err) err.message = `items[${i}]: ${err.message}`;
        throw err;
      }
    }),
  );
  // A product listed twice on one receipt merges into the first: report each item once, as it ends up.
  const seen = new Map<number, PantryItem & { merged: boolean }>();
  for (const it of out) seen.set(it.id, { ...getPantryItem(it.id, today), merged: seen.has(it.id) ? seen.get(it.id)!.merged : it.merged });
  const list = [...seen.values()];
  return { items: list, added: list.filter((i) => !i.merged).length, merged: list.filter((i) => i.merged).length };
}

/**
 * Back from the shop: { items: [{ id, keep?, count?, size?, location?, expiresOn? }] }, ids from the shopping list. Each
 * goes off the list, and into the pantry under its name and aisle unless `keep` is false. All or nothing.
 */
export function putAway(body: Record<string, unknown>, today = localDay()): { added: number; merged: number; removed: number } {
  if (!Array.isArray(body.items) || !body.items.length) throw badRequest('items must be a non-empty list');
  if (body.items.length > MAX_BATCH) throw badRequest(`at most ${MAX_BATCH} items at once`);
  const items = body.items as unknown[];
  return tx(() => {
    const out = { added: 0, merged: 0, removed: 0 };
    for (const [i, x] of items.entries()) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) throw badRequest(`items[${i}] must be an object`);
      const { id, keep, count, size, location, expiresOn } = x as Record<string, unknown>;
      const item = getShoppingItem(int(id, `items[${i}].id`, { min: 1 }));
      deleteShoppingItem(item.id);
      out.removed++;
      if (keep !== undefined && !bool(keep, `items[${i}].keep`)) continue;
      const r = addPantryItem({ name: item.name, category: item.category, count, size, location, expiresOn }, today);
      out[r.merged ? 'merged' : 'added']++;
    }
    return out;
  });
}

export function updatePantryItem(id: number, body: Record<string, unknown>, today = localDay()): PantryItem {
  const cur = getPantryItem(id, today);
  const name = has(body, 'name') ? str(body.name, 'name', 120, true).replace(/\s+/g, ' ') : cur.name;
  const category = has(body, 'category') ? oneOf(body.category, 'category', SHOPPING_CATEGORIES) : cur.category;
  const location = has(body, 'location') ? oneOf(body.location, 'location', PANTRY_LOCATIONS) : cur.location;
  const count = has(body, 'count') ? int(body.count, 'count', { min: 1, max: MAX_COUNT }) : cur.count;
  const size = has(body, 'size') ? str(body.size, 'size', 40) : cur.size;
  const boughtOn = has(body, 'boughtOn') ? day(body.boughtOn, 'boughtOn') : cur.boughtOn;
  const expiresOn = has(body, 'expiresOn') ? dayOrNull(body.expiresOn, 'expiresOn') : cur.expiresOn;
  if (expiresOn && expiresOn < boughtOn) throw badRequest(`expiresOn (${expiresOn}) is before boughtOn (${boughtOn})`);
  run(
    'UPDATE pantry_items SET name = ?, category = ?, location = ?, count = ?, size = ?, bought_on = ?, expires_on = ? WHERE id = ?',
    name,
    category,
    location,
    count,
    size,
    boughtOn,
    expiresOn,
    id,
  );
  return getPantryItem(id, today);
}

/**
 * Take `amount` (default 1) out of the pantry. The last one removes the item; with addToShoppingList it then goes
 * on the shopping list (reused if it's there already).
 */
export function usePantryItem(id: number, body: Record<string, unknown> = {}, today = localDay()): { item: PantryItem | null; usedUp: boolean; removed: PantryItem; shoppingItem: ShoppingItem | null } {
  const cur = getPantryItem(id, today);
  const amount = has(body, 'amount') ? int(body.amount, 'amount', { min: 1, max: MAX_COUNT }) : 1;
  const toList = has(body, 'addToShoppingList') ? bool(body.addToShoppingList, 'addToShoppingList') : false;
  return tx(() => {
    if (cur.count > amount) {
      run('UPDATE pantry_items SET count = ? WHERE id = ?', cur.count - amount, id);
      return { item: getPantryItem(id, today), usedUp: false, removed: cur, shoppingItem: null };
    }
    run('DELETE FROM pantry_items WHERE id = ?', id);
    const shoppingItem = toList ? addShoppingItem({ name: cur.name, category: cur.category, quantity: cur.size }).item : null;
    return { item: null, usedUp: true, removed: cur, shoppingItem };
  });
}

export function deletePantryItem(id: number): void {
  if (!run('DELETE FROM pantry_items WHERE id = ?', id).changes) throw notFound('no such pantry item');
}

/** Throw out everything past its date. */
export function clearExpired(today = localDay()): { removed: number } {
  return { removed: run('DELETE FROM pantry_items WHERE expires_on IS NOT NULL AND expires_on < ?', today).changes };
}
