/** Shared Fitbit Air / Google Health recovery & sleep helpers and cards used on Today, Body and Health. */
import { post } from './api.js';
import { busy, card, dateDay, fixed, fmt, h, icon, toast, toastError } from './dom.js';

/** Format minutes as "7h 32m" (or "45m", or "—"). */
export function sleepText(mins) {
  if (mins == null) return '—';
  const total = Math.max(0, Math.round(mins));
  const hrs = Math.floor(total / 60);
  const rem = total % 60;
  if (!hrs) return `${rem}m`;
  return rem ? `${hrs}h ${rem}m` : `${hrs}h`;
}

/** Local HH:MM from an ISO or civil datetime string. */
function clockTime(iso) {
  if (!iso) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso)) return iso.slice(11, 16);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** "23:35 → 06:33" when sleep start & end are present. */
export function sleepWindow(w) {
  if (!w) return null;
  const a = clockTime(w.sleepStart);
  const b = clockTime(w.sleepEnd);
  return a && b ? `${a} → ${b}` : null;
}

/** "Deep 1h 30m · REM 2h 02m · Light 3h 19m". */
function stagesText(w) {
  const parts = [
    w.sleepDeepMin != null && `Deep ${sleepText(w.sleepDeepMin)}`,
    w.sleepRemMin != null && `REM ${sleepText(w.sleepRemMin)}`,
    w.sleepLightMin != null && `Light ${sleepText(w.sleepLightMin)}`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/** Compact metric tiles for one synced day, with optional lastSleep fallback and 7-day averages. */
function tiles(w, avg7, lastSleep = null) {
  const items = [];
  const sleepSrc = w?.sleepMinutes != null ? w : lastSleep;
  if (sleepSrc?.sleepMinutes != null) {
    const isOlder = w && sleepSrc.logDate !== w.logDate;
    const label = isOlder ? `Last sleep · ${dateDay(sleepSrc.logDate)}` : 'Sleep';
    const sub = [sleepWindow(sleepSrc), stagesText(sleepSrc) ?? (avg7?.sleepMinutes != null ? `7d avg ${sleepText(avg7.sleepMinutes)}` : null)].filter(Boolean).join(' · ');
    items.push({ label, value: sleepText(sleepSrc.sleepMinutes), unit: '', sub, wide: true });
  }
  const src = w ?? lastSleep;
  if (!src) return items;
  if (src.restingHr != null) {
    items.push({ label: 'Resting HR', value: String(src.restingHr), unit: 'bpm', sub: avg7?.restingHr != null ? `7d avg ${avg7.restingHr}` : null });
  }
  if (src.hrvMs != null) {
    items.push({ label: 'HRV', value: fixed(src.hrvMs, 0), unit: 'ms', sub: avg7?.hrvMs != null ? `7d avg ${fixed(avg7.hrvMs, 0)}` : null });
  }
  if (src.spo2Pct != null) {
    items.push({ label: 'SpO₂', value: fixed(src.spo2Pct, 1), unit: '%', sub: avg7?.spo2Pct != null ? `7d avg ${fixed(avg7.spo2Pct, 1)}%` : null });
  }
  if (src.activeZoneMin != null) {
    items.push({ label: 'Active Zone', value: fmt(src.activeZoneMin), unit: 'min', sub: avg7?.activeZoneMin != null ? `7d avg ${fmt(avg7.activeZoneMin)}` : null });
  }
  if (src.caloriesKcal != null) {
    items.push({ label: 'Burned', value: fmt(src.caloriesKcal), unit: 'kcal', sub: avg7?.caloriesKcal != null ? `7d avg ${fmt(avg7.caloriesKcal)}` : null });
  }
  return items;
}

/** Today dashboard card for Fitbit Air / Google Health metrics. Returns null when disconnected and empty. */
export function wearableCard({ data, onSync }) {
  if (!data) return null;
  const shown = data.today ?? data.latest;
  const list = tiles(shown, data.avg7, data.lastSleep);
  const actions = h(
    'div',
    { class: 'row' },
    data.connected &&
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          'aria-label': 'Sync Google Health now',
          onclick: (e) =>
            busy(e.currentTarget, async () => {
              try {
                const r = await post('/api/google-health/sync', { days: 7 });
                toast(r.status?.lastSyncSummary || 'Google Health synced');
                if (onSync) await onSync();
              } catch (err) {
                toastError(err);
              }
            }),
        },
        icon('refresh'),
        'Sync',
      ),
    h('a', { class: 'small', href: '/health' }, 'Health', icon('chevronRight', 'shrink-0')),
  );

  if (!list.length) {
    return card(
      { title: 'Sleep & recovery', hint: 'Fitbit Air', action: actions },
      h('p', { class: 'small muted' }, data.lastSyncError ? data.lastSyncError : 'Connected to Google Health. Tap Sync once your Fitbit Air has synced to the Google Health app.'),
    );
  }

  return card(
    { title: 'Sleep & recovery', hint: 'Fitbit Air', action: actions },
    h(
      'div',
      { class: 'wr-grid' },
      list.map((t) =>
        h(
          'div',
          { class: ['wr-tile', t.wide && 'wr-wide'] },
          h('div', { class: 'wr-label' }, t.label),
          h('div', { class: 'wr-val num' }, t.value, t.unit && h('span', { class: 'unit' }, t.unit)),
          t.sub && h('div', { class: 'wr-sub' }, t.sub),
        ),
      ),
    ),
    data.lastSyncError && h('p', { class: 'small wr-err mt-2' }, data.lastSyncError),
  );
}

/** Single-day wearable summary for the Body daily log. Returns null when that day has no synced metrics. */
export function wearableDayCard(entry) {
  if (!entry) return null;
  const list = tiles(entry, null);
  if (!list.length) return null;
  return card(
    { title: 'Sleep & recovery', hint: 'Google Health', action: h('a', { class: 'small', href: '/health' }, 'Health', icon('chevronRight', 'shrink-0')) },
    h(
      'div',
      { class: 'wr-grid' },
      list.map((t) =>
        h(
          'div',
          { class: ['wr-tile', t.wide && 'wr-wide'] },
          h('div', { class: 'wr-label' }, t.label),
          h('div', { class: 'wr-val num' }, t.value, t.unit && h('span', { class: 'unit' }, t.unit)),
          t.sub && h('div', { class: 'wr-sub' }, t.sub),
        ),
      ),
    ),
  );
}
