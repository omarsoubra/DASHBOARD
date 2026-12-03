// Fake coach-dashboard backend data for tests/coach_ui.test.js. Every name, phone and email here is MADE UP.
// Shapes mirror supabase/functions/api/index.ts exactly (dashboard(), rosterGet(), checkinDraftsGet(), healthGet(),
// accountList(), intakeList(), coachWorkoutCompletions(), clientProgram(), weightLog(), photosGet(), progressionHistory(), coachClientHistory())
// and supabase/functions/push/handler.ts coachPushStatus(). All dates are relative to `now`, so the fixture never ages.
//
// Each client is built to land on ONE specific Today-queue source (see EXPECT below):
//   marcus  red attention (quiet 10 d, +2 kg on a cut)        -> attn      -> Review  (review modal)
//   priya   new check-in + unsent reply draft + PR today       -> checkin   -> Review  (check-in review)
//   tomasz  reviewed check-in + unsent reply draft             -> reply     -> Send reply (check-in review)
//   isla    new check-in, poor sleep / high stress, no draft   -> checkin
//   nadia   reply sent 30 h ago, nothing from her since        -> noreply   -> Nudge   (client page)
//   ravi    reply sent 5 h ago, nothing since                  -> "Waiting on client" row; Apple Health sync stopped
//   jonah   16-wk block, week 15, unsent journey draft         -> journey   -> Message (journey side panel)
//   sofia   16-wk block, week 18 (finished, no next block)     -> finished  -> Offer   (drafted Block 2 call message)
//   kwame   16-wk block, week 5, Apple Health live, PR 3 d ago -> unlock    -> Send code
//   felix   coach task due today                               -> task      -> Do it
//   elena   client page 404 + pre-rollout check-in             -> broken    -> Open
//   leila   week 8 of 12, check-in overdue 16 d               -> attention / unlocknext
//   amara   gone quiet 5 days + Apple Health: short sleep, steps down -> sleep (Coming up), +quiet +steps
//   ben     week 2, daily logs, reviewed yesterday             -> on track
//   owen    inactive 20 days                                   -> inactive footer
//   hana    onboarding (starts in 3 days, Apple Health link pending, linked intake)
//   diego   paused         grace   archived
'use strict';

const DAY = 86400000, HOUR = 3600000;

function build(now = Date.now()) {
  const iso = (ms) => new Date(ms).toISOString();
  const hAgo = (h) => iso(now - h * HOUR);
  const dAgo = (d, hourOfDay) => {          // a time d days ago (optionally at a fixed Sydney-ish hour offset)
    const t = now - d * DAY;
    if (hourOfDay == null) return iso(t);
    const x = new Date(t); x.setUTCHours(hourOfDay, 0, 0, 0);
    const at = Math.min(x.getTime(), t);                                   // never later than d days ago
    // ...and never on an earlier Sydney day than sydDay(d): between midnight and ~11am Sydney the UTC date is still
    // yesterday, which used to put e.g. a "12 days ago" check-in on day 13 and shift its Apple Health week by a day.
    return iso(sydOf(at) === sydOf(t) ? at : t);
  };
  const sydOf = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
  const sydDay = (d) => sydOf(now - d * DAY);
  const startForWeek = (w) => sydDay(7 * (w - 1) + 3);   // the page's weekOf(): floor(days/7)+1 == w

  // ── roster (coach_clients_v1 / rosterGet) ──
  const R = [];
  const reviewed = (d) => ({ lastMeaningfulCoachReview: dAgo(d), coachReviewHistory: [{ ts: dAgo(d), type: 'review_marked_complete', note: 'Weekly review', source: 'coach', outcome: 'no_change' }] });
  const client = (o) => {
    const c = Object.assign({
      programStatus: 'active', isPaused: false, accessStatus: 'active', durationWeeks: 12, phaseCount: 3, checkInDay: 'Sunday',
      programUrl: 'clients/' + o.storageKey + '/', email: o.storageKey + '@example.test', kcal: 2200, p: 160, c: 220, f: 70, steps: 9000,
    }, reviewed(2), o);
    R.push(c); return c;
  };
  client({ storageKey: 'marcus_vell', displayName: 'Marcus Vell', programType: 'Fat Loss', programGoal: 'fat_loss', startWeight: 92, goalWeight: 84, startDate: startForWeek(7), phone: '+61400000101' });
  client({ storageKey: 'priya_n', displayName: 'Priya Nandakumar', programType: 'Glute Recomp', startWeight: 64, goalWeight: 61, startDate: startForWeek(6), phone: '+61400000102' });
  client({ storageKey: 'tomasz_b', displayName: 'Tomasz Bielak', programType: 'Lean Bulk', startWeight: 70, goalWeight: 75, startDate: startForWeek(3), phone: '' });
  client({ storageKey: 'isla_b', displayName: 'Isla Brennan', programType: 'Strength Cut', startWeight: 71, goalWeight: 66, startDate: startForWeek(7), phone: '+61400000104' });
  client({ storageKey: 'nadia_k', displayName: 'Nadia Karimi', programType: 'Recomp', startWeight: 60, goalWeight: 58, startDate: startForWeek(3), phone: '+61400000105' });
  client({ storageKey: 'ravi_m', displayName: 'Ravi Menon', programType: 'Cut', startWeight: 88, goalWeight: 80, startDate: startForWeek(6), phone: '+61400000106' });
  client({ storageKey: 'jonah_r', displayName: 'Jonah Reyes', programType: 'Block 2 Hypertrophy', startWeight: 80, goalWeight: 84, startDate: startForWeek(15), durationWeeks: 16, phaseCount: 4, phone: '+61400000107' });
  client({ storageKey: 'sofia_m', displayName: 'Sofia Marchetti', programType: 'Glute Lean Bulk', startWeight: 55, goalWeight: 58, startDate: startForWeek(18), durationWeeks: 16, phaseCount: 4, phone: '+61400000108' });
  client({ storageKey: 'kwame_a', displayName: 'Kwame Asante', programType: 'Strength', startWeight: 84, goalWeight: 86, startDate: startForWeek(5), durationWeeks: 16, phaseCount: 4, phone: '+61400000109' });
  client({ storageKey: 'felix_w', displayName: 'Felix Wong', programType: 'Recomp', startWeight: 77, goalWeight: 75, startDate: startForWeek(2), phone: '+61400000110',
    nextCoachAction: 'Swap leg press for hack squat', nextCoachActionDue: sydDay(0) });
  client({ storageKey: 'elena_p', displayName: 'Elena Petrova', programType: 'Cut', startWeight: 69, goalWeight: 63, startDate: startForWeek(10), durationWeeks: 16, phaseCount: 4, phone: '+61400000111' });
  client({ storageKey: 'leila_h', displayName: 'Leila Haddad', programType: 'Fat Loss', startWeight: 81, goalWeight: 72, startDate: startForWeek(8), phone: '+61400000112' });
  client({ storageKey: 'amara_d', displayName: 'Amara Diallo', programType: 'Lean Bulk', programGoal: 'lean_bulk', startWeight: 58, goalWeight: 62, startDate: startForWeek(3), phone: '+61400000113' });
  client({ storageKey: 'zara_k', displayName: 'Zara Kim', programType: 'Recomp', startWeight: 64, goalWeight: 62, startDate: startForWeek(2), phone: '+61400000119', lastMeaningfulCoachReview: dAgo(1) });
  client({ storageKey: 'ben_t', displayName: 'Ben Thornton', programType: 'Recomp', startWeight: 79, goalWeight: 77, startDate: startForWeek(2), phone: '+61400000114', lastMeaningfulCoachReview: dAgo(1) });
  client({ storageKey: 'owen_c', displayName: 'Owen Clarke', programType: 'Cut', startWeight: 101, goalWeight: 92, startDate: startForWeek(10), phone: '+61400000115' });
  client({ storageKey: 'hana_s', displayName: 'Hana Sato', programType: 'Fat Loss', startWeight: 74, goalWeight: 68, startDate: sydDay(-3), programStatus: 'onboarding', phone: '+61400000116' });
  client({ storageKey: 'diego_f', displayName: 'Diego Fuentes', programType: 'Lean Bulk', startWeight: 72, goalWeight: 76, startDate: startForWeek(5), programStatus: 'paused', isPaused: true, pausedAt: dAgo(6), phone: '+61400000117' });
  client({ storageKey: 'grace_o', displayName: 'Grace Okafor', programType: 'Cut', startWeight: 70, goalWeight: 64, startDate: '2026-05-20', programStatus: 'archived', archivedAt: dAgo(30), archiveReason: 'Completed block', phone: '' });

  // ── activity (dashboard()) ──
  const D = {};
  const sum = (key) => D[key] || (D[key] = { latestWeight: null, latestWeightTs: null, weightHistory: [], latestWorkoutTs: null, workoutsThisWeek: 0,
    latestMealTs: null, mealsToday: 0, latestCheckinTs: null, recentMeals: [], recentWorkouts: [], recentCheckIns: [] });
  const weights = (key, list) => list.forEach(([d, kg]) => sum(key).weightHistory.push({ ts: typeof d === 'string' ? d : dAgo(d, 21), kg }));
  const dailyWeights = (key, fromDay, toDay, startKg, perDay) => { const out = []; for (let d = fromDay; d >= toDay; d--) out.push([d, Math.round((startKg + (fromDay - d) * perDay) * 10) / 10]); weights(key, out); };
  const MEALS = [['Overnight oats', 520, 32, 70, 12], ['Chicken rice bowl', 680, 52, 78, 16], ['Salmon + potatoes', 640, 45, 55, 24]];
  const meals = (key, days, lastHourAgo) => days.forEach((d, i) => MEALS.forEach((m, j) => {
    const t = lastHourAgo != null && i === 0 ? now - (lastHourAgo + (2 - j) * 5) * HOUR : now - d * DAY - (2 - j) * 5 * HOUR;
    sum(key).recentMeals.push({ timestamp: iso(t), name: m[0], cal: m[1], p: m[2], c: m[3], f: m[4] });
  }));
  const lift = (key, tsIso, ex, kg, reps, extra) => sum(key).recentWorkouts.push(Object.assign({ timestamp: tsIso, exerciseName: ex, prescribedExerciseName: null,
    weightActual: String(kg), setsActual: '3', repsActual: String(reps), rpeActual: '8', phase: '2', dayIdx: 0 }, extra || {}));
  const checkin = (key, ts, week, kg, o) => sum(key).recentCheckIns.push(Object.assign({ timestamp: ts, week, weightKg: kg, energy1to10: 7, sleepHours: 7.5, stress1to10: 4,
    dietAdherence1to10: 8, trainingAdherence1to10: 8, notes: 'Good week overall.' }, o || {}));

  // marcus: quiet 10 d, gained on a cut
  dailyWeights('marcus_vell', 24, 10, 90.4, 0.3); meals('marcus_vell', [10, 11, 12]);
  lift('marcus_vell', dAgo(10, 8), 'Back Squat', 100, 6); lift('marcus_vell', dAgo(12, 8), 'Bench Press', 80, 6);
  checkin('marcus_vell', dAgo(12, 9), 5, 93.2, { notes: 'Work trip, struggled with food.' });
  // priya: new check-in yesterday, PR today, logging everything
  dailyWeights('priya_n', 13, 0, 63.4, -0.05); meals('priya_n', [0, 1, 2, 3, 4], 2);
  lift('priya_n', dAgo(5, 8), 'Hip Thrust', 100, 8); lift('priya_n', dAgo(3, 8), 'Romanian Deadlift', 70, 8);
  lift('priya_n', hAgo(3), 'Hip Thrust', 105, 8); lift('priya_n', hAgo(3), 'Bulgarian Split Squat', 22, 10, { prescribedExerciseName: 'Walking Lunge' });
  checkin('priya_n', dAgo(8, 9), 5, 63.1); checkin('priya_n', dAgo(1, 9), 6, 62.8, { notes: 'Hip thrust felt strong, a bit hungry at night. [PHOTO_FRONT:wk6] [PHOTO_SIDE:wk6]' });
  // tomasz: reviewed check-in 2 d ago, reply drafted but not sent
  dailyWeights('tomasz_b', 12, 0, 70.2, 0.06); meals('tomasz_b', [0, 1, 2, 3, 4]); lift('tomasz_b', dAgo(1, 8), 'Deadlift', 140, 5);
  checkin('tomasz_b', dAgo(2, 9), 3, 70.9, { notes: 'Appetite is hard.' });
  // isla: new check-in, bad sleep / stress
  dailyWeights('isla_b', 12, 0, 70.4, -0.08); meals('isla_b', [0, 1, 2, 4]); lift('isla_b', dAgo(1, 8), 'Bench Press', 47.5, 6);
  checkin('isla_b', dAgo(9, 9), 6, 69.8); checkin('isla_b', dAgo(2, 9), 7, 69.5, { sleepHours: 5, stress1to10: 9, dietAdherence1to10: 4, notes: 'Exams. Sleeping badly.' });
  // nadia: reply sent 30 h ago, nothing since (last log 34 h ago)
  dailyWeights('nadia_k', 10, 2, 60.1, -0.04); meals('nadia_k', [2, 3, 4]); lift('nadia_k', iso(now - 34 * HOUR), 'Leg Press', 120, 10);
  sum('nadia_k').weightHistory.push({ ts: iso(now - 34 * HOUR), kg: 59.7 });
  checkin('nadia_k', dAgo(3, 9), 2, 59.8);
  // ravi: reply sent 5 h ago, last log 7 h ago
  dailyWeights('ravi_m', 13, 1, 86.9, -0.1); meals('ravi_m', [1, 2, 3, 4, 5]);
  sum('ravi_m').weightHistory.push({ ts: iso(now - 7 * HOUR), kg: 85.6 }); lift('ravi_m', dAgo(1, 8), 'Pull Up', 10, 8);
  checkin('ravi_m', dAgo(3, 9), 5, 85.9);
  // jonah, sofia, kwame, felix, ben: engaged
  for (const [k, kg, dk] of [['jonah_r', 83.2, 0.02], ['sofia_m', 57.4, 0.02], ['kwame_a', 85.1, 0.01], ['felix_w', 76.4, -0.03], ['ben_t', 78.6, -0.05], ['elena_p', 65.2, -0.05], ['zara_k', 63.4, -0.03]]) {
    dailyWeights(k, 12, 0, kg, dk); meals(k, [0, 1, 2, 3, 4, 5]); lift(k, dAgo(1, 8), 'Bench Press', 70, 8); lift(k, dAgo(3, 8), 'Back Squat', 90, 6);
    checkin(k, dAgo(4, 9), 1, kg);
  }
  lift('kwame_a', dAgo(6, 8), 'Deadlift', 170, 3); lift('kwame_a', dAgo(3, 7), 'Deadlift', 177.5, 3);
  checkin('elena_p', '2026-08-20T09:00:00.000Z', 2, 67.9, { notes: 'Pre-rollout check-in.' });
  // leila: logging meals, no check-in for 16 d
  dailyWeights('leila_h', 20, 0, 80.1, -0.06); meals('leila_h', [0, 1, 2, 3, 4]); lift('leila_h', dAgo(2, 8), 'Hip Thrust', 80, 10);
  checkin('leila_h', dAgo(16, 9), 5, 79.9);
  // amara: quiet 5 days
  dailyWeights('amara_d', 14, 5, 58.2, 0.06); meals('amara_d', [5, 6, 7]); lift('amara_d', dAgo(5, 8), 'Overhead Press', 30, 8);
  checkin('amara_d', dAgo(6, 9), 2, 58.5);
  // owen: inactive 20 d
  dailyWeights('owen_c', 30, 20, 99.4, -0.1); meals('owen_c', [20, 21]); lift('owen_c', dAgo(20, 8), 'Back Squat', 110, 5);
  checkin('owen_c', dAgo(22, 9), 7, 97.9);
  // hana (onboarding): ONE weigh-in only, so the page never auto-promotes her (that would trigger a roster write)
  weights('hana_s', [[1, 74.3]]);
  // diego (paused) / grace (archived): old data only
  dailyWeights('diego_f', 30, 8, 72.5, 0.02); checkin('diego_f', dAgo(9, 9), 4, 72.8);
  dailyWeights('grace_o', 60, 40, 66.1, -0.02);

  // derive the server summary fields (same rules as dashboard() in api/index.ts)
  const weekAgo = iso(now - 7 * DAY), todayStr = iso(now).slice(0, 10);
  for (const p of Object.values(D)) {
    const by = (a, b) => (a.ts || a.timestamp) < (b.ts || b.timestamp) ? -1 : 1;
    p.weightHistory.sort(by); p.recentMeals.sort(by); p.recentWorkouts.sort(by); p.recentCheckIns.sort(by);
    for (const w of p.weightHistory) if (!p.latestWeightTs || w.ts > p.latestWeightTs) { p.latestWeightTs = w.ts; p.latestWeight = w.kg; }
    for (const c of p.recentCheckIns) if (!p.latestCheckinTs || c.timestamp > p.latestCheckinTs) p.latestCheckinTs = c.timestamp;
    for (const m of p.recentMeals) { if (!p.latestMealTs || m.timestamp > p.latestMealTs) p.latestMealTs = m.timestamp; if (m.timestamp.slice(0, 10) === todayStr) p.mealsToday++; }
    for (const w of p.recentWorkouts) { if (!p.latestWorkoutTs || w.timestamp > p.latestWorkoutTs) p.latestWorkoutTs = w.timestamp; if (w.timestamp >= weekAgo) p.workoutsThisWeek++; }
    p.recentCheckIns = p.recentCheckIns.slice(-12); p.recentMeals = p.recentMeals.slice(-15); p.recentWorkouts = p.recentWorkouts.slice(-10);
  }
  const ciTs = (key, i) => { const a = D[key].recentCheckIns; return a[a.length - 1 - (i || 0)].timestamp; };   // newest first

  // coach review state on the roster: reviewed check-ins
  const markReviewed = (key, ts, outcome, note) => {
    const c = R.find((x) => x.storageKey === key);
    c.checkInReviews = c.checkInReviews || {};
    c.checkInReviews[key + '::' + ts] = { reviewedTs: dAgo(1), outcome, note };
  };
  markReviewed('tomasz_b', ciTs('tomasz_b'), 'checkin_feedback', 'Push calories via shakes.');
  markReviewed('nadia_k', ciTs('nadia_k'), 'no_change', '');
  markReviewed('ravi_m', ciTs('ravi_m'), 'nutrition_adjusted', 'Dropped 100 kcal.');
  for (const k of ['jonah_r', 'sofia_m', 'kwame_a', 'felix_w', 'ben_t', 'elena_p', 'amara_d', 'zara_k']) markReviewed(k, ciTs(k), 'no_change', '');
  markReviewed('priya_n', ciTs('priya_n', 1), 'no_change', '');
  markReviewed('marcus_vell', ciTs('marcus_vell'), 'no_change', '');
  markReviewed('isla_b', ciTs('isla_b', 1), 'no_change', '');

  // ── agent drafts (checkinDraftsGet) ──
  const draft = (key, checkin_ts, action, for_coach, text, sent_at, createdHAgo) =>
    ({ client_key: key, checkin_ts, action, for_coach, draft: text, created_at: hAgo(createdHAgo || 20), sent_at: sent_at || null });
  const drafts = [
    draft('priya_n', ciTs('priya_n'), 'hold', ['Weight down 0.3 kg, on pace for the cut.', 'Hip thrust PR this morning (105 kg).', 'Hunger at night: suggest a casein snack.', 'Sleep 7.5 h, fine.'],
      'Hey Priya, great week. Down 0.3 kg and a new hip thrust PR. For the night hunger, have a Greek yoghurt before bed. Same plan this week.'),
    draft('tomasz_b', ciTs('tomasz_b'), 'adjust', ['Gaining 0.3 kg/wk, slightly under target.'], 'Tomasz, nice work. Add one shake a day so we get to +0.4 kg a week.'),
    draft('ravi_m', ciTs('ravi_m'), 'adjust', ['Down 1 kg in 2 weeks.'], 'Ravi, strong fortnight. Small drop in calories this week.', hAgo(5), 26),
    draft('nadia_k', ciTs('nadia_k'), 'hold', ['Steady.'], 'Nadia, all on track. Keep going.', hAgo(30), 50),
    draft('jonah_r', 'journey:offer:' + R.find((c) => c.storageKey === 'jonah_r').startDate, 'offer', ['Week 15 of 16: final-week offer.', 'Strength up 12% on squat.'],
      'Jonah, two weeks left in this block. Let\'s lock in the next one so you keep the momentum.'),
    draft('sofia_m', 'journey:next_block:' + R.find((c) => c.storageKey === 'sofia_m').startDate, 'next_block', ['Finished week 16, no next block yet.'],
      'Sofia, you finished the block. Want to book a quick call about Block 2?'),
  ];

  // ── Apple Health (healthGet) ──
  const hrows = [];
  for (let d = 19; d >= 0; d--) hrows.push({ storage_key: 'kwame_a', day: sydDay(d), steps: 8000 + (d * 377) % 4000, active_kcal: 450 + (d * 31) % 200, exercise_min: 30 + d % 25,
    resting_hr: 56 + d % 4, sleep_min: d === 0 ? 452 : 420 + d % 60, received_at: dAgo(d), sources: { steps: { "Kwame's iPhone": 3000, 'Apple Watch': 5400 }, sleep: { deep: 51, rem: 50, awake: 27 } } });
  for (let d = 15; d >= 3; d--) hrows.push({ storage_key: 'ravi_m', day: sydDay(d), steps: 6500 + d * 90, active_kcal: 380, exercise_min: 25, resting_hr: 62, sleep_min: null, received_at: dAgo(d),
    sources: { steps: { Connect: 6500 } } });
  // marcus (cut, scale going up): the week before his check-in (12 d ago) steps fell 10,500 -> 3,800/day and sleep 5h40
  for (let d = 26; d >= 13; d--) hrows.push({ storage_key: 'marcus_vell', day: sydDay(d), steps: d >= 20 ? 10500 : 3800, active_kcal: d >= 20 ? 620 : 240, exercise_min: d >= 20 ? 40 : 5,
    resting_hr: d >= 20 ? 58 : 65, sleep_min: d >= 20 ? 450 : 340, received_at: dAgo(d), sources: { steps: { Connect: d >= 20 ? 10500 : 3800 } } });
  // amara: Apple Health shows short sleep 3 nights running + steps down ~55% week on week -> 'sleep' tops her quiet reason
  for (let d = 14; d >= 1; d--) hrows.push({ storage_key: 'amara_d', day: sydDay(d), steps: d >= 8 ? 9000 : 4000, active_kcal: 300, exercise_min: 10, resting_hr: 64,
    sleep_min: d <= 3 ? 320 + d * 5 : 430, received_at: dAgo(d), sources: { steps: { Connect: d >= 8 ? 9000 : 4000 } } });
  // zara: otherwise on track, but the last 3 days resting HR 65 vs her usual 57 and ~5h40 sleep -> recovery dip (early warning);
  // steps ~6,000/day against her 9,500 target -> under target
  for (let d = 20; d >= 0; d--) hrows.push({ storage_key: 'zara_k', day: sydDay(d), steps: 6000, active_kcal: 280, exercise_min: 20,
    resting_hr: d <= 2 ? 65 : 57, sleep_min: d <= 2 ? 340 : 440, received_at: dAgo(d), sources: { steps: { "Zara's Apple Watch": 6000 } } });
  const health = { targets: { zara_k: { steps: 9500, baseline: 8000, days: 14 }, marcus_vell: { steps: 12000, baseline: 10500, days: 14 } }, rows: hrows, status: {
    zara_k: { state: 'active', consentAt: dAgo(21), lastUsedAt: hAgo(3), issuedAt: dAgo(22) },
    kwame_a: { state: 'active', consentAt: dAgo(20), lastUsedAt: hAgo(6), issuedAt: dAgo(21) },
    ravi_m: { state: 'active', consentAt: dAgo(16), lastUsedAt: dAgo(3), issuedAt: dAgo(17) },
    hana_s: { state: 'pending', consentAt: null, lastUsedAt: null, issuedAt: dAgo(1) },
  } };

  // ── app accounts (accountList) ──
  const accounts = R.map((c, i) => ({ storageKey: c.storageKey, name: c.displayName, internal: false,
    account: i % 3 === 0 ? 'active' : 'none', email: i % 3 === 0 ? c.email : null, accessStatus: 'active',
    invite: i % 3 === 1 ? { status: 'pending', purpose: 'invite', expiresAt: iso(now + 5 * DAY) } : { status: i % 3 === 0 ? 'accepted' : 'none', purpose: null, expiresAt: null },
    activeDevices: i % 3 === 0 ? 1 : 0, lastSeen: i % 3 === 0 ? hAgo(10) : null }));

  // ── intakes (intakeList) ──
  const intakes = [
    { intakeId: '00000000-0000-4000-8000-000000000001', submittedAt: dAgo(2), fullName: 'Hana Sato', phone: '+61400000116', email: 'hana_s@example.test', weightKg: 74.3,
      status: 'linked', ingestionState: 'complete', linkedClientId: '00000000-0000-4000-8000-0000000000aa', linkedStorageKey: 'hana_s', photoViews: ['front', 'side', 'back'], legacyPhotoViews: [] },
    { intakeId: '00000000-0000-4000-8000-000000000002', submittedAt: dAgo(1), fullName: 'Mateo Lindqvist', phone: '+61400000201', email: 'mateo@example.test', weightKg: 90.1,
      status: 'new', ingestionState: 'complete', linkedClientId: null, linkedStorageKey: null, photoViews: ['front', 'side'], legacyPhotoViews: [] },
    { intakeId: '00000000-0000-4000-8000-000000000003', submittedAt: hAgo(5), fullName: 'Yara Haddon', phone: '+61400000202', email: 'yara@example.test', weightKg: 63,
      status: 'new', ingestionState: 'photos_pending', linkedClientId: null, linkedStorageKey: null, photoViews: [], legacyPhotoViews: ['front'] },
  ];

  // ── workout completions (coachWorkoutCompletions) ──
  const ev = (key, d, label, st) => ({ ref: key + '-' + d, status: st || 'completed', completedAt: dAgo(d, 8), recordedAt: dAgo(d, 8), localDate: sydDay(d), timezone: 'Australia/Sydney',
    phase: '2', dayIdx: d % 4, dayLabel: label, sessionKind: 'mandatory', exercisesPrescribed: 6, exercisesLogged: d % 2 ? 6 : 4, setsLogged: 18, logged: d % 2 ? 'all' : 'partial',
    revokedAt: st === 'revoked' ? dAgo(d, 9) : null, revokedBy: st === 'revoked' ? 'client' : null });
  const cwvSum = (hist) => ({ timezone: 'Australia/Sydney', timezoneSource: 'client_setting', latest: hist.find((e) => e.status === 'completed') || null,
    thisWeek: { from: sydDay(6), to: sydDay(0), completed: hist.filter((e) => e.status === 'completed').length },
    previousWeek: { from: sydDay(13), to: sydDay(7), completed: 2 }, totals: { completed: hist.filter((e) => e.status === 'completed').length, revoked: hist.filter((e) => e.status !== 'completed').length, windowDays: 42 }, history: hist });
  const cwv = {};
  R.forEach((c) => { cwv[c.storageKey] = Object.assign({ displayName: c.displayName }, cwvSum([])); });
  cwv.priya_n = Object.assign({ displayName: 'Priya Nandakumar' }, cwvSum([ev('priya_n', 0, 'Lower A'), ev('priya_n', 3, 'Upper A'), ev('priya_n', 4, 'Lower B', 'revoked'), ev('priya_n', 5, 'Lower A')]));
  cwv.kwame_a = Object.assign({ displayName: 'Kwame Asante' }, cwvSum([ev('kwame_a', 1, 'Push'), ev('kwame_a', 3, 'Pull')]));

  // ── per-client reads ──
  const programs = { priya_n: { schemaVersion: 3, phases: { '2': { days: [{ name: 'Lower A', exercises: [{ name: 'Hip Thrust', sets: 4, reps: '8-10', weight: '100' }, { name: 'Romanian Deadlift', sets: 3, reps: '8-10', weight: '70' }] }] } } } };
  const weightLogs = {};
  Object.keys(D).forEach((k) => { weightLogs[k] = D[k].weightHistory.map((w) => ({ timestamp: w.ts, weightKg: w.kg, notes: null })); });
  const photos = { priya_n: [
    { url: '/__fixture/photo.svg?v=front-base', urlKind: 'signed', view: 'front', week: null, ts: dAgo(40), source: 'intake', intakeId: '00000000-0000-4000-8000-0000000000bb', label: 'Baseline', baselineWeight: 64.2 },
    { url: '/__fixture/photo.svg?v=front-w5', urlKind: 'signed', view: 'front', week: 5, ts: dAgo(8), source: 'checkin', intakeId: null, label: 'Week 5', baselineWeight: null },
    { url: '/__fixture/photo.svg?v=front-w6', urlKind: 'signed', view: 'front', week: 6, ts: dAgo(1), source: 'checkin', intakeId: null, label: 'Week 6', baselineWeight: null },
    { url: '/__fixture/photo.svg?v=side-w6', urlKind: 'signed', view: 'side', week: 6, ts: dAgo(1), source: 'checkin', intakeId: null, label: 'Week 6', baselineWeight: null },
  ],
  // post maker: Kwame has photos but no testimonial answer (no consent on file); Grace said no to photos.
  kwame_a: [
    { url: '/__fixture/photo.svg?v=k-front-w1', urlKind: 'signed', view: 'front', week: 1, ts: dAgo(29), source: 'checkin', intakeId: null, label: 'Week 1', baselineWeight: null },
    { url: '/__fixture/photo.svg?v=k-front-w5', urlKind: 'signed', view: 'front', week: 5, ts: dAgo(1), source: 'checkin', intakeId: null, label: 'Week 5', baselineWeight: null },
  ],
  grace_o: [
    { url: '/__fixture/photo.svg?v=g-front-w1', urlKind: 'signed', view: 'front', week: 1, ts: dAgo(90), source: 'checkin', intakeId: null, label: 'Week 1', baselineWeight: null },
  ] };
  // ── testimonials (testimonialsGet) ──
  const testimonials = [
    { id: 2, client_key: 'kwame_a', first_name: 'Kwame', created_at: dAgo(2), expires_at: dAgo(-28), submitted_at: null, updated_at: null, answers: {}, consent: {} },
    { id: 1, client_key: 'priya_n', first_name: 'Priya', created_at: dAgo(5), expires_at: dAgo(-25), submitted_at: dAgo(3), updated_at: dAgo(3),
      answers: { name: 'Priya', q1: 'Kept starting over every Monday.', q2: 'Down 6 kg and my squat went from 40 to 70 kg. I actually like training now.', q3: 'Protein first, every meal.',
        q4: 'The weekly check-ins kept me honest.', q5: 'Just start, the plan does the thinking.', q6: 'More recipe variety.' },
      consent: { name: 'yes', photos: 'face_hidden', numbers: 'yes' } },
    { id: 3, client_key: 'grace_o', first_name: 'Grace', created_at: dAgo(40), expires_at: dAgo(10), submitted_at: dAgo(38), updated_at: dAgo(38),
      answers: { name: 'Grace', q2: 'Lost the weight I wanted.' }, consent: { name: 'initials', photos: 'no', numbers: 'no' } },
  ];
  const progressionHistory = { priya_n: { hip_thrust: [{ ts: dAgo(3), exerciseName: 'Hip Thrust', decision: 'PROGRESS_LOAD', applied: true, prevLoad: '100', nextLoad: '105', reason: 'Top of the rep range on all sets at RPE 8.' }] } };

  // Food (foodLogGet shape): Priya's 7 days up to her newest check-in. Day 0 = the check-in day.
  const syd = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date(ms));
  const ciDay = syd(Date.parse(ciTs('priya_n'))), dayBack = (n) => new Date(Date.parse(ciDay + 'T00:00:00Z') - n * DAY).toISOString().slice(0, 10);
  const meal = (name, kcal, p) => ({ ts: dAgo(1), name, note: '', kcal, p, c: 0, f: 0 });
  const fday = (n, plan, extra) => { const all = plan.concat(extra); return { day: dayBack(n), plan, extra, kcal: all.reduce((a, x) => a + x.kcal, 0), p: all.reduce((a, x) => a + x.p, 0), c: 0, f: 0,
    planKcal: plan.reduce((a, x) => a + x.kcal, 0), extraKcal: extra.reduce((a, x) => a + x.kcal, 0) }; };
  const food = { priya_n: [
    fday(9, [meal('Breakfast', 500, 30)], []),                                                             // outside the 7 days: never shown
    fday(4, [meal('Breakfast', 500, 30), meal('Lunch', 600, 45), meal('Dinner', 600, 45)], []),            // 1700
    fday(2, [meal('Breakfast', 500, 30), meal('Lunch', 600, 45), meal('Dinner', 600, 45)], []),            // 1700
    fday(0, [meal('Breakfast', 500, 30), meal('Lunch', 600, 45), meal('Dinner', 600, 45)],
      [{ ts: dAgo(0), name: 'Tim Tam', note: '2 biscuits', kcal: 190, p: 2, c: 24, f: 10 }, { ts: dAgo(0), name: 'Big Mac', note: '1 burger', kcal: 410, p: 20, c: 40, f: 20 }]),   // 2300
  ] };
  const expected = { priya_n: { v: 1, key: 'priya_n', start_date: dayBack(60), start_weight: 64.2, weeks: 12, tdee0: 2100, slope: 16, water_kg: 0, daily_kcal: Array.from({ length: 84 }, () => 1800), curve: Array.from({ length: 85 }, (_, i) => Math.round((64.2 - i * 0.03) * 100) / 100) } };

  // ── Newie payments (coachPayments) ──
  const payments = { ok: true, hookReady: true, lastEventAt: iso(now - 2 * 3600e3), payments: [
    { client_key: 'marcus_vell', status: 'paying', last_paid_at: iso(now - 5 * DAY), last_amount: 150, currency: 'AUD', next_due_at: iso(now + 9 * DAY), ends_at: null, subscription_id: 'sub_m', product: '1:1 Coaching', email: 'marcus@example.com', updated_at: iso(now - 5 * DAY) },
    { client_key: 'priya_n', status: 'overdue', last_paid_at: iso(now - 18 * DAY), last_amount: 150, currency: 'AUD', next_due_at: iso(now - 4 * DAY), ends_at: null, subscription_id: 'sub_p', product: '1:1 Coaching', email: 'priya@example.com', updated_at: iso(now - DAY), raw_last_event_id: 41,
      overdue_count: 4, fail_reason: 'generic_decline', retries_at: iso(now + 5 * DAY), last_event_amount: 90 },
    { client_key: 'isla_b', status: 'failed', last_paid_at: null, last_amount: null, currency: 'AUD', next_due_at: iso(now - DAY), ends_at: null, subscription_id: 'sub_i', product: '16 week plan', email: 'isla@example.com', updated_at: iso(now - DAY), raw_last_event_id: 42 },
    { client_key: 'nadia_k', status: 'paying', last_paid_at: iso(now - 20 * DAY), last_amount: 99, currency: 'AUD', next_due_at: iso(now - 6 * DAY), ends_at: null, subscription_id: 'sub_n', product: '1:1 Coaching', email: 'nadia@example.com', updated_at: iso(now - 20 * DAY) },
    { client_key: 'diego_f', status: 'paused', last_paid_at: iso(now - 30 * DAY), last_amount: 150, currency: 'AUD', next_due_at: null, ends_at: null, subscription_id: 'sub_d', product: '1:1 Coaching', email: 'diego@example.com', updated_at: iso(now - 6 * DAY) },
    { client_key: 'grace_o', status: 'failed', last_paid_at: iso(now - 90 * DAY), last_amount: 150, currency: 'AUD', next_due_at: iso(now - 40 * DAY), ends_at: null, subscription_id: 'sub_g', product: '12 week plan', email: 'grace@example.com', updated_at: iso(now - 40 * DAY) },
    { client_key: 'jonah_r', status: 'ended', last_paid_at: iso(now - 35 * DAY), last_amount: 600, currency: 'AUD', next_due_at: null, ends_at: iso(now - 2 * DAY), subscription_id: 'sub_j', product: '16 week plan', email: 'jonah@example.com', updated_at: iso(now - 2 * DAY) },
  ], unmatched: [
    { email: 'sam.new@example.com', name: 'Sam New', events: 2, lastEvent: 'paid_payment', lastAt: iso(now - 3 * 3600e3), lastStatus: 'paying', amount: 150 },
    { email: null, name: null, events: 1, lastEvent: 'changed_payment', lastAt: iso(now - 26 * 3600e3), lastStatus: null, amount: null },
  ] };
  // ── full history (coachClientHistory, detail:true): Strength / Compare check-ins / Trends (2026-11-27) ──
  // priya: Lower A (phase 2, day 0) logged 29/22/15/8/1 days ago. Latest session: hip thrust heavier (up), RDL fewer reps (attention),
  //        walking lunge swapped for Bulgarian split squat (replaced), leg curl skipped (attention), calf raise logged in lb and heavier (up).
  //        Day 2 (phase 2, day 1, no name in the program) 10 and 3 days ago. Six check-ins, weeks 1-6.
  // tomasz: one deadlift, ONE check-in. hana: no history answer at all (the page falls back to the 90-day summary, which is empty).
  const wrow = (d, ex, weight, sets, reps, o) => Object.assign({ logged_at: dAgo(d, 8), exercise_name: ex, prescribed_exercise_name: null, weight, sets_done: sets, reps_done: reps, rpe: '8', phase_key: '2', day_index: 0 }, o || {});
  const crow = (d, week, kg, energy, sleep, stress, diet, training, notes) => ({ submitted_at: dAgo(d, 9), week_number: week, weight_kg: kg, energy_1to10: energy, sleep_hours: sleep,
    stress_1to10: stress, diet_adherence_1to10: diet, training_adherence_1to10: training, notes });
  const history = {
    priya_n: {
      weights: [],
      workouts: [
        wrow(29, 'Hip Thrust', '95', '3', '8'), wrow(29, 'Romanian Deadlift', '70', '3', '8'), wrow(29, 'Walking Lunge', '20', '3', '10'),
        wrow(22, 'Hip Thrust', '100', '3', '8'), wrow(22, 'Romanian Deadlift', '70', '3', '8'), wrow(22, 'Walking Lunge', '20', '3', '10'), wrow(22, 'Leg Curl', '40', '3', '12'),
        wrow(15, 'Hip Thrust', '100', '3', '8'), wrow(15, 'Romanian Deadlift', '70', '3', '8'), wrow(15, 'Walking Lunge', '20', '3', '10'), wrow(15, 'Leg Curl', '40', '3', '12'),
        wrow(10, 'Bench Press', '37.5', '3', '10', { day_index: 1 }),
        wrow(8, 'Hip Thrust', '100', '3', '9, 9, 8'), wrow(8, 'Romanian Deadlift', '70', '3', '8'), wrow(8, 'Walking Lunge', '20', '3', '10'), wrow(8, 'Leg Curl', '40', '3', '12'),
        wrow(8, 'Calf Raise', '100 lb', '3', '12'),
        wrow(3, 'Bench Press', '40', '3', '10', { day_index: 1 }),
        wrow(1, 'Hip Thrust', '105', '3', '8'), wrow(1, 'Romanian Deadlift', '70', '3', '8, 7, 6'),
        wrow(1, 'Bulgarian Split Squat', '22', '3', '10', { prescribed_exercise_name: 'Walking Lunge' }), wrow(1, 'Calf Raise', '110 lbs', '3', '12'),
      ],
      checkins: [
        crow(36, 1, 64.2, 5, 6.5, 7, 6, 7, 'First week, getting used to the food.'),
        crow(29, 2, 64.0, 6, 7, 6, 7, 8, 'Better week.'),
        crow(22, 3, 63.8, 6, 7, 5, 8, 8, 'Knee a bit sore on lunges.'),
        crow(15, 4, 63.5, 7, 7.5, 5, 8, 9, 'Strong week.'),
        crow(8, 5, 63.1, 7, 7.5, 4, 8, 8, 'Good week overall.'),
        crow(1, 6, 62.8, 8, 7, 3, 9, 9, 'Hip thrust felt strong, a bit hungry at night. [PHOTO_FRONT:wk6] [PHOTO_SIDE:wk6]'),
      ],
    },
    tomasz_b: { weights: [], workouts: [wrow(1, 'Deadlift', '140', '1', '5')], checkins: [crow(2, 3, 70.9, 7, 7.5, 4, 8, 8, 'Appetite is hard.')] },
  };

  const rosterTs = now - 3 * DAY;
  const registry = { schemaVersion: 1, generatedAt: dAgo(1), generatedBy: 'coach_ui_fixture', clientCount: R.length, clients: R.map((c) => ({ storageKey: c.storageKey, programUrl: c.programUrl })) };

  return {
    now, roster: R, rosterTs, dashboard: D, history, drafts, payments, testimonials, health, accounts, intakes, cwv, programs, weightLogs, photos, food, expected, progressionHistory, registry,
    pageStatus: { elena_p: 404 },                   // clients/<key>/index.html HEAD -> 404 for Elena only ("client page not loading")
    ciTs: { priya: ciTs('priya_n'), isla: ciTs('isla_b'), tomasz: ciTs('tomasz_b'), ravi: ciTs('ravi_m') },
  };
}

// What the Today queue should show for each client (top reason source -> main button -> what it opens).
const EXPECT = {
  marcus_vell: { src: 'attn', label: 'Review', opens: 'review-modal', list: 'today' },
  priya_n: { src: 'checkin', label: 'Review & send', opens: 'checkin-review', list: 'today' },
  tomasz_b: { src: 'reply', label: 'Send reply', opens: 'checkin-review', list: 'today' },
  isla_b: { src: 'checkin', label: 'Review', opens: 'checkin-review', list: 'today' },
  nadia_k: { src: 'noreply', label: 'Nudge', opens: 'client', list: 'today' },
  jonah_r: { src: 'journey', label: 'Message', opens: 'journey', list: 'today' },
  sofia_m: { src: 'finished', label: 'Offer', opens: 'offer', list: 'today' },
  kwame_a: { src: 'unlock', label: 'Send code', opens: 'code', list: 'today' },
  felix_w: { src: 'task', label: 'Do it', opens: 'client', list: 'today' },
  elena_p: { src: 'broken', label: 'Open', opens: 'client', list: 'today' },
  zara_k: { src: 'recovery', label: 'Check in', opens: 'recovery', list: 'today' },
  amara_d: { src: 'sleep', label: 'Check in', opens: 'client', list: 'week' },
};
const NEVER_IN_QUEUE = ['hana_s', 'diego_f', 'grace_o', 'ben_t'];   // onboarding / paused / archived / on track

module.exports = { build, EXPECT, NEVER_IN_QUEUE };
