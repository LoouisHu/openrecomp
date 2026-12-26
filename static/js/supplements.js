/**
 * Supplements & medications, shared by Today and Body: one chip per daily slot (tap to tick, saved right away with
 * PUT /api/supplements/log) and the short badges of the Body history table. Items come from the server
 * (src/supplements.ts daySupplements / rangeSupplementLogs).
 */
import { put } from './api.js';
import { buzz, h, icon, toast, toastError } from './dom.js';

/** "Creatine · PM": the slot label only when it says something (several slots, or not just "Daily"). */
export function slotLabel(item, slot) {
  const showSlot = item.slots.length > 1 || slot.label.toLowerCase() !== 'daily';
  return showSlot ? `${item.name} · ${slot.label}` : item.name;
}

/**
 * The chips for one day. `onChange(item, items)` gets the server's view after each tick. Returns a .supp-grid, or
 * null when there is nothing set up (the caller shows its own empty state).
 */
export function supplementChips({ date, items, onChange, toastOnTick = false }) {
  if (!items?.length) return null;
  const chips = [];
  for (const item of items) {
    for (const slot of item.slots) {
      const label = slotLabel(item, slot);
      const b = h(
        'button',
        {
          type: 'button',
          class: ['chip', slot.taken && 'on', item.kind === 'medication' && 'chip-med', !item.active && 'chip-archived'],
          'aria-pressed': String(!!slot.taken),
          title: [item.kind === 'medication' ? 'Medication' : null, !item.active ? 'archived' : null, item.notes || null].filter(Boolean).join(' · ') || null,
          onclick: async () => {
            const next = !b.classList.contains('on');
            const set = (v) => {
              b.classList.toggle('on', v);
              b.setAttribute('aria-pressed', String(v));
            };
            set(next);
            buzz();
            try {
              const r = await put('/api/supplements/log', { date, supplementId: item.id, slotId: slot.id, taken: next });
              slot.taken = next;
              if (toastOnTick) toast(`${label} ${next ? 'ticked' : 'unticked'}`, { ms: 1400 });
              onChange?.(r.item, r.items);
            } catch (err) {
              set(!next);
              toastError(err);
            }
          },
        },
        h('span', { class: 'tick' }, icon('check')),
        h('span', {}, label),
        item.dose && h('span', { class: 'chip-sub' }, item.dose),
      );
      chips.push(b);
    }
  }
  return h('div', { class: 'supp-grid' }, chips);
}

/** "Nothing set up yet" with a link to Settings. */
export function supplementsEmpty() {
  return h('p', { class: 'small muted' }, 'No supplements or medications yet. ', h('a', { href: '/settings#supplements' }, 'Add in Settings'), '.');
}

/** History badges for one day ([{ code, count, name, slots }]): "C", "C×2", "Mg"… or a dash. */
export function supplementBadges(list) {
  if (!list?.length) return h('span', { class: 'faint' }, '—');
  return h(
    'span',
    { class: 'bd-supps' },
    list.map((b) => h('span', { class: ['badge', b.kind === 'medication' ? 'mj' : 'protein'], title: [b.name, b.slots?.join(' + ')].filter(Boolean).join(' · ') }, b.count > 1 ? `${b.code}×${b.count}` : b.code)),
  );
}
