/**
 * Crisp, dependency-free SVG line charts drawn at the container's real pixel width (ResizeObserver), with a
 * dashed target band, reference lines, smooth (monotone) lines, dots and a touch/hover tooltip.
 */
import { addDays } from './api.js';
import { clamp, dateDay, dateMonth, dateShort, fmt, h, icon, s } from './dom.js';

const M = { top: 16, right: 14, bottom: 26, left: 40 };

const dayIndex = (from, d) => Math.round((Date.UTC(...ymd(d)) - Date.UTC(...ymd(from))) / 86_400_000);
function ymd(d) {
  const [y, m, dd] = d.split('-').map(Number);
  return [y, m - 1, dd];
}

function niceStep(span, target = 4) {
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

/** Monotone cubic (Fritsch–Carlson) path through points [[x, y], …]. */
function monotonePath(pts) {
  const n = pts.length;
  if (n === 0) return '';
  if (n === 1) return `M${pts[0][0]},${pts[0][1]}`;
  if (n === 2) return `M${pts[0][0]},${pts[0][1]}L${pts[1][0]},${pts[1][1]}`;
  const dx = [];
  const m = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1][0] - pts[i][0]);
    m.push((pts[i + 1][1] - pts[i][1]) / (dx[i] || 1));
  }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]));
  t.push(m[n - 2]);
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const h3 = dx[i] / 3;
    d += `C${pts[i][0] + h3},${pts[i][1] + t[i] * h3} ${pts[i + 1][0] - h3},${pts[i + 1][1] - t[i + 1] * h3} ${pts[i + 1][0]},${pts[i + 1][1]}`;
  }
  return d;
}

const r2 = (n) => Math.round(n * 100) / 100;

/**
 * lineChart({
 *   from, to,                                   // x domain (days)
 *   series: [{ label, cls: 'c-protein', type: 'line'|'dots'|'linedots', points: [{ date, value, hollow? }],
 *              spanGaps?, digits?, unit? }],
 *   band?: { min, max, label }, refs?: [{ value, label }],
 *   height?: 220, digits?: 1, unit?: 'kg', emptyText?, emptyIcon?
 * })
 */
export function lineChart(opts) {
  const series = opts.series.map((sr) => ({ ...sr, points: sr.points.filter((p) => p.value != null && Number.isFinite(p.value) && p.date >= opts.from && p.date <= opts.to) }));
  const total = series.reduce((n, sr) => n + sr.points.length, 0);
  const distinctDates = new Set(series.flatMap((sr) => sr.points.map((p) => p.date)));
  if (total < 2 || distinctDates.size < 2) {
    return h('div', { class: 'chart-empty' }, h('div', {}, icon(opts.emptyIcon ?? 'chart'), h('div', { class: 'mt-1' }, opts.emptyText ?? 'Not enough data yet: log at least two days to see a trend.')));
  }

  const height = opts.height ?? 220;
  const wrap = h('div', { class: 'chart', vars: { '--h': `${height}px` } }); // keeps its place until it is drawn
  const nDays = Math.max(1, dayIndex(opts.from, opts.to));
  const digits = opts.digits ?? 1;
  const unit = opts.unit ?? '';

  let lo = Infinity;
  let hi = -Infinity;
  for (const sr of series) for (const p of sr.points) (lo = Math.min(lo, p.value)), (hi = Math.max(hi, p.value));
  if (opts.band) (lo = Math.min(lo, opts.band.min)), (hi = Math.max(hi, opts.band.max));
  for (const r of opts.refs ?? []) if (r.value != null) (lo = Math.min(lo, r.value)), (hi = Math.max(hi, r.value));
  if (hi - lo < 1e-9) (lo -= 1), (hi += 1);
  const step = niceStep(hi - lo);
  const yMin = Math.floor((lo - (hi - lo) * 0.06) / step) * step;
  const yMax = Math.ceil((hi + (hi - lo) * 0.06) / step) * step;

  const tip = h('div', { class: 'chart-tip', hidden: true });
  let width = 0;
  let svg;
  let geom;

  function draw(w) {
    width = w;
    const iw = Math.max(40, w - M.left - M.right);
    const ih = height - M.top - M.bottom;
    const x = (d) => M.left + (dayIndex(opts.from, d) / nDays) * iw;
    const y = (v) => M.top + (1 - (v - yMin) / (yMax - yMin)) * ih;
    geom = { x, y, iw, ih };

    const grid = s('g', { class: 'grid' });
    const axis = s('g', { class: 'axis' });
    for (let v = yMin; v <= yMax + step / 2; v += step) {
      const yy = r2(y(v));
      grid.append(s('line', { x1: M.left, x2: M.left + iw, y1: yy, y2: yy }));
      axis.append(s('text', { x: M.left - 8, y: yy + 3.5, 'text-anchor': 'end' }, fmt(v, step < 1 ? 1 : 0)));
    }
    const long = nDays > 340; // "Dec 2024" instead of "14 Dec"
    const ticks = Math.min(nDays, w < 420 ? (long || w < 300 ? 3 : 4) : 6);
    for (let i = 0; i <= ticks; i++) {
      const d = addDays(opts.from, Math.round((i / ticks) * nDays));
      const xx = x(d);
      axis.append(s('text', { x: r2(xx), y: height - 6, 'text-anchor': i === 0 ? 'start' : i === ticks ? 'end' : 'middle' }, long ? dateMonth(d) : dateShort(d)));
    }

    const layers = [grid];
    if (opts.band) {
      const y1 = y(opts.band.max);
      const y2 = y(opts.band.min);
      layers.push(s('rect', { class: 'band', x: M.left, y: r2(y1), width: iw, height: Math.max(2, r2(y2 - y1)), rx: 3 }));
      if (opts.band.label) layers.push(s('text', { class: 'band-label', x: M.left + iw - 4, y: r2(y1 - 5), 'text-anchor': 'end' }, opts.band.label));
    }
    for (const r of opts.refs ?? []) {
      if (r.value == null) continue;
      const yy = r2(y(r.value));
      layers.push(s('line', { class: 'ref', x1: M.left, x2: M.left + iw, y1: yy, y2: yy }));
      if (r.label) layers.push(s('text', { class: 'ref-label', x: M.left + 4, y: yy - 5 }, r.label));
    }
    layers.push(axis);

    for (const sr of series) {
      const pts = [...sr.points].sort((a, b) => a.date.localeCompare(b.date));
      const type = sr.type ?? 'line';
      if (type === 'line' || type === 'linedots') {
        // Break the line at missing days unless the series spans gaps (sparse measurements like waist).
        const segs = [];
        let cur = [];
        let prev = null;
        for (const p of pts) {
          if (!sr.spanGaps && prev && dayIndex(prev.date, p.date) > 1) {
            segs.push(cur);
            cur = [];
          }
          cur.push([r2(x(p.date)), r2(y(p.value))]);
          prev = p;
        }
        segs.push(cur);
        for (const seg of segs) if (seg.length) layers.push(s('path', { class: ['s-line', sr.cls], d: sr.smooth === false ? 'M' + seg.map((q) => q.join(',')).join('L') : monotonePath(seg) }));
      }
      if (type === 'dots' || type === 'linedots') {
        const g = s('g', {});
        const rad = type === 'dots' ? (pts.length > 60 ? 2.4 : 3.2) : 3.4;
        for (const p of pts) g.append(s('circle', { class: ['s-dot', sr.cls, p.hollow && 'hollow'], cx: r2(x(p.date)), cy: r2(y(p.value)), r: rad }));
        layers.push(g);
      }
    }

    const cursor = s('line', { class: 'cursor', y1: M.top, y2: M.top + ih, x1: -10, x2: -10, visibility: 'hidden' });
    const cursorDots = s('g', {});
    const hit = s('rect', { x: M.left, y: 0, width: iw, height, fill: 'transparent' });
    layers.push(cursor, cursorDots, hit);
    geom.cursor = cursor;
    geom.cursorDots = cursorDots;

    const next = s('svg', { viewBox: `0 0 ${w} ${height}`, width: w, height, role: 'img', 'aria-label': opts.ariaLabel ?? 'Chart' }, layers);
    if (svg) svg.replaceWith(next);
    else wrap.append(next);
    svg = next;
    hit.addEventListener('pointermove', onPointer);
    hit.addEventListener('pointerdown', onPointer);
    hit.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') hideTip();
    });
    hit.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'mouse') setTimeout(hideTip, 1800);
    });
  }

  const allDates = [...distinctDates].sort();
  function onPointer(e) {
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const idx = clamp(Math.round(((px - M.left) / geom.iw) * nDays), 0, nDays);
    const target = addDays(opts.from, idx);
    // Snap to the nearest day that has a value.
    let best = allDates[0];
    let bestD = Infinity;
    for (const d of allDates) {
      const dd = Math.abs(dayIndex(target, d));
      if (dd < bestD) (bestD = dd), (best = d);
    }
    showTip(best);
  }

  function showTip(date) {
    const xx = geom.x(date);
    geom.cursor.setAttribute('x1', r2(xx));
    geom.cursor.setAttribute('x2', r2(xx));
    geom.cursor.setAttribute('visibility', 'visible');
    geom.cursorDots.replaceChildren();
    const rows = [];
    for (const sr of series) {
      const p = sr.points.find((q) => q.date === date);
      if (!p) continue;
      geom.cursorDots.append(s('circle', { class: ['cursor-dot', sr.cls], cx: r2(xx), cy: r2(geom.y(p.value)), r: 4.5 }));
      rows.push(h('div', { class: 'tip-row' }, h('span', { class: ['tip-sw', sr.cls] }), h('span', {}, `${sr.label}: `), h('b', {}, `${fmt(p.value, sr.digits ?? digits)}${sr.unit ?? unit ? ' ' + (sr.unit ?? unit) : ''}`), p.hollow ? h('span', { class: 'faint' }, ' est.') : null));
    }
    tip.replaceChildren(h('div', { class: 'tip-date' }, dateDay(date)), ...rows);
    tip.hidden = false;
    const shift = xx < 80 ? '0%' : xx > width - 80 ? '-100%' : '-50%';
    tip.style.setProperty('--tx', String(Math.round(xx)));
    tip.style.setProperty('--shift', shift);
  }
  function hideTip() {
    tip.hidden = true;
    geom?.cursor.setAttribute('visibility', 'hidden');
    geom?.cursorDots.replaceChildren();
  }

  wrap.append(tip);
  const ro = new ResizeObserver((entries) => {
    const w = Math.round(entries[0].contentRect.width);
    if (w > 0 && Math.abs(w - width) > 1) draw(w);
  });
  // A detached chart is never resized again, so the observer and chart are collected together.
  ro.observe(wrap);
  return wrap;
}

/** A small line without axes, for in a row: points [{ date, value }], the last one marked. Decorative: say it in text too. */
export function sparkline(points, { width = 64, height = 28, className } = {}) {
  const pad = 4;
  const day = (d) => Date.parse(d) / 86_400_000;
  const x0 = day(points[0].date);
  const dx = day(points.at(-1).date) - x0 || 1;
  const values = points.map((p) => p.value);
  const lo = Math.min(...values);
  const dy = Math.max(...values) - lo;
  const xy = points.map((p) => [pad + ((day(p.date) - x0) / dx) * (width - 2 * pad), dy ? height - pad - ((p.value - lo) / dy) * (height - 2 * pad) : height / 2]);
  const [cx, cy] = xy.at(-1);
  return s(
    'svg',
    { class: ['spark', className], viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' },
    s('polyline', { points: xy.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ') }),
    s('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: 3 }),
  );
}

/** Legend row: legend([{ label, cls: 'c-protein', kind: 'line'|'dot'|'band'|'ref' }]) */
export function legend(items) {
  return h(
    'div',
    { class: 'chart-legend' },
    items.map((it) => h('span', {}, h('i', { class: [it.kind === 'dot' && 'dot', it.kind === 'band' && 'band', it.kind === 'ref' && 'ref', it.cls] }), it.label)),
  );
}

/**
 * Protein ring: scale 0..max, target zone [zoneMin, zoneMax] shaded, tick at the target.
 * ring({ value, max, zoneMin, zoneMax, target, size: 168, stroke: 14, center: Node })
 */
export function ring({ value, max, zoneMin, zoneMax, target, size = 168, stroke = 14, center, className }) {
  const r = 50 - stroke / 2 / (size / 100);
  const c = 2 * Math.PI * r;
  const sw = stroke / (size / 100);
  const frac = (v) => clamp(v / max, 0, 1);
  const zoneLen = (frac(zoneMax) - frac(zoneMin)) * c;
  const prog = s('circle', { class: 'prog', cx: 50, cy: 50, r, fill: 'none', 'stroke-width': sw, 'stroke-linecap': 'round', 'stroke-dasharray': `${c} ${c}`, 'stroke-dashoffset': c });
  const tickAngle = frac(target) * 2 * Math.PI;
  const t1 = [50 + (r - sw / 2 - 1.5) * Math.cos(tickAngle), 50 + (r - sw / 2 - 1.5) * Math.sin(tickAngle)];
  const t2 = [50 + (r + sw / 2 + 1.5) * Math.cos(tickAngle), 50 + (r + sw / 2 + 1.5) * Math.sin(tickAngle)];
  const el = h(
    'div',
    { class: ['ring', className, value >= zoneMin && 'over'], vars: { '--size': `${size}px` } },
    s(
      'svg',
      { viewBox: '0 0 100 100', 'aria-hidden': 'true' },
      s('circle', { class: 'track', cx: 50, cy: 50, r, fill: 'none', 'stroke-width': sw }),
      s('circle', { class: 'zone', cx: 50, cy: 50, r, fill: 'none', 'stroke-width': sw, 'stroke-dasharray': `${zoneLen} ${c}`, 'stroke-dashoffset': -frac(zoneMin) * c }),
      prog,
      s('line', { class: 'tick', x1: r2(t1[0]), y1: r2(t1[1]), x2: r2(t2[0]), y2: r2(t2[1]), 'stroke-width': 1.6, 'stroke-linecap': 'round' }),
    ),
    h('div', { class: 'ring-center' }, center),
  );
  // Animate in on the next frame.
  requestAnimationFrame(() => requestAnimationFrame(() => prog.setAttribute('stroke-dashoffset', String(r2(c * (1 - frac(value)))))));
  return el;
}
