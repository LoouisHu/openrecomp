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
