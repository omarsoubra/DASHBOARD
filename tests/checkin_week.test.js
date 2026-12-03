// CHECK-IN REVIEW: WEEK AT A GLANCE (Omar 2026-12-02). The REAL api source: hbWeekAt (pure maths) and the dispatch /
// auth wiring of checkinWeekGet. Nothing leaves the machine.
// usage: node tests/checkin_week.test.js
'use strict';
const ts = require('typescript');
const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'supabase/functions/api/index.ts'), 'utf8');
const from = SRC.indexOf('const HB_ID_RE'), to = SRC.indexOf('async function hbPlanned');
const wk = SRC.indexOf('const CW_TREND_WEEKS'), wkEnd = SRC.indexOf('async function checkinWeekGet');
if (from < 0 || to < 0 || wk < 0 || wkEnd < 0) throw new Error('locate source');
const js = ts.transpileModule(SRC.slice(from, to) + '\n' + SRC.slice(wk, wkEnd), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const M = new Function(js + '\nreturn { hbWeekAt, hbStats, hbAddDays, cwAttach, cwWeights };')();
let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) pass++; else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -- ' + JSON.stringify(extra) : '')); } };

const END = '2026-11-29';                                  // a Sunday check-in
const d = (n) => M.hbAddDays(END, -n);
const habits = [{ id: 'water', label: 'Water', when: 'morning' }, { id: 'steps', label: 'Steps', when: 'later' }];
const opt = { habits, planned: 4, stepTarget: 10000 };
const days = {};
// this week: 3 workouts, meals on 5 days, steps on 6 days (2 on target), water ticked 4 days
[0, 2, 4].forEach((n) => { (days[d(n)] ??= {}).workout = true; });
[0, 1, 2, 3, 5].forEach((n) => { (days[d(n)] ??= {}).meal = true; });
[[0, 11000], [1, 6700], [2, 500], [3, 900], [4, 90], [6, 12000]].forEach(([n, s]) => { (days[d(n)] ??= {}).steps = s; });
[0, 1, 2, 6].forEach((n) => { ((days[d(n)] ??= {}).ticks ??= []).push('water'); });
// the week before: everything done; three weeks before that: nothing at all; four weeks ago: one workout
for (let n = 7; n < 14; n++) days[d(n)] = { workout: n < 11, meal: true, steps: 10500, ticks: ['water', 'steps'] };
days[d(30)] = { workout: true };
// a day AFTER the check-in must never count towards it
days[M.hbAddDays(END, 1)] = { workout: true, meal: true, steps: 20000, ticks: ['water'] };

const r = M.hbWeekAt(days, END, opt);
t('7 days, oldest first, ending on the check-in day', r.days.length === 7 && r.days[0].day === d(6) && r.days[6].day === END, r.days.map((x) => x.day));
t('workout / meal marks per day', r.days.filter((x) => x.workout).length === 3 && r.days.filter((x) => x.meal).length === 5);
t('steps per day, null when there is no reading', r.days[6].steps === 11000 && r.days[1].steps === null, r.days.map((x) => x.steps));
t('habits per day: water tick + the step target reached counts as the steps habit', r.days[6].hDone === 2 && r.days[6].hTotal === 2 && r.days[5].hDone === 1 && r.days[3].hDone === 0, r.days.map((x) => [x.hDone, x.hTotal]));
t('score + parts are the same maths the client sees (hbStats on that day)', r.score === M.hbStats(days, END, opt).score && r.parts.workouts.done === 3 && r.parts.meals.days === 5 && r.parts.steps.target === 10000, r.parts);
t('the day after the check-in is not counted', r.parts.workouts.done === 3 && r.parts.steps.avg === Math.round((11000 + 6700 + 500 + 900 + 90 + 12000) / 6), r.parts.steps);
t('trend: 5 weekly points, oldest first, the last is this week', r.trend.length === 5 && r.trend[4].end === END && r.trend[4].score === r.score && r.trend[0].end === d(28), r.trend);
t('trend: the week before scored higher (everything done)', r.trend[3].score > r.score && r.trend[3].active === 7, r.trend);
t('trend: a week with nothing logged is flagged (active 0), so the screen can skip it', r.trend[2].active === 0 && r.trend[1].active === 0 && r.trend[0].active === 1, r.trend);
// habits only count from the first tick
const fresh = M.hbWeekAt({ [d(1)]: { ticks: ['water'], meal: true }, [d(5)]: { meal: true } }, END, opt);
t('habits are not counted on days before the first tick', fresh.days.find((x) => x.day === d(5)).hTotal === 0 && fresh.days.find((x) => x.day === d(1)).hTotal === 2 && fresh.days.find((x) => x.day === END).hTotal === 2, fresh.days);
const none = M.hbWeekAt({}, END, { habits, planned: null, stepTarget: null });
t('no data at all: zero score, no steps / habits part, nothing active, default 4 planned', none.score === 0 && none.parts.steps === null && none.parts.habits === null && none.trend.every((x) => x.active === 0) && none.parts.workouts.planned === 4 && none.stepTarget === null, none);
// day by day: one row per habit
const gw = r.grid.find((g) => g.id === 'water'), gs = r.grid.find((g) => g.id === 'steps');
t('grid: one row per habit with its label, 7 days each', r.grid.length === 2 && gw.label === 'Water' && gw.done.length === 7 && gs.done.length === 7, r.grid);
t('grid: water ticked on the days it was ticked (oldest first)', JSON.stringify(gw.done) === JSON.stringify([true, false, false, false, true, true, true]), gw.done);
t('grid: the steps habit is done on days the target was reached, without a tick', JSON.stringify(gs.done) === JSON.stringify([true, false, false, false, false, false, true]), gs.done);
t('grid: days before the first tick are null (not counted), not misses', JSON.stringify(fresh.grid[0].done) === JSON.stringify([null, null, null, null, null, true, false]), fresh.grid[0].done);
t('grid: no habits ticked ever -> every cell null', none.grid.every((g) => g.done.every((x) => x === null)));
// the numbers behind the ticks
const win = M.cwAttach(r.days.map((x) => ({ ...x })), [{ day: d(6), kg: 82.44 }, { day: d(2), kg: '81.9' }, { day: d(2), kg: 81.62 }, { day: d(1), kg: 0 }, { day: d(40), kg: 90 }],
  [{ day: d(6) + 'T00:00:00', sleep_min: 431.6 }, { day: d(0), sleep_min: null }, { day: d(3), sleep_min: 0 }]);
t('weight: the last weigh-in of the day, 1 decimal; none or zero -> null', win[0].kg === 82.4 && win[4].kg === 81.6 && win[5].kg === null && win[6].kg === null, win.map((x) => x.kg));
t('sleep: minutes from Apple Health per day; missing or zero -> null', win[0].sleepMin === 432 && win[6].sleepMin === null && win[3].sleepMin === null, win.map((x) => x.sleepMin));
// wiring
const body = SRC.slice(SRC.indexOf('async function checkinWeekGet'));
t('dispatch has checkinWeekGet', SRC.includes("case 'checkinWeekGet':"));
t('coach token checked before anything is read', /^async function checkinWeekGet\(body: any\) \{\s*const c = await hbCoachClient\(body\); if \(c instanceof Response\) return c;/.test(body));
t('the date is validated and never in the future', /HB_DATE_RE\.test\(end\)/.test(body) && /if \(end > today\) end = today/.test(body));
t('an old check-in says so instead of showing zeros', /available: false/.test(body));
t('weight + sleep are read for this client only', /\.eq\('client_key', c\.key\)/.test(body) && /\.eq\('client_id', c\.id\)/.test(body));
t('read only: no insert / update / upsert / delete', !/\.(insert|update|upsert|delete)\(/.test(body));
// daily check-in answers in the week view (2026-12-04, build 3)
{
  const E = '2026-11-29', day = (n) => M.hbAddDays(E, -n);
  const Q = [{ id: 'weigh', label: 'Weigh in', when: 'morning', type: 'tick' }, { id: 'water', label: 'Water?', when: 'later', type: 'yesno', yes: 'Hit target', no: 'Not today' },
    { id: 'sleep_h', label: 'Sleep?', when: 'morning', type: 'choice', options: [{ v: '6_7', label: '6–7h', good: false }, { v: '7_8', label: '7–8h' }] },
    { id: 'steps', label: 'Steps', when: 'later', type: 'number', unit: 'steps' }, { id: 'training', label: 'Training?', when: 'later', type: 'choice', options: [{ v: 'done', label: 'Completed' }, { v: 'skip', label: 'Skipped', good: false }] }];
  const dd = {
    [day(3)]: { ans: { water: 'no', sleep_h: '6_7' }, ticks: [] },                                              // answered, nothing counts
    [day(2)]: { ans: { water: 'yes', sleep_h: '7_8', steps: '4200' }, ticks: ['water', 'sleep_h'], late: { sleep_h: true }, weigh: true },
    [day(1)]: { ans: { water: 'yes' }, ticks: ['water'], steps: 11348, workout: true },                          // steps from Apple Health, a logged workout
    [E]: {},
  };
  const w = M.hbWeekAt(dd, E, { habits: Q, planned: 4, stepTarget: 10000 }), row = (id) => w.grid.find((g) => g.id === id), at = (n) => w.days.find((d) => d.day === day(n));
  t('answers: each question row carries its type and the answer in words per day', row('water').type === 'yesno' && JSON.stringify(row('water').ans.slice(3)) === JSON.stringify(['Not today', 'Hit target', 'Hit target', '']) && row('sleep_h').ans[3] === '6–7h' && row('sleep_h').ans[4] === '7–8h', row('water'));
  t('answers: done follows the answer ("Not today" and "6–7h" are answered but not done)', JSON.stringify(row('water').done.slice(3)) === JSON.stringify([false, true, true, false]) && row('sleep_h').done[3] === false && row('sleep_h').done[4] === true);
  t('answers: days before they first answered are null (not counted)', row('water').ans[0] === null && row('water').done[0] === null && at(6).hTotal === 0);
  t('answers: a typed number shows as typed; under the step target it does not count', row('steps').ans[4] === '4,200' && row('steps').done[4] === false);
  t('answers: what the app knows fills the answer: Apple Health steps, a logged workout, a weigh-in', row('steps').ans[5] === '11,348' && row('steps').done[5] === true && row('training').ans[5] === 'Completed' && row('training').done[5] === true && row('weigh').ans[4] === 'Logged' && row('weigh').done[4] === true, [row('steps'), row('training'), row('weigh')]);
  t('answers: per day, how many were answered (typed or known) and how many of those were filled in late', at(3).hAns === 2 && at(2).hAns === 4 && at(2).hLate === 1 && at(1).hAns === 3 && at(0).hAns === 0 && at(3).hDone === 0 && at(2).hDone === 3, w.days.map((d) => [d.hAns, d.hDone, d.hLate]));
  t('answers: late flags sit on the question that was filled in late', row('sleep_h').late[4] === true && row('water').late[4] === false);
  t('an answered-but-not-done day still counts as active for the trend', w.trend[w.trend.length - 1].active === 3, w.trend);
}
// weekly weight averages + the series for the chart (2026-12-04)
{
  const E = '2026-11-30', day = (n) => M.hbAddDays(E, -n);
  const rows = [[40, 70], [20, 66.04], [13, 65], [9, 64.6], [8, 64.4], [6, 64], [6, 63.96], [3, 63.5], [0, 63.1], [0, '0'], [2, 'abc'], [-1, 60]].map((x) => ({ day: day(x[0]), kg: x[1] }));
  const w = M.cwWeights(rows, day(34), E);
  t('weights: only days inside the window, oldest first, one per day (the last weigh-in that day), bad values dropped', JSON.stringify(w.series.map((x) => x.kg)) === JSON.stringify([66, 65, 64.6, 64.4, 64, 63.5, 63.1]) && w.series[0].day === day(20), w.series);
  t('weights: this week averages the 7 days to the check-in, the week before the 7 before that', w.avg === 63.5 && w.prevAvg === 64.7 && w.change === -1.2, w);
  const one = M.cwWeights([{ day: day(2), kg: 80 }], day(34), E);
  t('weights: no weigh-in the week before -> no change is claimed', one.avg === 80 && one.prevAvg === null && one.change === null, one);
  const none = M.cwWeights([], day(34), E);
  t('weights: nothing logged -> empty series and nulls', none.series.length === 0 && none.avg === null && none.change === null);
  t('wiring: the week read sends the series, the last Apple Health sync and the score weights', /weight: cwWeights\(weighs, wFrom, end\), healthSyncedAt: sy\.data\?\.received_at \?\? null, weights: HB_WEIGHT/.test(SRC));
}
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
