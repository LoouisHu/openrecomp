// /forgot-password: posts in place and always shows the same answer (it never says whether an account exists).
// The form also works without this script.
const form = document.getElementById('forgot-form');
const status = document.getElementById('forgot-status');

function show(cls, msg) {
  const p = document.createElement('p');
  p.className = cls;
  p.setAttribute('role', cls === 'login-error' ? 'alert' : 'status');
  const span = document.createElement('span');
  span.textContent = msg;
  p.append(span);
  status.replaceChildren(p);
}

if (form && status) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const identifier = form.elements.namedItem('identifier').value.trim();
    if (!identifier) return show('login-error', 'Enter your username or email.');
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      const res = await fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ identifier }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
      show('login-ok', data.message);
      btn.textContent = 'Sent';
    } catch (err) {
      show('login-error', err.message);
      btn.disabled = false;
      btn.textContent = 'Send reset link';
    }
  });
}
