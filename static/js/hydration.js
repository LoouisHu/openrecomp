/**
 * Hydration: the Today card (progress, one-tap drinks with Undo, the split per drink, the day's entries) and the
 * "custom drink" sheet. Drink types mirror src/hydration.ts.
 */
import { del, post } from './api.js';
import { bar, busy, buzz, card, confirmTap, field, fmt, h, icon, numVal, openSheet, toast, toastError, unitInput } from './dom.js';

export const DRINKS = [
  { type: 'water', label: 'Water', icon: 'drop', presets: [250, 500] },
  { type: 'coffee', label: 'Coffee', icon: 'coffee', presets: [200] },
  { type: 'coke_zero', label: 'Coke Zero', icon: 'can', presets: [330] },
  { type: 'tea', label: 'Tea', icon: 'cup', presets: [250] },
  { type: 'sparkling_water', label: 'Sparkling water', icon: 'bubbles', presets: [330] },
  { type: 'electrolytes', label: 'Electrolyte drink', icon: 'bolt', presets: [500] },
  { type: 'other', label: 'Other', icon: 'glass', presets: [250] },
];
const BY_TYPE = Object.fromEntries(DRINKS.map((d) => [d.type, d]));
export const drinkOf = (type) => BY_TYPE[type] ?? BY_TYPE.other;

const AMOUNTS = [150, 200, 250, 330, 500, 750];

/** 1850 → "1.85 L", 600 → "600 ml". */
export const litres = (ml) => (ml == null ? '—' : Math.abs(ml) >= 1000 ? `${fmt(ml / 1000, 2)} L` : `${fmt(ml)} ml`);

/** "Water 1,000 ml" / "Coffee 2× · 400 ml". */
export const typeSummary = (t) => (t.count > 1 && t.drinkType !== 'water' ? `${t.label} ${t.count}× · ${fmt(t.totalMl)} ml` : `${t.label} ${fmt(t.totalMl)} ml`);

const timeOf = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};

/** POST one drink, buzz, and offer Undo. Returns the entry (or undefined on error). */
export async function logDrink(date, drinkType, amountMl, label, onChange, btn) {
  return busy(btn, async () => {
    const entry = await post('/api/hydration', { date, drinkType, amountMl, label: label || undefined });
    buzz();
    toast(`${label || drinkOf(drinkType).label} · +${fmt(amountMl)} ml`, {
      action: {
        label: 'Undo',
        fn: async () => {
          try {
            await del(`/api/hydration/${entry.id}`);
            buzz([8, 40, 8]);
            await onChange();
          } catch (err) {
            toastError(err);
          }
        },
      },
    });
    await onChange();
    return entry;
  });
}

let entriesOpen = false;

/**
 * The hydration card. `data` is { totalMl, goalMl, progress, byType, entries } (the dashboard's `hydration`
 * or GET /api/hydration); `onChange` reloads after a write; `note`: a reminder under the bar.
 */
export function hydrationCard({ date, data, onChange, title = 'Hydration', action, note }) {
  const hit = data.totalMl >= data.goalMl;
  const left = Math.max(0, data.goalMl - data.totalMl);
  const status = hit ? h('span', { class: 'badge water' }, icon('check'), 'Goal hit') : h('span', { class: 'badge' }, `${litres(left)} to go`);

  // What you drink most, worked out by the server (quickDrinks).
  const quick = (data.quick ?? DRINKS.slice(0, 3).map((d) => ({ drinkType: d.type, label: '', amountMl: d.presets[0] }))).map((q) => {
    const d = drinkOf(q.drinkType);
    const b = h(
      'button',
      { type: 'button', class: ['chip', 'hy-quick', `hy-${q.drinkType}`], 'aria-label': `Add ${q.amountMl} ml ${q.label || d.label}`, onclick: () => logDrink(date, q.drinkType, q.amountMl, q.label, onChange, b) },
      icon(d.icon),
      h('span', {}, q.label || d.label),
      h('b', {}, `+${fmt(q.amountMl)}`),
    );
    return b;
  });
  const custom = h('button', { type: 'button', class: 'chip chip-add hy-quick', onclick: () => openDrinkSheet(date, onChange) }, icon('plus'), 'Custom');

  const breakdown = data.byType.length
    ? h(
        'div',
        { class: 'hy-breakdown' },
        data.byType.map((t) => h('span', { class: ['hy-type', `hy-${t.drinkType}`] }, icon(drinkOf(t.drinkType).icon), typeSummary(t))),
      )
    : h('p', { class: 'small muted' }, 'Nothing logged yet. Coffee, tea and Coke Zero count towards your fluids too.');

  const list = h(
    'div',
    { class: 'list hy-entries', hidden: !entriesOpen },
    [...data.entries].reverse().map((e) => {
      const d = drinkOf(e.drinkType);
      return h(
        'div',
        { class: 'list-item hy-entry' },
        h('span', { class: ['hy-ic', `hy-${e.drinkType}`] }, icon(d.icon)),
        h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, e.label || d.label), h('div', { class: 'li-sub' }, [timeOf(e.createdAt), e.label && d.label].filter(Boolean).join(' · '))),
        h('div', { class: 'li-end strong' }, `${fmt(e.amountMl)} ml`),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost btn-icon btn-sm',
            'aria-label': `Delete ${e.label || d.label} ${e.amountMl} ml`,
            onclick: confirmTap(async () => {
              await del(`/api/hydration/${e.id}`);
              buzz();
              toast(`Removed ${e.label || d.label}`);
              await onChange();
            }, 'Delete?'),
          },
          icon('trash'),
        ),
      );
    }),
  );
  const toggle =
    data.entries.length > 0 &&
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost btn-sm hy-toggle',
        'aria-expanded': String(entriesOpen),
        onclick: (ev) => {
          entriesOpen = !entriesOpen;
          list.hidden = !entriesOpen;
          ev.currentTarget.setAttribute('aria-expanded', String(entriesOpen));
          ev.currentTarget.replaceChildren(icon(entriesOpen ? 'chevronUp' : 'chevronDown'), entriesOpen ? 'Hide drinks' : `Show ${data.entries.length} ${data.entries.length === 1 ? 'drink' : 'drinks'}`);
        },
      },
      icon(entriesOpen ? 'chevronUp' : 'chevronDown'),
      entriesOpen ? 'Hide drinks' : `Show ${data.entries.length} ${data.entries.length === 1 ? 'drink' : 'drinks'}`,
    );

  return card(
    { title, class: 'hy-card', action },
    h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'hy-top' },
        h('span', { class: 'hy-ic big' }, icon('drop')),
        h('span', { class: 'hy-value' }, litres(data.totalMl)),
        h('span', { class: 'hy-of' }, `/ ${litres(data.goalMl)}`),
        h('span', { class: 'spacer' }),
        status,
      ),
      h('div', { role: 'meter', 'aria-label': 'Fluids today', 'aria-valuemin': 0, 'aria-valuemax': data.goalMl, 'aria-valuenow': data.totalMl }, bar(data.progress, 'water')),
      note && h('p', { class: 'small muted' }, note),
      h('div', { class: 'chips hy-quick-row' }, quick, custom),
      breakdown,
      toggle,
      list,
    ),
  );
}

/** A compact sheet: any drink type, any amount, an optional label. */
export function openDrinkSheet(date, onChange, initialType = 'water') {
  let type = initialType;
  let typed = false;
  const amount = unitInput('ml', { value: drinkOf(type).presets[0], step: '10', min: 1, max: 3000, inputmode: 'numeric', 'aria-label': 'Amount in ml' });
  amount.input.addEventListener('input', () => (typed = true));
  const label = h('input', { type: 'text', maxlength: 60, placeholder: 'Optional, e.g. "Flat white"', autocomplete: 'off' });
  const errorEl = h('p', { class: 'form-error', role: 'alert', hidden: true });

  const typeBtns = DRINKS.map((d) =>
    h(
      'button',
      {
        type: 'button',
        class: ['chip', 'hy-pick', `hy-${d.type}`, d.type === type && 'on'],
        'aria-pressed': String(d.type === type),
        onclick: () => {
          type = d.type;
          for (const [i, b] of typeBtns.entries()) {
            const on = DRINKS[i].type === type;
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', String(on));
          }
          if (!typed) amount.input.value = String(d.presets[0]);
        },
      },
      icon(d.icon),
      d.label,
    ),
  );
  const amountChips = h(
    'div',
    { class: 'chips' },
    AMOUNTS.map((ml) =>
      h(
        'button',
        {
          type: 'button',
          class: 'chip',
          onclick: () => {
            amount.input.value = String(ml);
            typed = true;
          },
        },
        `${ml} ml`,
      ),
    ),
  );

  const addBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-lg btn-block' }, icon('plus'), 'Add drink');
  openSheet('Add a drink', (close) =>
    h(
      'form',
      {
        class: 'stack',
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          errorEl.hidden = true;
          const ml = numVal(amount.input);
          if (ml == null || ml < 1 || ml > 3000) {
            errorEl.textContent = 'Enter an amount between 1 and 3000 ml.';
            errorEl.hidden = false;
            amount.input.focus();
            return;
          }
          const entry = await logDrink(date, type, Math.round(ml), label.value.trim(), onChange, addBtn);
          if (entry) close();
        },
      },
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Drink'), h('div', { class: 'chips hy-picker' }, typeBtns)),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Amount'), h('div', { class: 'stack tight' }, amount, amountChips)),
      field('Label', label),
      errorEl,
      addBtn,
    ),
  );
}
