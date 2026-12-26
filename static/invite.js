// /invite/<token>: choose a password. Checks the two passwords match before posting,
// shows the server's message in place, and opens the app once signed in. The form also works without this script.
import { addPasswordToggle } from './login.js';

const form = document.getElementById('invite-form');
const pw = document.getElementById('password');
const confirm = document.getElementById('confirm');
const status = document.getElementById('invite-error');

function showError(msg) {
  const p = document.createElement('p');
  p.className = 'login-error';
  p.setAttribute('role', 'alert');
  const span = document.createElement('span');
  span.textContent = msg;
  p.append(span);
  status.replaceChildren(p);
}

if (form && pw && confirm && status) {
  addPasswordToggle(pw);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (pw.value.length < 8) return showError('Use at least 8 characters.');
    if (pw.value !== confirm.value) return showError('The two passwords are not the same.');
    const btn = form.querySelector('button[type="submit"]');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const body = { password: pw.value, confirm: confirm.value };
    try {
      const res = await fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
      location.assign(data.next || '/');
    } catch (err) {
      showError(err.message.charAt(0).toUpperCase() + err.message.slice(1));
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}
