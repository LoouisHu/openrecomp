/*
 * /ad: the Recomp film. Everything on the 1080×1920 stage is a pure function of one clock `t` (seconds), so the
 * player can seek anywhere and scripts/render-ad.ts can capture it frame by frame (?render=1). The soundtrack is
 * synthesized here (renderMusic, an OfflineAudioContext); the render script saves it as music.mp3 for the player and
 * muxes the same audio into the MP4.
 * Timing attributes are documented in src/views/ad.ts.
 */

/* ================================================================ math */
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, k) => a + (b - a) * k;
const outCubic = (p) => 1 - Math.pow(1 - p, 3);
const outQuint = (p) => 1 - Math.pow(1 - p, 5);
const inOutCubic = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const outBack = (p) => {
  const c1 = 1.55;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
};
/** "t:v,t:v,…" → value at time x (eased between keyframes). */
const parseKf = (s) => s.split(',').map((p) => p.split(':').map(Number));
function kf(frames, x) {
  if (x <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i++) {
    const [t1, v1] = frames[i];
    if (x < t1) {
      const [t0, v0] = frames[i - 1];
      return lerp(v0, v1, outCubic((x - t0) / (t1 - t0)));
    }
  }
  return frames[frames.length - 1][1];
}
function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, k) => `rgb(${a.map((v, i) => Math.round(lerp(v, b[i], k))).join(',')})`;

/* ================================================================ stage setup */
const params = new URLSearchParams(location.search);
const RENDER = params.has('render');
const POSTER = params.has('poster');
const stage = document.getElementById('stage');
const DURATION = Number(stage.dataset.duration) || 80;

buildChart();

const scenes = [...stage.querySelectorAll('.scene')].map((el) => ({
  el,
  start: Number(el.dataset.start),
  end: Number(el.dataset.end),
  last: el.dataset.last === '1',
  tint: (el.dataset.tint || '#2dd4a8,#3b82f6').split(',').map(hex),
  items: [...el.querySelectorAll('[data-in], [data-out]')].map((n) => ({
    el: n,
    t: n.dataset.in != null ? Number(n.dataset.in) : null,
    out: n.dataset.out != null ? Number(n.dataset.out) : null,
    fx: n.dataset.fx || 'rise',
    dur: Number(n.dataset.dur) || (n.dataset.fx === 'dot' ? 0.45 : 0.85),
  })),
  draws: [...el.querySelectorAll('[data-draw]')].map((n) => {
    const [a, b] = n.dataset.draw.split(',').map(Number);
    n.style.strokeDasharray = '1 1';
    return { el: n, a, b };
  }),
  counts: [...el.querySelectorAll('[data-count]')].map((n) => ({ el: n, kf: parseKf(n.dataset.count), sep: n.dataset.sep === '1', last: '' })),
  rings: [...el.querySelectorAll('[data-ring]')].map((n) => ({ el: n, kf: parseKf(n.dataset.ring) })),
  bars: [...el.querySelectorAll('[data-bar]')].map((n) => ({ el: n, kf: parseKf(n.dataset.bar), axis: n.closest('.wk, .tl-line') ? 'Y' : 'X' })),
}));
const blobs = [...stage.querySelectorAll('.blob')];

/** Only touch the DOM when a value really changes. */
const cache = new WeakMap();
function css(el, prop, value) {
  let c = cache.get(el);
  if (!c) cache.set(el, (c = {}));
  if (c[prop] === value) return;
  c[prop] = value;
  el.style[prop] = value;
}

function itemStyle(it, local) {
  let o = 1;
  let tf = '';
  let blur = 0;
  if (it.t != null) {
    const p = clamp((local - it.t) / it.dur);
    if (p < 1) {
      const e = outCubic(p);
      switch (it.fx) {
        case 'fade':
          o = inOutCubic(p);
          break;
        case 'pop':
          o = clamp(p * 2.5);
          tf = `scale(${0.72 + 0.28 * outBack(p)})`;
          break;
        case 'dot':
          o = clamp(p * 3);
          tf = `scale(${outBack(p)})`;
          break;
        case 'left':
          o = e;
          tf = `translateX(${-(1 - outQuint(p)) * 110}px)`;
          break;
        case 'right':
          o = e;
          tf = `translateX(${(1 - outQuint(p)) * 110}px)`;
          break;
        case 'up':
          o = e;
          tf = `translateY(${(1 - outQuint(p)) * 160}px) scale(${0.96 + 0.04 * e})`;
          break;
        default: // rise
          o = e;
          tf = `translateY(${(1 - outQuint(p)) * 70}px)`;
          blur = (1 - e) * 12;
      }
    }
  }
  if (it.out != null && local > it.out) {
    const q = outCubic(clamp((local - it.out) / 0.35));
    o *= 1 - q;
    tf += ` translateY(${-q * 40}px)`;
  }
  css(it.el, 'opacity', o >= 1 ? '' : String(Math.round(o * 1000) / 1000));
  css(it.el, 'transform', tf);
  css(it.el, 'filter', blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : '');
}

/** Show the film at time t. */
function render(t) {
  t = clamp(t, 0, DURATION);
  let idx = 0;
  scenes.forEach((s, i) => {
    if (t >= s.start) idx = i;
  });
  scenes.forEach((s, i) => {
    const on = i === idx;
    s.el.classList.toggle('on', on);
    if (!on) return;
    const local = t - s.start;
    const span = s.end - s.start;
    // slow push-in while the scene is on, and a soft blur-out at its end
    const x = s.last ? 0 : clamp((local - (span - 0.55)) / 0.55);
    const ex = inOutCubic(x);
    css(s.el, 'opacity', x > 0 ? String(1 - ex) : '');
    css(s.el, 'transform', `scale(${(1 + local * 0.0035 + ex * 0.05).toFixed(4)})`);
    css(s.el, 'filter', x > 0.02 ? `blur(${(ex * 16).toFixed(1)}px)` : '');
    for (const it of s.items) itemStyle(it, local);
    for (const d of s.draws) css(d.el, 'strokeDashoffset', String(1 - inOutCubic(clamp((local - d.a) / (d.b - d.a)))));
    for (const c of s.counts) {
      const v = Math.round(kf(c.kf, local));
      const txt = c.sep ? v.toLocaleString('en-US') : String(v);
      if (txt !== c.last) c.el.textContent = c.last = txt;
    }
    for (const r of s.rings) css(r.el, 'strokeDashoffset', String(1 - kf(r.kf, local)));
    for (const b of s.bars) css(b.el, 'transform', `scale${b.axis}(${kf(b.kf, local).toFixed(4)})`);
  });

  // background: tint follows the scene (blended over its first 1.2 s), colour fields drift
  const cur = scenes[idx];
  const prev = scenes[Math.max(0, idx - 1)];
  const k = inOutCubic(clamp((t - cur.start) / 1.2));
  stage.style.setProperty('--c1', mix(prev.tint[0], cur.tint[0], k));
  stage.style.setProperty('--c2', mix(prev.tint[1], cur.tint[1], k));
  const intro = outCubic(clamp(t / 2.5));
  css(blobs[0], 'transform', `translate(${Math.sin(t * 0.21) * 140}px, ${Math.cos(t * 0.17) * 110}px) scale(${(0.7 + 0.3 * intro).toFixed(3)})`);
  css(blobs[1], 'transform', `translate(${Math.cos(t * 0.19) * 150}px, ${Math.sin(t * 0.23) * 120}px) scale(${(0.7 + 0.3 * intro).toFixed(3)})`);
  css(blobs[2], 'transform', `translate(${Math.sin(t * 0.13 + 1) * 180}px, ${Math.sin(t * 0.11) * 160}px)`);
}

/** The trend chart: 42 noisy daily weigh-ins drifting down, and their 7-day average. Deterministic. */
function buildChart() {
  const g = document.getElementById('ad-dots');
  const path = document.getElementById('ad-avg');
  if (!g || !path) return;
  const rnd = mulberry32(20261214);
  const n = 42;
  const w = [];
  for (let i = 0; i < n; i++) {
    const water = (rnd() - 0.5) * 1.6 + (i % 7 === 5 || i % 7 === 6 ? 0.45 : 0);
    w.push(100 - i * 0.085 + water);
  }
  const avg = w.map((_, i) => {
    const win = w.slice(Math.max(0, i - 6), i + 1);
    return win.reduce((a, b) => a + b, 0) / win.length;
  });
  const lo = Math.min(...w) - 0.3;
  const hi = Math.max(...w) + 0.3;
  const X = (i) => 20 + (i * 860) / (n - 1);
  const Y = (v) => 490 - ((v - lo) / (hi - lo)) * 460;
  const NS = 'http://www.w3.org/2000/svg';
  w.forEach((v, i) => {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', X(i).toFixed(1));
    c.setAttribute('cy', Y(v).toFixed(1));
    c.setAttribute('r', '9');
    c.dataset.in = (1.5 + i * 0.045).toFixed(3);
    c.dataset.fx = 'dot';
    g.append(c);
  });
  // a smooth curve through the averages (Catmull-Rom → Bézier)
  const pts = avg.map((v, i) => [X(i), Y(v)]);
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  path.setAttribute('d', d);
}

/* ================================================================ soundtrack */
/*
 * 96 BPM, so one bar is exactly 2.5 s and every scene starts on a bar line. Am–F–C–G, resolving to C at the end.
 * Intro pad → light groove (the idea) → full groove → outro, landing on C (FINAL) and ringing out.
 */
const BEAT = 0.625;
const BAR = 2.5;
const SCENE_STARTS = scenes.slice(1).map((s) => s.start);
/** The outro starts on this bar (F, G, then C from FINAL to the end). */
const OUTRO = Math.round(scenes[scenes.length - 1].start / BAR);
const FINAL = OUTRO + 2;
const CHORDS = {
  Am: { root: 45, pad: [57, 60, 64] },
  F: { root: 41, pad: [57, 60, 65] },
  C: { root: 48, pad: [55, 60, 64] },
  G: { root: 43, pad: [55, 59, 62] },
};
const chordAt = (bar) => (bar < OUTRO ? ['Am', 'F', 'C', 'G'][bar % 4] : bar === OUTRO ? 'F' : bar === OUTRO + 1 ? 'G' : 'C');
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
function section(bar) {
  if (bar < 3) return 'intro';
  if (bar < 7) return 'light';
  if (bar < OUTRO) return 'full';
  return 'outro';
}

export async function renderMusic(sampleRate = 44100) {
  const len = Math.ceil(DURATION * sampleRate);
  const ctx = new OfflineAudioContext(2, len, sampleRate);
  const rnd = mulberry32(96);

  const master = ctx.createGain();
  master.gain.setValueAtTime(0, 0);
  master.gain.linearRampToValueAtTime(0.9, 1.5);
  master.gain.setValueAtTime(0.9, DURATION - 3.2);
  master.gain.linearRampToValueAtTime(0, DURATION - 0.05);
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.knee.value = 12;
  comp.ratio.value = 3;
  comp.attack.value = 0.01;
  comp.release.value = 0.25;
  comp.connect(master).connect(ctx.destination);

  // reverb: a decaying stereo noise impulse
  const irLen = Math.floor(3.2 * sampleRate);
  const ir = ctx.createBuffer(2, irLen, sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < irLen; i++) d[i] = (rnd() * 2 - 1) * Math.pow(1 - i / irLen, 3.2);
  }
  const verb = ctx.createConvolver();
  verb.buffer = ir;
  const verbIn = ctx.createGain();
  verbIn.gain.value = 0.38;
  verbIn.connect(verb).connect(comp);

  // ping-pong-ish delay for the arpeggio (dotted eighth)
  const delay = ctx.createDelay(2);
  delay.delayTime.value = BEAT * 0.75;
  const fb = ctx.createGain();
  fb.gain.value = 0.32;
  const delayOut = ctx.createGain();
  delayOut.gain.value = 0.35;
  const delayTone = ctx.createBiquadFilter();
  delayTone.type = 'lowpass';
  delayTone.frequency.value = 3200;
  delay.connect(delayTone).connect(fb).connect(delay);
  delayTone.connect(delayOut);
  delayOut.connect(comp);
  delayOut.connect(verbIn);

  const noise = ctx.createBuffer(1, sampleRate, sampleRate);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = rnd() * 2 - 1;

  const env = (g, t, a, peak, dec, sustain = 0.0001) => {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(Math.max(sustain, 0.0001), t + a + dec);
  };
  const noiseHit = (t, type, freq, q, peak, dec, dest, sendVerb = 0) => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    env(g, t, 0.003, peak, dec);
    src.connect(f).connect(g).connect(dest);
    if (sendVerb) {
      const s = ctx.createGain();
      s.gain.value = sendVerb;
      g.connect(s).connect(verbIn);
    }
    src.start(t, rnd() * 0.5);
    src.stop(t + dec + 0.05);
  };

  const kick = (t, level) => {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(44, t + 0.12);
    const g = ctx.createGain();
    env(g, t, 0.002, level, 0.4);
    o.connect(g).connect(comp);
    o.start(t);
    o.stop(t + 0.45);
  };

  const pad = (t, dur, notes, level, cutoff, cutoffEnd) => {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 0.6;
    f.frequency.setValueAtTime(cutoff, t);
    f.frequency.linearRampToValueAtTime(cutoffEnd ?? cutoff, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(level, t + 0.7);
    g.gain.setValueAtTime(level, t + dur - 0.1);
    g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.9);
    f.connect(g);
    g.connect(comp);
    const s = ctx.createGain();
    s.gain.value = 0.9;
    g.connect(s).connect(verbIn);
    for (const m of notes) {
      for (const det of [-9, 9]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = mtof(m);
        o.detune.value = det;
        o.connect(f);
        o.start(t);
        o.stop(t + dur + 1);
      }
    }
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.value = mtof(notes[0] - 12);
    const sg = ctx.createGain();
    sg.gain.value = 0.5;
    sub.connect(sg).connect(f);
    sub.start(t);
    sub.stop(t + dur + 1);
  };

  const pluck = (t, m, level, bright = 4200) => {
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = mtof(m);
    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = mtof(m + 12);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(bright, t);
    f.frequency.exponentialRampToValueAtTime(900, t + 0.3);
    const g = ctx.createGain();
    env(g, t, 0.004, level, 0.42);
    const g2 = ctx.createGain();
    g2.gain.value = 0.35;
    o.connect(f);
    o2.connect(g2).connect(f);
    f.connect(g);
    g.connect(comp);
    g.connect(delay);
    const s = ctx.createGain();
    s.gain.value = 0.5;
    g.connect(s).connect(verbIn);
    o.start(t);
    o2.start(t);
    o.stop(t + 0.5);
    o2.stop(t + 0.5);
  };

  const bassNote = (t, dur, m, level) => {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = mtof(m);
    const o2 = ctx.createOscillator();
    o2.type = 'triangle';
    o2.frequency.value = mtof(m);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 420;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.04);
    g.gain.exponentialRampToValueAtTime(level * 0.55, t + dur * 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const g2 = ctx.createGain();
    g2.gain.value = 0.4;
    o.connect(f);
    o2.connect(g2).connect(f);
    f.connect(g).connect(comp);
    o.start(t);
    o2.start(t);
    o.stop(t + dur + 0.05);
    o2.stop(t + dur + 0.05);
  };

  const bars = Math.ceil(DURATION / BAR);
  for (let bar = 0; bar < bars; bar++) {
    const t0 = bar * BAR;
    const sec = section(bar);
    const ch = CHORDS[chordAt(bar)];
    const isLast = bar >= FINAL;

    // pad
    if (!isLast || bar === FINAL) {
      const dur = bar === FINAL ? DURATION - t0 - 0.6 : BAR;
      const cut = { intro: lerp(500, 1300, bar / 3), light: 1500, full: 2300, outro: 1700 }[sec];
      const cutEnd = bar === FINAL ? 2600 : cut;
      const lvl = { intro: 0.05, light: 0.05, full: 0.045, outro: 0.06 }[sec];
      pad(t0, dur, bar === FINAL ? [...ch.pad, ch.pad[0] + 12, ch.pad[2] + 12] : ch.pad, lvl, cut, cutEnd);
    }

    // arpeggio
    const tones = [ch.pad[0] + 12, ch.pad[1] + 12, ch.pad[2] + 12, ch.pad[0] + 24];
    const pattern = [0, 1, 2, 3, 2, 1, 2, 3];
    if (sec === 'intro' && bar >= 1) {
      for (let i = 0; i < 4; i++) pluck(t0 + i * BEAT, tones[[0, 2, 3, 2][i]], 0.06, 2600);
    } else if (sec !== 'intro' && !isLast) {
      const lvl = { light: 0.07, full: 0.085, outro: 0.07 }[sec];
      for (let i = 0; i < 8; i++) pluck(t0 + i * (BEAT / 2), tones[pattern[i]], lvl * (i % 2 ? 0.7 : 1), 4200);
    } else if (bar === FINAL) {
      [0, 1, 2, 3].forEach((k, i) => pluck(t0 + i * 0.16, tones[k] + 12, 0.07, 5000));
    }

    // drums and bass
    if (sec === 'light') {
      kick(t0, 0.55);
      kick(t0 + 2 * BEAT, 0.45);
      bassNote(t0 + 0.02, BAR * 0.95, ch.root, 0.22);
      for (let i = 0; i < 4; i++) noiseHit(t0 + i * BEAT + BEAT / 2, 'highpass', 8000, 0.7, 0.05, 0.05, comp);
    }
    if (sec === 'full') {
      for (let b = 0; b < 4; b++) {
        const tb = t0 + b * BEAT;
        kick(tb, 0.75);
        bassNote(tb + 0.07, BEAT * 0.86, ch.root, 0.26);
        noiseHit(tb + BEAT / 2, 'highpass', 7500, 0.7, 0.11, 0.06, comp);
        noiseHit(tb + BEAT / 4, 'highpass', 9500, 0.7, 0.03, 0.03, comp);
        noiseHit(tb + (3 * BEAT) / 4, 'highpass', 9500, 0.7, 0.03, 0.03, comp);
        if (b % 2 === 1) noiseHit(tb, 'bandpass', 1700, 0.9, 0.2, 0.17, comp, 0.6);
      }
    }
    if (sec === 'outro' && bar < FINAL) bassNote(t0 + 0.02, BAR, ch.root, 0.18);
    if (bar === FINAL) bassNote(t0 + 0.02, DURATION - t0 - 0.5, ch.root - 12, 0.22);
  }

  // a soft whoosh into, and an impact on, every scene change
  for (const s of SCENE_STARTS) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 0.9;
    f.frequency.setValueAtTime(500, s - 0.9);
    f.frequency.exponentialRampToValueAtTime(5000, s);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, s - 0.9);
    g.gain.exponentialRampToValueAtTime(0.07, s - 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, s + 0.25);
    src.connect(f).connect(g).connect(comp);
    src.start(s - 0.9);
    src.stop(s + 0.3);
    noiseHit(s, 'highpass', 4000, 0.5, 0.06, 1.3, comp, 0.8);
  }

  return ctx.startRendering();
}

/** 16-bit PCM WAV, base64 (for the MP4 renderer). */
export function wavBase64(buf) {
  const ch = buf.numberOfChannels;
  const n = buf.length;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const str = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  out.setUint32(4, 36 + n * ch * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, ch, true);
  out.setUint32(24, buf.sampleRate, true);
  out.setUint32(28, buf.sampleRate * ch * 2, true);
  out.setUint16(32, ch * 2, true);
  out.setUint16(34, 16, true);
  str(36, 'data');
  out.setUint32(40, n * ch * 2, true);
  const data = [...Array(ch)].map((_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      out.setInt16(o, Math.round(clamp(data[c][i], -1, 1) * 32767), true);
      o += 2;
    }
  }
  const bytes = new Uint8Array(out.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/* ================================================================ modes */
if (RENDER) {
  document.body.classList.add('render');
  window.__seek = (t) => {
    render(t);
    return new Promise((r) => requestAnimationFrame(() => r(true)));
  };
  window.__audioWav = async (rate = 48000) => wavBase64(await renderMusic(rate));
  render(0);
  document.fonts.ready.then(() => (window.__ready = true));
} else if (POSTER) {
  document.body.classList.add('poster-mode');
  document.getElementById('poster').hidden = false;
  document.fonts.ready.then(() => (window.__ready = true));
} else {
  player();
}

/* ================================================================ player */
function player() {
  const $ = (id) => document.getElementById(id);
  const startEl = $('start');
  const controls = $('controls');
  const playBtn = $('ctl-play');
  const soundBtn = $('ctl-sound');
  const track = $('ctl-track');
  const fill = $('ctl-fill');
  const timeEl = $('ctl-time');
  const endEl = $('end');

  let t = 0;
  let playing = false;
  let started = false;
  let baseT = 0;
  let baseNow = 0;
  let muted = false;
  const audio = { ctx: null, buffer: null, src: null, gain: null };
  const now = () => performance.now() / 1000;

  // fit the stage to the screen
  const fit = () => {
    const w = innerWidth;
    const h = innerHeight;
    const phone = w < 620;
    // on phones, crop up to ~4% off each side (inside the stage's margins) to fill more of a tall screen
    const s = phone ? Math.min((w / 1080) * 1.08, h / 1920) : Math.min(w / 1080, h / 1920) * 0.94;
    document.documentElement.style.setProperty('--s', String(s));
    document.body.classList.toggle('fill', phone);
  };
  fit();
  addEventListener('resize', fit);

  // chapter ticks
  const ticks = $('ctl-ticks');
  for (const s of scenes.slice(1)) {
    const i = document.createElement('i');
    i.style.left = `${(s.start / DURATION) * 100}%`;
    ticks.append(i);
  }

  const fmt = (x) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
  let lastUi = '';
  const ui = () => {
    const key = `${Math.floor(t * 20)}|${playing}|${muted}`;
    if (key === lastUi) return;
    lastUi = key;
    fill.style.transform = `scaleX(${(t / DURATION).toFixed(4)})`;
    timeEl.textContent = fmt(t);
    track.setAttribute('aria-valuenow', String(Math.round(t)));
    playBtn.classList.toggle('paused', !playing);
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    soundBtn.classList.toggle('muted', muted);
    soundBtn.setAttribute('aria-label', muted ? 'Sound on' : 'Mute');
  };

  /* --- audio --- */
  const stopAudio = () => {
    if (audio.src) {
      try {
        audio.src.stop();
      } catch {
        /* already stopped */
      }
      audio.src.disconnect();
      audio.src = null;
    }
  };
  const startAudio = () => {
    stopAudio();
    if (!audio.ctx || !audio.buffer || !playing || t >= DURATION - 0.05) return;
    const src = audio.ctx.createBufferSource();
    src.buffer = audio.buffer;
    src.connect(audio.gain);
    src.start(0, t);
    audio.src = src;
  };
  const initAudio = () => {
    if (audio.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      audio.ctx = new AC();
      audio.gain = audio.ctx.createGain();
      audio.gain.gain.value = muted ? 0 : 1;
      audio.gain.connect(audio.ctx.destination);
      // unlock on iOS: a silent blip inside the tap
      const blip = audio.ctx.createBufferSource();
      blip.buffer = audio.ctx.createBuffer(1, 1, audio.ctx.sampleRate);
      blip.connect(audio.ctx.destination);
      blip.start();
      audio.ctx.resume();
    } catch {
      audio.ctx = null;
      return;
    }
    // the soundtrack is pre-rendered from renderMusic() by scripts/render-ad.ts (synthesizing it live is too slow on phones)
    fetch(document.querySelector('meta[name="ad-music"]').content)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`music: ${r.status}`))))
      .then((data) => new Promise((resolve, reject) => audio.ctx.decodeAudioData(data, resolve, reject)))
      .then((buf) => {
        audio.buffer = buf;
        if (playing) startAudio();
      })
      .catch((err) => console.warn('[ad] no soundtrack', err));
  };
  const setMuted = (m) => {
    muted = m;
    if (audio.gain) audio.gain.gain.setTargetAtTime(m ? 0 : 1, audio.ctx.currentTime, 0.05);
    ui();
  };

  /* --- transport --- */
  const play = () => {
    if (t >= DURATION - 0.05) t = 0;
    playing = true;
    baseT = t;
    baseNow = now();
    endEl.hidden = true;
    if (audio.ctx?.state === 'suspended') audio.ctx.resume();
    startAudio();
    poke();
    ui();
  };
  const pause = () => {
    playing = false;
    stopAudio();
    showControls();
    ui();
  };
  const seek = (x) => {
    t = clamp(x, 0, DURATION);
    baseT = t;
    baseNow = now();
    endEl.hidden = t < DURATION - 0.05;
    if (playing) startAudio();
    render(t);
    ui();
  };
  const toggle = () => (playing ? pause() : play());

  const begin = (withSound) => {
    started = true;
    muted = !withSound;
    initAudio();
    startEl.classList.add('gone');
    play();
  };
  $('start-btn').addEventListener('click', () => begin(true));
  $('start-muted').addEventListener('click', () => begin(false));
  $('end-replay').addEventListener('click', () => {
    t = 0;
    play();
  });
  playBtn.addEventListener('click', toggle);
  soundBtn.addEventListener('click', () => {
    initAudio();
    setMuted(!muted);
  });

  // tap the film to pause/play
  $('viewport').addEventListener('click', () => {
    if (!started) return begin(true);
    toggle();
  });

  // scrubbing
  let dragging = false;
  const seekTo = (e) => {
    const r = track.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * DURATION);
  };
  track.addEventListener('pointerdown', (e) => {
    dragging = true;
    track.setPointerCapture(e.pointerId);
    seekTo(e);
  });
  track.addEventListener('pointermove', (e) => dragging && seekTo(e));
  track.addEventListener('pointerup', () => (dragging = false));
  track.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      seek(t + (e.key === 'ArrowLeft' ? -5 : 5));
    }
  });
  addEventListener('keydown', (e) => {
    if (!started) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        begin(true);
      }
      return;
    }
    if (e.key === ' ' || e.key === 'k') {
      e.preventDefault();
      toggle();
    } else if (e.key === 'ArrowLeft') seek(t - 5);
    else if (e.key === 'ArrowRight') seek(t + 5);
    else if (e.key === 'm') setMuted(!muted);
    else if (e.key === 'Home' || e.key === '0') seek(0);
    poke();
  });

  // controls fade out while the film plays
  let idleTimer = 0;
  const showControls = () => {
    controls.classList.remove('idle');
    clearTimeout(idleTimer);
  };
  const poke = () => {
    showControls();
    idleTimer = setTimeout(() => playing && controls.classList.add('idle'), 2600);
  };
  addEventListener('pointermove', poke, { passive: true });
  addEventListener('touchstart', poke, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) pause();
  });

  const loop = () => {
    if (playing) {
      t = baseT + (now() - baseNow);
      if (t >= DURATION) {
        t = DURATION;
        playing = false;
        stopAudio();
        endEl.hidden = false;
        showControls();
      }
      render(t);
    }
    ui();
    requestAnimationFrame(loop);
  };
  // behind the start screen: the opening title as a still
  render(5.2);
  t = 0;
  ui();
  requestAnimationFrame(loop);
}
