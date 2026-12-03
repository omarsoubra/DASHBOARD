// COACH SCORECARD (Omar 2026-12-02). The REAL api source: scWeeks / scBuild (pure maths) and the dispatch / auth wiring
// of coachScorecard. Nothing leaves the machine.
// usage: node tests/scorecard.test.js
'use strict';
const ts = require('typescript');
const fs = require('fs');
const path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'supabase/functions/api/index.ts'), 'utf8');
const from = SRC.indexOf('const HB_ID_RE'), to = SRC.indexOf('async function hbPlanned');
const sc = SRC.indexOf('const SC_WEEKS'), scEnd = SRC.indexOf('async function scRosters');
const mo = SRC.indexOf('function scMoney('), moEnd = SRC.indexOf('async function coachScorecard');
if (from < 0 || to < 0 || sc < 0 || scEnd < 0) throw new Error('locate source');
const js = ts.transpileModule(SRC.slice(from, to) + '\n' + SRC.slice(sc, scEnd) + '\n' + SRC.slice(mo, moEnd), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const M = new Function(js + '\nreturn { scMoney, scTrend, scGoal, scWeeks, scBuild, scOnBooks, hbStats, hbAddDays, SC_WEEKS, SC_LEAD };')();
let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) pass++; else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -- ' + JSON.stringify(extra) : '')); } };

// ── weeks ──
const TODAY = '2026-12-02';                                // a Wednesday
const W = M.scWeeks(TODAY);
t('11 weeks: 3 lead-in + 8 shown, oldest first', W.length === 11 && W.filter((w) => w.lead).length === 3 && W.slice(0, 3).every((w) => w.lead) && !W[3].lead);
t('every week starts on a Monday', W.every((w) => new Date(w.start + 'T12:00:00Z').getUTCDay() === 1), W.map((w) => w.start));
t('finished weeks end on the Sunday', W.slice(0, 10).every((w) => w.end === M.hbAddDays(w.start, 6) && !w.partial));
t('this week: starts Monday 30 Nov, ends today, marked partial', W[10].start === '2026-11-30' && W[10].end === TODAY && W[10].partial === true, W[10]);
const sun = M.scWeeks('2026-12-06');
t('on a Sunday this week ends that day', sun[10].start === '2026-11-30' && sun[10].end === '2026-12-06');

// ── on the books: same rule as the dashboard ──
t('on the books: active, onboarding, paused and legacy (no status) count', ['active', 'onboarding', 'paused', undefined].every((s) => M.scOnBooks({ storageKey: 'a', programStatus: s })));
t('archived, completed and revoked do not', !M.scOnBooks({ storageKey: 'a', programStatus: 'archived' }) && !M.scOnBooks({ storageKey: 'a', programStatus: 'completed' }) && !M.scOnBooks({ storageKey: 'a', accessStatus: 'revoked' }) && !M.scOnBooks({}));

// ── build ──
const c = (key, o) => Object.assign({ storageKey: key, displayName: key.toUpperCase(), programStatus: 'active', startDate: '2026-06-01' }, o || {});
const base = [c('amy'), c('ben'), c('cat'), c('dan'), c('test1')];                 // 4 real clients + an internal one
const rosters = W.map(() => base.slice());
// week 4 (2nd shown): eve joins, starting the Monday of week 5. week 6: ben archived. week 7: ben comes back, cat paused.
// week 9: dan's access revoked, fay added but still onboarding. week 10 (this week): gus removed from the roster entirely.
for (let i = 4; i < 11; i++) rosters[i] = rosters[i].concat([c('eve', { startDate: W[5].start })]);
for (let i = 6; i < 7; i++) rosters[i] = rosters[i].map((x) => x.storageKey === 'ben' ? c('ben', { programStatus: 'archived', archiveReason: 'finished, no renewal' }) : x);
for (let i = 7; i < 11; i++) rosters[i] = rosters[i].map((x) => x.storageKey === 'cat' ? c('cat', { programStatus: 'paused' }) : x);
for (let i = 9; i < 11; i++) rosters[i] = rosters[i].map((x) => x.storageKey === 'dan' ? c('dan', { accessStatus: 'revoked', accessRevokedReason: 'stopped paying' }) : x).concat([c('fay', { programStatus: 'onboarding', startDate: '' })]);
rosters[9] = rosters[9].concat([c('gus')]);
rosters[8] = null;                                                                 // no saved roster for that week
const days = {}, checkins = {};
const mark = (k, d, v) => { ((days[k] ??= {})[d] ??= {}); Object.assign(days[k][d], v); };
// last finished week (index 9): amy does everything, eve logs one meal, nobody else logs
for (let n = 0; n < 7; n++) mark('amy', M.hbAddDays(W[9].start, n), { meal: true, workout: n < 4 });
mark('eve', M.hbAddDays(W[9].start, 2), { meal: true });
mark('dan', M.hbAddDays(W[9].start, 2), { meal: true, workout: true });           // revoked: must not count
mark('test1', M.hbAddDays(W[9].start, 1), { meal: true });                         // internal: must not count
checkins.amy = [M.hbAddDays(W[9].start, 6), M.hbAddDays(W[9].start, 5)];           // two in one week still count once
checkins.eve = [M.hbAddDays(W[9].start, -1)];                                      // the Sunday before: belongs to the week before
checkins.test1 = [M.hbAddDays(W[9].start, 3)];
const R = M.scBuild(W, rosters, base.slice(), { days, checkins, opts: { amy: { habits: [], planned: 4, stepTarget: null } } }, new Set(['test1']));
const at = (i) => R[i - 3];                                                         // R holds only the 8 shown weeks
t('8 rows back, one per shown week, oldest first', R.length === 8 && R[0].start === W[3].start && R[7].partial === true);
t('internal accounts are never counted', at(3).active === 4, at(3));
t('a client added to the roster is new that week, by name', at(4).active === 5 && at(4).added.length === 1 && at(4).added[0].name === 'EVE' && at(4).added[0].back === false && at(4).lost.length === 0, at(4));
t('archived = lost that week, with the reason', at(6).active === 4 && at(6).lost.length === 1 && at(6).lost[0].name === 'BEN' && at(6).lost[0].reason === 'finished, no renewal', at(6));
t('brought back = new, marked "back"', at(7).active === 5 && at(7).added.length === 1 && at(7).added[0].name === 'BEN' && at(7).added[0].back === true && at(7).lost.length === 0, at(7));
t('a paused client stays on the books (not lost)', at(7).lost.length === 0 && at(7).active === 5);
t('a week with no saved roster is unknown, never zero', at(8).known === false && at(8).active === null && at(8).added === null && at(8).checkinPct === null, at(8));
t('the week after an unknown week: clients known, new / lost unknown', at(9).known && at(9).active === 6 && at(9).added === null && at(9).lost === null, at(9));
t('removed from the roster = lost (no reason)', at(10).lost.length === 1 && at(10).lost[0].name === 'GUS' && at(10).lost[0].reason === '' && at(10).active === 5, at(10));
// churn: weeks 3..6 -> 1 lost (ben) against the 4 on the books at the end of lead week 2
t('churn over 4 weeks = lost in those weeks / clients when they began', at(6).churn4Pct === 25 && at(5).churn4Pct === 0 && at(3).churn4Pct === 0, [at(3).churn4Pct, at(5).churn4Pct, at(6).churn4Pct]);
t('churn is unknown while any of its 4 weeks is unknown', at(8).churn4Pct === null && at(9).churn4Pct === null && at(10).churn4Pct === null, [at(8).churn4Pct, at(10).churn4Pct]);
// engagement, week 9: on the books = amy, ben, cat(paused), eve, fay(onboarding), gus ; dan revoked
t('due = coached the whole week: not paused, not onboarding, not revoked', at(9).due === 4, at(9));
t('check-ins: one per client per week, only dates inside the week', at(9).checkins === 1 && at(9).checkinPct === 25, at(9));
const amyScore = M.hbStats(days.amy, W[9].end, { habits: [], planned: 4, stepTarget: null }).score;
t('on track = the client score at the end of the week, 70 or more', amyScore === 100 && at(9).onTrack === 1 && at(9).onTrackPct === 25, [amyScore, at(9)]);
t('average score is over everyone due (silent clients score 0)', at(9).avgScore === Math.round((100 + M.hbStats(days.eve, W[9].end, { habits: [], planned: null, stepTarget: null }).score) / 4), at(9).avgScore);
t('logged nothing: names, sorted; one meal is enough to be off the list', JSON.stringify(at(9).quiet) === JSON.stringify(['BEN', 'GUS']), at(9).quiet);
t('a client who starts mid-week is not due that week, but is the next', at(4).due === 4 && at(5).due === 5, [at(4).due, at(5).due]);
t('nobody due: counts stay unknown rather than dividing by zero', M.scBuild(W, W.map(() => [c('x', { programStatus: 'paused' })]), [], { days: {}, checkins: {}, opts: {} }, new Set())[7].checkinPct === null);
const empty = M.scBuild(W, W.map(() => null), null, { days: {}, checkins: {}, opts: {} }, new Set());
t('no roster history at all: 8 unknown weeks, no crash', empty.length === 8 && empty.every((w) => !w.known && w.active === null));

// ── wiring ──
const body = SRC.slice(SRC.indexOf('async function coachScorecard'));
const ros = SRC.slice(SRC.indexOf('async function scRosters'), SRC.indexOf('async function coachScorecard'));
t('dispatch has coachScorecard', SRC.includes("case 'coachScorecard':"));
t('coach token checked before anything is read', /^async function coachScorecard\(body: any\) \{\s*if \(!verifyCoachToken\(body\?\.coachToken\)\) return err\('unauthorized'\);/.test(body));
t('read only: no insert / update / upsert / delete', !/\.(insert|update|upsert|delete)\(/.test(body) && !/\.(insert|update|upsert|delete)\(/.test(ros));
t('history comes from saved rosters; a save far smaller than today is ignored (wiped browser)', /roster_snapshots/.test(ros) && /gte\('client_count', min\)/.test(ros) && /SC_MIN_SHARE/.test(ros));
t('internal accounts are hidden', /is_internal === true/.test(body));
t('goals are saved with the coach rules, within bounds', /goalActive: \[0, 500\], goalNewWeek: \[0, 50\], goalChurn4Pct: \[0, 50\], goalCheckinPct: \[0, 100\], goalOnTrackPct: \[0, 100\]/.test(SRC));
// ── results: on track for their goal, from the 4-week weight trend (2026-12-04) ──
{
  const E = '2026-11-29', day = (n) => M.hbAddDays(E, -n);
  const ser = (pairs) => pairs.map((x) => ({ day: day(x[0]), kg: x[1] }));
  t('goal: lose / gain from start and goal weight; no goal when they are missing or within 0.5 kg', M.scGoal({ startWeight: 90, goalWeight: 80 }) === 'lose' && M.scGoal({ startWeight: 67, goalWeight: 72 }) === 'gain' && M.scGoal({ startWeight: 80, goalWeight: 80.3 }) === null && M.scGoal({ startWeight: 80 }) === null && M.scGoal({}) === null);
  const down = M.scTrend(ser([[27, 90], [20, 89.5], [13, 89], [6, 88.5], [0, 88.07]]), E);
  t('trend: least-squares slope in kg a week over the 28 days (about half a kilo down), with the last 7 days\' average', down && down.n === 5 && Math.abs(down.perWeek + 0.5) < 0.03 && down.last7 === 88.3, down);
  t('trend: fewer than 4 weigh-in days -> not assessed', M.scTrend(ser([[20, 90], [10, 89.5], [0, 89]]), E) === null);
  t('trend: 4 weigh-ins but all inside 2 weeks -> not assessed', M.scTrend(ser([[9, 90], [6, 89.8], [3, 89.6], [0, 89.5]]), E) === null);
  t('trend: weigh-ins outside the 28 days or after the date are ignored; two on a day count once (the later)', (function () { const x = M.scTrend(ser([[40, 99], [27, 90], [27, 90.2], [14, 89.6], [7, 89.3], [0, 89], [-2, 70]]), E); return x && x.n === 4 && x.perWeek < 0; })());
  t('trend: nonsense values are dropped', M.scTrend(ser([[27, 0], [20, 'x'], [13, 5], [6, 900], [0, 88]]), E) === null);
  // in a build: amy losing (on track), ben flat (off), cat gaining but wants to lose (off), dan at goal, eve too few weigh-ins, fay no goal
  const cl = (key, o) => Object.assign({ storageKey: key, displayName: key[0].toUpperCase() + key.slice(1), programStatus: 'active', startDate: '2026-06-01' }, o || {});
  const ros = W.map(() => [cl('amy', { startWeight: 90, goalWeight: 80 }), cl('ben', { startWeight: 90, goalWeight: 80 }), cl('cat', { startWeight: 70, goalWeight: 65 }), cl('dan', { startWeight: 85, goalWeight: 80 }),
    cl('eve', { startWeight: 60, goalWeight: 55 }), cl('fay', {}), cl('gil', { startWeight: 67, goalWeight: 72 })]);
  const e9 = W[9].end, d9 = (n) => M.hbAddDays(e9, -n), s9 = (pairs) => pairs.map((x) => ({ day: d9(x[0]), kg: x[1] }));
  const weights = { amy: s9([[27, 88], [20, 87.5], [13, 87], [6, 86.5], [0, 86]]), ben: s9([[27, 88], [20, 88.05], [13, 87.95], [6, 88], [0, 88]]), cat: s9([[27, 68], [20, 68.3], [13, 68.6], [0, 69]]),
    dan: s9([[27, 80.2], [20, 80.1], [13, 80], [6, 79.9], [0, 79.9]]), eve: s9([[3, 59], [0, 58.8]]), gil: s9([[27, 68], [18, 68.4], [9, 68.9], [0, 69.4]]) };
  const B = M.scBuild(W, ros, ros[0], { days: {}, checkins: {}, opts: {}, weights, stallKg14: 0.3 }, new Set());
  const res = B[9 - 3].results;
  t('results: 5 assessed, 3 on track (60%)', res && res.assessed === 5 && res.on === 3 && res.pct === 60, res);
  t('results: on track = moving toward the goal faster than the stalled rule, or already at the goal weight', JSON.stringify(res.onList.map((x) => x.name)) === JSON.stringify(['Amy', 'Dan', 'Gil']) && res.onList[1].atGoal === true && res.onList[0].atGoal === false && res.onList[2].goal === 'gain', res.onList);
  t('results: off track = flat, or moving the wrong way, each with its trend', JSON.stringify(res.off.map((x) => x.name)) === JSON.stringify(['Ben', 'Cat']) && Math.abs(res.off[0].perWeek) < 0.05 && res.off[1].perWeek > 0 && res.off[1].goal === 'lose', res.off);
  t('results: too few weigh-ins and no goal weight are listed apart, never counted as off track', JSON.stringify(res.noData) === JSON.stringify(['Eve']) && JSON.stringify(res.noGoal) === JSON.stringify(['Fay']) && res.stallPerWeek === 0.15, res);
  const strict = M.scBuild(W, ros, ros[0], { days: {}, checkins: {}, opts: {}, weights, stallKg14: 1.4 }, new Set())[9 - 3].results;
  t('results: the line is the coach\'s own "stalled" rule (a stricter rule puts fewer on track)', strict.on === 1 && strict.onList[0].name === 'Dan' && strict.stallPerWeek === 0.7, strict);
  t('results: without weigh-in data the row is unknown, not 0%', M.scBuild(W, ros, ros[0], { days: {}, checkins: {}, opts: {} }, new Set())[9 - 3].results === null);
  const none = M.scBuild(W, ros, ros[0], { days: {}, checkins: {}, opts: {}, weights: {}, stallKg14: 0.3 }, new Set())[9 - 3].results;
  t('results: nobody assessable -> no percentage, everyone under "not enough data"', none.assessed === 0 && none.pct === null && none.noData.length === 6, none);
  t('wiring: weigh-ins come from the weigh-in log and check-ins, and the stalled rule from the saved coach rules', /from\('weight_logs'\)\.select\('client_key, logged_at, weight_kg'\)/.test(body) && /from\('check_ins'\)\.select\('client_key, submitted_at, weight_kg'\)/.test(body) && /stallKg14\)/.test(body) && /scBuild\(weeks, rosters\.slice\(1\), rosters\[0\], \{ days, checkins, opts, weights, stallKg14 \}, hidden\)/.test(body));
}
// ── money from Newie ──
{
  const wk = [{ start: '2026-11-16', end: '2026-11-22' }, { start: '2026-11-23', end: '2026-11-29' }, { start: '2026-11-30', end: '2026-12-06' }];
  const ev = (day, event, amount, who, name) => ({ day, event, amount, who, name: name || who });
  const E = [ev('2026-11-25', 'payment.paid', 99, 'amy', 'Amy A'), ev('2026-11-25', 'purchase.created', 99, 'amy'), ev('2026-11-26', 'subscription.renewed', 99, 'amy'),
    ev('2026-11-27', 'payment.paid', 120.5, 'bob', 'Bob B'), ev('2026-11-28', 'payment.paid', 99, 'amy'), ev('2026-11-28', 'payment.created', 500, 'cat'),
    ev('2026-11-29', 'payment.overdue', 80, 'dan', 'Dan D'), ev('2026-11-29', 'payment.uncollectible', 80, 'dan', 'Dan D'), ev('2026-11-29', 'payment.overdue', 60, 'x@y.com', 'x@y.com'),
    ev('2026-12-01', 'paid_payment', 75, 'eve'), ev('2026-12-01', 'payment.paid', null, 'fay'), ev('2026-12-02', 'payment.voided', 40, 'gus')];
  const m = M.scMoney(wk, E, '2026-11-25');
  t('money: a week that ended before Newie was connected is unknown, not $0', m[0] === null);
  t('money: cash adds only "payment paid" amounts (the purchase / renewal events for the same payment are not added again)', m[1].cash === 318.5, m[1]);
  t('money: clients who paid are counted once each', m[1].payers === 2);
  t('money: failed = overdue / uncollectible, one line per client, by name; an unmatched email still shows', JSON.stringify(m[1].failed) === JSON.stringify(['Dan D', 'x@y.com']), m[1].failed);
  t('money: the connect week says the day it starts from; later weeks do not', m[1].since === '2026-11-25' && m[2].since === null);
  t('money: old-style event names count too; a paid event with no amount counts the payer but adds $0; voided is not a failure', m[2].cash === 75 && m[2].payers === 2 && m[2].failed.length === 0, m[2]);
  t('money: no events ever -> every week unknown', M.scMoney(wk, [], null).every((x) => x === null));
  t('money: a Newie problem cannot break the scorecard (wrapped, weeks still returned)', /try \{[\s\S]*newie_events[\s\S]*\} catch \(_\) \{ out\.forEach/.test(body));
}
const DASH = fs.readFileSync(path.join(__dirname, '..', 'coach_dashboard.html'), 'utf8');
t('the dashboard uses the same goal bounds as the api', /goalActive: \[0, 500\], goalNewWeek: \[0, 50\], goalChurn4Pct: \[0, 50\], goalCheckinPct: \[0, 100\], goalOnTrackPct: \[0, 100\] \};/.test(DASH));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
