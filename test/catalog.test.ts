/** Built-in exercise library & curated workout schedules: muscle coverage, embeddable videos, and apply API. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { client, login, startServer, testEnv, type Server } from './helpers.ts';

let srv: Server;
let call: ReturnType<typeof client>;

before(async () => {
  testEnv();
  srv = await startServer();
  const cookie = await login(srv.base, 'dev');
  call = client(srv.base, cookie);
});

after(async () => {
  await srv.close();
});

test('catalog: every exercise has unique id/name, valid YouTube embed URL, how-to steps, and muscle map', async () => {
  const { EXERCISE_LIBRARY, resolveScheduleDay, WORKOUT_SCHEDULES } = await import('../src/exercise-catalog.ts');
  const { videoEmbedUrl } = await import('../src/workouts.ts');
  const { musclesFor } = (await import(new URL('../static/js/muscles.js', import.meta.url).href)) as {
    musclesFor: (name: string) => { main: string[]; also: string[] } | null;
  };
  assert.ok(EXERCISE_LIBRARY.length >= 45, `expected rich library, got ${EXERCISE_LIBRARY.length}`);
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const ex of EXERCISE_LIBRARY) {
    assert.ok(!ids.has(ex.id), `duplicate id ${ex.id}`);
    assert.ok(!names.has(ex.name.toLowerCase()), `duplicate name ${ex.name}`);
    ids.add(ex.id);
    names.add(ex.name.toLowerCase());
    assert.match(videoEmbedUrl(ex.videoUrl ?? ''), /^https:\/\/www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{11}$/, `${ex.name} video`);
    assert.ok((ex.howTo ?? '').split('\n').length >= 3, `${ex.name} howTo`);
    const m = musclesFor(ex.name);
    assert.ok(m && m.main.length > 0, `${ex.name} must map to muscles in muscles.js`);
  }
  assert.ok(WORKOUT_SCHEDULES.length >= 6);
  for (const s of WORKOUT_SCHEDULES) {
    assert.ok(s.days.length >= 2);
    for (const d of s.days) {
      const resolved = resolveScheduleDay(d);
      assert.ok(resolved.exercises.length >= 5, `${s.id}/${d.code} exercises`);
    }
  }
});

test('catalog API: list catalog, apply schedule (replace & add), sync weekly goal, and preserve session history', async () => {
  const { EXERCISE_LIBRARY, WORKOUT_SCHEDULES } = await import('../src/exercise-catalog.ts');
  const cat = await call('GET', '/api/workouts/catalog');
  assert.equal(cat.status, 200);
  assert.equal(cat.data.exercises.length, EXERCISE_LIBRARY.length);
  assert.equal(cat.data.schedules.length, WORKOUT_SCHEDULES.length);
  assert.ok(cat.data.exercises.every((e: any) => e.videoEmbedUrl.startsWith('https://www.youtube-nocookie.com/embed/')));

  // Complete a workout before replacing templates to verify history stays intact.
  const before = await call('GET', '/api/workouts');
  const firstTplId = before.data.templates[0].id;
  const started = await call('POST', '/api/workouts/sessions', { templateId: firstTplId, date: '2026-12-20' });
  assert.equal(started.status, 201);
  const done = await call('PATCH', `/api/workouts/sessions/${started.data.session.id}`, { completed: true });
  assert.equal(done.status, 200);

  // Replace templates with Upper / Lower (4-Day) and update weekly goal to 4.
  const applied = await call('POST', '/api/workouts/schedules/upper-lower-4/apply', { mode: 'replace', updateWeeklyGoal: true });
  assert.equal(applied.status, 200);
  assert.deepEqual(
    applied.data.templates.map((t: any) => t.code),
    ['U1', 'L1', 'U2', 'L2'],
  );
  assert.ok(applied.data.templates.every((t: any) => t.exercises.length === 6 && t.exercises.every((e: any) => e.videoEmbedUrl)));

  const settings = await call('GET', '/api/settings');
  assert.equal(settings.data.workoutsPerWeek, 4);

  // Past completed session is still in history!
  const hist = await call('GET', '/api/workouts/history');
  assert.ok(hist.data.history.some((s: any) => s.id === started.data.session.id));

  // Add Dumbbell Only alongside existing Upper / Lower without wiping them.
  const added = await call('POST', '/api/workouts/schedules/dumbbell-only/apply', { mode: 'add', updateWeeklyGoal: false });
  assert.equal(added.status, 200);
  assert.deepEqual(
    added.data.templates.map((t: any) => t.code),
    ['U1', 'L1', 'U2', 'L2', 'DB-A', 'DB-B'],
  );

  // Unknown schedule id → 404.
  const missing = await call('POST', '/api/workouts/schedules/does-not-exist/apply', {});
  assert.equal(missing.status, 404);
});

test('mid-workout swap to a 52-exercise library entry carries over its demo video and how-to steps', async () => {
  const cur = await call('GET', '/api/workouts');
  const firstTpl = cur.data.templates[0];
  const started = await call('POST', '/api/workouts/sessions', { templateId: firstTpl.id, date: '2026-12-21' });
  assert.equal(started.status, 201);
  const sid = started.data.session.id;
  const ex0 = started.data.exercises[0];
  // Swap to a library exercise not in this template (e.g. Bulgarian Split Squat)
  const swapName = ex0.name === 'Bulgarian Split Squat' ? 'Goblet Squat' : 'Bulgarian Split Squat';
  const swapped = await call('POST', `/api/workouts/sessions/${sid}/swap-exercise`, {
    from: ex0.name,
    to: swapName,
    templateExerciseId: ex0.templateExerciseId,
    sets: [{ weightKg: 20, reps: 10 }],
  });
  assert.equal(swapped.status, 200);
  const moved = swapped.data.exercises.find((e: any) => e.name === swapName);
  assert.ok(moved, 'swapped exercise present');
  assert.match(moved.videoEmbedUrl, /^https:\/\/www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{11}$/);
  assert.ok(moved.howTo.length > 20, 'library how-to steps attached');
  await call('DELETE', `/api/workouts/sessions/${sid}`);
});

test('GLP-1 medication setting: configurable name updates /api/mounjaro, dashboard, and nudges', async () => {
  const upd = await call('PATCH', '/api/settings', { glp1Medication: 'Ozempic' });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.glp1Medication, 'Ozempic');

  const shot = await call('POST', '/api/mounjaro', { injectedAt: '2026-12-21', doseMg: 0.5, site: 'Abdomen Left' });
  assert.equal(shot.status, 201);

  const mj = await call('GET', '/api/mounjaro?date=2026-12-21');
  assert.equal(mj.status, 200);
  assert.equal(mj.data.medication, 'Ozempic');

  const dash = await call('GET', '/api/dashboard?date=2026-12-21&hour=14');
  assert.equal(dash.status, 200);
  assert.equal(dash.data.mounjaro.medication, 'Ozempic');
  const shotNudge = dash.data.nudges.find((n: any) => n.id === 'shot-window');
  assert.ok(shotNudge, 'shot-window nudge present');
  assert.equal(shotNudge.title, 'Ozempic day 0');
});

test('public waitlist signup + admin one-click approve & email invite + dismiss', async () => {
  // Public POST /api/waitlist (no session cookie, same-origin header)
  const bad = await fetch(srv.base + '/api/waitlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: srv.base },
    body: JSON.stringify({ email: 'not-an-email' }),
  });
  assert.equal(bad.status, 400);

  const join1 = await fetch(srv.base + '/api/waitlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: srv.base },
    body: JSON.stringify({ email: 'friend@example.com', name: 'Robin', interest: 'gym' }),
  });
  assert.equal(join1.status, 201);
  const join2 = await fetch(srv.base + '/api/waitlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: srv.base },
    body: JSON.stringify({ email: 'spam@example.com', name: 'Skip Me', interest: 'food' }),
  });
  assert.equal(join2.status, 201);

  const list = await call('GET', '/api/admin/waitlist');
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 2);
  const robin = list.data.items.find((x: any) => x.email === 'friend@example.com');
  const spam = list.data.items.find((x: any) => x.email === 'spam@example.com');
  assert.equal(robin.interest, 'gym');
  assert.equal(robin.status, 'pending');

  // Approve Robin: creates a gym-only user, issues invite URL, marks waitlist invited
  const approved = await call('POST', `/api/admin/waitlist/${robin.id}/approve`, { sendEmail: true });
  assert.equal(approved.status, 201);
  assert.equal(approved.data.user.email, 'friend@example.com');
  assert.equal(approved.data.user.features.gym, true);
  assert.equal(approved.data.user.features.food, false);
  assert.match(approved.data.inviteUrl, /\/invite\//);
  assert.equal(approved.data.entry.status, 'invited');
  assert.equal(approved.data.entry.userId, approved.data.user.id);

  // Approving again fails cleanly
  const again = await call('POST', `/api/admin/waitlist/${robin.id}/approve`, {});
  assert.equal(again.status, 400);

  // Dismiss spam entry
  const dismissed = await call('POST', `/api/admin/waitlist/${spam.id}/dismiss`, {});
  assert.equal(dismissed.status, 200);
  assert.equal(dismissed.data.entry.status, 'dismissed');
});

test('exercise alternatives: same primary muscles ranked with different equipment/methods first', async () => {
  const { EXERCISE_LIBRARY } = await import('../src/exercise-catalog.ts');
  const { alternativesFor, equipmentOf } = (await import(new URL('../static/js/muscles.js', import.meta.url).href)) as {
    equipmentOf: (name: string, explicit?: string | null) => string | null;
    alternativesFor: (name: string, list: typeof EXERCISE_LIBRARY) => { currentEquipment: string | null; items: (typeof EXERCISE_LIBRARY[number] & { differentEquipment: boolean })[] };
  };

  assert.equal(equipmentOf('Machine Chest Press'), 'Machine');
  assert.equal(equipmentOf('Barbell Bench Press'), 'Barbell');
  assert.equal(equipmentOf('Lat Pulldown'), 'Cable');
  assert.equal(equipmentOf('Pull-ups'), 'Bodyweight');
  assert.equal(equipmentOf('Bulgarian Split Squat'), 'Dumbbell');

  for (const name of ['Machine Chest Press', 'Barbell Bench Press', 'Hack Squat', 'Lat Pulldown', 'Cable Tricep Pushdown', 'Romanian Deadlift']) {
    const res = alternativesFor(name, EXERCISE_LIBRARY);
    assert.ok(res.items.length >= 2, `${name} should have multiple same-muscle alternatives`);
    assert.ok(res.items.every((x) => x.name.toLowerCase() !== name.toLowerCase()), 'never suggests itself');
    assert.equal(res.items[0]!.differentEquipment, true, `${name}: top suggestion should use a different equipment/method (${res.items[0]!.name} · ${res.items[0]!.equipment})`);
  }
});
