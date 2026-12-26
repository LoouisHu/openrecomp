/**
 * Pantry section of the Shop page (below / beside the shopping list): what's in the fridge, freezer and cupboard. Filled from a supermarket receipt through Claude
 * (recomp_add_pantry_items) or by hand; soonest to expire first, − / + per item, and a used-up item can go
 * straight back on the shopping list. Dinner ideas (recomp_get_dinner_context) read it.
 */
import { addDays, del, get, patch, post } from '../api.js';
import { buzz, busy, card, confirmTap, dateDay, empty, field, h, icon, openSheet, plural, segmented, toast, toastError } from '../dom.js';
import { AISLES, guessGrocery, packs, parseList } from '../groceries.js';

export const LOCATIONS = [
  { value: 'fridge', label: 'Fridge' },
  { value: 'freezer', label: 'Freezer' },
  { value: 'cupboard', label: 'Cupboard' },
];

/**
 * The add field of the list and of the pantry: one or more items, typed, dictated or pasted. describe(item) says in a
 * word where each goes; save(item) sends one; done(items) runs after. What could not be sent stays in the field.
 */
export function quickAdd({ placeholder, label, describe, save, done }) {
  const input = h('input', { type: 'text', placeholder, maxlength: 2000, autocomplete: 'off', enterkeyhint: 'done', 'aria-label': label });
  const btn = h('button', { class: 'btn btn-primary btn-icon sh-add-btn', type: 'submit', 'aria-label': 'Add' }, icon('plus'));
  const read = h('div', { class: 'sh-read', 'aria-live': 'polite', hidden: true });
  const draw = () => {
    const items = parseList(input.value);
    read.hidden = !items.length;
    read.replaceChildren(...items.map((x) => h('span', { class: 'sh-read-item' }, x.quantity && h('span', { class: 'num' }, x.quantity), h('b', {}, x.name), h('span', { class: 'muted' }, describe(x)))));
  };
  input.addEventListener('input', draw);
  // A one-line field drops the line breaks of a pasted list: make them commas.
  input.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text') ?? '';
    if (!/[\n\r]/.test(text.trim())) return;
    e.preventDefault();
    input.setRangeText(text.trim().replace(/\s*[\n\r]+\s*/g, ', '), input.selectionStart, input.selectionEnd, 'end');
    draw();
  });
  return h(
    'form',
    {
      class: 'sh-add',
      onsubmit: (e) => {
        e.preventDefault();
        const items = parseList(input.value);
        input.focus();
        if (!items.length) return;
        busy(btn, async () => {
          const left = [...items];
          try {
            while (left.length) {
              await save(left[0]);
              left.shift();
            }
          } finally {
            input.value = left.map((x) => `${x.quantity} ${x.name}`.trim()).join(', ');
            draw();
            if (left.length < items.length) await done(items.slice(0, items.length - left.length));
          }
        });
      },
    },
    h('div', { class: 'sh-add-row' }, input, btn),
    read,
  );
}

/**
 * The pantry as a section: { node } to place on the page. onShoppingChange() runs after something was put on the
 * shopping list from here, so the list next to it can refresh. aisles() is what the server knows about names.
 */
export async function pantrySection(ctx, { onShoppingChange, aisles = () => ({}) } = {}) {
  let data = await get('/api/pantry');

  const sub = h('span', { class: 'small muted' });
  const head = h('div', { class: 'sh-section-head' }, h('h2', {}, icon('fridge'), 'Pantry'), sub);
  const soonHost = h('div', { class: 'stack' });
  const listHost = h('div', { class: 'stack sh-groups' });

  const reload = async () => {
    data = await get('/api/pantry');
    draw();
  };

  /* ---------- quick add */
  const guessed = (x) => {
    const g = guessGrocery(x.name, aisles());
    return { ...g, expiresOn: g.days != null && g.place !== 'freezer' ? addDays(ctx.today, g.days) : null };
  };
  const add = quickAdd({
    placeholder: 'Eggs, 2 skyr, rice 1 kg',
    label: 'Food you have',
    describe: (x) => {
      const g = guessed(x);
      return `${LOCATIONS.find((l) => l.value === g.place).label}${g.expiresOn ? `, about ${plural(g.days, 'day')}` : ''}`;
    },
    save: (x) => {
      const g = guessed(x);
      return post('/api/pantry', { name: x.name, ...packs(x.quantity), location: g.place, category: g.aisle, expiresOn: g.expiresOn });
    },
    done: async (items) => {
      toast(items.length > 1 ? `Added ${items.length} items` : `Added ${items[0].name}`, { ms: 1600 });
      await reload();
    },
  });

  const receiptTip = h(
    'details',
    { class: 'card pt-tip' },
    h('summary', {}, icon('sparkles'), h('b', {}, 'Add a whole receipt with Claude')),
    h(
      'div',
      { class: 'stack tight small' },
      h('p', {}, 'Take a photo of your Jumbo receipt (or a screenshot or PDF of the digital one in the Jumbo app), send it to Claude with the Recomp connector, and say ', h('i', {}, '“add this receipt to my pantry”'), '. You can also use the ', h('b', {}, 'Stock pantry'), ' prompt.'),
      h('p', { class: 'muted' }, 'Claude reads every product, skips bags, deposits and discounts, guesses a best-before day for fresh food and sorts it into fridge, freezer and cupboard. Ask Claude for dinner ideas and it cooks with what you have, starting with what goes off first.'),
    ),
  );

  /* ---------- item actions */
  async function addToList(item) {
    try {
      await post('/api/shopping', { name: item.name, category: item.category, quantity: item.size });
      toast(`${item.name} is on the shopping list`);
      await onShoppingChange?.();
    } catch (err) {
      toastError(err);
    }
  }

  async function use(item) {
    try {
      const r = await post(`/api/pantry/${item.id}/use`, {});
      if (r.usedUp) {
        buzz(10);
        toast(`Used up ${item.name}`, { action: { label: 'Add to list', fn: () => addToList(item) } });
      }
      await reload();
    } catch (err) {
      toastError(err);
    }
  }

  async function bump(item, by) {
    const prev = item.count;
    item.count = Math.min(99, prev + by);
    draw();
    try {
      await patch(`/api/pantry/${item.id}`, { count: item.count });
    } catch (err) {
      item.count = prev;
      draw();
      toastError(err);
    }
  }

  function expiryBadge(item) {
    const d = item.daysLeft;
    if (d == null) return null;
    const [text, tone] =
      d < 0 ? ['Expired', 'danger'] : d === 0 ? ['Today', 'danger'] : d === 1 ? ['Tomorrow', 'warn'] : d <= 2 ? [`${d} days`, 'warn'] : d <= 14 ? [`${d} days`, ''] : [dateDay(item.expiresOn), ''];
    return h('span', { class: ['badge pt-exp', tone], title: `Best before ${dateDay(item.expiresOn)}` }, text);
  }

  function row(item) {
    const minus =
      item.count > 1
        ? h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': `Use one ${item.name}`, onclick: () => use(item) }, icon('minus'))
        : h('button', { class: 'btn btn-ghost btn-sm pt-used', type: 'button', 'aria-label': `${item.name} used up`, onclick: confirmTap(() => use(item), 'Used up?') }, icon('check'));
    return h(
      'div',
      { class: ['sh-item pt-item', item.status === 'expired' && 'expired'] },
      h(
        'button',
        { class: 'pt-main', type: 'button', 'aria-label': `Edit ${item.name}`, onclick: () => editSheet(item) },
        h('span', { class: 'sh-name' }, item.name),
        h('span', { class: 'tiny faint' }, [item.size, `bought ${dateDay(item.boughtOn)}`].filter(Boolean).join(' · ')),
      ),
      expiryBadge(item),
      h(
        'div',
        { class: 'pt-stepper' },
        minus,
        h('span', { class: 'pt-count num', 'aria-label': `${item.count} left` }, `×${item.count}`),
        h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': `One more ${item.name}`, disabled: item.count >= 99, onclick: () => bump(item, 1) }, icon('plus')),
      ),
    );
  }

  function editSheet(item) {
    openSheet(item.name, (close) => {
      const nameIn = h('input', { type: 'text', value: item.name, maxlength: 120, required: true });
      const sizeIn = h('input', { type: 'text', value: item.size, maxlength: 40, placeholder: 'e.g. 500 g' });
      const countIn = h('input', { type: 'number', inputmode: 'numeric', min: 1, max: 99, step: 1, value: item.count });
      let loc = item.location;
      const catSel = h('select', {}, AISLES.map((c) => h('option', { value: c.value, selected: c.value === item.category }, c.label)));
      const boughtIn = h('input', { type: 'date', value: item.boughtOn, max: ctx.today });
      const expIn = h('input', { type: 'date', value: item.expiresOn ?? '' });
      const save = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, icon('save'), 'Save');
      return h(
        'form',
        {
          class: 'stack',
          onsubmit: (e) => {
            e.preventDefault();
            busy(save, async () => {
              await patch(`/api/pantry/${item.id}`, {
                name: nameIn.value.trim(),
                size: sizeIn.value.trim(),
                count: Number(countIn.value) || 1,
                location: loc,
                category: catSel.value,
                boughtOn: boughtIn.value || item.boughtOn,
                expiresOn: expIn.value || null,
              });
              close();
              await reload();
            });
          },
        },
        field('Name', nameIn),
        h('div', { class: 'cols-2' }, field('Pack size', sizeIn), field('How many', countIn)),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Where'), segmented(LOCATIONS, loc, (v) => (loc = v), { class: 'block', label: 'Where' })),
        h('div', { class: 'cols-2' }, field('Bought', boughtIn), field('Best before', expIn, 'Leave empty for long-life food.')),
        field('Aisle (for the shopping list)', catSel),
        save,
        h(
          'div',
          { class: 'btn-row' },
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onclick: (e) =>
                busy(e.currentTarget, async () => {
                  await post(`/api/pantry/${item.id}/use`, { amount: item.count, addToShoppingList: true });
                  toast(`Used up ${item.name}: it's on the shopping list`);
                  close();
                  await reload();
                  await onShoppingChange?.();
                }),
            },
            icon('cart'),
            'Used up → shopping list',
          ),
          h(
            'button',
            {
              class: 'btn btn-danger',
              type: 'button',
              onclick: confirmTap(async () => {
                await del(`/api/pantry/${item.id}`);
                toast(`Removed ${item.name}`);
                close();
                await reload();
              }, 'Delete?'),
            },
            icon('trash'),
            'Delete',
          ),
        ),
      );
    });
  }

  /* ---------- draw */
  function draw() {
    if (!ctx.alive()) return;
    const soon = data.useSoon;
    const expired = data.items.filter((i) => i.status === 'expired').length;
    sub.textContent = data.total ? `${plural(data.total, 'item')} at home${soon.length ? ` · ${soon.length} to use soon` : ''}` : 'What’s in your fridge, freezer and cupboard.';
    soonHost.replaceChildren(
      ...(soon.length
        ? [
            card(
              {
                title: 'Use soon',
                class: 'pt-soon',
                action:
                  expired > 0 &&
                  h(
                    'button',
                    {
                      class: 'btn btn-sm btn-ghost',
                      type: 'button',
                      onclick: confirmTap(async () => {
                        const r = await post('/api/pantry/clear-expired', {});
                        toast(`Threw out ${plural(r.removed, 'item')}`);
                        await reload();
                      }, `Remove ${expired}?`),
                    },
                    icon('trash'),
                    'Clear expired',
                  ),
              },
              h('div', { class: 'pt-chips' }, soon.map((i) => h('button', { class: 'pt-chip', type: 'button', onclick: () => editSheet(i) }, h('span', {}, i.name), expiryBadge(i)))),
            ),
          ]
        : []),
    );
    if (!data.items.length) {
      listHost.replaceChildren(card({}, empty('fridge', 'Your pantry is empty', 'Add what you have above, put away your shopping, or send your Jumbo receipt to Claude to fill it in one go.')));
      return;
    }
    listHost.replaceChildren(
      ...data.groups.map((g) =>
        h(
          'section',
          { class: 'card flush sh-group' },
          h('div', { class: 'sh-group-head pt-group-head' }, h('span', { class: 'sh-group-title' }, g.label), h('span', { class: 'badge' }, String(g.items.length)), h('span', { class: 'spacer' })),
          h('div', { class: 'sh-items' }, g.items.map(row)),
        ),
      ),
    );
  }

  draw();
  return { reload, node: h('section', { class: 'stack sh-section', id: 'pantry', 'aria-label': 'Pantry' }, head, card({ class: 'sh-add-card' }, add), soonHost, listHost, receiptTip) };
}
