/**
 * Self-recording video sheet: frame the shot, then record with only a small corner preview (or none at all), so you
 * are not staring at yourself while you talk or lift. Front/rear flip, self-timer, sound on/off, screen kept on.
 * Recordings never leave the phone: review the take, then save it (download) or share it. Nothing is uploaded.
 * Loaded lazily (`import(`./recorder.js${buildQuery()}`)`), like the video player.
 */
import { buzz, h, icon, openSheet, toast } from './dom.js';

const PREF_KEY = 'recomp.videoCam';
const DELAYS = [0, 3, 5, 10];
/**
 * Most compatible first: H.264 (+ AAC) in MP4 plays everywhere (gallery, WhatsApp, iPhones). Plain 'video/mp4' lets
 * Chrome pick (often VP9 + Opus); WebM is the last resort.
 */
const WEBM = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
export const MIME_TYPES = {
  sound: ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/mp4', ...WEBM],
  silent: ['video/mp4;codecs=avc1', 'video/mp4', ...WEBM],
};

/** First type MediaRecorder supports here, or '' (let the browser choose). */
export function pickMimeType(sound, isSupported = (t) => MediaRecorder.isTypeSupported(t)) {
  return (
    MIME_TYPES[sound ? 'sound' : 'silent'].find((t) => {
      try {
        return isSupported(t);
      } catch {
        return false;
      }
    }) ?? ''
  );
}

/** recomp-2026-12-18-0931-leg-press.mp4 */
export function videoFileName(type, name = '', now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
  const slug = String(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const ext = String(type).startsWith('video/mp4') ? 'mp4' : 'webm';
  return `recomp-${stamp}${slug ? `-${slug}` : ''}.${ext}`;
}

/** 75 → "1:15" */
export const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function loadPrefs() {
  const prefs = { facing: 'user', delay: 3, sound: true, peek: true };
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) ?? '{}') ?? {};
    if (p.facing === 'user' || p.facing === 'environment') prefs.facing = p.facing;
    if (DELAYS.includes(Number(p.delay))) prefs.delay = Number(p.delay);
    if (typeof p.sound === 'boolean') prefs.sound = p.sound;
    if (typeof p.peek === 'boolean') prefs.peek = p.peek;
  } catch {
    /* private mode */
  }
  return prefs;
}

/**
 * Open the recorder. `title` heads the sheet; `name` ends up in the file name (e.g. the workout).
 * Returns the sheet handle, or null when this browser cannot record video.
 */
export function openVideoRecorder({ title = 'Record video', name = '' } = {}) {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('This browser cannot record video. Use the phone’s camera app instead.', { type: 'error' });
    return null;
  }
  const prefs = loadPrefs();
  const savePrefs = () => {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    } catch {
      /* ignore */
    }
  };

  /** starting | ready | countdown | recording | review | error */
  let state = 'starting';
  let stream = null;
  let gen = 0;
  let closed = false;
  let recorder = null;
  let chunks = [];
  let startedAt = 0;
  let tick = 0;
  let countTimer = 0;
  let wakeLock = null;
  let take = null; // { blob, url, name }
  let saved = false;
  let closeArmed = 0;
  let micBlocked = false;

  /* ---------- elements */
  const video = h('video', { class: 'vr-video', muted: true, autoplay: true, playsinline: true, 'aria-label': 'Camera preview' });
  video.muted = true;
  const camWrap = h('div', { class: 'vr-cam' }, video);
  const recTime = h('div', { class: 'vr-time num' }, '0:00');
  const recHint = h('div', { class: 'small vr-rec-hint' });
  const recPanel = h('div', { class: 'vr-rec', 'aria-live': 'off' }, h('div', { class: 'vr-rec-label' }, h('span', { class: 'vr-dot', 'aria-hidden': 'true' }), 'REC'), recTime, recHint);
  const countEl = h('div', { class: 'vr-count num', hidden: true, 'aria-live': 'assertive' });
  const stage = h('div', { class: 'vr-stage' }, camWrap, recPanel, countEl);

  const reviewVideo = h('video', { class: 'vr-review-video', controls: true, playsinline: true, preload: 'metadata', 'aria-label': 'Your recording' });
  const reviewMeta = h('div', { class: 'small muted center num' });
  const review = h('div', { class: 'stack vr-review', hidden: true }, reviewVideo, reviewMeta);

  const statusEl = h('div', { class: 'small muted vr-status', role: 'status' }, 'Starting camera…');

  const flipBtn = h('button', { type: 'button', class: 'chip', onclick: () => flip() }, icon('refresh'), h('span', {}));
  const timerBtn = h('button', { type: 'button', class: 'chip', onclick: () => cycleDelay() }, icon('timer'), h('span', {}));
  const soundBtn = h('button', { type: 'button', class: 'chip', onclick: () => toggleSound() }, icon('mic'), h('span', {}));
  const peekBtn = h('button', { type: 'button', class: 'chip', onclick: () => togglePeek() }, icon('eye'), h('span', {}));
  const tools = h('div', { class: 'chips vr-tools' }, flipBtn, timerBtn, soundBtn, peekBtn);

  const mainBtn = h('button', { type: 'button', class: 'btn btn-primary btn-lg btn-block', disabled: true, onclick: () => onMain() });
  const saveBtn = h('button', { type: 'button', class: 'btn btn-primary btn-lg', onclick: () => saveTake() }, icon('download'), 'Save to phone');
  const shareBtn = h('button', { type: 'button', class: 'btn btn-lg', onclick: () => shareTake() }, icon('share'), 'Share');
  const againBtn = h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => recordAgain() }, icon('reset'), 'Record again');
  const reviewBtns = h('div', { class: 'stack vr-review-btns', hidden: true }, h('div', { class: 'btn-row' }, saveBtn, shareBtn), h('div', { class: 'center' }, againBtn));
  const note = h('p', { class: 'small muted center vr-note' }, 'Videos stay on your phone. Nothing is uploaded.');

  /* ---------- painting */
  function setChip(btn, on, iconName, text) {
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.firstChild.replaceWith(icon(iconName));
    btn.lastChild.textContent = text;
  }
  function paint() {
    const rec = state === 'recording';
    const reviewing = state === 'review';
    flipBtn.lastChild.textContent = prefs.facing === 'user' ? 'Front' : 'Rear';
    flipBtn.removeAttribute('aria-pressed');
    setChip(timerBtn, prefs.delay > 0, 'timer', prefs.delay ? `${prefs.delay}s timer` : 'Timer off');
    setChip(soundBtn, prefs.sound, prefs.sound ? 'mic' : 'mute', prefs.sound ? 'Sound on' : 'Sound off');
    setChip(peekBtn, prefs.peek, prefs.peek ? 'eye' : 'eyeOff', prefs.peek ? 'Small preview' : 'No preview');
    peekBtn.title = 'What you see while recording';
    // Only the preview toggle makes sense mid-recording; flipping or changing sound would restart the camera.
    flipBtn.hidden = timerBtn.hidden = soundBtn.hidden = rec;
    tools.hidden = reviewing;
    stage.hidden = reviewing;
    review.hidden = !reviewing;
    reviewBtns.hidden = !reviewing;
    mainBtn.hidden = reviewing;
    stage.classList.toggle('rec', rec);
    stage.classList.toggle('nopeek', rec && !prefs.peek);
    camWrap.classList.toggle('mirror', prefs.facing === 'user');
    recHint.textContent = prefs.peek ? 'Small preview in the corner' : 'Preview hidden · you look great';
    mainBtn.disabled = !['ready', 'countdown', 'recording'].includes(state);
    if (state === 'countdown') {
      mainBtn.className = 'btn btn-danger btn-lg btn-block';
      mainBtn.replaceChildren(icon('x'), 'Cancel countdown');
    } else if (rec) {
      mainBtn.className = 'btn btn-danger btn-lg btn-block vr-stop';
      mainBtn.replaceChildren(h('span', { class: 'vr-stop-sq', 'aria-hidden': 'true' }), 'Stop recording');
    } else {
      mainBtn.className = 'btn btn-primary btn-lg btn-block';
      mainBtn.replaceChildren(icon('video'), prefs.delay ? `Start recording (${prefs.delay}s)` : 'Start recording');
    }
  }
  const status = (text, err = false) => {
    statusEl.className = ['small vr-status', err ? 'c-danger' : 'muted'].join(' ');
    statusEl.textContent = text;
  };

  /* ---------- camera */
  function stopStream() {
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
    video.srcObject = null;
  }
  async function getStream() {
    const videoC = { facingMode: { ideal: prefs.facing }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
    const attempt = (v, a) => navigator.mediaDevices.getUserMedia({ video: v, audio: a });
    micBlocked = false;
    try {
      return await attempt(videoC, prefs.sound);
    } catch (err) {
      if (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError') {
        try {
          return await attempt(true, prefs.sound);
        } catch (err2) {
          if (!prefs.sound) throw err2;
        }
      }
      if (!prefs.sound) throw err;
      // Maybe only the microphone was refused or is missing: record silently rather than not at all.
      const s = await attempt(videoC, false).catch(() => attempt(true, false));
      micBlocked = true;
      return s;
    }
  }
  async function startStream() {
    const myGen = ++gen;
    cancelCountdown();
    stopStream();
    state = 'starting';
    paint();
    status('Starting camera…');
    try {
      const next = await getStream();
      if (closed || myGen !== gen) {
        for (const t of next.getTracks()) t.stop();
        return;
      }
      stream = next;
      video.srcObject = stream;
      await video.play().catch(() => {});
      // The camera can drop (app switched, another app took it): end the take cleanly instead of hanging.
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (myGen !== gen) return;
        if (state === 'recording') stopRecording();
        else if (state !== 'review') status('The camera stopped. Flip or reopen to try again.', true);
      });
      state = 'ready';
      paint();
      status(micBlocked ? 'Microphone blocked: recording without sound. Frame the shot, then start.' : 'Frame the shot, then start. The preview shrinks while you record.', micBlocked);
    } catch (err) {
      stopStream();
      state = 'error';
      paint();
      const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
      status(denied ? 'Camera access was blocked. Allow the camera for this app in the browser’s site settings.' : 'Could not open the camera.', true);
    }
  }

  function flip() {
    prefs.facing = prefs.facing === 'user' ? 'environment' : 'user';
    savePrefs();
    startStream();
  }
  function cycleDelay() {
    if (state === 'countdown') cancelCountdown();
    prefs.delay = DELAYS[(DELAYS.indexOf(prefs.delay) + 1) % DELAYS.length];
    savePrefs();
    paint();
  }
  function toggleSound() {
    prefs.sound = !prefs.sound;
    savePrefs();
    startStream();
  }
  function togglePeek() {
    prefs.peek = !prefs.peek;
    savePrefs();
    paint();
  }

  /* ---------- screen on while recording */
  async function holdScreen() {
    try {
      const lock = await navigator.wakeLock?.request('screen');
      if (!lock) return;
      if (state !== 'recording') return void lock.release().catch(() => {});
      wakeLock = lock;
    } catch {
      /* battery saver or unsupported: the take still records */
    }
  }
  function releaseScreen() {
    wakeLock?.release().catch(() => {});
    wakeLock = null;
  }

  /* ---------- countdown and recording */
  function cancelCountdown() {
    clearTimeout(countTimer);
    countTimer = 0;
    countEl.hidden = true;
    if (state === 'countdown') {
      state = 'ready';
      paint();
    }
  }
  function onMain() {
    if (state === 'countdown') return cancelCountdown();
    if (state === 'recording') return stopRecording();
    if (state !== 'ready') return;
    if (!prefs.delay) return startRecording();
    state = 'countdown';
    paint();
    let left = prefs.delay;
    const step = () => {
      if (closed || state !== 'countdown') return;
      if (left <= 0) {
        countEl.hidden = true;
        return startRecording();
      }
      countEl.textContent = String(left);
      countEl.hidden = false;
      if (left <= 3) buzz(10);
      left -= 1;
      countTimer = setTimeout(step, 1000);
    };
    step();
  }

  function startRecording() {
    if (!stream) return;
    const mimeType = pickMimeType(stream.getAudioTracks().length > 0);
    try {
      recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 6_000_000 });
    } catch {
      recorder = new MediaRecorder(stream);
    }
    chunks = [];
    const rec = recorder;
    rec.addEventListener('dataavailable', (e) => {
      if (e.data?.size) chunks.push(e.data);
    });
    rec.addEventListener('stop', () => finishRecording(rec, mimeType));
    rec.addEventListener('error', () => {
      status('Recording failed. Try again.', true);
      if (rec.state !== 'inactive') rec.stop();
    });
    rec.start(1000);
    startedAt = performance.now();
    state = 'recording';
    buzz([25]);
    recTime.textContent = '0:00';
    clearInterval(tick);
    tick = setInterval(() => {
      recTime.textContent = clock((performance.now() - startedAt) / 1000);
    }, 250);
    paint();
    status(prefs.peek ? 'Recording. Talk to the lens, not the screen.' : 'Recording. Nothing to look at here: just the lens.');
    holdScreen();
  }

  function stopRecording() {
    clearInterval(tick);
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    releaseScreen();
    buzz([15, 60, 15]);
  }

  function finishRecording(rec, mimeType) {
    if (rec !== recorder) return;
    recorder = null;
    clearInterval(tick);
    releaseScreen();
    const seconds = (performance.now() - startedAt) / 1000;
    const type = rec.mimeType || mimeType || 'video/webm';
    const blob = new Blob(chunks, { type });
    chunks = [];
    if (closed) return;
    if (!blob.size) {
      startStream();
      return void toast('Nothing was recorded. Try again.', { type: 'error' });
    }
    discardTake();
    take = { blob, url: URL.createObjectURL(blob), name: videoFileName(type, name) };
    saved = false;
    stopStream(); // camera light off while you watch it back
    gen++;
    reviewVideo.src = take.url;
    const mb = blob.size / 1024 / 1024;
    reviewMeta.textContent = `${clock(seconds)} · ${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB · ${take.name.endsWith('.mp4') ? 'MP4' : 'WebM'}`;
    shareBtn.hidden = !canShareFile(take);
    state = 'review';
    paint();
    status('Watch it back, then save it to your phone or share it.');
  }

  /* ---------- review */
  function takeFile(t) {
    return new File([t.blob], t.name, { type: t.blob.type });
  }
  function canShareFile(t) {
    try {
      return !!navigator.canShare?.({ files: [takeFile(t)] });
    } catch {
      return false;
    }
  }
  function saveTake() {
    if (!take) return;
    const a = h('a', { href: take.url, download: take.name, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    saved = true;
    toast(`Saved to Downloads as ${take.name}`);
  }
  async function shareTake() {
    if (!take) return;
    try {
      await navigator.share({ files: [takeFile(take)], title: 'Recomp video' });
      saved = true;
    } catch (err) {
      if (err?.name !== 'AbortError') toast('Sharing failed. Save it to your phone instead.', { type: 'error' });
    }
  }
  function discardTake() {
    reviewVideo.pause();
    reviewVideo.removeAttribute('src');
    reviewVideo.load();
    if (take) URL.revokeObjectURL(take.url);
    take = null;
    saved = false;
  }
  function recordAgain() {
    if (take && !saved && !armed('again')) return void toast('This video isn’t saved. Tap “Record again” once more to discard it.', { type: 'warn' });
    discardTake();
    startStream();
  }

  /** Second tap within 4 s confirms a destructive action. */
  let armedFor = '';
  function armed(what) {
    if (armedFor === what && performance.now() - closeArmed < 4000) {
      armedFor = '';
      return true;
    }
    armedFor = what;
    closeArmed = performance.now();
    return false;
  }

  const sheet = openSheet(title, h('div', { class: 'stack vr-sheet' }, stage, review, statusEl, tools, mainBtn, reviewBtns, note), {
    class: 'vr-dialog',
    beforeClose: () => {
      if (state === 'recording') {
        if (armed('close')) return true;
        toast('Still recording. Close again to stop and throw it away.', { type: 'warn' });
        return false;
      }
      if (take && !saved) {
        if (armed('close')) return true;
        toast('This video isn’t saved. Close again to discard it.', { type: 'warn' });
        return false;
      }
      return true;
    },
    onClose: () => {
      closed = true;
      gen++;
      clearTimeout(countTimer);
      clearInterval(tick);
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      recorder = null;
      releaseScreen();
      stopStream();
      discardTake();
    },
  });
  paint();
  startStream();
  return sheet;
}
