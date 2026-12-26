// Sign-in page niceties (the form works without it): show/hide password, and a busy state while signing in.
// Also loaded by the expired-link page, which has no form.
// Signed out: forget who used this phone and the workouts and the day kept for use without signal (changes not sent yet stay, for the
// account they belong to: static/js/outbox.js).
try {
  for (const k of Object.keys(localStorage)) if (k === 'recomp.me' || /^recomp\.(gym|day)\./.test(k)) localStorage.removeItem(k);
  sessionStorage.removeItem('recomp.lost');
} catch {
  /* storage blocked: nothing was kept either */
}
const form = document.getElementById('login-form');
const input = document.getElementById('password');

/** A "Show"/"Hide" button inside the password field's wrapper. */
export function addPasswordToggle(field) {
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'pw-toggle';
  toggle.textContent = 'Show';
  toggle.setAttribute('aria-label', 'Show password');
  toggle.addEventListener('click', () => {
    const show = field.type === 'password';
    field.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Hide' : 'Show';
    toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    field.focus();
  });
  field.parentElement.append(toggle);
  return toggle;
}

if (form && input) {
  addPasswordToggle(input);
  form.addEventListener('submit', () => {
    const btn = form.querySelector('button[type="submit"]');
    input.type = 'password';
    // Disable after the submit has been queued so the form still posts.
    setTimeout(() => {
      btn.disabled = true;
      btn.textContent = 'Signing in…';
    }, 0);
  });
}
