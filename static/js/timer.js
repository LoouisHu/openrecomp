/**
 * Rest timer for the active workout. State lives at module level (an end timestamp, not a tick counter), so it
 * survives re-renders and tab throttling. The end is told wherever you are in the app, not only on the workout page. It
 * is also kept in this browser: a phone that closes the app between sets (music, camera) doesn't lose the rest.
 */
import { buzz, h, icon, toast } from './dom.js';

const AUTO_KEY = 'recomp.autoRest';
const PRESETS = [60, 90, 120];

const state = {
  total: 90_000, // ms of the current countdown
  endAt: 0, // Date.now() when it hits 0 (running)
  left: 90_000, // ms left while paused / idle
  running: false,
  doneAt: 0, // when it last finished (for the "rest done" flash)
  next: '', // what the bar said comes next
  page: '', // the workout it belongs to
};

const KEPT_KEY = 'recomp.rest';
try {
  const kept = JSON.parse(localStorage.getItem(KEPT_KEY) ?? 'null');
  if (kept?.endAt > Date.now()) Object.assign(state, { total: kept.total, endAt: kept.endAt, left: kept.endAt - Date.now(), running: true });
} catch {
  /* private mode, or not ours */
}
function keep() {
  try {
    if (state.running) localStorage.setItem(KEPT_KEY, JSON.stringify({ total: state.total, endAt: state.endAt }));
    else localStorage.removeItem(KEPT_KEY);
  } catch {
    /* private mode */
  }
}

let audio = null;
/** Create/resume the AudioContext from a user gesture (browsers block audio otherwise). */
export function unlockAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audio ??= new AC();
    if (audio.state === 'suspended') audio.resume();
  } catch {
    /* no audio */
  }
}

function chime() {
  if (!audio) return;
  try {
    const t0 = audio.currentTime + 0.02;
    [
      [880, 0],
      [1318.5, 0.2],
    ].forEach(([freq, at]) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + at);
      gain.gain.exponentialRampToValueAtTime(0.22, t0 + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.32);
      osc.connect(gain).connect(audio.destination);
      osc.start(t0 + at);
      osc.stop(t0 + at + 0.35);
    });
  } catch {
    /* ignore */
  }
}

export const autoRest = {
  /** A workout filled in afterwards has no rests. */
  off: false,
  get: () => !autoRest.off && localStorage.getItem(AUTO_KEY) !== '0',
  set: (on) => localStorage.setItem(AUTO_KEY, on ? '1' : '0'),
};

export function remaining() {
  return state.running ? Math.max(0, state.endAt - Date.now()) : state.left;
}

export function start(seconds) {
  unlockAudio();
  if (seconds != null) {
    state.total = Math.max(5, seconds) * 1000;
    state.left = state.total;
  } else if (state.left <= 0) state.left = state.total;
  state.endAt = Date.now() + state.left;
  state.running = true;
  state.doneAt = 0;
  notify();
}
export function pause() {
  if (!state.running) return;
  state.left = Math.max(0, state.endAt - Date.now());
  state.running = false;
  notify();
}
export function reset(seconds) {
  if (seconds != null) state.total = seconds * 1000;
  state.running = false;
  state.left = state.total;
  state.doneAt = 0;
  notify();
}
/** How long the next rest is when you start it yourself. Leaves a running countdown alone, and a paused one unless a new set was done. */
export function plan(seconds, newSet = false) {
  if (state.running || (!newSet && state.left > 0 && state.left < state.total)) return;
  reset(Math.max(5, seconds));
}
export function addTime(seconds) {
  unlockAudio();
  if (state.running) {
    state.endAt += seconds * 1000;
    state.total = Math.max(state.total, state.endAt - Date.now());
  } else {
    state.left = Math.max(0, state.left) + seconds * 1000;
    state.total = Math.max(state.total, state.left);
  }
  notify();
}

const listeners = new Set();
function repaint() {
  for (const fn of listeners) fn();
}
let watch = 0;
/** The countdown changed. */
function notify() {
  clearInterval(watch);
  if (state.running) {
    watch = setInterval(tick, 250);
    watch.unref?.(); // Node (tests): not a reason to stay alive
  }
  keep();
  repaint();
}
/** What comes next changed (the bar shows it). */
export const refresh = repaint;

/** Rest done while the app is behind another one: a notification, for whoever turned those on in Settings. */
async function tellOutside() {
  if (!document.hidden || globalThis.Notification?.permission !== 'granted') return;
  const reg = await navigator.serviceWorker?.getRegistration();
  await reg?.showNotification('Rest done', { body: state.next || 'Next set!', tag: 'rest', icon: '/static/icon-192.png', badge: '/static/badge.png', data: { url: state.page } });
  const seen = async () => (await reg?.getNotifications({ tag: 'rest' }))?.forEach((n) => n.close());
  document.addEventListener('visibilitychange', seen, { once: true });
}

function toWorkout() {
  const a = h('a', { href: state.page, hidden: true });
  document.body.append(a);
  a.click(); // the router takes it from here
  a.remove();
}

/** Check for the finish. */
function tick() {
  if (state.running && Date.now() >= state.endAt) {
    clearInterval(watch);
    state.running = false;
    state.left = 0;
    state.doneAt = Date.now();
    chime();
    try {
      navigator.vibrate?.([120, 60, 120]);
    } catch {
      /* not supported */
    }
    if (listeners.size) toast('Rest done. Next set!', { type: 'info', ms: 2400 });
    else toast(`Rest done. ${state.next || 'Next set!'}`, { type: 'info', ms: 10_000, action: { label: 'Open', fn: toWorkout } });
    tellOutside().catch(() => undefined);
    keep();
  }
  repaint();
}

const mmss = (ms) => {
  const sec = Math.ceil(ms / 1000);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};

/** The sticky timer bar; next() says in a few words what you are resting for. Returns { el, destroy }. */
export function timerBar({ next = () => '' } = {}) {
  state.page = location.pathname;
  const nextEl = h('div', { class: 'gy-timer-next num' });
  const time = h('div', { class: 'gy-timer-time num', 'aria-live': 'off' });
  const fill = h('div', { class: 'gy-timer-fill' });
  const track = h('div', { class: 'gy-timer-track' }, fill);
  const toggleBtn = h('button', { type: 'button', class: 'btn btn-primary btn-sm btn-icon', 'aria-label': 'Start' });
  const presetBtns = PRESETS.map((sec) =>
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm gy-preset',
        onclick: () => {
          buzz();
          start(sec);
        },
      },
      `${sec}s`,
    ),
  );
  toggleBtn.addEventListener('click', () => {
    buzz();
    if (state.running) pause();
    else start();
  });
  const auto = h('input', {
    type: 'checkbox',
    checked: autoRest.get(),
    onchange: (e) => {
      autoRest.set(e.target.checked);
      if (e.target.checked) unlockAudio();
    },
  });

  const more = h(
    'div',
    { class: 'gy-timer-bottom', hidden: true },
    h('div', { class: 'gy-presets' }, presetBtns, h('button', { type: 'button', class: 'btn btn-ghost btn-sm btn-icon', 'aria-label': 'Reset', onclick: () => reset() }, icon('reset'))),
    h('label', { class: 'gy-auto', title: 'Auto-start rest timer when checking off a set' }, auto, h('span', {}, 'Auto-start'), h('span', { class: 'sr-only' }, ' rest timer when checking off a set')),
  );
  const moreBtn = h('button', {
    type: 'button',
    class: 'btn btn-ghost btn-sm btn-icon gy-timer-more',
    'aria-label': 'Timer options',
    'aria-expanded': 'false',
    onclick: () => {
      more.hidden = !more.hidden;
      moreBtn.setAttribute('aria-expanded', String(!more.hidden));
    },
  }, icon('chevronDown'));

  const el = h(
    'div',
    { class: 'gy-timer', role: 'region', 'aria-label': 'Rest timer' },
    h(
      'div',
      { class: 'gy-timer-top' },
      h('div', { class: 'gy-timer-main' }, time, nextEl),
      h('div', { class: 'gy-timer-ctrls' }, toggleBtn, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => addTime(15) }, '+15s'), moreBtn),
    ),
    track,
    more,
  );

  let wasRunning = null;
  function paint() {
    el.hidden = autoRest.off;
    const left = remaining();
    const done = !state.running && state.doneAt && Date.now() - state.doneAt < 4000;
    time.textContent = done ? 'Rest done' : mmss(left);
    const what = (state.next = next());
    if (nextEl.textContent !== what) nextEl.textContent = what;
    nextEl.hidden = !what;
    el.classList.toggle('running', state.running);
    el.classList.toggle('done', !!done);
    el.classList.toggle('idle', !state.running && !done && left === state.total);
    fill.style.setProperty('--p', String(state.total ? Math.max(0, Math.min(1, left / state.total)) : 0));
    for (const b of presetBtns) b.classList.toggle('on', state.total === Number.parseInt(b.textContent, 10) * 1000);
    if (wasRunning !== state.running) {
      wasRunning = state.running;
      toggleBtn.replaceChildren(icon(state.running ? 'pause' : 'play'));
      toggleBtn.setAttribute('aria-label', state.running ? 'Pause' : 'Start');
    }
  }
  listeners.add(paint);
  notify(); // also one that was picked up again
  const iv = setInterval(paint, 250);
  return {
    el,
    destroy() {
      clearInterval(iv);
      listeners.delete(paint);
    },
  };
}
