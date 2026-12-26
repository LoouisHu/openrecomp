/**
 * /ad: a short promotional film about Recomp, public (no sign-in) so it can be shared.
 *
 * The "film" is a 1080×1920 stage animated by static/ad/ad.js from one clock, so any moment can be shown exactly
 * (seeking, and scripts/render-ad.ts turns it into an MP4 frame by frame). The soundtrack is synthesized in the
 * browser. Elements carry their timing as data attributes, in seconds from the start of their scene:
 *   data-in="1.2" [data-fx="rise|pop|left|right|fade|up|wipe|dot"] [data-dur="0.8"]   entrance
 *   data-draw="t0,t1"           an SVG path (pathLength="1") drawn between t0 and t1
 *   data-count="t:v,t:v,…"      a number following keyframes (data-dec, data-sep)
 *   data-ring / data-bar="t:v,…"  an SVG ring (pathLength="1") or a bar filling 0–1 along keyframes
 * No inline scripts or styles: the CSP only allows 'self'.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.ts';
import { esc } from './layout.ts';

const AD_MP4_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'static', 'ad', 'recomp.mp4');

function displayHost(): string {
  try {
    return new URL(config.url).host;
  } catch {
    return 'openrecomp.com';
  }
}

const v = () => encodeURIComponent(config.build);

const ico = (d: string, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const I = {
  protein: ico('<path d="M15.5 3.5a5 5 0 0 1 0 7.07l-4.6 4.6a3 3 0 0 1-4.24 0l-.83-.83a3 3 0 0 1 0-4.24l4.6-4.6a5 5 0 0 1 5.07-1.2z"/><path d="M6.5 15.5 3 19a1.5 1.5 0 0 0 2 2l3.5-3.5"/>'),
  dumbbell: ico('<path d="M6.5 6.5v11"/><path d="M17.5 6.5v11"/><path d="M3.5 9v6"/><path d="M20.5 9v6"/><path d="M6.5 12h11"/>'),
  trend: ico('<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>'),
  scale: ico('<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 9a5 5 0 0 1 8 0"/><path d="M12 9.5 13.5 7"/>'),
  fork: ico('<path d="M7 3v8"/><path d="M4 3v5a3 3 0 0 0 6 0V3"/><path d="M7 11v10"/><path d="M17 3c-2 2-3 4.5-3 7h3v11"/>'),
  sparkle: ico('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
  pill: ico('<rect x="2.5" y="8" width="19" height="8" rx="4" transform="rotate(-35 12 12)"/><path d="M9.2 7.9l5.6 8.2"/>'),
  calendar: ico('<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M3 9.5h18"/><path d="M8 2.5v4"/><path d="M16 2.5v4"/><path d="M8.5 15l2.5 2.5 4.5-4.5"/>'),
  check: ico('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  play: ico('<path d="M7 4.5v15l13-7.5z" fill="currentColor"/>'),
  video: ico('<rect x="2.5" y="5" width="14" height="14" rx="3"/><path d="M16.5 10l5-3v10l-5-3"/>'),
  bolt: ico('<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>'),
  heart: '<svg class="ico heart" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.6 4.5c2.2 0 3.6 1.2 4.4 2.5h2c.8-1.3 2.2-2.5 4.4-2.5 3.6 0 5.7 3.8 4.2 7.2C19.5 16.4 12 21 12 21z"/></svg>',
};

function logo(cls: string, animated: boolean): string {
  const ring = animated ? ' data-draw="0.5,2.1"' : '';
  const tick = animated ? ' data-draw="1.7,2.5"' : '';
  const dot = animated ? ' data-in="2.35" data-fx="fade" data-dur="0.4"' : '';
  return `<svg class="${cls}" viewBox="0 0 512 512" aria-hidden="true">
  <circle cx="256" cy="256" r="150" fill="none" stroke="#1f2738" stroke-width="44"/>
  <path${ring} pathLength="1" d="M256 106 A150 150 0 1 1 115 307" fill="none" stroke="url(#ad-ring)" stroke-width="44" stroke-linecap="round"/>
  <path${tick} pathLength="1" d="M190 292 L238 244 L270 276 L330 210" fill="none" stroke="#f3f6fb" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>
  <circle${dot} cx="330" cy="210" r="18" fill="#f3f6fb"/>
</svg>`;
}

const SCENES = `
<!-- 1 · cold open -->
<section class="scene s-open" data-start="0" data-end="7.5" data-tint="#2dd4a8,#3b82f6">
  <div class="open-wrap">
    <div class="open-logo" data-in="0.1" data-fx="pop" data-dur="1.4">${logo('logo-big', true)}</div>
    <h1 class="open-word" data-in="2.2" data-fx="rise" data-dur="1">Recomp</h1>
    <p class="open-tag"><span data-in="3.1">Protein first.</span> <span data-in="3.55">Lift.</span> <span class="grad" data-in="4.0">Keep going.</span></p>
    <p class="open-foot" data-in="5.0" data-fx="fade" data-dur="1">a little app I built for myself</p>
  </div>
</section>

<!-- 2 · the idea -->
<section class="scene s-idea" data-start="7.5" data-end="17.5" data-tint="#2dd4a8,#f59e0b">
  <p class="eyebrow" data-in="0.2" data-fx="fade">The idea</p>
  <h2 class="headline" data-in="0.4">Body<br><span class="grad">recomposition.</span></h2>
  <p class="lead" data-in="1.7">Lose fat and keep the muscle — even build some — <em>at the same time.</em></p>
  <div class="comp" data-in="3.0" data-fx="up">
    <div class="comp-row">
      <div class="comp-label"><span>Scale weight</span><b class="muted">barely moves</b></div>
      <div class="comp-track"><i class="c-grey" data-bar="4:0.92,7.4:0.84"></i></div>
    </div>
    <div class="comp-row">
      <div class="comp-label"><span>Body fat</span><b class="amber">melts ↓</b></div>
      <div class="comp-track"><i class="c-amber" data-bar="4:0.6,7.4:0.3"></i></div>
    </div>
    <div class="comp-row">
      <div class="comp-label"><span>Muscle</span><b class="mint">kept &amp; built ↑</b></div>
      <div class="comp-track"><i class="c-mint" data-bar="4:0.7,7.4:0.78"></i></div>
    </div>
  </div>
  <p class="caption" data-in="7.4">The scale only tells half the story.</p>
</section>

<!-- 3 · three pillars -->
<section class="scene s-pillars" data-start="17.5" data-end="25" data-tint="#3b82f6,#2dd4a8">
  <h2 class="headline sm" data-in="0.2">Most apps just<br>count calories.</h2>
  <h2 class="headline sm grad" data-in="1.5">Recomp is about<br>three things.</h2>
  <div class="pillars">
    <div class="pillar p-mint" data-in="2.7" data-fx="left">${I.protein}<div><b>Protein first</b><span>Hit the target, every single day</span></div></div>
    <div class="pillar p-blue" data-in="3.3" data-fx="left">${I.dumbbell}<div><b>Lift</b><span>A little stronger every session</span></div></div>
    <div class="pillar p-amber" data-in="3.9" data-fx="left">${I.trend}<div><b>Trends</b><span>Watch the averages, not the noise</span></div></div>
  </div>
</section>

<!-- 4 · protein -->
<section class="scene s-protein" data-start="25" data-end="35" data-tint="#2dd4a8,#14b8a6">
  <p class="eyebrow mint" data-in="0.1" data-fx="fade">01 · Protein first</p>
  <h2 class="headline sm" data-in="0.3">Every day has<br>a protein target.</h2>
  <div class="phone" data-in="1.0" data-fx="up" data-dur="1">
    <div class="ph-bar">${logo('ph-logo', false)}<b>Recomp</b><span>/ Today</span></div>
    <div class="ph-card ring-card">
      <svg class="ring" viewBox="0 0 200 200" aria-hidden="true">
        <circle cx="100" cy="100" r="84" class="ring-bg"/>
        <circle cx="100" cy="100" r="84" class="ring-fg" pathLength="1" data-ring="2.15:0,2.8:0.24,3.15:0.24,3.8:0.51,4.15:0.51,4.8:0.66,5.15:0.66,5.8:0.81"/>
      </svg>
      <div class="ring-text"><b data-count="2.15:0,2.8:42,3.15:42,3.8:90,4.15:90,4.8:116,5.15:116,5.8:142">0</b><span>of 175 g protein</span></div>
      <div class="kcal">
        <div class="kcal-top"><span>Calories</span><span><b data-count="2.15:0,2.8:380,3.15:380,3.8:1000,4.15:1000,4.8:1380,5.15:1380,5.8:1640" data-sep="1">0</b> / 2,000</span></div>
        <div class="kcal-track"><i data-bar="2.15:0,2.8:0.19,3.15:0.19,3.8:0.5,4.15:0.5,4.8:0.69,5.15:0.69,5.8:0.82"></i></div>
      </div>
    </div>
    <div class="ph-list">
      <div class="food" data-in="2.0" data-fx="right"><span class="slot">Breakfast</span><b>Greek yogurt + whey</b><em>42 g</em></div>
      <div class="food" data-in="3.0" data-fx="right"><span class="slot">Lunch</span><b>Chicken, rice &amp; veg</b><em>48 g</em></div>
      <div class="food" data-in="4.0" data-fx="right"><span class="slot">Snack</span><b>Eggs on toast</b><em>26 g</em></div>
      <div class="food" data-in="5.0" data-fx="right"><span class="slot">Dinner</span><b>Salmon &amp; potatoes</b><em>26 g</em></div>
    </div>
    <div class="nudge" data-in="6.3" data-fx="pop">${I.bolt}<div><b>33 g to go</b><span>Skyr + 2 eggs closes the gap</span></div></div>
  </div>
  <p class="caption" data-in="7.4">It even tells me what to eat to close the gap.</p>
</section>

<!-- 5 · lift -->
<section class="scene s-lift" data-start="35" data-end="45" data-tint="#3b82f6,#6366f1">
  <p class="eyebrow blue" data-in="0.1" data-fx="fade">02 · Lift</p>
  <h2 class="headline sm" data-in="0.3">Full Body A / B.<br>Three times a week.</h2>
  <div class="workout" data-in="1.0" data-fx="up" data-dur="1">
    <div class="wo-head"><span class="chip blue">Full Body A</span><span class="wo-meta">45 min · machines</span></div>
    <div class="ex">
      <div class="ex-name"><b>Leg press</b><span>3 × 10 · <em class="ex-kg"><span class="kg-old" data-out="6.6">120</span><span class="kg-new" data-in="6.6" data-fx="pop">125</span> kg</em></span></div>
      <div class="sets"><i data-in="2.0" data-fx="dot"></i><i data-in="2.35" data-fx="dot"></i><i data-in="2.7" data-fx="dot"></i></div>
    </div>
    <div class="ex">
      <div class="ex-name"><b>Chest press</b><span>3 × 10 · 60 kg</span></div>
      <div class="sets"><i data-in="3.0" data-fx="dot"></i><i data-in="3.35" data-fx="dot"></i><i data-in="3.7" data-fx="dot"></i></div>
    </div>
    <div class="ex">
      <div class="ex-name"><b>Seated row</b><span>3 × 10 · 55 kg</span></div>
      <div class="sets"><i data-in="4.0" data-fx="dot"></i><i data-in="4.35" data-fx="dot"></i><i data-in="4.7" data-fx="dot"></i></div>
    </div>
    <div class="ex">
      <div class="ex-name"><b>Shoulder press</b><span>3 × 10 · 30 kg</span></div>
      <div class="sets"><i data-in="5.0" data-fx="dot"></i><i data-in="5.3" data-fx="dot"></i><i data-in="5.6" data-fx="dot"></i></div>
    </div>
    <div class="howto" data-in="1.8" data-fx="fade">${I.video}<span>A how-to video for every exercise</span></div>
  </div>
  <div class="badge" data-in="6.1" data-fx="pop">${I.trend}<div><b>Every rep hit.</b><span>Leg press +5 kg next time.</span></div></div>
  <p class="caption" data-in="7.5">It tells me when to add weight.</p>
</section>

<!-- 6 · trends -->
<section class="scene s-trend" data-start="45" data-end="52.5" data-tint="#f59e0b,#2dd4a8">
  <p class="eyebrow amber" data-in="0.1" data-fx="fade">03 · Trends</p>
  <h2 class="headline sm" data-in="0.3">Daily weight is noisy.</h2>
  <h2 class="headline sm grad" data-in="1.1">The 7-day average isn't.</h2>
  <div class="chart" data-in="1.4" data-fx="fade">
    <svg class="chart-svg" viewBox="0 0 900 520" aria-hidden="true">
      <g class="grid"><path d="M0 130H900M0 260H900M0 390H900"/></g>
      <g class="dots" id="ad-dots"></g>
      <path class="avg" id="ad-avg" pathLength="1" data-draw="3.0,5.0" d=""/>
    </svg>
    <div class="legend"><span class="lg-dot"></span>daily weigh-ins<span class="lg-line"></span>7-day average</div>
  </div>
  <div class="stats">
    <div class="stat" data-in="5.0" data-fx="pop"><b class="amber">Fat ↓</b></div>
    <div class="stat" data-in="5.3" data-fx="pop"><b class="mint">Lean mass ↑</b></div>
    <div class="stat" data-in="5.6" data-fx="pop"><b class="blue">Waist ↓</b></div>
  </div>
</section>

<!-- 7 · a day with recomp -->
<section class="scene s-day" data-start="52.5" data-end="62.5" data-tint="#2dd4a8,#a78bfa">
  <p class="eyebrow" data-in="0.1" data-fx="fade">What I use it for</p>
  <h2 class="headline sm" data-in="0.3">A day with Recomp.</h2>
  <div class="timeline">
    <div class="tl-line" data-in="0.8" data-fx="fade"><i data-bar="0.9:0,8.2:1"></i></div>
    <div class="tl" data-in="1.0" data-fx="left"><div class="tl-ico mint">${I.scale}</div><div><em>07:30</em><b>Weigh in</b><span>Weight, waist and steps in ten seconds</span></div></div>
    <div class="tl" data-in="2.2" data-fx="left"><div class="tl-ico blue">${I.fork}</div><div><em>08:15</em><b>Breakfast</b><span>One tap from a saved meal</span></div></div>
    <div class="tl" data-in="3.4" data-fx="left"><div class="tl-ico indigo">${I.dumbbell}</div><div><em>12:30</em><b>Gym</b><span>Today's workout, sets and rest timer</span></div></div>
    <div class="tl" data-in="4.6" data-fx="left"><div class="tl-ico violet">${I.sparkle}</div><div><em>18:00</em><b>“What's for dinner?”</b><span>Claude reads my day and suggests a fit</span></div></div>
    <div class="tl" data-in="5.8" data-fx="left"><div class="tl-ico amber">${I.pill}</div><div><em>22:00</em><b>Wind down</b><span>Creatine and magnesium: ticked off</span></div></div>
    <div class="tl" data-in="7.0" data-fx="left"><div class="tl-ico pink">${I.calendar}</div><div><em>Sunday</em><b>Weekly check-in</b><span>This week vs. last, plus the shopping list</span></div></div>
  </div>
</section>

<!-- 8 · outro -->
<section class="scene s-outro" data-start="62.5" data-end="72.5" data-tint="#2dd4a8,#3b82f6" data-last="1">
  <div class="outro-wrap">
    <p class="outro-no"><span data-in="0.3">Not a diet.</span><br><span data-in="1.0">Not a quick fix.</span></p>
    <h2 class="outro-big" data-in="2.0" data-dur="1.1"><span class="grad">A system to<br>keep going.</span></h2>
    <div class="outro-brand" data-in="3.6" data-fx="up">${logo('outro-logo', false)}<div><b>Recomp</b><span>__AD_HOST__</span></div></div>
    <p class="outro-love" data-in="5.4" data-fx="fade" data-dur="1.2">Thanks for cheering me on ${I.heart}</p>
  </div>
</section>`;

export const AD_DURATION = 72.5;

export function adPage(): string {
  const title = 'Recomp: protein first. Lift. Keep going.';
  const desc = 'A short film about Recomp: the little app I built for body recomposition.';
  const og = `${config.url}/static/ad/og.png?v=${v()}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#07090d">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="video.other">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(config.url)}/ad">
<meta property="og:image" content="${esc(og)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/static/icon.svg" type="image/svg+xml">
<meta name="ad-music" content="/static/ad/music.mp3?v=${v()}">
<link rel="stylesheet" href="/static/ad/ad.css?v=${v()}">
<script type="module" src="/static/ad/ad.js?v=${v()}"></script>
</head>
<body class="ad">
<svg width="0" height="0" class="defs" aria-hidden="true"><defs>
  <linearGradient id="ad-ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34d399"/><stop offset="1" stop-color="#22d3ee"/></linearGradient>
</defs></svg>
<main class="viewport" id="viewport">
  <div class="stage" id="stage" data-duration="${AD_DURATION}" role="img" aria-label="${esc(desc)}">
    <div class="bg"><div class="blob b1"></div><div class="blob b2"></div><div class="blob b3"></div><div class="vignette"></div><div class="grain"></div></div>
    ${SCENES.replace('__AD_HOST__', esc(displayHost()))}
  </div>
  <div class="poster" id="poster" hidden>
    ${logo('poster-logo', false)}
    <div><h1>Recomp</h1><p>Protein first. Lift. <span class="grad">Keep going.</span></p></div>
  </div>
</main>

<div class="start" id="start">
  <div class="start-inner">
    ${logo('start-logo', false)}
    <h1>Recomp</h1>
    <p>A short film about the app I built,<br>and what it's for.</p>
    <button type="button" class="start-btn" id="start-btn">${I.play}<span>Play with sound</span></button>
    <button type="button" class="start-muted" id="start-muted">or watch without sound · 1:13</button>
  </div>
</div>

<div class="controls" id="controls">
  <button type="button" class="ctl" id="ctl-play" aria-label="Pause">
    <svg class="i-pause" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.2" fill="currentColor"/><rect x="14" y="4.5" width="4" height="15" rx="1.2" fill="currentColor"/></svg>
    <svg class="i-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" fill="currentColor"/></svg>
  </button>
  <span class="time" id="ctl-time">0:00</span>
  <div class="track" id="ctl-track" role="slider" aria-label="Seek" aria-valuemin="0" aria-valuemax="${AD_DURATION}" aria-valuenow="0" tabindex="0">
    <div class="track-fill" id="ctl-fill"></div>
    <div class="ticks" id="ctl-ticks"></div>
  </div>
  <button type="button" class="ctl" id="ctl-sound" aria-label="Mute">
    <svg class="i-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>
    <svg class="i-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M22 9l-6 6"/><path d="M16 9l6 6"/></svg>
  </button>
</div>

<div class="end" id="end" hidden>
  <button type="button" class="end-btn primary" id="end-replay"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>Watch again</button>
  ${fs.existsSync(AD_MP4_PATH) ? '<a class="end-btn" href="/static/ad/recomp.mp4" download="recomp.mp4"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 20h16"/></svg>Save the video</a>' : ''}
</div>
</body>
</html>`;
}
