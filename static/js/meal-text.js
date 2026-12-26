/**
 * Reads a meal as you would say it ("2 eggs, 200 g skyr and a banana") and finds the foods in your own library.
 * No DOM in here; the Food page shows what was understood before anything is logged.
 */

const NUMBERS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, half: 0.5, quarter: 0.25,
  een: 1, één: 1, twee: 2, drie: 3, vier: 4, vijf: 5, zes: 6, zeven: 7, acht: 8, negen: 9, tien: 10, halve: 0.5, anderhalf: 1.5, anderhalve: 1.5,
};
const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };
/** Unit → [what it measures, how many of it]. */
const UNITS = {
  g: ['g', 1], gr: ['g', 1], gram: ['g', 1], grams: ['g', 1], grammes: ['g', 1], kg: ['g', 1000], kilo: ['g', 1000], kilos: ['g', 1000],
  ml: ['ml', 1], cl: ['ml', 10], dl: ['ml', 100], l: ['ml', 1000], liter: ['ml', 1000], litre: ['ml', 1000], liters: ['ml', 1000], litres: ['ml', 1000],
};
/** Words that only say "one of them": they never pick a food, unless its name has them too. */
const PIECES = new Set('x × serving servings portion portions piece pieces slice slices scoop scoops cup cups glass glasses bowl bowls can cans bottle bottles handful spoon spoons tbsp tsp portie porties stuk stuks plak plakken plakje plakjes snee sneetje sneetjes schep scheppen schepje kop kopje glas glazen bakje bakjes blik blikje eetlepel eetlepels el theelepel tl handje'.split(' '));
const FILLER = new Set('of van the de het some wat my mijn fresh verse with met and en plus also ook'.split(' '));
const BARE_GRAMS = 20; // "200 skyr" means grams; "2 skyr" means servings

const NUM = '\\d+\\s+\\d+/\\d+|\\d+(?:[.,]\\d+)?(?:\\s*/\\s*\\d+)?\\s*[½¼¾⅓⅔]?|[½¼¾⅓⅔]';
const WORD = Object.keys(NUMBERS).join('|');
const UNIT = Object.keys(UNITS).sort((a, b) => b.length - a.length).join('|');
const LEADING = new RegExp(`^(?:(${NUM})|(${WORD})(?=\\s))\\s*(?:(?:x|×)\\s+(?=\\D)|(?:x|×)\\s*(?=\\d))?`, 'i');
const LEADING_UNIT = new RegExp(`^(${UNIT})(?=\\s|$)\\s*`, 'i');
const TRAILING = new RegExp(`\\s(${NUM})\\s*(x|×|${UNIT})?$`, 'i');

const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
/** Whether a name has everything you typed: "platano" finds Plátano, "skyr vanilla" finds Vanilla skyr. */
export const hasAll = (name, typed) => {
  const n = plain(name);
  return plain(typed).split(/\s+/).every((w) => n.includes(w));
};
const words = (s) => plain(s).match(/[\p{L}\p{N}%]+/gu) ?? [];

function number(s) {
  let extra = 0;
  const t = s.trim().replace(/[½¼¾⅓⅔]/, (c) => ((extra = FRACTIONS[c]), '')).trim();
  if (!t) return extra;
  const [whole, part] = /\s\d+\//.test(t) ? t.split(/\s+/) : [0, t.replace(',', '.')]; // "1 1/2"
  const [a, b] = part.split('/').map(Number);
  return Number(whole) + (b ? a / b : a) + extra;
}

/** "200 g skyr" → { amount: { n: 200, unit: 'g' }, rest: 'skyr' }; also "skyr 200 g", "2x 150 g chicken", "half a banana". */
function takeAmount(text) {
  let rest = text.trim();
  let n = null;
  let unit = 'count';
  for (let m; (m = LEADING.exec(rest)); ) {
    const v = m[1] ? number(m[1]) : NUMBERS[m[2].toLowerCase()];
    if (!v) break;
    n = (n ?? 1) * v;
    rest = rest.slice(m[0].length).trim();
    const u = LEADING_UNIT.exec(rest);
    if (u) {
      const [kind, by] = UNITS[u[1].toLowerCase()];
      unit = kind;
      n *= by;
      rest = rest.slice(u[0].length);
      break;
    }
  }
  if (n == null) {
    const m = TRAILING.exec(rest);
    if (m && number(m[1])) {
      const [kind, by] = UNITS[m[2]?.toLowerCase()] ?? ['count', 1];
      [n, unit] = [number(m[1]) * by, kind];
      rest = rest.slice(0, m.index);
    }
  }
  return { amount: n == null ? null : { n, unit }, rest: rest.trim() };
}

function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
/** How well a typed word fits a word of a name: 1 the same, less for a beginning, a plural or a typo, 0 not. */
function fits(typed, word) {
  if (typed === word) return 1;
  const short = Math.min(typed.length, word.length);
  if (/^\d/.test(typed) || short < 2) return 0;
  if (word.startsWith(typed)) return typed.length >= word.length - 2 ? 0.95 : 0.8;
  if (short >= 3 && typed.startsWith(word) && typed.length - word.length <= 3) return 0.95;
  const slips = short >= 8 ? 2 : short >= 5 ? 1 : 0;
  return slips && distance(typed, word, slips) <= slips ? 0.7 : 0;
}

/** Everything in the library with all typed words in its name, best first: { thing, all: the whole name was typed }. */
function find(text, things) {
  const typed = words(text).filter((w) => !FILLER.has(w));
  const must = typed.filter((w) => !PIECES.has(w));
  if (!must.length) return [];
  const hits = [];
  things.forEach((thing, i) => {
    const name = words(thing.name);
    const used = new Set();
    let sum = 0;
    for (const w of typed) {
      let best = 0;
      let at = -1;
      name.forEach((x, j) => {
        const f = used.has(j) ? 0 : fits(w, x);
        if (f > best) (best = f), (at = j);
      });
      if (!best && !PIECES.has(w)) return;
      if (best) used.add(at), (sum += best);
    }
    const counted = name.filter((w) => !FILLER.has(w)).length;
    const cover = used.size / Math.max(1, counted);
    // What you eat often stands first in the library, and wins from a slightly better name.
    hits.push({ thing, all: cover >= 1, score: 40 * cover + 30 * (sum / must.length) + (used.has(0) ? 8 : 0) + 25 * (1 - i / things.length) });
  });
  return hits.sort((a, b) => Number(b.all) - Number(a.all) || b.score - a.score);
}

const LABEL_AMOUNT = new RegExp(`(${NUM})\\s*(${UNIT})\\b`, 'i');
/** Weight or volume of one serving, from the food or from a label like "1 glass (250 ml)". */
function servingSize(food, unit) {
  const m = LABEL_AMOUNT.exec(food.servingLabel ?? '');
  const [kind, by] = UNITS[m?.[2].toLowerCase()] ?? [];
  if (m && kind === unit) return number(m[1]) * by;
  return food.servingGrams || (m ? number(m[1]) * by : null);
}

/**
 * How many servings of this food an amount is. "3 eggs" of a food per "2 eggs" is 1.5; a weight needs the weight of
 * a serving. known: false when that is missing, and then it counts as one serving.
 */
export function servingsFor(food, amount) {
  const clamp = (n) => Math.min(50, Math.max(0.05, Math.round(n * 100) / 100));
  if (!amount) return { servings: food.usualServings ?? 1, known: true };
  let { n, unit } = amount;
  if (unit === 'count' && n >= BARE_GRAMS) unit = 'g';
  if (unit === 'count') {
    const m = /^\s*(\d+(?:[.,]\d+)?)\s*([^\d\s(]*)/.exec(food.servingLabel ?? '');
    const per = m && !UNITS[m[2].toLowerCase()] ? number(m[1]) : 1;
    return { servings: clamp(n / (per || 1)), known: true };
  }
  const size = servingSize(food, unit);
  return size ? { servings: clamp(n / size), known: true } : { servings: 1, known: false };
}

const MAX_OPTIONS = 6;
const JOIN = /\s+(?:and|en|with|met|plus|&)\s+/i;

/**
 * parseMeal(text, { foods, meals }) → [{ text, amount, options }]: one per food named, `options` the foods (or saved
 * meals) it can be, best first, empty when nothing fits. `foods` in library order (what you eat often first).
 */
export function parseMeal(text, { foods, meals = [] }) {
  const all = [...foods.map((food) => ({ kind: 'food', name: food.name, food })), ...meals.map((meal) => ({ kind: 'meal', name: meal.name, meal }))];
  const lookUp = (s, amount) => {
    const hits = find(s, all).filter((x) => x.thing.kind === 'food' || !amount);
    // A saved meal only when you name it, or when there is nothing else.
    const plainHits = hits.filter((x) => x.thing.kind === 'food' || x.all);
    return (plainHits.length ? plainHits : hits).slice(0, MAX_OPTIONS);
  };
  const item = (s, amount, hits) => ({ text: s.trim(), amount, options: hits.map((x) => x.thing) });

  function read(chunk) {
    const s = chunk.trim();
    if (!s) return [];
    const { amount, rest } = takeAmount(s);
    const named = lookUp(s, null).filter((x) => x.all && words(x.thing.name).length === words(s).length);
    if (named.length && /^\d/.test(s)) return [item(s, null, named)]; // a name with a number, like "7 up"
    // "Lunch 2": a number at the end belongs to the name when there is a name with it.
    const numbered = /\s\d+$/.test(s) ? lookUp(s, null) : [];
    if (numbered.length) return [item(s, null, numbered)];
    if (!rest) return [{ text: '', amount, options: [] }];
    const hits = lookUp(rest, amount);
    const known = (list) => list.every((x) => x.options.length || !x.text);
    if (hits.length) {
      // "Chicken with rice" is two foods, also when a saved meal has both words in its name.
      const parts = hits[0].all || hits[0].thing.kind === 'food' ? [] : s.split(JOIN);
      const each = parts.length > 1 ? parts.flatMap(read) : [];
      return each.length && known(each) ? each : [item(rest, amount, hits)];
    }
    for (const cut of [JOIN, /\s+(?=\d)/]) {
      const parts = s.trim().split(cut);
      if (parts.length > 1) return parts.flatMap(read);
    }
    // Spoken without commas ("skyr naturel banana"): cut after a name said in full, or when every part is a food.
    const w = rest.split(/\s+/).slice(0, 12);
    for (const full of [true, false]) {
      for (let k = w.length - 1; k > 0; k--) {
        const head = lookUp(w.slice(0, k).join(' '), amount).filter((x) => x.all || !full);
        if (!head.length) continue;
        const tail = read(rest.split(/\s+/).slice(k).join(' '));
        if (full || known(tail)) return [item(w.slice(0, k).join(' '), amount, head), ...tail];
      }
    }
    return [item(rest, amount, [])];
  }

  const out = [];
  // A comma between digits is a decimal comma, so it does not cut. (Not with a lookbehind: an older iPhone can't read those.)
  const lines = text.replace(/(\d),(?=\d)/g, '$1\0').split(/[,;\n+]/);
  for (const it of lines.map((x) => x.replaceAll('\0', ',')).flatMap(read)) {
    const last = out.at(-1);
    if (it.text) out.push(it);
    else if (last && !last.amount) last.amount = it.amount; // "skyr, 200 g"
  }
  return out;
}

/** An amount of a food in words: "200 g", "3 eggs", "2 × banana". */
export function amountWords(food, servings, amount) {
  const n = (x) => String(Math.round(x * 100) / 100);
  if (amount && amount.unit !== 'count') return amount.n >= 1000 ? `${n(amount.n / 1000)} ${amount.unit === 'g' ? 'kg' : 'l'}` : `${n(amount.n)} ${amount.unit}`;
  const label = (food.servingLabel || '1 serving').trim();
  if (servings === 1) return label;
  const m = /^(\d+(?:[.,]\d+)?)\s*(.+)$/.exec(label);
  const per = m ? number(m[1]) : 0;
  if (UNITS[m?.[2].toLowerCase()] || (per > 1 && !UNITS[m[2].split(/\s/)[0].toLowerCase()])) return `${n(per * servings)} ${m[2]}`;
  return `${n(servings)} × ${per === 1 ? m[2] : label}`;
}
