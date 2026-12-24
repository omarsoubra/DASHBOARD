// HABITS + DAY STREAK + WEEKLY SCORE (Omar 2026-11-27): the REAL api source (auth, entitlement machinery, the habits
// block) against an in-memory Supabase stand-in. Nothing leaves the machine.
//   A  pure maths: streak (no data, gaps, an empty today), score parts + weights, habits counted from the first tick,
//      auto-ticks (weigh-in / step target), delta vs the week before, this week's grid, Sydney dates across DST
//   B  report from the real tables: Sydney local dates (UTC evening = next day), meal undo markers, revoked workouts
//   C  write enforcement: client A can never tick, untick or read for client B; dates, unknown habits, idempotency,
//      revoked / unentitled clients; coach-only set + fleet scores
// usage: node tests/habits.test.js
'use strict';
const ts = require('typescript');
const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'supabase/functions/api/index.ts'), 'utf8');
const MIG = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261127120300_habits.sql'), 'utf8');

function grab(startRe, endMarker) {
  const i = SRC.search(startRe); if (i < 0) throw new Error('locate ' + startRe);
  const j = SRC.indexOf(endMarker, i); if (j < 0) throw new Error('terminate ' + startRe);
  return SRC.slice(i, j + endMarker.length);
}
const snippet = [
  grab(/const ALL_CAPABILITIES/, '];'),
  grab(/const PRODUCT_CAPABILITIES/, '\n};'),
  grab(/const LEGACY_PRODUCT_CODE/, ';'),
  grab(/const DENIED_TIER/, ';'),
  grab(/type EntMode/, ';'),
  grab(/let _entModeCache/, ';'),
  grab(/async function entitlementSystemMode/, '\n}'),
  grab(/function capabilitiesForProducts/, '\n}'),
  grab(/function entitlementRowIsActive/, '\n}'),
  grab(/const DENIED_RESOLVED/, '\n});'),
  grab(/async function resolveEntitlements/, '\n}'),
  grab(/async function requireCapability/, '\n}'),
  grab(/function capabilityDenied/, '\n}'),
  grab(/async function verifyClientToken/, '\n}'),
  grab(/async function sha256\(/, '\n}'),
  grab(/async function pagedRows/, '\n}'),
  grab(/const EXTRA_FOOD_PREFIX/, ';'),
  grab(/function isExtraFood/, '\n'),
  grab(/function foodLogDays/, '\n}'),
  grab(/const CI_KEY_RE/, ';'),
  grab(/const COACH_SETTINGS_KEY/, ';'),
  grab(/function sydneyDate/, '\n}'),
  grab(/const STEP_TARGET/, ';'),
  grab(/function healthStepTarget/, '\n}'),
  grab(/async function healthTargetsFor/, '\n}'),
  SRC.slice(SRC.indexOf('const HB_ID_RE')),
  // the community block sits above this slice: stand-ins for the coach preview
  "async function commClients() { return [{ storage_key: 'amy', display_name: 'Amy' }]; }\nasync function commFeedPayload(key) { return { me: { name: key }, posts: [] }; }",
].join('\n').replace(/^type Resolved[\s\S]*?\n};\n/m, '');
const js = ts.transpileModule(snippet, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

// ── in-memory Supabase stand-in ─────────────────────────────────────────────
const DB = {};
const UNIQUE = { habit_ticks: ['client_id', 'local_date', 'habit_id'], client_habits: ['client_id'], checkin_drafts: ['client_key', 'checkin_ts'] };
function table(name) {
  const rows = () => (DB[name] ??= []);
  const q = { f: [], ord: [], lim: null, rng: null, mode: 'select', payload: null, opts: null };
  const pass = (r) => q.f.every((fn) => fn(r));
  const api = {
    select() { return api; },
    eq(c, v) { q.f.push((r) => r[c] === v); return api; },
    neq(c, v) { q.f.push((r) => r[c] !== v); return api; },
    in(c, vs) { q.f.push((r) => vs.includes(r[c])); return api; },
    gte(c, v) { q.f.push((r) => r[c] != null && String(r[c]) >= String(v)); return api; },
    lte(c, v) { q.f.push((r) => r[c] != null && String(r[c]) <= String(v)); return api; },
    is(c, v) { q.f.push((r) => (r[c] ?? null) === v); return api; },
    not(c, op, v) { q.f.push((r) => (r[c] ?? null) !== v); return api; },
    order(c, o) { q.ord.push([c, !o || o.ascending !== false]); return api; },
    limit(n) { q.lim = n; return api; },
    range(a, b) { q.rng = [a, b]; return api; },
    insert(p) { q.mode = 'insert'; q.payload = p; return api; },
    upsert(p, o) { q.mode = 'upsert'; q.payload = p; q.opts = o || {}; return api; },
    update(p) { q.mode = 'update'; q.payload = p; return api; },
    delete() { q.mode = 'delete'; return api; },
    run() {
      if (name === '__missing') return { data: null, error: { message: 'relation does not exist', code: '42P01' } };
      if (q.mode === 'insert' || q.mode === 'upsert') {
        const list = Array.isArray(q.payload) ? q.payload : [q.payload];
        for (const p of list) {
          const u = UNIQUE[name], hit = u && rows().find((r) => u.every((c) => r[c] === p[c]));
          if (hit && q.mode === 'insert') return { data: null, error: { message: 'duplicate key', code: '23505' } };
          if (hit) { if (!q.opts.ignoreDuplicates) Object.assign(hit, p); continue; }
          rows().push(Object.assign({ id: rows().length + 1 }, p));
        }
        return { data: null, error: null };
      }
      if (q.mode === 'update') { const hit = rows().filter(pass); hit.forEach((r) => Object.assign(r, q.payload)); return { data: hit, error: null }; }
      if (q.mode === 'delete') { const keep = rows().filter((r) => !pass(r)); const gone = rows().length - keep.length; DB[name] = keep; return { data: new Array(gone).fill({}), error: null }; }
      let out = rows().filter(pass).map((r) => Object.assign({}, r));
      for (const [c, asc] of q.ord.slice().reverse()) out.sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (asc ? 1 : -1));
      if (q.rng) out = out.slice(q.rng[0], q.rng[1] + 1);
      if (q.lim != null) out = out.slice(0, q.lim);
      return { data: out, error: null };
    },
    async single() { const r = api.run(); return { data: r.data && r.data[0] || null, error: r.data && r.data.length ? null : { message: 'no rows' } }; },
    async maybeSingle() { const r = api.run(); return { data: r.data && r.data[0] || null, error: null }; },
    then(res, rej) { try { return Promise.resolve(api.run()).then(res, rej); } catch (e) { return rej ? rej(e) : Promise.reject(e); } },
  };
  return api;
}
const admin = { from: table };
function FakeResponse() {}
globalThis.Response = FakeResponse;              // hbCoachClient tells an error reply from a client row by instanceof Response
const json = (o) => { const r = new FakeResponse(); r.__body = o; r.json = async () => o; return r; };
const ok = (e = {}) => json({ ok: true, ...e });
const err = (r, e = {}) => json({ ok: false, error: r, ...e });
const logEfError = () => {};
const COACH = 'coach-token-for-tests';
const verifyCoachToken = (t) => t === COACH;
const M = new Function('admin', 'json', 'ok', 'err', 'logEfError', 'verifyCoachToken', 'crypto',
  js + '\nreturn { hbStats, hbClean, hbAddDays, hbMonday, hbReport, habitsGet, habitTick, habitsCoachGet, habitsCoachSet, habitScoresGet, goalCoachSet, coachClientPreview, svDue, svSummary, surveyAnswer, surveyCoachGet, surveyCoachSet, hbGoal, hbCheckinStreak, HB_DEFAULT, HB_LIBRARY, hbValue, hbGood, hbShow, hbAnswered, hbAutoShow, sydneyDate };')(
  admin, json, ok, err, logEfError, verifyCoachToken, nodeCrypto.webcrypto);
const B = (r) => r && r.__body;

let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -- ' + JSON.stringify(d).slice(0, 400) : '')); } };
const sha = (s) => nodeCrypto.createHash('sha256').update(s).digest('hex');

(async () => {
  const { hbStats, hbClean, hbAddDays, hbMonday, HB_DEFAULT } = M;
  // the five plain ticks the feature launched with: the maths below is about ticks, whatever the default list is today
  const H = [{ id: 'water', label: 'Drink 500 ml of water', when: 'morning' }, { id: 'weigh', label: 'Weigh in', when: 'morning' }, { id: 'steps', label: 'Hit your step target', when: 'later' },
    { id: 'protein', label: 'Hit your protein target', when: 'later' }, { id: 'sleep', label: '7+ hours sleep last night', when: 'later' }], T = '2026-11-26';           // a Thursday
  const ago = (n) => hbAddDays(T, -n);
  const opt = (o) => Object.assign({ habits: H, planned: 4, stepTarget: null }, o || {});

  console.log('[A] pure maths');
  {
    const s = hbStats({}, T, opt());
    t('no data: streak 0, score 0, habits + steps parts left out', s.streak === 0 && s.score === 0 && s.parts.habits === null && s.parts.steps === null && s.delta === 0, s);
    t('no data: workouts 0/4, meals 0/7', s.parts.workouts.done === 0 && s.parts.workouts.planned === 4 && s.parts.meals.days === 0);
    const s2 = hbStats({}, T, opt({ habits: [] }));
    t('no habits at all: week grid pct null, no rows', s2.week.pct === null && s2.week.rows.length === 0);
  }
  {
    const d = {}; [0, 1, 2, 3, 4].forEach((n) => { d[ago(n)] = { meal: true }; });
    t('streak: today + 4 days before = 5', hbStats(d, T, opt()).streak === 5);
    const e = {}; [1, 2, 3].forEach((n) => { e[ago(n)] = { weigh: true }; });
    t('streak: nothing yet today keeps yesterday\'s run (3)', hbStats(e, T, opt()).streak === 3);
    const g = {}; [0, 1, 3, 4, 5].forEach((n) => { g[ago(n)] = { workout: true }; });
    t('streak: a gap 2 days ago stops it at 2', hbStats(g, T, opt()).streak === 2);
    const h = {}; [2, 3].forEach((n) => { h[ago(n)] = { meal: true }; });
    t('streak: nothing today or yesterday = 0', hbStats(h, T, opt()).streak === 0);
    const k = { [T]: { ticks: ['water'] } };
    t('streak: a habit tick alone counts as a log', hbStats(k, T, opt()).streak === 1);
    const long = {}; for (let i = 0; i < 200; i++) long[ago(i)] = { meal: true };
    t('streak capped at the lookback window', hbStats(long, T, opt({ lookback: 60 })).streak === 60);
    const empty = { [T]: { ticks: [] }, [ago(1)]: {} };
    t('an empty day record is not a log', hbStats(empty, T, opt()).streak === 0);
  }
  {
    const d = {};
    [0, 2, 4].forEach((n) => { (d[ago(n)] ??= {}).workout = true; });
    [0, 1, 2, 3, 5].forEach((n) => { (d[ago(n)] ??= {}).meal = true; });
    const s = hbStats(d, T, opt());
    t('workouts 3/4 = 75, meals 5/7 = 71', s.parts.workouts.pct === 75 && s.parts.meals.pct === 71, s.parts);
    t('score = mean of the parts that exist: (75+71)/2 = 73', s.score === 73, s.score);
    d[ago(7)] = { workout: true };
    t('a workout 7 days ago is outside this week (still 3)', hbStats(d, T, opt()).parts.workouts.done === 3);
    const over = {}; for (let i = 0; i < 7; i++) over[ago(i)] = { workout: true, meal: true };
    const so = hbStats(over, T, opt({ planned: 3 }));
    t('more workouts than planned caps at 100 (7/3)', so.parts.workouts.pct === 100 && so.score === 100, so.parts);
    t('planned missing -> 4, out of range -> clamped 1..7', hbStats({}, T, opt({ planned: null })).parts.workouts.planned === 4 && hbStats({}, T, opt({ planned: 12 })).parts.workouts.planned === 7);
  }
  {
    // habits: first tick 2 days ago -> 3 days x 5 habits = 15 possible
    const d = { [ago(2)]: { ticks: ['water', 'protein'] }, [ago(1)]: { ticks: ['water'], weigh: true }, [T]: { ticks: ['water', 'sleep', 'gone_habit'] } };
    const s = hbStats(d, T, opt());
    t('habits count only from the first tick (15 possible)', s.parts.habits && s.parts.habits.total === 15, s.parts.habits);
    t('a weigh-in ticks "Weigh in" by itself; a removed habit id is ignored (6 done)', s.parts.habits.done === 6, s.parts.habits);
    t('habits pct = 40', s.parts.habits.pct === 40);
    t('score now averages 3 parts: workouts 0, meals 0, habits 40 -> 13', s.score === 13, s.score);
  }
  {
    const d = {}; for (let i = 0; i < 7; i++) d[ago(i)] = { steps: i < 4 ? 8000 : null };
    const s = hbStats(d, T, opt({ stepTarget: 10000 }));
    t('steps: average of the days that synced vs target (8,000/10,000 = 80)', s.parts.steps && s.parts.steps.avg === 8000 && s.parts.steps.pct === 80, s.parts.steps);
    t('steps without a target are left out', hbStats(d, T, opt()).parts.steps === null);
    const e = { [T]: { steps: 12000, ticks: ['water'] } };
    const se = hbStats(e, T, opt({ stepTarget: 10000 }));
    t('step target reached ticks "Hit your step target" by itself', se.week.rows.find((r) => r.id === 'steps').done[3] === true, se.week.rows);
    t('steps over target cap at 100', se.parts.steps.pct === 100);
  }
  {
    const d = {};
    for (let i = 7; i < 14; i++) d[ago(i)] = { workout: i % 2 === 0, meal: true };   // last week: 4 workouts (wait: i=8,10,12) + 7 meal days
    for (let i = 0; i < 7; i++) d[ago(i)] = { meal: i < 3 };
    const s = hbStats(d, T, opt());
    t('vs last week: prevScore from the 7 days before, delta = score - prev', s.prevScore === Math.round((75 + 100) / 2) && s.delta === s.score - s.prevScore && s.delta < 0, { score: s.score, prev: s.prevScore, delta: s.delta });
  }
  {
    const d = { '2026-11-23': { ticks: ['water'] }, '2026-11-25': { ticks: ['water', 'weigh'] } };
    const s = hbStats(d, T, opt());
    t('week grid runs Mon 23 - Sun 29 Nov', s.week.days[0] === '2026-11-23' && s.week.days[6] === '2026-11-29', s.week.days);
    const water = s.week.rows.find((r) => r.id === 'water').done;
    t('grid: done / not done for past days, null for days still to come', water[0] === true && water[1] === false && water[2] === true && water[3] === false && water[4] === null && water[6] === null, water);
    t('grid pct = 3 ticks of 5 habits x 4 days = 15%', s.week.done === 3 && s.week.total === 20 && s.week.pct === 15, s.week);
  }
  {
    t('date maths ignore daylight saving (Sydney DST starts Sun 4 Oct 2026)', hbAddDays('2026-10-05', -1) === '2026-10-04' && hbAddDays('2026-10-03', 2) === '2026-10-05' && hbAddDays('2026-04-06', -1) === '2026-04-05');
    t('Monday of a Sunday is the Monday before', hbMonday('2026-11-29') === '2026-11-23' && hbMonday('2026-11-23') === '2026-11-23');
    t('year end', hbAddDays('2026-12-31', 1) === '2027-01-01');
    t('sydneyDate: 13:30 UTC in summer is the next day in Sydney', M.sydneyDate(Date.parse('2026-11-26T13:30:00Z')) === '2026-11-27' && M.sydneyDate(Date.parse('2026-11-26T12:59:00Z')) === '2026-11-26');
    t('sydneyDate: in winter (+10) 13:30 UTC is still the same day', M.sydneyDate(Date.parse('2026-06-10T13:30:00Z')) === '2026-06-10' && M.sydneyDate(Date.parse('2026-06-10T14:00:00Z')) === '2026-06-11');
  }
  {
    const r = hbClean([{ label: 'Drink <b>3 L</b> water', when: 'morning' }, { label: 'Drink 3 L water', when: 'later' }, { id: 'walk', label: '  10 min   walk ', when: 'later' }]);
    t('hbClean: tags stripped, spaces tidied, ids made from labels and kept unique', r.habits && r.habits[0].label === 'Drink b 3 L /b water' && r.habits[2].label === '10 min walk' && r.habits[2].id === 'walk' && new Set(r.habits.map((h) => h.id)).size === 3, r);
    t('hbClean: bad "when" refused', hbClean([{ label: 'x', when: 'night' }]).error === 'bad_when');
    t('hbClean: empty or 61+ char label refused', hbClean([{ label: ' ', when: 'later' }]).error === 'bad_label' && hbClean([{ label: 'x'.repeat(61), when: 'later' }]).error === 'bad_label');
    t('hbClean: more than 10 refused (the table\'s own limit)', hbClean(new Array(11).fill({ label: 'a', when: 'later' })).error === 'too_many_habits' && !hbClean(new Array(10).fill({ label: 'a', when: 'later' })).error && /jsonb_array_length\(habits\) <= 10/.test(MIG));
    t('hbClean: not a list refused; an empty list is allowed (no checklist)', hbClean('x').error === 'bad_habits' && hbClean([]).habits.length === 0);
  }

  console.log('\n[B] report from the real tables (Sydney dates)');
  {
    Object.keys(DB).forEach((k) => delete DB[k]);
    DB.clients = [{ id: 'ca', storage_key: 'amy', entitlement_legacy: true }, { id: 'cb', storage_key: 'bob', entitlement_legacy: true },
                  { id: 'cz', storage_key: 'zz_test', entitlement_legacy: true, is_internal: true }];
    DB.roster_snapshots = [{ snapshot_ts: '2026-11-20T00:00:00Z', roster_json: [{ storageKey: 'amy', trainingDaysPerWeek: 3 }, { storageKey: 'bob', trainingDaysPerWeek: 'x' }] }];
    DB.weight_logs = [{ client_key: 'amy', logged_at: '2026-11-25T13:30:00Z' }];          // = Thu 26 Nov 00:30 Sydney
    DB.meal_logs = [
      { id: 1, client_id: 'ca', logged_at: '2026-11-24T22:00:00Z', meal_name: 'Meal 1', kcal: 500 },   // Wed 25 Nov
      { id: 2, client_id: 'ca', logged_at: '2026-11-23T22:00:00Z', meal_name: 'Meal 1', kcal: 500 },   // Tue 24 Nov ...
      { id: 3, client_id: 'ca', logged_at: '2026-11-23T22:05:00Z', meal_name: '', kcal: 0 },           // ... undone
      { id: 4, client_id: 'cb', logged_at: '2026-11-22T22:00:00Z', meal_name: 'Extra: Banana', kcal: 90 } ];
    DB.workout_completions = [{ client_id: 'ca', completed_at: '2026-11-22T08:00:00Z', local_date: '2026-11-22', status: 'completed', revoked_at: null },
                              { client_id: 'ca', completed_at: '2026-11-23T08:00:00Z', local_date: '2026-11-23', status: 'revoked', revoked_at: '2026-11-23T09:00:00Z' }];
    DB.workout_log_entries = [{ id: 1, client_key: 'amy', logged_at: '2026-11-20T07:00:00Z' }];
    DB.health_daily = [];
    for (let i = 0; i < 10; i++) DB.health_daily.push({ client_id: 'ca', storage_key: 'amy', day: hbAddDays('2026-11-26', -i), steps: 6000 });
    DB.habit_ticks = [{ id: 1, client_id: 'ca', client_key: 'amy', local_date: '2026-11-26', habit_id: 'water' }];
    const r = await M.hbReport([{ id: 'ca', key: 'amy' }], '2026-11-26', 120);
    const a = r.amy;
    t('only the asked client is returned', Object.keys(r).length === 1 && !!a);
    t('a weigh-in at 13:30 UTC lands on the Sydney date (Thu 26) and auto-ticks "Weigh in"', a.auto['2026-11-26'].includes('weigh'), a.auto);
    t('meal days: Wed counts, Tue was undone (1 day)', a.parts.meals.days === 1, a.parts.meals);
    t('workouts: completion + logged sets count, a revoked completion does not (2 of planned 3)', a.parts.workouts.done === 2 && a.parts.workouts.planned === 3, a.parts.workouts);
    t('steps vs their own target (median 6,000 + 1,500 = 7,500)', a.parts.steps && a.parts.steps.target === 7500 && a.parts.steps.avg === 6000, a.parts.steps);
    t('default list when the coach set none: the 8 daily check-in questions', a.isDefault === true && a.habits.map((h) => h.id).join() === 'weigh,sleep_h,sleep_q,water,steps,nutrition,training,energy', a.habits.map((h) => h.id));
    t('today\'s ticks come back for the app', a.ticks['2026-11-26'].join() === 'water' && Object.keys(a.ticks).length === 7 && a.backDays === 6);
    t('streak: Thu tick+weigh, Wed meal, Tue nothing -> 2', a.streak === 2, a.streak);
    const all = await M.hbReport(null, '2026-11-26', 60);
    t('fleet report: every real client, internal accounts left out', Object.keys(all).sort().join() === 'amy,bob', Object.keys(all));
    t('fleet report: an Extra food counts as a meal day; bad roster days -> 4 planned', all.bob.parts.meals.days === 1 && all.bob.parts.workouts.planned === 4, all.bob.parts);
    DB.push_plan_facts = [{ storage_key: 'amy', training_days_per_week: 5 }, { storage_key: 'bob', training_days_per_week: 5 }];
    const pf = await M.hbReport(null, '2026-11-26', 60);
    t('planned days: the plan page fills in when the roster has none (bob 5); the roster still wins (amy 3)', pf.bob.parts.workouts.planned === 5 && pf.amy.parts.workouts.planned === 3, [pf.bob.parts.workouts, pf.amy.parts.workouts]);
    DB.push_plan_facts = [];
    t('fleet and single reports agree', all.amy.score === a.score && all.amy.streak === a.streak);
  }

  console.log('\n[C] write enforcement');
  {
    Object.keys(DB).forEach((k) => delete DB[k]);
    DB.client_entitlements = [];
    DB.clients = [{ id: 'ca', storage_key: 'amy', entitlement_legacy: true }, { id: 'cb', storage_key: 'bob', entitlement_legacy: true },
                  { id: 'cn', storage_key: 'newbie', entitlement_legacy: false }, { id: 'cr', storage_key: 'gone', entitlement_legacy: true }];
    DB.client_sessions = [
      { storage_key: 'amy', salt: 's1', token_hash: sha('tok-amy' + 's1'), access_status: 'active' },
      { storage_key: 'bob', salt: 's2', token_hash: sha('tok-bob' + 's2'), access_status: 'active' },
      { storage_key: 'newbie', salt: 's3', token_hash: sha('tok-new' + 's3'), access_status: 'active' },
      { storage_key: 'gone', salt: 's4', token_hash: sha('tok-gone' + 's4'), access_status: 'revoked' } ];
    const today = M.sydneyDate(Date.now());
    const tick = (o) => M.habitTick(Object.assign({ type: 'habitTick', date: today, habitId: 'water', done: true, value: 'yes' }, o)).then(B);
    let r = await tick({ token: 'tok-amy', storageKey: 'amy' });
    t('A ticks her own habit', r.ok === true && (DB.habit_ticks || []).length === 1 && DB.habit_ticks[0].client_id === 'ca' && DB.habit_ticks[0].client_key === 'amy', r);
    r = await tick({ token: 'tok-amy', storageKey: 'bob' });
    t('A\'s token cannot tick for B (bad_token, nothing written)', r.ok === false && r.error === 'bad_token' && DB.habit_ticks.every((x) => x.client_id === 'ca'), r);
    r = await tick({ token: 'tok-amy', storageKey: 'amy', client: 'bob', clientId: 'cb', client_id: 'cb', habitId: 'energy', value: 'solid' });
    t('extra client fields in the body are ignored: the tick is A\'s', r.ok === true && DB.habit_ticks.filter((x) => x.client_id === 'cb').length === 0, DB.habit_ticks);
    r = await tick({ token: 'tok-amy', storageKey: 'bob', done: false });
    t('A\'s token cannot untick for B', r.ok === false);
    DB.habit_ticks.push({ id: 99, client_id: 'cb', client_key: 'bob', local_date: today, habit_id: 'water' });
    await tick({ token: 'tok-amy', storageKey: 'amy', done: false });
    t('A unticking only removes A\'s row (B\'s tick stays)', DB.habit_ticks.some((x) => x.client_id === 'cb' && x.habit_id === 'water') && !DB.habit_ticks.some((x) => x.client_id === 'ca' && x.habit_id === 'water'), DB.habit_ticks);
    await tick({ token: 'tok-amy', storageKey: 'amy' }); await tick({ token: 'tok-amy', storageKey: 'amy' });
    t('ticking twice (a retry) keeps one row', DB.habit_ticks.filter((x) => x.client_id === 'ca' && x.habit_id === 'water').length === 1);
    r = await tick({ token: 'tok-amy', storageKey: 'amy', date: hbAddDays(today, 1) });
    t('a future date is refused', r.error === 'bad_date', r);
    r = await tick({ token: 'tok-amy', storageKey: 'amy', date: hbAddDays(today, -7) });
    t('more than 6 days back is refused', r.error === 'bad_date', r);
    r = await tick({ token: 'tok-amy', storageKey: 'amy', date: hbAddDays(today, -6) });
    t('6 days back (filling in a missed day) is accepted', r.ok === true, r);
    r = await tick({ token: 'tok-amy', storageKey: 'amy', date: '2026-13-45x' });
    t('a malformed date is refused', r.error === 'bad_date');
    r = await tick({ token: 'tok-amy', storageKey: 'amy', habitId: 'not_on_list' });
    t('a habit not on her list is refused', r.error === 'unknown_habit', r);
    r = await tick({ token: 'tok-amy', storageKey: 'amy', habitId: 'Bad Id!' });
    t('a malformed habit id is refused', r.error === 'bad_habit');
    r = await tick({ token: 'tok-gone', storageKey: 'gone' });
    t('revoked access cannot tick', r.ok === false && r.error === 'access_revoked', r);
    r = await tick({ token: 'tok-new', storageKey: 'newbie' });
    t('a client with no entitlement cannot tick', r.ok === false && r.error === 'provisioning_incomplete', r);
    r = await tick({ storageKey: 'amy' });
    t('no token, no tick', r.ok === false && r.error === 'missing_credentials');

    let g = B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' }));
    t('habitsGet: A reads her own ticks only', g.ok && g.ticks[today].join() === 'water,energy' && g.today === today, g.ticks);
    g = B(await M.habitsGet({ token: 'tok-amy', storageKey: 'bob' }));
    t('habitsGet: A\'s token cannot read B', g.ok === false && g.error === 'bad_token');
    g = B(await M.habitsGet({ token: 'tok-bob', storageKey: 'bob', client: 'amy' }));
    t('habitsGet: B asking for client "amy" still gets B', g.ok && g.ticks[today].join() === 'water' && g.streak === 1, g.ticks);
    g = B(await M.habitsGet({ token: 'tok-new', storageKey: 'newbie' }));
    t('habitsGet: no entitlement, no read', g.ok === false);

    r = B(await M.habitsCoachSet({ coachToken: 'nope', client: 'amy', habits: [] }));
    t('habitsCoachSet: needs the coach token', r.ok === false && r.error === 'unauthorized');
    r = B(await M.habitsCoachSet({ token: 'tok-amy', storageKey: 'amy', habits: [] }));
    t('habitsCoachSet: a client token is not enough', r.ok === false && r.error === 'unauthorized');
    r = B(await M.habitsCoachSet({ coachToken: COACH, client: 'amy', habits: [{ label: 'Stretch 5 min', when: 'morning' }, { id: 'water', label: 'Drink 3 L water', when: 'later' }] }));
    t('habitsCoachSet: coach sets Amy\'s list', r.ok && r.isDefault === false && r.habits[0].id === 'stretch_5_min' && DB.client_habits.length === 1, r);
    r = await tick({ token: 'tok-amy', storageKey: 'amy', habitId: 'nutrition' });
    t('a default habit the coach removed can no longer be ticked', r.error === 'unknown_habit');
    r = await tick({ token: 'tok-amy', storageKey: 'amy', habitId: 'stretch_5_min' });
    t('the coach\'s new habit can be ticked', r.ok === true);
    r = await tick({ token: 'tok-bob', storageKey: 'bob', habitId: 'stretch_5_min' });
    t('Amy\'s custom habit is not on Bob\'s (default) list', r.error === 'unknown_habit');
    r = B(await M.habitsCoachSet({ coachToken: COACH, client: 'amy', habits: [{ label: 'x', when: 'evening' }] }));
    t('habitsCoachSet: bad list refused, nothing changed', r.error === 'bad_when' && DB.client_habits[0].habits.length === 2);
    r = B(await M.habitsCoachSet({ coachToken: COACH, client: 'Amy; drop', habits: [] }));
    t('habitsCoachSet: bad client key refused', r.error === 'bad_storageKey');
    let cg = B(await M.habitsCoachGet({ coachToken: COACH, client: 'amy' }));
    t('habitsCoachGet: list, week grid, score, streak, defaults', cg.ok && cg.habits.length === 2 && cg.week.rows.length === 2 && typeof cg.score === 'number' && cg.streak >= 1 && cg.defaults.length === 8 && cg.library.length >= 10 && cg.max === 10, cg);
    t('habitsCoachGet: needs the coach token', B(await M.habitsCoachGet({ coachToken: 'x', client: 'amy' })).error === 'unauthorized');
    r = B(await M.habitsCoachSet({ coachToken: COACH, client: 'amy', habits: null }));
    t('habitsCoachSet null: back to the fleet default', r.ok && r.isDefault && (DB.client_habits || []).length === 0);
    const sc = B(await M.habitScoresGet({ coachToken: COACH }));
    t('habitScoresGet: one score per client', sc.ok && ['amy', 'bob', 'newbie', 'gone'].every((k) => typeof sc.scores[k].score === 'number'), sc);
    t('habitScoresGet: needs the coach token', B(await M.habitScoresGet({ coachToken: '' })).error === 'unauthorized');
  }

  console.log('\n[F] goal on Home + check-in streak');
  {
    const { hbGoal, hbCheckinStreak } = M, G = (o) => hbGoal(Object.assign({ start: 95, target: 85, current: 91.8, weighedOn: '2026-12-03', date: null, today: '2026-12-04' }, o));
    let g = G();
    t('cut: 95 -> 85, now 91.8 = 3.2 down, 6.8 to go, 32%', g.dir === 'lose' && g.moved === 3.2 && g.toGo === 6.8 && g.pct === 32 && g.reached === false && g.daysLeft === null, g);
    g = G({ current: 84.6 });
    t('at or past the goal: reached, 0 to go, 100%', g.reached === true && g.toGo === 0 && g.pct === 100, g);
    g = G({ current: 96.4 });
    t('gone the wrong way: 0%, never negative, to go from where they are', g.pct === 0 && g.moved === 0 && g.toGo === 11.4, g);
    g = G({ start: 70, target: 78, current: 73 });
    t('gain goal works the other way (3 up, 5 to go, 38%)', g.dir === 'gain' && g.moved === 3 && g.toGo === 5 && g.pct === 38, g);
    g = G({ current: null });
    t('no weigh-in yet: starts from the start weight, says so', g.current === 95 && g.pct === 0 && g.weighedOn === null, g);
    t('a date gives days left; a date in the past gives none', G({ date: '2027-02-01' }).daysLeft === 59 && G({ date: '2026-12-04' }).daysLeft === 0 && G({ date: '2026-11-01' }).daysLeft === null);
    t('no goal weight, no start weight or the same weight: nothing to show', G({ target: null }) === null && G({ start: null }) === null && G({ target: 95.2 }) === null);
    // 2026-12-04 is a Friday; its week starts Monday 30 Nov
    t('check-in streak: this week + the two before = 3', hbCheckinStreak(['2026-12-01', '2026-11-27', '2026-11-16'], '2026-12-04') === 3);
    t('this week not in yet does not break it', hbCheckinStreak(['2026-11-27', '2026-11-16'], '2026-12-04') === 2);
    t('a missed week ends it; two in one week count once; none = 0', hbCheckinStreak(['2026-12-01', '2026-12-02', '2026-11-10'], '2026-12-04') === 1 && hbCheckinStreak([], '2026-12-04') === 0 && hbCheckinStreak(['2026-11-10'], '2026-12-04') === 0);

    Object.keys(DB).forEach((k) => delete DB[k]);
    const today = M.sydneyDate(Date.now()), dAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
    DB.clients = [{ id: 'ca', storage_key: 'amy', entitlement_legacy: true, start_weight: 80, goal_weight: 70 }, { id: 'cb', storage_key: 'bob', entitlement_legacy: true }];
    DB.client_sessions = [{ storage_key: 'amy', salt: 's1', token_hash: sha('tok-amy' + 's1'), access_status: 'active' }, { storage_key: 'bob', salt: 's2', token_hash: sha('tok-bob' + 's2'), access_status: 'active' }];
    DB.roster_snapshots = [{ snapshot_ts: '2026-11-20T00:00:00Z', roster_json: [{ storageKey: 'amy', startWeight: 82, goalWeight: 72 }] }];
    DB.weight_logs = [{ client_key: 'amy', logged_at: dAgo(40), weight_kg: 82 }, { client_key: 'amy', logged_at: dAgo(1), weight_kg: 78.5 }];
    DB.check_ins = [{ client_key: 'amy', submitted_at: dAgo(7) }, { client_key: 'amy', submitted_at: dAgo(14) }];
    let r = B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' }));
    t('nothing is shown to the client until the coach confirms the goal', r.ok && r.goal === null, r.goal);
    { // CLIENT SURVEY (2026-12-09)
      const T = '2026-12-09', ans = (d, sat, rec, note) => ({ at: d + 'T01:00:00Z', sat, rec, note });
      t('survey: off = never asked', M.svDue({ answers: {} }, 'amy', '2026-01-01', T) === false);
      t('survey: on, two weeks in, never answered = asked', M.svDue({ on: true }, 'amy', '2026-11-25', T) === true);
      t('survey: not asked in the first two weeks', M.svDue({ on: true }, 'amy', '2026-11-26', T) === false);
      t('survey: no start date on record = asked', M.svDue({ on: true }, 'amy', null, T) === true);
      t('survey: answered 27 days ago = not yet; 28 days ago = asked again', M.svDue({ on: true, answers: { amy: [ans('2026-11-12', 4, 8)] } }, 'amy', null, T) === false && M.svDue({ on: true, answers: { amy: [ans('2026-11-11', 4, 8)] } }, 'amy', null, T) === true);
      const sm = M.svSummary({ answers: { amy: [ans('2026-10-01', 1, 0), ans('2026-12-01', 5, 10)], bob: [ans('2026-12-02', 2, 6, 'too much food')], cat: [ans('2026-12-03', 4, 9)], dan: [ans('2026-12-04', 4, 5)] } });
      t('survey summary: newest answer per client, average out of 5, recommend score, who is unhappy', sm.responses === 4 && sm.avg === 3.8 && sm.nps === 0 && sm.latest[0].key === 'dan' && JSON.stringify(sm.low.sort()) === JSON.stringify(['bob', 'dan']), sm);
      t('survey: client cannot answer while it is off', B(await M.surveyAnswer({ token: 'tok-amy', storageKey: 'amy', sat: 4, rec: 9 })).error === 'survey_off');
      t('survey: only the coach can switch it on', B(await M.surveyCoachSet({ coachToken: 'x', on: true })).error === 'unauthorized' && B(await M.surveyCoachSet({ coachToken: COACH, on: true })).on === true);
      t('survey: now the client\'s Home payload says it is due', B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' })).survey?.due === true);
      t('survey: bad answers refused', B(await M.surveyAnswer({ token: 'tok-amy', storageKey: 'amy', sat: 6 })).error === 'bad_value' && B(await M.surveyAnswer({ token: 'tok-amy', storageKey: 'amy', sat: 3, rec: 11 })).error === 'bad_value' && B(await M.surveyAnswer({ token: 'tok-amy', storageKey: 'amy', sat: 3, note: 'x'.repeat(501) })).error === 'too_long');
      t('survey: another client\'s login cannot answer for amy', B(await M.surveyAnswer({ token: 'tok-bob', storageKey: 'amy', sat: 1 })).ok === false);
      t('survey: a good answer saves', B(await M.surveyAnswer({ token: 'tok-amy', storageKey: 'amy', sat: 2, rec: 4, note: '  meals are   boring ' })).saved === true);
      t('survey: ...and is not asked again, and a second answer in the same round is not stored', B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' })).survey === null && B(await M.surveyAnswer({ token: 'tok-amy', storageKey: 'amy', sat: 5 })).already === true);
      const cg2 = B(await M.surveyCoachGet({ coachToken: COACH }));
      t('survey: the coach reads it (1 answer, 2 / 5, note tidied, flagged unhappy)', cg2.on === true && cg2.responses === 1 && cg2.latest[0].key === 'amy' && cg2.latest[0].sat === 2 && cg2.latest[0].note === 'meals are boring' && cg2.low[0] === 'amy', cg2);
      t('survey: coach read needs the coach token', B(await M.surveyCoachGet({ coachToken: 'nope' })).error === 'unauthorized');
      B(await M.surveyCoachSet({ coachToken: COACH, on: false }));
      DB.checkin_drafts = (DB.checkin_drafts || []).filter((d) => d.checkin_ts !== 'settings:survey');   // leave the coach row as the goal tests expect
    }
    { // COACH PREVIEW (2026-12-06): the coach's "View plan" gets the same Home payload the client's app does
      const pv = B(await M.coachClientPreview({ coachToken: COACH, client: 'amy' })), own = B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' }));
      t('coachClientPreview: same Home payload as the client\'s own habitsGet', pv.ok && pv.habits && pv.habits.ok === true && JSON.stringify({ ...pv.habits, ok: undefined }) === JSON.stringify({ ...own, ok: undefined }), Object.keys(pv.habits || {}));
      t('coachClientPreview: carries their Community feed too', pv.community && pv.community.ok === true && pv.community.me.name === 'amy');
      t('coachClientPreview: needs the coach token', B(await M.coachClientPreview({ coachToken: 'x', client: 'amy' })).error === 'unauthorized');
      t('coachClientPreview: unknown client refused', B(await M.coachClientPreview({ coachToken: COACH, client: 'nobody' })).error === 'unknown_client');
    }
    let cgp = B(await M.habitsCoachGet({ coachToken: COACH, client: 'amy' }));
    t('...the coach sees what would show (82 -> 72, 6.5 to go) marked not confirmed', cgp.goal === null && cgp.goalConfirmed === false && cgp.goalPreview && cgp.goalPreview.toGo === 6.5 && cgp.goalRecordTarget === 72, [cgp.goalPreview, cgp.goalConfirmed]);
    B(await M.goalCoachSet({ coachToken: COACH, client: 'amy' }));                       // Save with nothing typed = confirm the record's goal
    r = B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' }));
    t('client read: goal from the roster record (82 -> 72, now 78.5, 6.5 to go, 35%)', r.ok && r.goal && r.goal.start === 82 && r.goal.target === 72 && r.goal.current === 78.5 && r.goal.toGo === 6.5 && r.goal.pct === 35, r.goal);
    t('client read: weeks checked in a row', r.checkinStreak === 2 || r.checkinStreak === 1, r.checkinStreak);
    t('a client with no goal weight gets no goal', B(await M.habitsGet({ token: 'tok-bob', storageKey: 'bob' })).goal === null);
    DB.check_ins.push({ client_key: 'amy', submitted_at: dAgo(0.2), weight_kg: 77.9 });
    r = B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' }));
    t('a newer weight on a weekly check-in is used as "now" (77.9)', r.goal.current === 77.9 && r.goal.toGo === 5.9, r.goal);
    DB.check_ins.pop();
    t('goalCoachSet needs the coach token', B(await M.goalCoachSet({ coachToken: 'tok-amy', client: 'amy', target: 60 })).error === 'unauthorized');
    t('goalCoachSet: silly weight and past date refused', B(await M.goalCoachSet({ coachToken: COACH, client: 'amy', target: 5 })).error === 'bad_target' && B(await M.goalCoachSet({ coachToken: COACH, client: 'amy', date: '2020-01-01' })).error === 'bad_date');
    const by = M.hbAddDays(today, 30);
    r = B(await M.goalCoachSet({ coachToken: COACH, client: 'amy', target: 75, date: by }));
    t('coach sets 75 kg in 30 days: the client now sees that', r.ok && r.goal.target === 75 && r.goal.daysLeft === 30 && r.goal.toGo === 3.5 && B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' })).goal.target === 75, r);
    r = B(await M.goalCoachSet({ coachToken: COACH, client: 'bob', target: 90 }));
    t('a second client is kept beside the first, in one coach row', DB.checkin_drafts.length === 1 && Object.keys(JSON.parse(DB.checkin_drafts[0].draft)).sort().join() === 'amy,bob');
    t('Bob has no start weight and no weigh-in, so still nothing shows', r.goal === null);
    r = B(await M.goalCoachSet({ coachToken: COACH, client: 'amy', off: true }));
    t('hidden: the client gets no goal', r.goal === null && B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' })).goal === null);
    r = B(await M.goalCoachSet({ coachToken: COACH, client: 'amy' }));
    t('saved again with nothing typed: the record goal, confirmed', r.goal.target === 72 && JSON.parse(DB.checkin_drafts[0].draft).amy.ok === true);
    r = B(await M.goalCoachSet({ coachToken: COACH, client: 'amy', clear: true }));
    t('clear: back to not shown, preview still there for the coach', r.goal === null && r.preview.target === 72 && !('amy' in JSON.parse(DB.checkin_drafts[0].draft)));
    t('the dispatch table routes goalCoachSet', SRC.includes("case 'goalCoachSet':"));
  }

  console.log('\n[E] daily check-in: typed answers');
  {
    const { hbClean, hbValue, hbGood, hbShow, hbStats, hbAddDays, HB_LIBRARY } = M;
    const L = (id) => HB_LIBRARY.find((h) => h.id === id);
    t('library: every question is valid as the coach would save it', [HB_LIBRARY.slice(0, 6), HB_LIBRARY.slice(6)].every((part) => !hbClean(part).error && hbClean(part).habits.length === part.length), hbClean(HB_LIBRARY.slice(0, 6)));
    t('value: a tick takes no answer; a yes/no takes yes or no; a choice takes one of its options; a number takes a number', hbValue({ id: 'x', label: 'x', when: 'later' }, undefined) === null && hbValue(L('water'), 'yes') === 'yes' && hbValue(L('water'), 'no') === 'no' && hbValue(L('water'), 'maybe') === undefined &&
      hbValue(L('energy'), 'solid') === 'solid' && hbValue(L('energy'), 'amazing') === undefined && hbValue(L('steps'), '11,348') === '11348' && hbValue(L('steps'), 'lots') === undefined && hbValue(L('steps'), '-5') === undefined && hbValue(L('steps'), '') === undefined);
    t('good: "Not today" / "Off plan" / "Skipped" / under 7 hours do not count as done; the other answers do', hbGood(L('water'), 'no', null) === false && hbGood(L('water'), 'yes', null) === true && hbGood(L('training'), 'skip', null) === false && hbGood(L('training'), 'rest', null) === true &&
      hbGood(L('sleep_h'), '6_7', null) === false && hbGood(L('sleep_h'), '7_8', null) === true && hbGood(L('energy'), 'low', null) === true);
    t('good: steps count against the client\'s own step target; with no target, answering is enough', hbGood(L('steps'), '9000', 10000) === false && hbGood(L('steps'), '10000', 10000) === true && hbGood(L('steps'), '300', null) === true);
    t('good: a row from before typed answers (no value) was a tick, so it still counts', hbGood(L('water'), null, null) === true);
    t('show: the answer in the words on the buttons', hbShow(L('water'), 'no') === 'Not today' && hbShow(L('sleep_h'), '6_7') === '6–7h' && hbShow(L('steps'), '11348') === '11,348' && hbShow({ id: 'x', label: 'x', when: 'later' }, null) === '✓');
    const cl = hbClean([{ label: 'Did you stretch?', when: 'later', type: 'yesno' }, { label: 'Mood', when: 'later', type: 'choice', options: [{ label: 'Flat', good: false }, { label: 'Good' }] }, { label: 'Litres of water', when: 'later', type: 'number', unit: 'L', goal: 3 }]);
    t('hbClean: a yes/no gets Yes / No when the coach gives no wording; choice options get ids; a number keeps its unit and goal', cl.habits[0].yes === 'Yes' && cl.habits[0].no === 'No' && cl.habits[1].options.map((o) => o.v).join() === 'flat,good' && cl.habits[1].options[0].good === false && cl.habits[2].unit === 'L' && cl.habits[2].goal === 3, cl);
    t('hbClean: a choice needs 2 to 6 options and at least one that counts; unknown types are refused', hbClean([{ label: 'a', when: 'later', type: 'choice', options: [{ label: 'x' }] }]).error === 'bad_options' && hbClean([{ label: 'a', when: 'later', type: 'choice', options: [{ label: 'x', good: false }, { label: 'y', good: false }] }]).error === 'bad_options' && hbClean([{ label: 'a', when: 'later', type: 'slider' }]).error === 'bad_type');
    t('goal on a number: 3 L needs 3', hbGood(cl.habits[2], '2.5', null) === false && hbGood(cl.habits[2], '3', null) === true);
    // an answer that is not "done" still keeps the day active and starts the count
    const D0 = '2026-11-26', st = hbStats({ [hbAddDays(D0, -1)]: { ans: { water: 'no' } }, [D0]: { ans: { water: 'yes', nutrition: 'no' }, ticks: ['water'] } }, D0, { habits: [L('water'), L('nutrition')], planned: 4, stepTarget: null });
    t('stats: "Not today" is still an answer: the streak holds (2 days) and habits count from that day (1 done of 4)', st.streak === 2 && st.parts.habits.done === 1 && st.parts.habits.total === 4, st.parts.habits);

    // through the api: answer, change the answer, clear it
    Object.keys(DB).forEach((k) => delete DB[k]);
    DB.client_entitlements = []; DB.clients = [{ id: 'ca', storage_key: 'amy', entitlement_legacy: true }];
    DB.client_sessions = [{ storage_key: 'amy', salt: 's1', token_hash: sha('tok-amy' + 's1'), access_status: 'active' }];
    const today = M.sydneyDate(Date.now()), ans = (o) => M.habitTick(Object.assign({ type: 'habitTick', token: 'tok-amy', storageKey: 'amy', date: today, done: true }, o)).then(B);
    let r = await ans({ habitId: 'water', value: 'no' });
    t('answer "Not today": stored with its value, reported as not good', r.ok && r.value === 'no' && r.good === false && DB.habit_ticks.length === 1 && DB.habit_ticks[0].value === 'no', r);
    r = await ans({ habitId: 'water', value: 'yes' });
    t('changing the answer replaces it (still one row)', r.ok && r.good === true && DB.habit_ticks.length === 1 && DB.habit_ticks[0].value === 'yes');
    r = await ans({ habitId: 'energy', value: 'wired' });
    t('an answer that is not one of the options is refused, nothing written', r.error === 'bad_value' && DB.habit_ticks.length === 1, r);
    r = await ans({ habitId: 'energy' });
    t('a typed question with no answer at all (an old copy of the app) gets bad_habit so that tap is dropped, not retried', r.error === 'bad_habit' && DB.habit_ticks.length === 1, r);
    await ans({ habitId: 'sleep_h', value: '6_7' }); await ans({ habitId: 'steps', value: '4,200' }); await ans({ habitId: 'weigh' });
    await ans({ habitId: 'nutrition', value: 'yes', date: hbAddDays(today, -1) });
    let g = B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' }));
    t('habitsGet: answers come back by day and question; "ticks" lists only the ones that count as done', g.ok && JSON.stringify(g.answers[today]) === JSON.stringify({ weigh: 'yes', sleep_h: '6_7', water: 'yes', steps: '4200' }) && g.ticks[today].join() === 'weigh,water,steps' && g.answers[hbAddDays(today, -1)].nutrition === 'yes', [g.answers[today], g.ticks[today]]);
    t('habitsGet: 7 days can be answered (today and 6 back)', Object.keys(g.answers).length === 7 && g.backDays === 6);
    r = await ans({ habitId: 'sleep_h', done: false });
    t('clearing an answer removes it', r.ok && r.done === false && !DB.habit_ticks.some((x) => x.habit_id === 'sleep_h'));
    DB.workout_log_entries = [{ id: 1, client_key: 'amy', logged_at: new Date().toISOString() }];
    g = B(await M.habitsGet({ token: 'tok-amy', storageKey: 'amy' }));
    t('what the app already knows is sent as "known": a logged workout answers the training question', g.known[today].training === 'Completed' && g.auto[today].includes('training'), g.known[today]);
    DB.habit_ticks.push({ id: 50, client_id: 'ca', client_key: 'amy', local_date: hbAddDays(today, -2), habit_id: 'water', value: 'yes', done_at: new Date().toISOString() });
    const cgE = B(await M.habitsCoachGet({ coachToken: COACH, client: 'amy' }));
    t('coach read carries the question library', cgE.ok && cgE.library.some((h) => h.id === 'supps') && cgE.habits.length === 8);
  }

  console.log('\n[D] structure');
  {
    const body = (fn) => { const i = SRC.indexOf('async function ' + fn + '('); return SRC.slice(i, SRC.indexOf('\n}', i)); };
    for (const fn of ['habitsGet', 'habitTick']) {
      const b = body(fn);
      t(fn + ': verified token, then capability gate', /verifyClientToken\(body\?\.token, body\?\.storageKey\)/.test(b) && /requireCapability\(key, 'view_progress'\)/.test(b));
      t(fn + ': key comes from the verified token, never from body.client', /const key = String\(v\.storageKey\)\.toLowerCase\(\)/.test(b) && !/body\?\.client\b/.test(b));
      t(fn + ': every DB access is scoped to the gated client id', !/\.from\('habit_ticks'\)[^;]*\.eq\('client_key'/.test(b));
    }
    for (const fn of ['habitsCoachGet', 'habitsCoachSet', 'habitScoresGet']) t(fn + ': coach token checked', /hbCoachClient\(body\)|verifyCoachToken\(body\?\.coachToken\)/.test(body(fn)));
    t('dispatch has all five types', ['habitsGet', 'habitTick', 'habitsCoachGet', 'habitsCoachSet', 'habitScoresGet'].every((x) => SRC.includes("case '" + x + "':")));
    t('migration: two new tables, RLS on, grants revoked', /create table if not exists public\.client_habits/.test(MIG) && /create table if not exists public\.habit_ticks/.test(MIG)
      && (MIG.match(/enable row level security/g) || []).length === 2 && (MIG.match(/revoke all on/g) || []).length === 2);
    t('migration: one tick per client/date/habit', /unique \(client_id, local_date, habit_id\)/.test(MIG));
    t('migration: alters nothing that exists', !/alter table public\.(?!client_habits|habit_ticks)/.test(MIG) && !/drop table(?! if exists public\.(habit_ticks|client_habits))/.test(MIG.split('-- ── DOWN')[0]));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
