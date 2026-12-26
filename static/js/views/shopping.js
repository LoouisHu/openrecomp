/**
 * The Shop page: the shopping list and the pantry (pantry.js) side by side on wide screens, stacked on phones.
 * Shopping list: one field that takes several items at once and finds their aisles, smart generation (saved meals /
 * frequent foods / staples, without what is at home), aisle groups with one-tap check-off, and putting everything
 * bought away in the pantry in one go.
 */
import { addDays, del, get, patch, post } from '../api.js';
import { buzz, busy, card, empty, field, fmt, h, icon, openSheet, plural, segmented, toast, toastError } from '../dom.js';
import { AISLES, guessGrocery, packs } from '../groceries.js';
import { LOCATIONS, pantrySection, quickAdd } from './pantry.js';

const COLLAPSE_KEY = 'recomp.shopping.collapsed';
function loadCollapsed() {
  try {
    return new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? '[]'));
  } catch {
    return new Set();
  }
}
function saveCollapsed(set) {
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...set]));
  } catch {
    /* private mode */
  }
}

export default async function render(ctx) {
  let data = await get('/api/shopping');
  const aisles = () => data.aisles ?? {};
  const pantryP = pantrySection(ctx, { onShoppingChange: () => reload(), aisles });
  const collapsed = loadCollapsed();
  let showGenerate = false;

  const sub = h('span', { class: 'small muted' });
  const head = h('div', { class: 'page-head' }, h('h1', {}, 'Shop'), h('p', { class: 'sub' }, 'Your shopping list and what you have at home.'));
  const listHead = h('div', { class: 'sh-section-head' }, h('h2', {}, icon('cart'), 'Shopping list'), sub);
  const actionsHost = h('div', { class: 'stack' });
  const listHost = h('div', { class: 'stack sh-groups' });
  const awayHost = h('div', { class: 'sh-away', hidden: true });

  const reload = async () => {
    data = await get('/api/shopping');
    draw();
  };

  /* ---------- quick add */
  const aisleLabel = (value) => AISLES.find((a) => a.value === value)?.label ?? 'Cupboard & other';
  const add = quickAdd({
    placeholder: 'Skyr x2, bananas, 500 g chicken',
    label: 'Items to get',
    describe: (x) => aisleLabel(guessGrocery(x.name, aisles()).aisle),
    save: (x) => post('/api/shopping', { name: x.name, quantity: x.quantity, category: guessGrocery(x.name, aisles()).aisle }),
    done: async (items) => {
      toast(items.length > 1 ? `Added ${items.length} items` : `Added ${items[0].name}`, { ms: 1600 });
      await reload();
    },
  });

  /* ---------- actions */
  /** Fill the list. What is at home stays off it, unless asked for. */
  function generate(body, btn, what) {
    return busy(btn, async () => {
      const r = await post('/api/shopping/generate', { skipAtHome: true, ...body });
      data = { ...data, items: r.items, remaining: r.remaining };
      const home = r.atHome ?? [];
      const names = home.length > 3 ? `${home.slice(0, 2).join(', ')} and ${home.length - 2} more` : home.join(', ');
      toast(`${r.added ? `Added ${plural(r.added, 'item')} from ${what}` : `Nothing new from ${what}`}${home.length ? `. At home already: ${names}` : ''}`, {
        type: r.added ? 'success' : 'info',
        ...(home.length ? { ms: 9000, action: { label: 'Add those too', fn: () => generate({ ...body, skipAtHome: false }, null, what) } } : {}),
      });
      showGenerate = false;
      draw();
      return true;
    });
  }

  /** Which saved meals to shop for. */
  async function mealsSheet() {
    const { savedMeals } = await get('/api/saved-meals');
    const meals = savedMeals.filter((m) => m.items.length);
    const { close } = openSheet('Shop for your meals', () => {
      if (!meals.length) return empty('book', 'No saved meals yet', 'Log a meal on Food and choose “Save as meal”. Its ingredients can then go on the list in one tap.', h('a', { class: 'btn', href: '/food', onclick: () => close() }, icon('food'), 'Go to Food'));
      const chosen = new Set();
      const go = h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => generate({ sources: ['saved_meals'], savedMealIds: [...chosen] }, go, plural(chosen.size, 'meal')).then((ok) => ok && close()) });
      const drawGo = () => {
        go.disabled = !chosen.size;
        go.replaceChildren(icon('plus'), chosen.size ? `Add the ingredients of ${plural(chosen.size, 'meal')}` : 'Choose your meals');
      };
      drawGo();
      return h(
        'div',
        { class: 'stack' },
        h('p', { class: 'small muted' }, 'Choose what you are going to make. What you have at home stays off the list.'),
        h(
          'div',
          { class: 'stack tight' },
          meals.map((m) =>
            h(
              'label',
              { class: 'sh-meal' },
              h('input', { type: 'checkbox', onchange: (e) => (chosen[e.currentTarget.checked ? 'add' : 'delete'](m.id), drawGo()) }),
              h('span', {}, h('b', {}, m.name), h('span', { class: 'small muted' }, m.items.map((i) => i.label).join(', '))),
            ),
          ),
        ),
        h('div', { class: 'sh-foot' }, go),
      );
    });
  }

  function drawActions() {
    const genBtn = h(
      'button',
      {
        class: 'btn btn-block',
        type: 'button',
        'aria-expanded': String(showGenerate),
        onclick: () => {
          showGenerate = !showGenerate;
          drawActions();
        },
      },
      icon('sparkles'),
      'Smart list',
    );
    const option = (iconName, title, desc, fn) => {
      const b = h(
        'button',
        { class: 'sh-gen-opt', type: 'button', onclick: () => fn(b) },
        h('span', { class: 'sh-gen-icon' }, icon(iconName)),
        h('span', { class: 'sh-gen-text' }, h('b', {}, title), h('span', { class: 'small muted' }, desc)),
        icon('chevronRight', 'sh-gen-chev'),
      );
      return b;
    };
    actionsHost.replaceChildren(
      ...[
        genBtn,
        showGenerate &&
          card(
            { title: 'Fill the list from', class: 'sh-gen' },
            h(
              'div',
              { class: 'stack tight' },
              option('book', 'Meals you are going to make', 'The ingredients of the saved meals you choose', (b) => busy(b, mealsSheet)),
              option('repeat', 'What you eat most', 'Your most logged foods of the last two weeks', (b) => generate({ sources: ['frequent'] }, b, 'what you eat most')),
              option('star', 'Your staples', 'The foods with a star in your library', (b) => generate({ sources: ['staples'] }, b, 'your staples')),
            ),
            h('p', { class: 'tiny faint mt-1' }, 'What you have at home is left out, and nothing gets on the list twice.'),
          ),
      ].filter(Boolean),
    );
  }

  /* ---------- back home: the ticked items go into the pantry */
  function drawAway() {
    const n = data.items.filter((i) => i.checked).length;
    awayHost.hidden = !n;
    awayHost.replaceChildren(h('span', {}, h('b', { class: 'num' }, fmt(n)), ' in your basket'), h('button', { class: 'btn btn-primary', type: 'button', onclick: awaySheet }, icon('fridge'), 'Put away'));
  }

  function awaySheet() {
    const rows = data.items
      .filter((i) => i.checked)
      .slice(0, 100)
      .map((item) => {
        const g = guessGrocery(item.name, { ...aisles(), [item.name.toLowerCase()]: item.category });
        return { item, keep: g.food && item.category !== 'supplements', location: g.place, days: g.days, ...packs(item.quantity) };
      });
    const { close } = openSheet(`Put away ${plural(rows.length, 'item')}`, () => {
      const go = h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => send(go, rows) });
      const none = h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => send(none, rows.map((r) => ({ ...r, keep: false }))) }, 'Only clear them from the list');
      const send = (btn, list) =>
        busy(btn, async () => {
          const r = await post('/api/shopping/put-away', {
            items: list.map((x) => (x.keep ? { id: x.item.id, count: x.count, size: x.size, location: x.location, expiresOn: x.date.value || null } : { id: x.item.id, keep: false })),
          });
          close();
          buzz();
          toast(r.added + r.merged ? `${plural(r.added + r.merged, 'item')} in the pantry` : `Cleared ${plural(r.removed, 'item')}`);
          await Promise.all([reload(), pantry.reload()]);
        });
      const drawGo = () => {
        const n = rows.filter((r) => r.keep).length;
        go.replaceChildren(icon('fridge'), n ? `Put ${n} in the pantry` : 'Clear the list');
        none.hidden = !n;
      };
      const nodes = rows.map((r) => {
        const hint = h('span', { class: 'tiny faint' });
        const setDate = (own) => {
          if (!own) r.date.value = r.days != null && r.location !== 'freezer' ? addDays(ctx.today, r.days) : '';
          hint.textContent = own || !r.date.value ? 'Best before' : 'Best before (a guess)';
          r.own = own;
        };
        r.date = h('input', { type: 'date', class: 'input-sm', min: ctx.today, 'aria-label': `Best before for ${r.item.name}`, oninput: () => setDate(true) });
        const more = h(
          'div',
          { class: 'sh-put-more', hidden: !r.keep },
          h('div', {}, h('span', { class: 'tiny faint' }, 'Goes in'), segmented(LOCATIONS, r.location, (v) => ((r.location = v), !r.own && setDate(false)), { class: 'block', label: `Where ${r.item.name} goes` })),
          h('label', {}, hint, r.date),
        );
        setDate(false);
        return h(
          'div',
          { class: 'sh-put' },
          h(
            'label',
            { class: 'check' },
            h('input', { type: 'checkbox', checked: r.keep, onchange: (e) => ((r.keep = e.currentTarget.checked), (more.hidden = !r.keep), drawGo()) }),
            h('span', { class: 'sh-put-name' }, h('b', {}, r.item.name), r.item.quantity && h('span', { class: 'small muted num' }, r.item.quantity)),
          ),
          more,
        );
      });
      drawGo();
      return h('div', { class: 'stack' }, h('p', { class: 'small muted' }, 'Untick what does not belong in the pantry. The dates are guesses: the pack knows better.'), h('div', { class: 'sh-puts' }, nodes), h('div', { class: 'sh-foot stack tight' }, go, none));
    });
  }

  /* ---------- list */
  function toggle(item) {
    const prev = item.checked;
    item.checked = !prev;
    // Move it to the end of the list so unchecked items stay on top in their aisle.
    data.items = data.items.filter((i) => i !== item).concat(item);
    if (item.checked) buzz(10);
    draw();
    patch(`/api/shopping/${item.id}`, { checked: item.checked }).catch((err) => {
      item.checked = prev;
      draw();
      toastError(err);
    });
  }

  async function remove(item) {
    try {
      await del(`/api/shopping/${item.id}`);
    } catch (err) {
      return toastError(err);
    }
    data.items = data.items.filter((i) => i !== item);
    draw();
    toast(`Removed ${item.name}`, {
      action: {
        label: 'Undo',
        fn: async () => {
          try {
            await post('/api/shopping', { name: item.name, category: item.category, quantity: item.quantity });
            if (item.checked) {
              const fresh = (await get('/api/shopping')).items.find((i) => i.name.toLowerCase() === item.name.toLowerCase());
              if (fresh) await patch(`/api/shopping/${fresh.id}`, { checked: true });
            }
            await reload();
          } catch (err) {
            toastError(err);
          }
        },
      },
    });
  }

  function qtyControl(item) {
    const btn = h('button', { class: ['sh-qty', !item.quantity && 'none'], type: 'button', 'aria-label': `Quantity for ${item.name}` }, item.quantity || '+ qty');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const input = h('input', { type: 'text', class: 'input-sm sh-qty-edit', value: item.quantity, maxlength: 60, placeholder: 'e.g. 1 kg', 'aria-label': `Quantity for ${item.name}` });
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const v = input.value.trim();
        if (!save || v === item.quantity) return void input.replaceWith(qtyControl(item));
        const prev = item.quantity;
        item.quantity = v;
        input.replaceWith(qtyControl(item));
        try {
          await patch(`/api/shopping/${item.id}`, { quantity: v });
        } catch (err) {
          item.quantity = prev;
          draw();
          toastError(err);
        }
      };
      input.addEventListener('click', (ev) => ev.stopPropagation());
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          finish(true);
        } else if (ev.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
      btn.replaceWith(input);
      input.focus();
      input.select();
    });
    return btn;
  }

  function row(item) {
    return h(
      'div',
      { class: ['sh-item', item.checked && 'checked'] },
      h(
        'button',
        { class: 'sh-check', type: 'button', role: 'checkbox', 'aria-checked': String(item.checked), 'aria-label': item.name, onclick: () => toggle(item) },
        h('span', { class: 'sh-box' }, icon('check')),
        h('span', { class: 'sh-name' }, item.name),
      ),
      qtyControl(item),
      h('button', { class: 'btn btn-ghost btn-icon btn-sm sh-del', type: 'button', 'aria-label': `Change ${item.name}`, onclick: () => editSheet(item) }, icon('edit')),
    );
  }

  /** Another name or aisle, or off the list. */
  function editSheet(item) {
    const { close } = openSheet(item.name, () => {
      const nameIn = h('input', { type: 'text', value: item.name, maxlength: 120, required: true, autocomplete: 'off' });
      const qtyIn = h('input', { type: 'text', value: item.quantity, maxlength: 60, placeholder: 'e.g. 2× or 1 kg', autocomplete: 'off' });
      let aisle = item.category;
      const chips = AISLES.map((a) =>
        h(
          'button',
          {
            class: ['chip', a.value === aisle && 'on'],
            type: 'button',
            'aria-pressed': String(a.value === aisle),
            onclick: (e) => {
              aisle = a.value;
              for (const c of chips) {
                c.classList.toggle('on', c === e.currentTarget);
                c.setAttribute('aria-pressed', String(c === e.currentTarget));
              }
            },
          },
          a.label,
        ),
      );
      const save = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, icon('save'), 'Save');
      return h(
        'form',
        {
          class: 'stack',
          onsubmit: (e) => {
            e.preventDefault();
            busy(save, async () => {
              await patch(`/api/shopping/${item.id}`, { name: nameIn.value.trim(), quantity: qtyIn.value.trim(), category: aisle });
              close();
              await reload();
            });
          },
        },
        field('Name', nameIn),
        field('How much', qtyIn),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Aisle'), h('div', { class: 'chips' }, chips)),
        save,
        h('button', { class: 'btn btn-danger btn-block', type: 'button', onclick: () => (close(), remove(item)) }, icon('trash'), 'Take off the list'),
      );
    });
  }

  function draw() {
    if (!ctx.alive()) return;
    const remaining = data.items.filter((i) => !i.checked).length;
    sub.textContent = data.items.length ? (remaining ? `${plural(remaining, 'item')} to get` : 'All done. Nice.') : '';
    drawActions();
    drawAway();
    if (!data.items.length) {
      listHost.replaceChildren(card({}, empty('cart', 'Your list is empty', 'Type everything at once with commas in between, paste a list, or fill it from your meals.')));
      return;
    }
    listHost.replaceChildren(
      ...AISLES.map((c) => {
        const items = data.items.filter((i) => i.category === c.value);
        if (!items.length) return null;
        const open = !collapsed.has(c.value);
        const left = items.filter((i) => !i.checked);
        const ordered = left.concat(items.filter((i) => i.checked));
        return h(
          'section',
          { class: ['card flush sh-group', !left.length && 'done'] },
          h(
            'button',
            {
              class: 'sh-group-head',
              type: 'button',
              'aria-expanded': String(open),
              onclick: () => {
                if (open) collapsed.add(c.value);
                else collapsed.delete(c.value);
                saveCollapsed(collapsed);
                draw();
              },
            },
            h('span', { class: 'sh-group-title' }, c.label),
            h('span', { class: ['badge', left.length ? 'protein' : ''] }, left.length ? `${fmt(left.length)} left` : 'done'),
            h('span', { class: 'spacer' }),
            h('span', { class: 'tiny faint num' }, `${items.length - left.length}/${items.length}`),
            icon(open ? 'chevronUp' : 'chevronDown', 'sh-chev'),
          ),
          open && h('div', { class: 'sh-items' }, ordered.map(row)),
        );
      }).filter(Boolean),
    );
  }

  draw();
  const pantry = await pantryP;
  if (!ctx.alive()) return;
  ctx.root.replaceChildren(
    head,
    h(
      'div',
      { class: 'grid-2 sh-page' },
      h('section', { class: 'col sh-section', id: 'list', 'aria-label': 'Shopping list' }, listHead, card({ class: 'sh-add-card' }, add), actionsHost, listHost, awayHost),
      h('div', { class: 'col' }, pantry.node),
    ),
  );
  if (ctx.tab === 'pantry') pantry.node.scrollIntoView({ block: 'start' });
}
