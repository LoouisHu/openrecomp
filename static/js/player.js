/**
 * Exercise demo player: the video full screen inside the app, with big thumb-sized controls of our own
 * (play/pause, 5 s back/forward, a seek bar, slow motion, loop, zoom to fill, landscape) instead of YouTube's tiny ones.
 * It drives the privacy-enhanced YouTube embed over postMessage (the protocol the IFrame API itself uses, so no
 * YouTube script runs in the app), and falls back to YouTube's own controls when the player does not answer.
 * Tapping the video toggles play; YouTube's title, logo and "more videos" can't be tapped, so you stay in the app.
 *
 * Phones (Chrome on Android, the app's Trusted Web Activity): the embed's <video> only starts from a tap *inside*
 * the iframe, unless it autoplays muted. A tap on our page is not a gesture in YouTube's frame, so `playVideo` over
 * postMessage is ignored there and the player sits "unstarted" (-1) or "cued" (5). So until playback has really
 * started, the iframe takes the taps itself (YouTube's own big play button) and our shield steps aside; once it
 * plays, the video element is unlocked and our controls drive it. Errors, silence or a refused play hand over to
 * YouTube's own controls ("native"), never a dead screen.
 */
import { h, icon } from './dom.js';

const PREFS_KEY = 'recomp.player';
const SPEEDS = [1, 0.75, 0.5];
const SKIP_S = 5;
const FALLBACK_MS = 7000; // no answer from the player by then: show YouTube's own controls
const START_MS = 2500; // ready (or play asked) but still not playing by then: ask for a tap on the video itself
/** The embed answers from its own origin; the privacy-enhanced one is youtube-nocookie.com, some builds youtube.com. */
const YT_ORIGIN = /^https:\/\/www\.youtube(-nocookie)?\.com$/;
/** onError codes: 2 bad id/params, 5 HTML5 player error, 100 not found/private, 101/150 owner forbids embedding, 153 no referrer. */
const BLOCKED = new Set([100, 101, 150, 153]);

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
    return { muted: p.muted !== false, fill: p.fill === true };
  } catch {
    return { muted: true, fill: false };
  }
}
function savePrefs(p) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* private mode */
  }
}

const clock = (s) => {
  const t = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

/** Open the player for an exercise ({ name, videoUrl, videoEmbedUrl }) with its how-to steps underneath. */
export function openVideo(ex, steps = []) {
  const prefs = loadPrefs();
  // started: the player has really played once (so its <video> is unlocked and postMessage commands work);
  // nudge: show "tap the video to start"; native: YouTube's own controls took over.
  const st = { ready: false, heard: false, started: false, nudge: false, native: false, state: -1, time: 0, duration: 0, speed: 1, loop: true, muted: prefs.muted, fill: prefs.fill, seeking: false, landscape: false, rotated: false };

  const src = new URL(ex.videoEmbedUrl);
  const ytOrigin = src.origin;
  const params = { autoplay: 1, mute: st.muted ? 1 : 0, controls: 0, playsinline: 1, rel: 0, iv_load_policy: 3, cc_load_policy: 0, disablekb: 1, fs: 0, enablejsapi: 1, origin: location.origin, widget_referrer: location.origin };
  for (const [k, v] of Object.entries(params)) src.searchParams.set(k, String(v));

  const iframe = h('iframe', {
    src: src.href,
    title: `${ex.name}: demo video`,
    allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture',
    // The app sends no Referer cross-origin; YouTube's player refuses to load without one.
    referrerpolicy: 'strict-origin-when-cross-origin',
    tabindex: '-1',
  });

  let peer = ytOrigin; // where the player actually answers from
  const post = (msg, to = peer) => {
    try {
      iframe.contentWindow?.postMessage(JSON.stringify(msg), to);
    } catch {
      /* frame gone or navigating */
    }
  };
  const send = (func, ...args) => post({ event: 'command', func, args, id: 1, channel: 'widget' });
  const hello = () => post({ event: 'listening', id: 1, channel: 'widget' }, ytOrigin);
  const playing = () => st.state === 1 || st.state === 3;
  let hideTimer = 0;
  let startTimer = 0;
  /** Expect playback within START_MS; if it doesn't come, let taps through to YouTube's own play button. */
  const expectPlay = () => {
    clearTimeout(startTimer);
    startTimer = setTimeout(() => {
      if (st.native || st.real === 1 || st.real === 3) return;
      st.started = false; // the player refused: the next start needs a real tap in its frame
      st.nudge = true;
      st.state = st.real ?? -1; // undo the optimistic "playing"
      render();
    }, START_MS);
  };
  /** Landscape: the controls lie over the video, so they fade out while it plays; any tap brings them back. */
  const wake = () => {
    clearTimeout(hideTimer);
    st.barHidden = false;
    if (st.landscape && playing()) hideTimer = setTimeout(() => ((st.barHidden = st.landscape && playing()), render()), 3000);
  };
  const tapVideo = () => {
    if (st.landscape && st.barHidden) {
      wake();
      return render();
    }
    toggle();
  };
  const toggle = () => {
    if (!st.ready || st.native) return;
    if (playing()) send('pauseVideo');
    else {
      if (st.state === 0) send('seekTo', 0, true);
      send('playVideo');
      expectPlay();
    }
    st.state = playing() ? 2 : 1; // optimistic; the player confirms
    wake();
    render();
  };
  const skip = (d) => {
    if (!st.ready || st.native) return;
    st.time = Math.min(Math.max(0, st.time + d), st.duration || st.time + d);
    send('seekTo', st.time, true);
    render();
  };

  /* ---- controls ---- */
  const btn = (cls, label, onclick, ...kids) => h('button', { type: 'button', class: ['vp-btn', cls], 'aria-label': label, title: label, onclick }, ...kids);
  const bigIcon = h('span', { class: 'vp-big', 'aria-hidden': 'true' });
  const shield = h('button', { type: 'button', class: 'vp-shield', 'aria-label': 'Play or pause', onclick: tapVideo }, bigIcon);
  const hint = h('div', { class: 'vp-hint', 'aria-live': 'polite' }, icon('play'), 'Tap the video to start');
  const stage = h('div', { class: 'vp-stage' }, h('div', { class: 'vp-frame' }, iframe), shield, h('div', { class: 'vp-spinner', 'aria-hidden': 'true' }), hint);

  const seek = h('input', {
    type: 'range',
    class: 'vp-seek',
    min: 0,
    max: 1,
    step: 0.1,
    value: 0,
    'aria-label': 'Position',
    oninput: () => {
      st.seeking = true;
      st.time = Number(seek.value);
      cur.textContent = clock(st.time);
    },
    onchange: () => {
      st.seeking = false;
      send('seekTo', Number(seek.value), true);
    },
  });
  const cur = h('span', { class: 'vp-time num' }, '0:00');
  const dur = h('span', { class: 'vp-time num' }, '0:00');

  const playBtn = btn('vp-play', 'Play', toggle);
  const speedBtn = btn('vp-chip', 'Playback speed', () => {
    st.speed = SPEEDS[(SPEEDS.indexOf(st.speed) + 1) % SPEEDS.length];
    send('setPlaybackRate', st.speed);
    render();
  });
  const loopBtn = btn('vp-chip', 'Repeat', () => {
    st.loop = !st.loop;
    render();
  }, icon('repeat'));
  const soundBtn = btn('vp-chip', 'Sound', () => {
    st.muted = !st.muted;
    if (st.muted) send('mute');
    else {
      send('unMute');
      send('setVolume', 100);
    }
    savePrefs({ muted: st.muted, fill: st.fill });
    render();
  });
  const fillBtn = btn('vp-chip', 'Zoom to fill', () => {
    st.fill = !st.fill;
    savePrefs({ muted: st.muted, fill: st.fill });
    render();
  }, icon('expand'));
  const landBtn = btn('vp-chip', 'Landscape', () => setLandscape(!st.landscape), icon('rotate'));

  // .vp is what goes fullscreen; .vp-in is what turns when the orientation lock is refused (Chrome's UA style
  // forces `transform: none` on the fullscreen element itself, so it can't be the one rotated).
  const vp = h(
    'div',
    { class: 'vp' },
    h(
      'div',
      { class: 'vp-in' },
      stage,
      h(
        'div',
        { class: 'vp-bar', onpointerdown: () => wake() },
        h('div', { class: 'vp-seekrow' }, cur, seek, dur),
        h('div', { class: 'vp-main' }, btn('vp-skip', `Back ${SKIP_S} seconds`, () => skip(-SKIP_S), icon('back5'), h('span', { class: 'vp-skip-n', 'aria-hidden': 'true' }, SKIP_S)), playBtn, btn('vp-skip', `Forward ${SKIP_S} seconds`, () => skip(SKIP_S), icon('fwd5'), h('span', { class: 'vp-skip-n', 'aria-hidden': 'true' }, SKIP_S))),
        h('div', { class: 'vp-extra' }, speedBtn, loopBtn, soundBtn, fillBtn, landBtn),
      ),
    ),
  );
  const note = h('p', { class: 'vp-note', role: 'status', hidden: true });
  const nativeBtn = h('button', { type: 'button', class: 'vp-link', onclick: () => goNative() }, "Use YouTube's controls");

  const close = () => dialog.open && dialog.close();
  const dialog = h(
    'dialog',
    { class: 'vp-view', 'aria-label': `${ex.name} video` },
    h('div', { class: 'vp-top' }, h('h2', {}, ex.name), h('button', { type: 'button', class: 'btn btn-ghost btn-icon', 'aria-label': 'Close', onclick: close }, icon('x'))),
    vp,
    h(
      'div',
      { class: 'vp-info' },
      note,
      steps.length ? h('ol', { class: 'ex-howto' }, steps.map((x) => h('li', {}, x))) : null,
      h('div', { class: 'vp-links' }, h('a', { class: 'small faint', href: ex.videoUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open on YouTube'), nativeBtn),
    ),
  );

  function render() {
    const p = playing();
    dialog.classList.toggle('vp-ready', st.ready);
    dialog.classList.toggle('vp-paused', st.ready && st.started && !p);
    // not started yet: taps go to the iframe (YouTube's play button), the only way to start it on a phone
    dialog.classList.toggle('vp-gate', !st.started);
    dialog.classList.toggle('vp-nudge', st.ready && !st.started && st.nudge && !st.native);
    nativeBtn.hidden = st.native;
    stage.classList.toggle('fill', st.fill);
    vp.classList.toggle('landscape', st.landscape);
    vp.classList.toggle('rotated', st.landscape && st.rotated && innerHeight > innerWidth);
    vp.classList.toggle('bar-hidden', !!st.barHidden);
    bigIcon.replaceChildren(icon(p ? 'pause' : 'play'));
    playBtn.replaceChildren(icon(p ? 'pause' : 'play'));
    playBtn.setAttribute('aria-label', p ? 'Pause' : 'Play');
    speedBtn.textContent = `${st.speed}×`;
    speedBtn.classList.toggle('on', st.speed !== 1);
    loopBtn.classList.toggle('on', st.loop);
    loopBtn.setAttribute('aria-pressed', String(st.loop));
    soundBtn.replaceChildren(icon(st.muted ? 'mute' : 'volume'));
    soundBtn.classList.toggle('on', !st.muted);
    fillBtn.classList.toggle('on', st.fill);
    fillBtn.setAttribute('aria-pressed', String(st.fill));
    landBtn.classList.toggle('on', st.landscape);
    if (!st.seeking) {
      seek.max = String(st.duration || 1);
      seek.value = String(st.time);
      cur.textContent = clock(st.time);
    }
    dur.textContent = clock(st.duration);
  }

  /* ---- the player's side of the conversation ---- */
  function onMessage(e) {
    if (e.source !== iframe.contentWindow || !YT_ORIGIN.test(e.origin) || typeof e.data !== 'string' || st.native) return;
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    st.heard = true;
    peer = e.origin;
    const info = m.info;
    if (m.event === 'onReady') {
      if (!st.ready) expectPlay(); // autoplay should start it; a phone may refuse until the video itself is tapped
      st.ready = true;
      if (st.muted) send('mute');
    } else if (m.event === 'onError') {
      const code = Number(info);
      goNative(BLOCKED.has(code) ? `YouTube won't play this video inside the app (error ${code}). Use "Open on YouTube" below.` : `The player hit a snag (error ${Number.isFinite(code) ? code : '?'}), so YouTube's own controls are shown.`);
      return;
    } else if (m.event === 'onStateChange' && typeof info === 'number') {
      onState(info);
    } else if ((m.event === 'infoDelivery' || m.event === 'initialDelivery') && info && typeof info === 'object') {
      if (typeof info.currentTime === 'number') st.time = info.currentTime;
      if (typeof info.duration === 'number' && info.duration > 0) st.duration = info.duration;
      if (typeof info.playerState === 'number') onState(info.playerState);
      if (typeof info.playbackRate === 'number') st.speed = info.playbackRate;
      if (typeof info.muted === 'boolean') st.muted = info.muted;
    } else if (m.event === 'onPlaybackRateChange' && typeof info === 'number') {
      st.speed = info;
    }
    render();
  }
  function onState(s) {
    st.real = s;
    if (s === 1 || s === 3) {
      if (s === 1 && !st.started) {
        st.started = true;
        st.nudge = false;
        clearTimeout(startTimer);
        if (st.muted) send('mute');
      }
      if (s === 1) clearTimeout(startTimer);
    }
    if (s === 0 && st.loop && st.state !== 0) {
      send('seekTo', 0, true);
      send('playVideo');
    }
    st.state = s;
  }

  // Like the IFrame API: say we're listening as soon as the frame loads, and keep saying it until the player answers
  // (a slow phone may load the frame long after the first tries, or drop a message posted mid-navigation).
  let tries = 0;
  const listen = setInterval(() => {
    if (st.heard || ++tries > 60) return clearInterval(listen);
    hello();
  }, 250);
  iframe.addEventListener('load', () => {
    if (!st.heard && !st.native) hello();
  });
  const fallback = setTimeout(() => {
    if (!st.ready) goNative(); // no answer: YouTube's own controls, so the video still plays
  }, FALLBACK_MS);

  /** Hand the video to YouTube's own controls (a fresh embed with controls=1 that takes every tap). */
  function goNative(message = '') {
    clearInterval(listen);
    clearTimeout(fallback);
    clearTimeout(startTimer);
    if (message) {
      note.textContent = message;
      note.hidden = false;
    }
    if (st.native) return;
    st.native = true;
    if (st.landscape) setLandscape(false);
    src.searchParams.set('controls', '1');
    src.searchParams.set('mute', st.muted ? '1' : '0');
    if (st.time > 1) src.searchParams.set('start', String(Math.floor(st.time)));
    iframe.src = src.href;
    iframe.removeAttribute('tabindex');
    dialog.classList.add('vp-native');
    render();
  }

  /* ---- landscape: real fullscreen + orientation lock, or a CSS rotation where the lock is refused ---- */
  async function setLandscape(on) {
    st.landscape = on;
    st.rotated = false;
    wake();
    render();
    if (on) {
      try {
        if (!document.fullscreenElement) await vp.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        /* no fullscreen: the dialog already fills the screen */
      }
      try {
        await screen.orientation.lock('landscape');
      } catch {
        // refused (a portrait-locked app, no fullscreen, a desktop): turn the player instead, if the screen is upright
        st.rotated = true;
      }
      fitRotation();
    } else {
      try {
        screen.orientation.unlock();
      } catch {
        /* not supported */
      }
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    }
    render();
  }
  /** The CSS rotation only while the screen is upright: a phone turned sideways (unlocked) needs none. */
  function fitRotation() {
    vp.classList.toggle('rotated', st.landscape && st.rotated && innerHeight > innerWidth);
  }
  const onFullscreen = () => {
    if (!document.fullscreenElement && st.landscape) setLandscape(false);
  };

  addEventListener('message', onMessage);
  addEventListener('resize', fitRotation);
  document.addEventListener('fullscreenchange', onFullscreen);
  dialog.addEventListener('close', () => {
    clearInterval(listen);
    clearTimeout(fallback);
    clearTimeout(hideTimer);
    clearTimeout(startTimer);
    removeEventListener('message', onMessage);
    removeEventListener('resize', fitRotation);
    document.removeEventListener('fullscreenchange', onFullscreen);
    if (st.landscape) setLandscape(false);
    dialog.remove(); // the iframe goes with it, so playback stops
  });

  render();
  document.body.append(dialog);
  dialog.showModal();
  return { close, dialog };
}
