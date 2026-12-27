/* Tabs & copy button for the AI-agent / manual self-host card on the landing page. */
const box = document.querySelector('.lp-prompt-box');
const btn = document.getElementById('lp-copy-btn');
const agentEl = document.getElementById('lp-agent-prompt');
const dockerWrap = document.getElementById('lp-docker-wrap');
const dockerEl = document.getElementById('lp-docker-cmd');
const hintEl = document.getElementById('lp-prompt-hint');
const tabs = Array.from(document.querySelectorAll('.lp-tab'));

let mode = 'agent';
let timer = 0;

function defaultCopyLabel() {
  return mode === 'agent' ? 'Copy prompt' : 'Copy commands';
}

function setMode(next) {
  mode = next === 'manual' ? 'manual' : 'agent';
  if (box) box.setAttribute('data-mode', mode);
  if (agentEl) agentEl.hidden = mode !== 'agent';
  if (dockerWrap) dockerWrap.hidden = mode !== 'manual';
  for (const tab of tabs) {
    const active = tab.getAttribute('data-target') === mode;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  if (hintEl) {
    hintEl.textContent = mode === 'agent'
      ? 'Paste into Claude Code, Codex, Cursor, or any coding agent.'
      : 'Requires Docker & Docker Compose. Full env reference in .env.example.';
  }
  if (btn) {
    const label = btn.querySelector('span');
    clearTimeout(timer);
    btn.classList.remove('is-copied');
    if (label) label.textContent = defaultCopyLabel();
    btn.setAttribute('aria-label', mode === 'agent' ? 'Copy AI agent install prompt' : 'Copy Docker setup commands');
  }
}

for (const tab of tabs) {
  tab.addEventListener('click', () => setMode(tab.getAttribute('data-target') || 'agent'));
}

if (btn) {
  const label = btn.querySelector('span');
  btn.addEventListener('click', async () => {
    const text = (mode === 'agent' ? agentEl?.textContent : dockerEl?.textContent) ?? '';
    try {
      await navigator.clipboard.writeText(text);
      if (label) label.textContent = 'Copied!';
      btn.classList.add('is-copied');
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        btn.classList.remove('is-copied');
        if (label) label.textContent = defaultCopyLabel();
      }, 1800);
    } catch {
      /* clipboard blocked */
    }
  });
}

/* Waitlist signup form on the Hosted Open Recomp card. */
const wlForm = document.getElementById('lp-waitlist-form');
const wlEmail = document.getElementById('lp-wl-email');
const wlName = document.getElementById('lp-wl-name');
const wlSubmit = document.getElementById('lp-wl-submit');
const wlMsg = document.getElementById('lp-wl-msg');

function showWaitlistMsg(text, kind) {
  if (!wlMsg) return;
  wlMsg.textContent = text;
  wlMsg.hidden = false;
  wlMsg.classList.toggle('is-ok', kind === 'ok');
  wlMsg.classList.toggle('is-err', kind === 'err');
}

if (wlForm && wlEmail && wlSubmit) {
  wlForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const email = wlEmail.value.trim();
    const name = wlName ? wlName.value.trim() : '';
    const interest = wlForm.querySelector('input[name="interest"]:checked')?.value || 'full';
    if (!email || !email.includes('@')) {
      showWaitlistMsg('Please enter a valid email address.', 'err');
      wlEmail.focus();
      return;
    }
    wlSubmit.disabled = true;
    wlSubmit.textContent = 'Joining…';
    if (wlMsg) wlMsg.hidden = true;
    try {
      const r = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email, name, interest }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        showWaitlistMsg(data.error || 'Could not join right now. Please try again.', 'err');
        wlSubmit.disabled = false;
        wlSubmit.textContent = 'Join the waitlist';
        return;
      }
      showWaitlistMsg(data.message || "You're on the waitlist! We'll email your invite link soon.", 'ok');
      wlForm.classList.add('is-done');
      wlSubmit.textContent = 'On the waitlist ✓';
    } catch {
      showWaitlistMsg('Network error — please try again in a moment.', 'err');
      wlSubmit.disabled = false;
      wlSubmit.textContent = 'Join the waitlist';
    }
  });
}
