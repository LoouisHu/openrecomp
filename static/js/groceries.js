/**
 * What the Shop page knows about groceries, in English and Dutch: reading a typed or pasted list ("skyr x2, 500 g
 * chicken, bananas"), the aisle something is in, where it goes at home and about how long it keeps. All guesses: the
 * foods you already have (your library and pantry) win, and everything can be changed.
 */

export const AISLES = [
  { value: 'meat_protein', label: 'Meat & protein' },
  { value: 'dairy', label: 'Dairy & eggs' },
  { value: 'produce', label: 'Produce' },
  { value: 'pantry', label: 'Cupboard & other' },
  { value: 'supplements', label: 'Supplements' },
];

/* [words, aisle, place at home, days it keeps (null: long)]. The first match wins, so "peanut butter" is not butter and
   "chicken stock" is not chicken. A word also matches its plural; "~" also matches inside a longer Dutch word. */
const RULES = [
  ['toilet paper|kitchen roll|paper towel|wc papier|toiletpapier|keukenpapier|keukenrol|tissue|soap|zeep|shampoo|conditioner|deodorant|deo|toothpaste|tandpasta|detergent|wasmiddel|wasverzachter|afwasmiddel|dishwasher tablet|vaatwastablet|washing up liquid|cleaner|allesreiniger|sponge|spons|foil|aluminiumfolie|bakpapier|baking paper|bin bag|trash bag|vuilniszak|batteries|battery|batterij|razor|scheermes|candle|kaars|cat food|dog food|kattenvoer|hondenvoer|flowers|bloemen', 'pantry', null, null],
  ['frozen|diepvries|ice cream|ijsje|roomijs|ice cube', 'pantry', 'freezer', null],
  ['creatine|creatin|magnesium|electrolyte|elektrolyten|vitamin|vitamine|omega|omega 3|fish oil|visolie|zinc|zink|supplement|whey|protein powder|eiwitpoeder|casein|multivitamin', 'supplements', 'cupboard', null],
  ['peanut butter|pindakaas|almond butter|nut butter|coconut milk|kokosmelk|canned|tinned|in blik|blik|stock|stock cube|bouillon|broth|tomato paste|tomatenpuree|passata|chopped tomato|gezeefde tomaten|tomatenblokjes|ketchup|mayonnaise|mayo|mustard|mosterd|sauce|saus|soy sauce|sojasaus|ketjap|olive oil|olijfolie|oil|olie|vinegar|azijn|onion powder|garlic powder|paprikapoeder|chili powder|curry powder|curry paste|spice|kruiden|cinnamon|kaneel|salt|zout|black pepper|peper|sugar|suiker|honey|honing|jam|chips|potato chip|crisps|crackers|cracker|rice cake|rijstwafel|protein bar|protein shake|cereal|muesli|granola|dried fruit|raisin|rozijnen|tuna can|soup|soep', 'pantry', 'cupboard', null],
  ['chicken|kip|~kipfilet|beef|rund|~rundvlees|~gehakt|mince|minced meat|turkey|kalkoen|~kalkoenfilet|pork|varken|~varkenshaas|steak|biefstuk|lamb|lam|burger|sausage|worst|~braadworst|salmon|zalm|~zalmfilet|cod|kabeljauw|shrimp|prawn|garnaal|garnalen|fish|vis|mussel|mosselen', 'meat_protein', 'fridge', 2],
  ['ham|bacon|spek|salami|chorizo|vleeswaren|kipfilet plakjes|rosbief|smoked salmon|gerookte zalm|falafel|hummus|houmous', 'meat_protein', 'fridge', 5],
  ['tofu|tempeh|vegaburger|seitan', 'meat_protein', 'fridge', 14],
  ['tuna|tonijn|sardine|sardientjes|mackerel|makreel|protein', 'meat_protein', 'cupboard', null],
  ['egg|ei|eieren', 'dairy', 'fridge', 21],
  ['cheese|~kaas|feta|mozzarella|parmesan|parmezaan|cheddar|butter|boter|roomboter|margarine', 'dairy', 'fridge', 21],
  ['skyr|~kwark|quark|~yoghurt|yogurt|yoghurt|cottage|kefir|huttenkase|hüttenkäse', 'dairy', 'fridge', 12],
  ['milk|~melk|cream|room|slagroom|creme fraiche|buttermilk', 'dairy', 'fridge', 6],
  ['potato|aardappel|~aardappelen|sweet potato|onion|ui|uien|sjalot|shallot|garlic|knoflook|pumpkin|pompoen', 'produce', 'cupboard', 21],
  ['banana|banaan|bananen|avocado|mango|kiwi|pineapple|ananas|melon|meloen', 'produce', 'cupboard', 5],
  ['apple|appel|orange|sinaasappel|mandarin|mandarijn|lemon|citroen|lime|limoen|carrot|wortel|cabbage|kool|ginger|gember|beetroot|biet', 'produce', 'fridge', 14],
  ['spinach|spinazie|lettuce|sla|rucola|arugula|kale|~boerenkool|berry|berries|bessen|strawberry|strawberries|aardbei|blueberry|blueberries|blauwe bes|raspberry|raspberries|framboos|frambozen|mushroom|champignon|bean sprout|tauge|herbs|basil|basilicum|parsley|peterselie|coriander|koriander|salad|salade', 'produce', 'fridge', 4],
  ['broccoli|cauliflower|bloemkool|tomato|tomaat|tomaten|cucumber|komkommer|pepper|paprika|courgette|zucchini|aubergine|eggplant|green bean|sperzieboon|sperziebonen|asparagus|asperge|leek|prei|celery|selderij|grape|druif|druiven|pear|peer|peren|peach|perzik|fruit|veg|vegetable|groente|groenten', 'produce', 'fridge', 6],
  ['bread|~brood|~broodje|bun|bagel|wrap|tortilla|croissant|pita', 'pantry', 'cupboard', 4],
  ['rice|rijst|pasta|spaghetti|macaroni|noodle|noedels|mie|oat|oats|oatmeal|havermout|quinoa|couscous|bulgur|flour|bloem|bean|bonen|lentil|linzen|chickpea|kikkererwten|coffee|koffie|tea|thee|nut|noten|almond|amandel|amandelen|walnut|cashew|chocolate|chocola|cookie|koekjes|water|cola|juice|sap', 'pantry', 'cupboard', null],
];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const COMPILED = RULES.map(([words, aisle, place, days]) => {
  const parts = words.split('|').map((w) => (w[0] === '~' ? `[a-z]*${escape(w.slice(1))}` : escape(w)));
  return { re: new RegExp(`(?:^|[^\\p{L}])(?:${parts.join('|')})(?:e?s|en|'s)?(?=$|[^\\p{L}])`, 'iu'), aisle, place, days };
});
const plain = (s) => s.toLowerCase().replace(/[-–]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * What is this? { aisle, place, days, food }: `place` at home and `days` it keeps there (null: long or unknown),
 * `food` false for soap and the like. `aisles` (name → aisle) is what your own foods say.
 */
export function guessGrocery(name, aisles = {}) {
  const text = plain(name);
  const hit = COMPILED.find((r) => r.re.test(text));
  const own = Object.hasOwn(aisles, text) ? aisles[text] : null;
  const aisle = own ?? hit?.aisle ?? 'pantry';
  // Your own aisle says more about the place than a guess from another aisle does.
  const same = hit && hit.aisle === aisle;
  const fresh = aisle === 'meat_protein' || aisle === 'dairy' || aisle === 'produce';
  return { aisle, place: same ? (hit.place ?? 'cupboard') : fresh ? 'fridge' : 'cupboard', days: same ? hit.days : null, food: !(hit && hit.place === null) };
}

const UNIT = 'kg|kilo|g|gr|gram|grams|ml|cl|dl|l|liter|litre|liters|litres|x|×|packs?|packets?|pak|pakken|pieces?|pcs|stuks?|st|tubs?|cans?|tins?|blik(?:ken|jes)?|bags?|zak(?:ken|jes)?|bottles?|fles(?:sen)?|jars?|pot(?:ten|jes)?|box(?:es)?|doos|dozen|bunch(?:es)?|bos(?:sen|jes)?|bakjes?|loaf|loaves|slices?|plakjes?';
const NUM = '(?:\\d+(?:[.,]\\d+)?|½)';
const FRONT = new RegExp(`^(${NUM}(?:\\s*[x×]\\s*${NUM})?)\\s*(?:(${UNIT})(?=\\s|$)\\.?)?\\s+(?:of\\s+|van\\s+)?(.+)$`, 'iu');
const BACK = new RegExp(`^(.+?)[\\s:–-]+\\(?((?:[x×]\\s*\\d{1,2})|${NUM}(?:\\s*[x×]\\s*${NUM})?\\s*(?:${UNIT}))\\)?$`, 'iu');

/** "2", "x2" and "2x" → "2×"; "500g" → "500 g". */
const tidy = (n, unit = '') => {
  const count = n.replace(/\s*[x×]\s*/i, ' × ');
  return !unit || /^[x×]$/i.test(unit) ? (count.includes('×') ? count : `${count}×`) : `${count} ${unit}`;
};

/**
 * A typed, dictated or pasted list → [{ name, quantity }]. Commas, semicolons and new lines separate items, and in such
 * a list "and" before the last one ("eggs, skyr and rice"); on its own "salt and pepper" stays one item.
 */
export function parseList(text) {
  const pieces = String(text)
    .split(/[;\n\r•]+|,(?!\d)/)
    .map((x) => x.replace(/^[\s\-–*·✓☐]+|[\s.]+$/g, '').replace(/^\[[ x]?\]\s*/i, ''))
    .filter(Boolean);
  if (pieces.length > 1) {
    const last = pieces[pieces.length - 1].match(/^(?:(.+?)\s+)?(?:and|en|&)\s+(.+)$/i);
    if (last) pieces.splice(-1, 1, ...[last[1], last[2]].filter(Boolean));
  }
  const out = [];
  for (const piece of pieces) {
    let name = piece.replace(/\s+/g, ' ');
    let quantity = '';
    const front = name.match(FRONT);
    const back = !front && name.match(BACK);
    if (front) [quantity, name] = [tidy(front[1], front[2]), front[3]];
    else if (back) {
      const x = back[2].match(/^[x×]\s*(\d+)$/i);
      const parts = back[2].match(/^(.*?)\s*([a-z×]+)$/i);
      [quantity, name] = [x ? `${x[1]}×` : tidy(parts[1], parts[2]), back[1]];
    }
    name = name.slice(0, 120).trim();
    name = name[0].toUpperCase() + name.slice(1);
    const twice = out.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!twice) out.push({ name, quantity: quantity.slice(0, 60) });
    else if (quantity) twice.quantity = quantity.slice(0, 60);
  }
  return out;
}

/** A quantity from the list → packs for the pantry: "2×" → 2, "2 × 500 g" → 2 of 500 g, "3 packs" → 3, "1 kg" → 1 of 1 kg. */
export function packs(quantity) {
  const q = String(quantity ?? '').trim();
  const times = q.match(/^(\d{1,2})\s*[x×]\s*(.*)$/i);
  if (times && Number(times[1]) > 0) return { count: Number(times[1]), size: times[2].slice(0, 40) };
  const some = q.match(/^(\d{1,2})(?:\s+(?:packs?|packets?|pak|pakken|pieces?|pcs|stuks?|st|tubs?|cans?|tins?|blik(?:ken|jes)?|bags?|zak(?:ken|jes)?|bottles?|fles(?:sen)?|jars?|pot(?:ten|jes)?|box(?:es)?|bunch(?:es)?|bakjes?|loaf|loaves))?$/i);
  if (some && Number(some[1]) > 0) return { count: Number(some[1]), size: '' };
  return { count: 1, size: q.slice(0, 40) };
}
