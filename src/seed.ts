/**
 * First-run data: settings and the two workout templates. Each part runs once (remembered in the meta table), so
 * clearing a list in the app does not bring it back. No foods, shopping items or logs are seeded: the food library,
 * shopping list, workouts, metrics and Mounjaro all start empty, and you build the library yourself.
 */
import type { AccountUser } from './accounts.ts';
import { get, run, runWithUserDb, tx } from './db.ts';
import { DEFAULT_SETTINGS, ensureSettings, NEW_USER_SETTINGS } from './settings.ts';
import { nowIso } from './time.ts';

export type SeedExercise = {
  name: string;
  targetSets: number;
  repMin: number;
  repMax: number;
  restSeconds: number;
  notes?: string;
  incrementKg?: number;
  /** A short demo/tutorial video. */
  videoUrl?: string;
  /** Setup and execution, one step per line. */
  howTo?: string;
};
export type SeedTemplate = { code: string; name: string; exercises: SeedExercise[] };

const yt = (id: string) => `https://www.youtube.com/watch?v=${id}`;

/**
 * Full body A/B, alternated 3× a week (A-B-A, then B-A-B). Every muscle is trained 1–2× a week, with double
 * progression: stay at a weight until every set reaches the top of the rep range, then add one step.
 */
export const WORKOUT_TEMPLATES: SeedTemplate[] = [
  {
    code: 'A',
    name: 'Full Body A',
    exercises: [
      {
        name: 'Hack Squat',
        targetSets: 3,
        repMin: 6,
        repMax: 10,
        restSeconds: 150,
        notes: 'First exercise of the day: warm up with 1–2 light sets.',
        videoUrl: yt('0tn5K9NlCfo'),
        howTo: [
          'Shoulders under the pads, back and hips flat against the backrest.',
          'Feet shoulder-width in the middle of the platform, toes slightly out.',
          'Release the safety handles, brace your core.',
          'Lower under control (2–3 s) until your thighs are at least parallel to the platform; heels stay down.',
          'Drive up through the whole foot. Stop just short of locking your knees.',
          'Put the safeties back on before you step out.',
        ].join('\n'),
      },
      {
        name: 'Machine Chest Press',
        targetSets: 3,
        repMin: 8,
        repMax: 12,
        restSeconds: 90,
        videoUrl: yt('P8Hx90LdGH4'),
        howTo: [
          'Set the seat so the handles are at mid-chest height.',
          'Shoulder blades squeezed together and down, chest up, feet flat on the floor.',
          'Press forward until your arms are almost straight; do not let your shoulders roll forward.',
          'Bring the handles back slowly until you feel a stretch in your chest.',
          'Elbows about 45° from your body, not flared straight out.',
        ].join('\n'),
      },
      {
        name: 'Lat Pulldown',
        targetSets: 3,
        repMin: 8,
        repMax: 12,
        restSeconds: 90,
        videoUrl: yt('43hWj8mfYGY'),
        howTo: [
          'Thigh pad snug on your legs so you cannot lift off the seat.',
          'Grip the bar a bit wider than your shoulders, palms facing away.',
          'Lean back slightly, chest up.',
          'Pull your elbows down to your sides until the bar reaches your upper chest.',
          'Let the bar rise slowly until your arms are straight and you feel the lats stretch.',
          'No swinging: if you have to jerk the weight, it is too heavy.',
        ].join('\n'),
      },
      {
        name: 'LifeFitness Leg Curl',
        targetSets: 3,
        repMin: 10,
        repMax: 12,
        restSeconds: 75,
        videoUrl: yt('Wy1SwoY2aaQ'),
        howTo: [
          "Line up your knees with the machine's pivot point (the red dot on Life Fitness).",
          'Leg pad just above your heels; thigh pad down firmly on your thighs.',
          'Lean slightly forward and hold the handles.',
          'Curl your heels down and back as far as you can, pause for a moment.',
          'Return slowly (2–3 s) until your legs are almost straight; do not let the stack touch.',
        ].join('\n'),
      },
      {
        name: 'Dumbbell Lateral Raise',
        targetSets: 3,
        repMin: 12,
        repMax: 15,
        restSeconds: 60,
        incrementKg: 2,
        notes: 'Weight per dumbbell.',
        videoUrl: yt('PzsMitRdI_8'),
        howTo: [
          'Stand tall, dumbbells at your sides, slight bend in the elbows.',
          'Raise the dumbbells out to the sides, leading with the elbows, up to shoulder height.',
          'Keep your shoulders down: no shrugging, no swinging.',
          'Lower slowly (2–3 s).',
          'Light is fine: the side delts are small. Use reps before adding weight.',
        ].join('\n'),
      },
      {
        name: 'Cable Tricep Pushdown',
        targetSets: 2,
        repMin: 10,
        repMax: 15,
        restSeconds: 60,
        videoUrl: yt('-zLyUAo1gMw'),
        howTo: [
          'Pulley at the top, rope or straight bar.',
          'Stand close, slight forward lean, elbows pinned to your sides.',
          'Push down until your arms are fully straight; squeeze the triceps.',
          'Let the handle come back up to about chest height; only your forearms move.',
        ].join('\n'),
      },
    ],
  },
  {
    code: 'B',
    name: 'Full Body B',
    exercises: [
      {
        name: 'Plate Loaded Leg Press',
        targetSets: 3,
        repMin: 8,
        repMax: 12,
        restSeconds: 120,
        notes: 'Log the plates you load, not the sled.',
        videoUrl: yt('K5n2vg3oZa4'),
        howTo: [
          'Back and hips flat against the pad the whole time.',
          'Feet shoulder-width, in the middle of the platform.',
          'Release the safeties and lower slowly until your knees are about 90° (stop before your lower back rolls off the pad).',
          'Push through your whole foot; knees track over your toes.',
          'Stop just short of locking your knees. Put the safeties back on at the end.',
        ].join('\n'),
      },
      {
        name: 'Dumbbell Romanian Deadlift',
        targetSets: 3,
        repMin: 8,
        repMax: 10,
        restSeconds: 120,
        incrementKg: 2,
        notes: 'Weight per dumbbell.',
        videoUrl: yt('hQgFixeXdZo'),
        howTo: [
          'Stand hip-width, dumbbells in front of your thighs, knees slightly bent (and they stay that way).',
          'Push your hips back as if closing a car door with your butt; the dumbbells slide down along your legs.',
          'Back stays flat, chest proud. Go down until you feel a strong hamstring stretch (usually mid-shin).',
          'Squeeze your glutes and drive your hips forward to stand up.',
          'You should feel it in the hamstrings and glutes, not the lower back.',
        ].join('\n'),
      },
      {
        name: 'Seated Cable Row Small Grip',
        targetSets: 3,
        repMin: 8,
        repMax: 12,
        restSeconds: 90,
        videoUrl: yt('vwHG9Jfu4sw'),
        howTo: [
          'Feet on the platform, knees slightly bent, close-grip (V) handle.',
          'Sit tall with your chest up.',
          'Pull the handle to your belly button, elbows close to your body; squeeze your shoulder blades together.',
          'Let your arms go straight and your shoulders reach forward for a stretch, without rounding your lower back.',
          "Don't rock: your torso stays (almost) still.",
        ].join('\n'),
      },
      {
        name: 'Dumbbell Seated Shoulder Press',
        targetSets: 3,
        repMin: 8,
        repMax: 10,
        restSeconds: 90,
        incrementKg: 2,
        notes: 'Weight per dumbbell.',
        videoUrl: yt('rO_iEImwHyo'),
        howTo: [
          'Bench upright (or one notch back), back against the pad, feet flat.',
          'Dumbbells at shoulder height, palms forward, elbows slightly in front of your body.',
          'Press up until your arms are almost straight; the dumbbells come close but do not clang.',
          'Lower slowly to about ear or chin height.',
          'Keep your ribs down: do not arch your lower back away from the pad.',
        ].join('\n'),
      },
      {
        name: 'Machine Fly',
        targetSets: 2,
        repMin: 10,
        repMax: 15,
        restSeconds: 60,
        videoUrl: yt('3jYo5cMU3d4'),
        howTo: [
          'Seat height so the handles are at chest height.',
          'Back against the pad, chest up, slight bend in the elbows (fixed).',
          'Bring the handles together in an arc as if hugging a tree; squeeze your chest.',
          'Open slowly until you feel a stretch across your chest; your hands stay in line with your shoulders.',
        ].join('\n'),
      },
      {
        name: 'LifeFitness Bicep Curl',
        targetSets: 2,
        repMin: 10,
        repMax: 15,
        restSeconds: 60,
        notes: 'Machine busy? Do Dumbbell Hammer Curls instead.',
        videoUrl: yt('AR-oARBkYxI'),
        howTo: [
          'Set the seat so your upper arms lie flat on the pad and your elbows line up with the pivot point.',
          'Curl up all the way and squeeze your biceps.',
          'Lower slowly (2–3 s) until your arms are almost straight.',
          'Keep your upper arms and shoulders still; do not lean back to move the weight.',
        ].join('\n'),
      },
    ],
  },
];

function once(key: string, fn: () => void): void {
  if (get('SELECT value FROM meta WHERE key = ?', key)) return;
  tx(() => {
    fn();
    run('INSERT INTO meta (key, value) VALUES (?, ?)', key, nowIso());
  });
}

/**
 * Writes a seed template: creates it, or replaces the name and exercises of the template with the same code (past
 * sessions keep their sets, which match exercises by name).
 */
function writeTemplate(t: SeedTemplate, order: number): void {
  const existing = get<{ id: number }>('SELECT id FROM workout_templates WHERE code = ? COLLATE NOCASE', t.code);
  let templateId: number;
  if (existing) {
    templateId = existing.id;
    run('UPDATE workout_templates SET name = ?, active = 1 WHERE id = ?', t.name, templateId);
    run('DELETE FROM template_exercises WHERE template_id = ?', templateId);
  } else {
    templateId = run('INSERT INTO workout_templates (code, name, sort_order, active) VALUES (?, ?, ?, 1)', t.code, t.name, order).lastInsertRowid;
  }
  t.exercises.forEach((e, ei) => {
    run(
      'INSERT INTO template_exercises (template_id, name, target_sets, rep_min, rep_max, rest_seconds, notes, video_url, how_to, increment_kg, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      templateId,
      e.name,
      e.targetSets,
      e.repMin,
      e.repMax,
      e.restSeconds,
      e.notes ?? '',
      e.videoUrl ?? '',
      e.howTo ?? '',
      e.incrementKg ?? null,
      ei,
    );
  });
}

export function seed(): void {
  ensureSettings();

  once('seed:workouts:v1', () => {
    if (get('SELECT id FROM workout_templates LIMIT 1')) return;
    WORKOUT_TEMPLATES.forEach(writeTemplate);
  });

  // v2: the original A/B (machine circuit) became Full Body A/B with videos and how-to steps.
  once('seed:workouts:v2', () => {
    WORKOUT_TEMPLATES.forEach(writeTemplate);
  });
}

/**
 * An account's database ready to use: migrated (on open), settings in place (the owner's original defaults, or
 * neutral ones for everyone else) and the A/B workout templates seeded.
 */
export function ensureUserInitialized(user: AccountUser, opts: { isOwner?: boolean } = {}): void {
  runWithUserDb(user, () => {
    ensureSettings(opts.isOwner ? DEFAULT_SETTINGS : NEW_USER_SETTINGS);
    seed();
  });
}
