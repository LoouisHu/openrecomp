/**
 * Recomp app entry: the shell (top bar, bottom tabs / desktop rail), a tiny client-side router and the
 * service worker. Each screen lives in static/js/views/<name>.js and exports `default async function render(ctx)`.
 */
import { get, noAnswer, today } from './js/api.js';
import { onDaySource, onLateAnswer, startDayStore, withoutAsking } from './js/day-store.js';
import { buildQuery, busy, cls, empty, h, icon, plural, skeleton, toast } from './js/dom.js';
import { startGymStore } from './js/gym-store.js';
import { flush, onOutbox, pending, startOutbox, stuck } from './js/outbox.js';

/** "?v=<build>" for lazily loaded modules, so a deploy never runs a view (or the video player) from the previous one. */
const BUILD_QUERY = buildQuery();

const ROUTES = [
  { re: /^\/(?:today)?$/, view: 'today', title: 'Today', nav: 'today' },
  { re: /^\/food$/, view: 'food', title: 'Food', nav: 'food' },
  { re: /^\/workouts$/, view: 'workouts', title: 'Gym', nav: 'gym' },
  { re: /^\/workout\/(-?\d+)$/, view: 'workout', title: 'Workout', nav: 'gym', keys: ['id'] },
  { re: /^\/(?:body|metrics)$/, view: 'body', title: 'Body', nav: 'body', tab: 'daily' },
  { re: /^\/progress$/, view: 'body', title: 'Progress', nav: 'body', tab: 'progress' },
  { re: /^\/mounjaro$/, view: 'body', title: 'Mounjaro', nav: 'body', tab: 'mounjaro' },
  { re: /^\/photos$/, view: 'body', title: 'Photos', nav: 'body', tab: 'photos' },
  { re: /^\/health$/, view: 'health', title: 'Health', nav: 'health' },
  { re: /^\/shopping$/, view: 'shopping', title: 'Shop', nav: 'shop' },
  { re: /^\/pantry$/, view: 'shopping', title: 'Shop', nav: 'shop', tab: 'pantry' },
  { re: /^\/checkin$/, view: 'checkin', title: 'Check-in', nav: 'checkin' },
  { re: /^\/settings$/, view: 'settings', title: 'Settings', nav: 'settings' },
  { re: /^\/admin$/, view: 'admin', title: 'Admin', nav: 'admin', admin: true },
];

const SECTIONS = new Set(['', 'today', 'food', 'workouts', 'workout', 'body', 'metrics', 'progress', 'photos', 'mounjaro', 'health', 'shopping', 'pantry', 'checkin', 'settings', 'admin']);

const ALL_TABS = [
  { nav: 'today', href: '/', label: 'Today', icon: 'home' },
  { nav: 'food', href: '/food', label: 'Food', icon: 'food', feature: 'food' },
  { nav: 'gym', href: '/workouts', label: 'Gym', icon: 'gym', feature: 'gym' },
  { nav: 'body', href: '/body', label: 'Body', icon: 'body', feature: 'body' },
  { nav: 'health', href: '/health', label: 'Health', icon: 'heart', feature: 'health' },
];
/**
 * Who is signed in (GET /api/me): role and feature flags. Fetched here, never baked into the HTML shell (the service
 * worker caches that). A 401 sends the browser to /login. The app starts right away with what the phone remembers from
 * last time (the sign-in page forgets it) and asks at the same time; if someone else turns out to be signed in, or the
 * account's rights or features changed, it starts over.
 */
const ME_KEY = 'recomp.me';
async function whoAmI() {
  let kept = null;
  try {
    kept = JSON.parse(localStorage.getItem(ME_KEY) ?? 'null');
  } catch {
    /* unreadable: ask the server */
  }
  const fresh = get('/api/me', { timeout: 20_000 }).then((m) => {
    try {
      localStorage.setItem(ME_KEY, JSON.stringify(m));
    } catch {
      /* no room: the next start asks again */
    }
    return m;
  });
  if (!kept) return fresh.catch(() => null);
  const timer = setTimeout(noAnswer, 2500);
  const what = (m) => JSON.stringify([m.id, m.role, m.features]);
  fresh
    .then((f) => what(f) !== what(kept) && location.reload())
    .catch(() => {})
    .finally(() => clearTimeout(timer));
  return kept;
}
const me = await whoAmI();
if (me) {
  startGymStore(me.id);
  startOutbox(me.id);
  startDayStore(me.id);
}

const hasFeat = (key) => {
  if (!key) return true;
  if (!me?.features) return key !== 'shop' && key !== 'mounjaro';
  return me.features[key] !== false;
};
const TABS = ALL_TABS.filter((t) => hasFeat(t.feature));

const EXTRA = [
  ...(me?.features?.shop ? [{ nav: 'shop', href: '/shopping', label: 'Shop', icon: 'cart' }] : []),
  { nav: 'checkin', href: '/checkin', label: 'Weekly check-in', icon: 'checkin' },
  ...(me?.role === 'admin' ? [{ nav: 'admin', href: '/admin', label: 'Admin', icon: 'users' }] : []),
  { nav: 'settings', href: '/settings', label: 'Settings', icon: 'settings' },
];

/* ---------------------------------------------------------------- shell */

const root = document.getElementById('app');
const titleEl = h('span', { class: 'topbar-title' });
const main = h('main', { class: 'main', id: 'main', tabindex: '-1' });
const navLinks = [];

function navLink(t, extraClass) {
  const a = h('a', { href: t.href, class: extraClass, 'aria-label': t.label, dataset: { nav: t.nav } }, icon(t.icon), h('span', {}, t.label));
  navLinks.push(a);
  return a;
}

const shell = h(
  'div',
  { class: 'shell' },
  h(
    'header',
    { class: 'topbar' },
    h('a', { class: 'wordmark', href: '/', 'aria-label': 'Recomp home' }, h('img', { src: new URL('icon.svg', import.meta.url).href, alt: '', width: 28, height: 28 }), h('span', {}, 'Recomp')),
    titleEl,
    h(
      'nav',
      { class: 'topbar-actions', 'aria-label': 'More' },
      EXTRA.map((t) => {
        const a = h('a', { href: t.href, title: t.label, 'aria-label': t.label, dataset: { nav: t.nav } }, icon(t.icon));
        navLinks.push(a);
        return a;
      }),
    ),
  ),
  h('nav', { class: 'tabbar', 'aria-label': 'Main' }, TABS.map((t) => navLink(t)), h('div', { class: 'rail-extra' }, EXTRA.map((t) => navLink(t)))),
  main,
);
root.replaceChildren(shell);

/* Changes that are still only on this phone (no signal in the gym): say so, and say when they are safe. */
const keptPill = h('button', { type: 'button', class: 'kept-pill', role: 'status', hidden: true, onclick: () => (stuck() ? flush() : render()) });
document.body.append(keptPill);
let wasStuck = 0;
/** The screens static/js/day-store.js keeps. */
const DAY_VIEWS = ['today', 'food', 'body', 'shopping'];
let dayFromPhone = false;
/** Nothing waiting, but the screen shows what the phone last knew. */
function showSource() {
  if (stuck()) return;
  const n = pending();
  keptPill.hidden = !dayFromPhone;
  if (dayFromPhone) keptPill.replaceChildren(icon('refresh'), n ? `No signal · ${plural(n, 'change')} kept on this phone` : 'No signal · showing what this phone last knew');
}
onDaySource((phone) => {
  dayFromPhone = phone;
  showSource();
});
/** Nobody is typing or choosing something: the screen can be drawn again. */
const idle = () => !typed && !document.querySelector('dialog[open]') && !document.activeElement?.matches('input, textarea, select');
let typed = false; // something filled in on this screen that isn't saved yet
main.addEventListener('input', () => (typed = true));
window.addEventListener('online', () => dayFromPhone && idle() && render());
let redraw = 0;
onLateAnswer(() => {
  clearTimeout(redraw);
  redraw = setTimeout(async () => {
    if (!idle() || !DAY_VIEWS.includes(current?.view)) return;
    const y = window.scrollY;
    await withoutAsking(() => render());
    window.scrollTo(0, y);
  }, 250);
});
onOutbox((e) => {
  const n = pending();
  if (e.type === 'rejected') {
    toast(`Not saved: ${e.error.message}`, { type: 'error' });
    // The day on screen counted it already: show it as the server has it.
    if (DAY_VIEWS.includes(current?.view) && idle()) render();
  }
  if (stuck()) {
    wasStuck = Math.max(wasStuck, n);
    keptPill.replaceChildren(icon('upload'), `No signal · ${plural(n, 'change')} kept on this phone`);
    keptPill.hidden = false;
  } else if (!n && wasStuck) {
    toast(`Signal is back: ${wasStuck === 1 ? 'your change is' : `your ${wasStuck} changes are`} saved`);
    wasStuck = 0;
    showSource();
  }
});

/* ---------------------------------------------------------------- router */

let renderToken = 0;
let cleanups = [];
let renderedDay = today();
let current = null;
let hiddenAt = 0;
/** A newer build is on the phone (the service worker says so): the next tap on a link loads the page anew. */
let newBuild = false;
/** Why the page on screen could not open: 'code' (a piece of the app did not come in), 'answer' (no answer), or '' (it did). */
let failed = '';
let sawWorkout = false; // a rest timer may be running: that page stays as it is
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'new-build' && e.data.build !== root.dataset.build) newBuild = true;
});

function match(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  for (const r of ROUTES) {
    const m = r.re.exec(path);
    if (m) {
      const params = {};
      (r.keys ?? []).forEach((k, i) => (params[k] = m[i + 1]));
      return { route: r, params, path };
    }
  }
  return { route: null, params: {}, path };
}

/* The on-screen keyboard makes the window lower (interactive-widget in the page's viewport tag), so nothing lies under it.
   While it is up, the menu bar gives its room to what you are filling in. */
const touch = matchMedia('(pointer: coarse)');
let tallest = { width: 0, height: 0 };
function roomForKeyboard() {
  if (innerWidth !== tallest.width) tallest = { width: innerWidth, height: 0 }; // turned
  tallest.height = Math.max(tallest.height, innerHeight);
  const el = document.activeElement;
  const up = !!el?.matches('input, textarea') && touch.matches && tallest.height - innerHeight > 150;
  const page = document.documentElement.classList;
  if (up && !page.contains('kb')) requestAnimationFrame(() => el.getBoundingClientRect().bottom > innerHeight - 12 && el.scrollIntoView({ block: 'center' }));
  page.toggle('kb', up);
}
roomForKeyboard();
window.addEventListener('resize', roomForKeyboard);
document.addEventListener('focusin', roomForKeyboard);

function runCleanups() {
  for (const fn of cleanups.splice(0)) {
    try {
      fn();
    } catch (err) {
      console.error(err);
    }
  }
}

export function navigate(to, opts = {}) {
  const url = new URL(to, location.origin);
  if (url.origin !== location.origin || (newBuild && !sawWorkout && !opts.replace)) return void location.assign(url);
  if (opts.replace) history.replaceState(null, '', url.pathname + url.search + url.hash);
  else {
    history.replaceState({ y: window.scrollY }, ''); // where you were, for when you come back
    history.pushState(null, '', url.pathname + url.search + url.hash);
  }
  render({ scroll: !opts.keepScroll });
}

/* From a reminder on the lock screen (sw.js): open what it is about, or show that it was ticked there. */
navigator.serviceWorker?.addEventListener('message', ({ data }) => {
  if (data?.type === 'go') navigate(data.url);
  const inUse = document.querySelector('dialog[open]') || document.activeElement?.matches('input, textarea, select');
  if (data?.type === 'ticked' && ['today', 'body'].includes(current?.view) && !inUse) render();
});

async function render({ scroll = false } = {}) {
  const token = ++renderToken;
  runCleanups();
  const { route, params, path } = match(location.pathname);
  // Per-account feature guards: disabled modules fall back cleanly to Today (or Body for Mounjaro).
  if (route?.tab === 'mounjaro' && me && !me.features?.mounjaro) {
    history.replaceState(null, '', hasFeat('body') ? '/body' : '/');
    return render({ scroll });
  }
  const routeFeature = { food: 'food', gym: 'gym', body: 'body', health: 'health' }[route?.nav];
  if (routeFeature && me && !hasFeat(routeFeature)) {
    history.replaceState(null, '', '/');
    return render({ scroll });
  }
  current = route;
  typed = false;
  failed = '';
  sawWorkout ||= route?.view === 'workout';
  renderedDay = today();

  for (const a of navLinks) {
    const on = route && a.dataset.nav === route.nav;
    a.classList.toggle('active', !!on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  titleEl.textContent = route?.title ?? 'Not found';
  document.title = route && route.view !== 'today' ? `${route.title} · Recomp` : 'Recomp';

  const view = h('div', { class: cls(['view', route && `view-${route.view}`]) });
  view.append(skeleton(40, 200, 120, 120));
  main.replaceChildren(view);
  if (scroll) window.scrollTo(0, 0);

  if (!route || (route.admin && me?.role !== 'admin')) {
    view.replaceChildren(empty('alert', 'Page not found', 'That page does not exist.', h('a', { class: 'btn btn-primary', href: '/' }, 'Back to today')));
    return;
  }

  const ctx = {
    root: view,
    path,
    params,
    route,
    tab: route.tab,
    query: new URLSearchParams(location.search),
    today: renderedDay,
    /** The signed-in account: { id, username, email, displayName, role, timeZone, features: { mounjaro } } (null offline). */
    me,
    navigate,
    /** Update the URL query without re-rendering (e.g. selected sub-tab or date). */
    setQuery(obj) {
      const u = new URL(location.href);
      for (const [k, v] of Object.entries(obj)) {
        if (v == null || v === '') u.searchParams.delete(k);
        else u.searchParams.set(k, String(v));
      }
      history.replaceState(null, '', u.pathname + u.search + u.hash);
      ctx.query = u.searchParams;
    },
    onCleanup(fn) {
      if (token === renderToken) cleanups.push(fn);
      else fn();
    },
    alive: () => token === renderToken,
    rerender: () => render(),
  };

  try {
    const mod = await import(`./js/views/${route.view}.js${BUILD_QUERY}`).catch((cause) => {
      console.error(cause);
      throw Object.assign(new Error('The connection dropped while this page was opening.'), { notLoaded: true });
    });
    if (token !== renderToken) return;
    await mod.default(ctx);
  } catch (err) {
    if (token !== renderToken || err?.status === 401) return;
    if (!err?.notLoaded) console.error(err);
    failed = err?.notLoaded ? 'code' : err?.status === 0 ? 'answer' : '';
    view.replaceChildren(
      h(
        'section',
        { class: 'card error-card' },
        empty(
          'alert',
          'Could not load this page',
          err?.message ?? String(err),
          h('button', { class: 'btn btn-primary', type: 'button', onclick: (e) => busy(e.currentTarget, tryAgain) }, icon('refresh'), 'Try again'),
        ),
      ),
    );
  }
}

/**
 * The page that could not open, once more. The browser remembers that a piece of the app did not come in and never asks
 * for it again, so then only a fresh start helps; not before the server answers, or there is no page left at all.
 */
async function tryAgain() {
  if (failed !== 'code') return render();
  await get('/api/health', { timeout: 10_000 });
  location.reload();
}

/* The signal is back, or you are: open the page that failed by itself. A fresh start would stop a rest timer. */
function whenBack() {
  if (failed && !document.hidden && navigator.onLine && !(failed === 'code' && sawWorkout)) tryAgain().catch(() => {});
}
window.addEventListener('online', whenBack);
document.addEventListener('visibilitychange', whenBack);

/* Same-origin app links are handled here; downloads, new tabs, /api and /logout go to the browser. */
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('a[href]');
  if (!a || a.target || a.hasAttribute('download') || a.dataset.native != null) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin) return;
  const first = url.pathname.split('/')[1] ?? '';
  if (!SECTIONS.has(first)) return;
  e.preventDefault();
  if (url.pathname === location.pathname && url.search === location.search) {
    render({ scroll: true });
    return;
  }
  navigate(url.pathname + url.search + url.hash);
});

window.addEventListener('popstate', async (e) => {
  const token = renderToken + 1;
  await render();
  if (e.state?.y && renderToken === token) window.scrollTo(0, e.state.y);
});

/* Coming back to the app on a new day, or after a while, shows fresh numbers: what you or an assistant logged on another
   device. */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    return;
  }
  const away = Date.now() - hiddenAt;
  if (today() !== renderedDay) render();
  else if (away > 120_000 && GOES_ALONG.has(current?.view)) freshen().catch(() => {});
});

/** The same page with new numbers, where you were on it. Without signal what is on screen is better than an empty page. */
async function freshen() {
  const token = renderToken;
  const y = window.scrollY;
  await get('/api/health', { timeout: 10_000 });
  if (token !== renderToken || halfTyped() || document.querySelector('dialog[open]')) return;
  await render();
  if (renderToken === token + 1) window.scrollTo(0, y);
}

/* A page left open past midnight (a laptop on the table) goes along to the new day too, else breakfast is logged on
   yesterday. Not while someone is typing or has a sheet open, and a moment later than noticed: a laptop that just
   woke up has no connection yet. */
const GOES_ALONG = new Set(['today', 'food', 'workouts', 'body', 'shopping', 'checkin']);
let typedAt = 0;
let newDaySeen = false;
const typedIn = new Set();
document.addEventListener('input', (e) => {
  typedAt = Date.now();
  if (e.target.matches('textarea, input:not([type=checkbox], [type=radio], [type=range])')) typedIn.add(e.target);
});
/** Something is filled in on this page that is not sent yet (a form empties its fields when it is). */
function halfTyped() {
  if (document.querySelector('.bd-upload')) return true; // Photos: one may be on its way from the camera
  for (const el of typedIn) if (!el.isConnected) typedIn.delete(el);
  return [...typedIn].some((el) => el.value);
}
setInterval(() => {
  const due = !document.hidden && today() !== renderedDay && GOES_ALONG.has(current?.view);
  const inUse = !navigator.onLine || Date.now() - typedAt < 300_000 || halfTyped() || document.querySelector('dialog[open]');
  if (due && newDaySeen && !inUse) render();
  newDaySeen = due;
}, 10_000);

const firstScreen = render();

/* ---------------------------------------------------------------- service worker */

if ('serviceWorker' in navigator && window.isSecureContext) {
  const register = () => navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch((err) => console.warn('service worker not registered', err));
  // Once the first screen is there: the worker fetches the whole app for later, that must not slow down now.
  // (Not on the load event: this module waits for /api/me, so that has usually fired by the time it gets here.)
  firstScreen.finally(() => setTimeout(register, 1000));
}
