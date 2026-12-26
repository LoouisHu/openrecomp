/**
 * Admin (admins only): the accounts on this Recomp. Add someone (they get a one-time invite link, emailed through
 * Nightmail when an address is given, and always shown here to copy), make a fresh invite or reset link, switch
 * Mounjaro tracking per account, enable/disable accounts and give or take admin rights.
 */
import { get, patch, post } from '../api.js';
import { busy, card, empty, field, h, icon, inWords, openSheet, toast, toastError } from '../dom.js';

const dt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const when = (iso) => (iso ? dt.format(new Date(iso)) : 'never');

export default async function render(ctx) {
  if (ctx.me?.role !== 'admin') {
    ctx.root.replaceChildren(empty('alert', 'Admins only', 'Your account cannot manage other accounts.'));
    return;
  }
  let data = await get('/api/admin/users');
  if (!ctx.alive()) return;

  const listHost = h('div', { class: 'list' });
  const addBtn = h('button', { type: 'button', class: 'btn btn-primary', onclick: () => addUserSheet() }, icon('plus'), 'Add account');
  const mailNote = h('p', { class: 'small muted' });

  function paint() {
    mailNote.textContent = data.mailConfigured
      ? 'Invites and reset links are emailed through Nightmail when an account has an email address; you can always copy the link too.'
      : 'Email is not configured on the server (RECOMP_NIGHTMAIL_KEY), so emails go to the outbox folder: copy the link and send it yourself.';
    listHost.replaceChildren(...data.users.map(userRow));
  }

  function replaceUser(u) {
    data.users = data.users.map((x) => (x.id === u.id ? u : x));
    paint();
  }

  /** A switch that PATCHes one field and reverts itself when the server refuses. */
  function toggle(u, key, label, value, hint) {
    const input = h('input', { type: 'checkbox', checked: value });
    input.addEventListener('change', async () => {
      const want = input.checked;
      const payload = key === 'role' ? { role: want ? 'admin' : 'user' } : { [key]: want };
      input.disabled = true;
      try {
        const updated = await patch(`/api/admin/users/${u.id}`, payload);
        replaceUser(updated);
        toast(`${updated.displayName}: ${label.toLowerCase()} ${want ? 'on' : 'off'}`);
      } catch (err) {
        input.checked = !want;
        toastError(err);
      } finally {
        input.disabled = false;
      }
    });
    return h('label', { class: 'check', title: hint }, input, label);
  }

  function statusBadge(u) {
    if (!u.active) return h('span', { class: 'badge danger' }, 'Disabled');
    if (u.pendingInvite) return h('span', { class: 'badge warn' }, 'Invite pending');
    return h('span', { class: 'badge protein' }, 'Active');
  }

  function userRow(u) {
    const isMe = u.id === ctx.me.id;
    const linkBtn = h(
      'button',
      { type: 'button', class: 'btn btn-sm', onclick: () => linkSheet(u) },
      icon('link'),
      u.pendingInvite ? 'Invite link' : 'Reset link',
    );
    return h(
      'div',
      { class: 'list-item admin-user' },
      h(
        'div',
        { class: 'li-main stack' },
        h(
          'div',
          { class: 'row' },
          h('span', { class: 'li-title' }, u.displayName),
          u.role === 'admin' && h('span', { class: 'badge kcal' }, 'Admin'),
          statusBadge(u),
          isMe && h('span', { class: 'badge' }, 'You'),
        ),
        h('div', { class: 'li-sub' }, `@${u.username}${u.email ? ` · ${u.email}` : ' · no email'} · ${u.timeZone}`),
        h('div', { class: 'li-sub' }, u.pendingInvite ? (u.inviteExpiresAt ? `Invite valid until ${when(u.inviteExpiresAt)}` : 'Invite expired: make a new link') : `Last sign-in: ${when(u.lastLoginAt)}`),
        h(
          'div',
          { class: 'admin-toggles' },
          toggle(u, 'mounjaroEnabled', 'Mounjaro', u.mounjaroEnabled, 'Show Mounjaro tracking for this account'),
          toggle(u, 'shopEnabled', 'Shop', u.shopEnabled, 'Show Shop & Pantry in the menu for this account'),
          toggle(u, 'active', 'Active', u.active, 'Disabled accounts cannot sign in'),
          toggle(u, 'role', 'Admin', u.role === 'admin', 'Admins manage accounts'),
        ),
      ),
      h('div', { class: 'li-end' }, linkBtn),
    );
  }

  /** Shows a fresh one-time link with a copy button, and whether the email went out. */
  function showLink(u, r) {
    const input = h('input', { type: 'text', value: r.inviteUrl, readOnly: true, 'aria-label': 'Link', onfocus: (e) => e.currentTarget.select() });
    const copyBtn = h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => copy(r.inviteUrl, input) }, icon('copy'), 'Copy link');
    const mailLine = r.mailSent
      ? h('p', { class: 'small' }, `Emailed to ${u.email}.`)
      : r.mailError
        ? h('p', { class: 'small c-warn' }, `Not emailed: ${r.mailError}. Send the link yourself.`)
        : h('p', { class: 'small muted' }, 'Not emailed. Send the link yourself.');
    const expiry = r.purpose === 'invite' ? 'It works once and expires in 7 days.' : 'It works once and expires in 30 minutes.';
    openSheet(r.purpose === 'invite' ? `Invite for ${u.displayName}` : `Reset link for ${u.displayName}`, h('div', { class: 'stack' }, h('p', { class: 'small muted' }, `${expiry} Older links for this account no longer work.`), input, copyBtn, mailLine));
  }

  function linkSheet(u) {
    const purpose = u.pendingInvite ? 'invite' : 'reset';
    const sendEmail = h('input', { type: 'checkbox', checked: !!u.email, disabled: !u.email });
    const go = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('link'), purpose === 'invite' ? 'Make invite link' : 'Make reset link');
    const { close } = openSheet(
      purpose === 'invite' ? `Invite ${u.displayName}` : `Reset password for ${u.displayName}`,
      h(
        'form',
        {
          class: 'stack',
          onsubmit: (e) => {
            e.preventDefault();
            busy(go, async () => {
              const r = await post(`/api/admin/users/${u.id}/invite`, { purpose, sendEmail: sendEmail.checked });
              close.force();
              data = await get('/api/admin/users');
              paint();
              showLink(u, r);
            });
          },
        },
        h('p', { class: 'small muted' }, purpose === 'invite' ? 'A one-time link to choose a password (valid 7 days).' : 'A one-time link to choose a new password (valid 30 minutes). The current password keeps working until it is used.'),
        h('label', { class: 'check' }, sendEmail, u.email ? `Email it to ${u.email}` : 'No email address on this account'),
        go,
      ),
    );
  }

  function addUserSheet() {
    const username = h('input', { type: 'text', name: 'username', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', required: true, maxlength: 32, placeholder: 'jane' });
    const displayName = h('input', { type: 'text', name: 'displayName', autocomplete: 'off', maxlength: 80, placeholder: 'Jane Doe' });
    const email = h('input', { type: 'email', name: 'email', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: 254, placeholder: 'jane@example.com' });
    const mounjaro = h('input', { type: 'checkbox', checked: false });
    const shop = h('input', { type: 'checkbox', checked: false });
    const admin = h('input', { type: 'checkbox', checked: false });
    const sendEmail = h('input', { type: 'checkbox', checked: true });
    const errorEl = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const save = h('button', { type: 'submit', class: 'btn btn-primary btn-block btn-lg' }, icon('plus'), 'Create account');
    const { close } = openSheet(
      'Add account',
      h(
        'form',
        {
          class: 'stack',
          novalidate: true,
          onsubmit: (e) => {
            e.preventDefault();
            errorEl.hidden = true;
            busy(save, async () => {
              try {
                const r = await post('/api/admin/users', {
                  username: username.value.trim(),
                  displayName: displayName.value.trim() || undefined,
                  email: email.value.trim() || null,
                  mounjaroEnabled: mounjaro.checked,
                  shopEnabled: shop.checked,
                  role: admin.checked ? 'admin' : 'user',
                  timeZone: ctx.me.timeZone,
                  sendEmail: sendEmail.checked && !!email.value.trim(),
                });
                close.force();
                data = await get('/api/admin/users');
                paint();
                showLink(r.user, r);
              } catch (err) {
                errorEl.textContent = inWords(err.message);
                errorEl.hidden = false;
                throw err;
              }
            });
          },
        },
        field('Username', username, 'Used to sign in: letters, digits, dots, dashes.'),
        field('Display name', displayName),
        field('Email (optional)', email, 'For the invite and for password resets.'),
        h('label', { class: 'check' }, mounjaro, 'Mounjaro tracking'),
        h('label', { class: 'check' }, shop, 'Shop & Pantry menu'),
        h('label', { class: 'check' }, admin, 'Admin (can manage accounts)'),
        h('label', { class: 'check' }, sendEmail, 'Email the invite (Nightmail)'),
        errorEl,
        save,
      ),
    );
    username.focus();
  }

  paint();
  ctx.root.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, 'Admin'), h('div', { class: 'sub' }, 'Accounts on this Recomp: each has its own private data.')),
    card({ title: 'Accounts', hint: `${data.users.filter((u) => u.active).length} active`, action: addBtn }, mailNote, listHost),
  );
}

/** Copy to the clipboard, falling back to selecting the text. */
async function copy(text, input) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Link copied');
  } catch {
    input.focus();
    input.select();
    toast('Select and copy the link', { type: 'info' });
  }
}
