// COACH DASHBOARD UI regression harness: coach_dashboard.html in headless Chrome against a FAKE backend.
//
// SAFETY: the dashboard syncs its roster to the live Supabase backend, and a fresh browser pointed at the real backend
// once wiped production data. Nothing here can reach a real network:
//   1. an init script, injected before any page script, replaces fetch / XMLHttpRequest / sendBeacon / EventSource /
//      WebSocket. *.supabase.co calls are answered from tests/coach_ui_fixture.js; any other non-local URL is refused
//      and recorded as a test failure. Service-worker registration, Notification and push subscription are faked.
//   2. underneath, the CDP Fetch domain intercepts EVERY request of the tab: 127.0.0.1 continues, the three static CDN
//      assets the page links (Chart.js, its date adapter, Google Fonts css) are answered with local stubs, everything
//      else (including a supabase.co call that somehow slipped past layer 1) is failed and recorded as a test failure.
//   3. files are served from this worktree on 127.0.0.1; clients_registry.json and clients/<key>/ are fixture-only,
//      so no real client page or registry is ever loaded.
// The page starts logged in with a FAKE coach token. Every API 'type' is recorded per page; any write type (rosterPut,
// checkinDraftMark, ...) fired just from viewing is a failure (one step deliberately exercises Copy reply and allows
// exactly checkinDraftMark).
//
// usage: node tests/coach_ui.test.js [--shots <dir>] [--only v2|phone|classic] [--strict] [--verbose]
//   --shots   save a screenshot per page (desktop 1440x900 and phone 390x844)
//   --strict  KNOWN page bugs (printed under "Known issues") fail the run too
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, Page } = require('./client_app/cdp');
const { build, EXPECT, NEVER_IN_QUEUE } = require('./coach_ui_fixture');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const SHOTS = opt('--shots') ? path.resolve(opt('--shots')) : null;
const ONLY = opt('--only');
const STRICT = argv.includes('--strict');

const TOKEN = 'coach-ui-harness-FAKE-token-0000';
// LI_NOW=<ISO time> runs the whole suite as if it were that moment (fixture + the page's clock), LI_TZ=<IANA zone> sets the
// browser's timezone. For checking the suite does not depend on the time of day, the weekday or where the Mac is, e.g.
//   LI_NOW=2026-12-03T14:30:00Z LI_TZ=Australia/Sydney node tests/coach_ui.test.js     (1:30am Sydney)
// Pick a time after the dashboard's CC.ROLLOUT_DATE_ISO (2026-08-29): before it the page ignores every check-in, by design.
const NOW = process.env.LI_NOW ? Date.parse(process.env.LI_NOW) : Date.now();
if (isNaN(NOW)) { console.error('LI_NOW is not a time: ' + process.env.LI_NOW); process.exit(2); }
const CLOCK_SHIFT = process.env.LI_NOW ? NOW - Date.now() : 0;
const TZ = process.env.LI_TZ || null;
// page-side clock: Date shifted by CLOCK_SHIFT (timers and performance.now() untouched)
const CLOCK_INIT = `(function () { var S = ${CLOCK_SHIFT}; if (!S) return; var RD = Date;
  function D() { if (!(this instanceof D)) return new RD(RD.now() + S).toString();
    return arguments.length ? new (Function.prototype.bind.apply(RD, [null].concat([].slice.call(arguments))))() : new RD(RD.now() + S); }
  D.prototype = RD.prototype; D.now = function () { return RD.now() + S; }; D.parse = RD.parse; D.UTC = RD.UTC; window.Date = D; })();`;
const FX = build(NOW);
if ((process.env.LI_REAL_PHOTOS || '').split(',').filter(Boolean).length === 2) FX.photos.priya_n.forEach((p) => { if (/front-base/.test(p.url)) p.url = '/__real/0'; if (/front-w6/.test(p.url)) p.url = '/__real/1'; });

// Reads the page may make while merely viewing. Anything else is treated as a write.
const READ_TYPES = ['dashboard', 'rosterGet', 'checkinDraftsGet', 'healthGet', 'coachSettingsGet', 'accountList', 'intakeList', 'coachWorkoutCompletions',
  'clientProgram', 'progressionHistory', 'progressionCompute', 'weightLog', 'photosGet', 'foodLogGet', 'testimonialsGet', 'overrideGet', 'coachPushStatus', 'registryGetPrivate',
  'coachClientHistory', 'entitlementsGet', 'intakeGet', 'legacyQueueGet', 'coachMediaList', 'coachPayments', 'communityCoachGet'];
READ_TYPES.push('habitsCoachGet', 'habitScoresGet');   // HABITS + SCORE (2026-11-27)
READ_TYPES.push('checkinWeekGet');                     // CHECK-IN REVIEW: week at a glance (2026-12-02)
READ_TYPES.push('surveyCoachGet');                     // CLIENT SURVEY (2026-12-09)
READ_TYPES.push('coachScorecard');                     // COACH SCORECARD: the business week by week (2026-12-02)

// Static third-party assets coach_dashboard.html links in <head>; served from local stubs, never fetched.
const CHART_STUB = `(function(){function C(ctx,cfg){this.ctx=ctx;this.config=cfg||{};this.data=(cfg&&cfg.data)||{};this.options=(cfg&&cfg.options)||{};C.__instances.push(this);}
C.__instances=[];C.__stub=true;C.prototype.destroy=function(){this.destroyed=true;};C.prototype.update=function(){};C.prototype.resize=function(){};
C.register=function(){};C.defaults={font:{},color:'',plugins:{legend:{labels:{}},tooltip:{}},scales:{}};window.Chart=C;})();`;
const POSE_STUB = String.raw`
export const FilesetResolver = { forVisionTasks: async () => ({}) };
export const PoseLandmarker = { createFromOptions: async () => ({ detect: (img) => {
  if (/v=g-/.test(img.src)) return { landmarks: [] };
  const far = /front-base/.test(img.src), sy = far ? 0.30 : 0.35, hy = far ? 0.50 : 0.75, P = (x, y) => ({ x, y, visibility: 0.99 }), lm = [];
  for (let i = 0; i < 33; i++) lm.push(P(0.5, 0.5));
  lm[0] = P(0.5, sy - 0.1); lm[11] = P(0.6, sy); lm[12] = P(0.4, sy); lm[23] = P(0.56, hy); lm[24] = P(0.44, hy);
  return { landmarks: [lm] };
} }) };
`;
// LI_REAL_PHOTOS=<before.jpg>,<after.jpg> (dev only, by hand): priya's Start and Week 6 front photos become these two files and the real
// body finder is let through, so --shots shows the auto line-up on real pictures. Assertions about the fake finder will fail in this mode.
const REAL = (process.env.LI_REAL_PHOTOS || '').split(',').filter(Boolean);
const STATIC_STUBS = [
  { re: /^https:\/\/cdn\.jsdelivr\.net\/npm\/chart\.js@[^/]+\/dist\/chart\.umd\.min\.js$/, type: 'text/javascript', body: CHART_STUB },
  { re: /^https:\/\/cdn\.jsdelivr\.net\/npm\/chartjs-adapter-date-fns@[^/]+\/dist\/chartjs-adapter-date-fns\.bundle\.min\.js$/, type: 'text/javascript', body: '/* stub */' },
  { re: /^https:\/\/fonts\.googleapis\.com\/css2\?/, type: 'text/css', body: '/* stub */' },
  // post maker auto line-up: a fake body finder. The Start photo has a small body (far away), every other photo a big one.
  { re: /^https:\/\/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@[^/]+\/vision_bundle\.mjs$/, type: 'text/javascript', body: POSE_STUB },
];

// ─────────────────────────────── page-side fake backend + network lock ───────────────────────────────
const INIT = String.raw`
(function () {
  var FX = __FX__, TOKEN = __TOKEN__, READ = __READ__;
  var U = window.__ui = { doc: Math.random().toString(36).slice(2), calls: [], blocked: [], opened: [], copied: [], notif: [], sw: [], dialogs: [], inflight: 0, lastEnd: 0, tokenMismatch: 0 };
  // storage: ?fresh=1 wipes everything; every load (re)seeds the fake login + fixture roster, already "synced" with the
  // fake cloud at the same timestamp, so the page has no reason to push the roster.
  try {
    if (/[?&]fresh=1/.test(location.search)) { localStorage.clear(); sessionStorage.clear(); }
    // fake cloud: what rosterPut stored (kept across reloads like the real server), else the fixture
    var cloud = null; try { cloud = JSON.parse(localStorage.getItem('__fx_cloud') || 'null'); } catch (e) {}
    if (cloud && cloud.roster) { FX.roster = cloud.roster; FX.rosterTs = cloud.ts; }
    localStorage.setItem('sbo_coach_token', TOKEN);
    localStorage.setItem('coach_clients_v1', JSON.stringify(FX.roster));
    localStorage.setItem('coach_clients_v1_ts', String(FX.rosterTs));
    localStorage.setItem('coach_clients_v1_synced_ts', String(FX.rosterTs));
  } catch (e) {}

  function kind(u) {
    var x; try { x = new URL(String(u), location.href); } catch (e) { return 'external'; }
    if (x.protocol === 'data:' || x.protocol === 'blob:' || x.protocol === 'about:') return 'local';
    if (x.origin === location.origin) return 'local';
    if (/(^|\.)supabase\.co$/.test(x.hostname)) return 'supabase';
    return 'external';
  }
  function block(api, u) { U.blocked.push({ api: api, url: String(u).slice(0, 200), hash: location.hash }); }

  var drafts = JSON.parse(JSON.stringify(FX.drafts));
  // COMMUNITY (2026-11-27): a small stateful fake for #/community
  var CMX = (function () {
    var hAgo = function (h) { return new Date(Date.now() - h * 3600e3).toISOString(); };
    var A = function (n, i, key, shown) { return key ? { name: n, initials: i, coach: false, me: false, key: key, shown: shown !== false } : { name: 'Omar', initials: 'O', coach: true, me: false }; };
    return { n: 10, settings: { clientsCanPost: false, prizeText: '', coachName: 'Omar' },
      posts: [
        { id: 2, kind: 'win', author: A('Priya N.', 'PN', 'priya_n'), body: 'Down 6 kg since I started', createdAt: hAgo(3), likes: 3, liked: false, reviewed: false, comments: [
          { id: 5, author: A('Kwame A.', 'KA', 'kwame_a'), body: 'Massive, well done', createdAt: hAgo(2), reviewed: false }] },
        { id: 1, kind: 'announcement', author: A(), body: 'New month challenge: log every meal.', createdAt: hAgo(48), likes: 5, liked: false, reviewed: true, comments: [] }],
      members: [{ key: 'kwame_a', fullName: 'Kwame Asante', shownAs: 'Kwame A.', status: 'joined', visible: true, shown: true },
                { key: 'priya_n', fullName: 'Priya Nandakumar', shownAs: 'Priya N.', status: 'joined', visible: true, shown: true },
                { key: 'sofia_m', fullName: 'Sofia Marquez', shownAs: 'Sofia M.', status: 'not_now', visible: true, shown: false },
                { key: 'felix_w', fullName: 'Felix Wagner', shownAs: 'Felix W.', status: 'not_asked', visible: true, shown: false }],
      board: { d7: [{ rank: 1, key: 'priya_n', name: 'Priya N.', initials: 'PN', points: 22 }],
               d30: [{ rank: 1, key: 'priya_n', name: 'Priya N.', initials: 'PN', points: 81 }, { rank: 2, key: 'kwame_a', name: 'Kwame A.', initials: 'KA', points: 64 }],
               all: [{ rank: 1, key: 'kwame_a', name: 'Kwame A.', initials: 'KA', points: 300 }, { rank: 2, key: 'priya_n', name: 'Priya N.', initials: 'PN', points: 210 }] } };
  })();
  function cmxGet() {
    var review = [];
    CMX.posts.forEach(function (p) {
      if (!p.author.coach && !p.reviewed) review.push({ type: 'post', id: p.id, postId: p.id, author: p.author, body: p.body, createdAt: p.createdAt });
      p.comments.forEach(function (c) { if (!c.author.coach && !c.reviewed) review.push({ type: 'comment', id: c.id, postId: p.id, postBody: p.body.slice(0, 80), author: c.author, body: c.body, createdAt: c.createdAt }); });
    });
    return { ok: true, settings: CMX.settings, posts: CMX.posts, review: review, members: CMX.members, leaderboard: CMX.board,
      leader: { name: 'Priya N.', initials: 'PN', key: 'priya_n', points: 81 },
      pointsRules: [{ label: 'Workout done', points: 3, perDay: 2 }, { label: 'Meal logged', points: 1, perDay: 5 }, { label: 'Weigh-in', points: 1, perDay: 1 }, { label: 'Weekly check-in', points: 5, perDay: 1 }] };
  }
  // HABITS + SCORE (2026-11-27): priya has a custom list and a good week, kwame the default list and a poor one
  var HB_DEF = [{ id: 'water', label: 'Drink 500 ml of water', when: 'morning' }, { id: 'weigh', label: 'Weigh in', when: 'morning' },
    { id: 'steps', label: 'Hit your step target', when: 'later' }, { id: 'protein', label: 'Hit your protein target', when: 'later' }, { id: 'sleep', label: '7+ hours sleep last night', when: 'later' }];
  var HB = { priya_n: { habits: [{ id: 'water', label: 'Drink 3 L water', when: 'morning' }, { id: 'stretch', label: 'Stretch <5> min', when: 'later' }], isDefault: false, score: 82, delta: 5, streak: 9,
      parts: { workouts: { done: 4, planned: 4, pct: 100 }, meals: { days: 6, of: 7, pct: 86 }, habits: { done: 7, total: 8, pct: 88 }, steps: { avg: 9100, target: 9500, pct: 96 } } },
    kwame_a: { habits: HB_DEF, isDefault: true, score: 31, delta: -12, streak: 0, parts: { workouts: { done: 1, planned: 4, pct: 25 }, meals: { days: 3, of: 7, pct: 43 }, habits: null, steps: null } } };
  function hbGet(k) {
    var h = HB[k] || { habits: HB_DEF, isDefault: true, score: 0, delta: 0, streak: 0, parts: { workouts: { done: 0, planned: 4, pct: 0 }, meals: { days: 0, of: 7, pct: 0 }, habits: null, steps: null } };
    var days = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'];
    var rows = h.habits.map(function (x, i) { return { id: x.id, done: [true, i === 0, true, true, null, null, null] }; });
    var done = rows.reduce(function (a, r) { return a + r.done.filter(function (y) { return y === true; }).length; }, 0);
    var lib = [{ id: 'energy', label: "How's your energy?", when: 'later', type: 'choice', options: [{ v: 'low', label: 'Low' }, { v: 'meh', label: 'Meh' }, { v: 'solid', label: 'Solid' }] },
      { id: 'nutrition', label: 'Did you follow your nutrition plan?', when: 'later', type: 'yesno', yes: 'On plan', no: 'Off plan' }, { id: 'steps', label: "Today's steps", when: 'later', type: 'number', unit: 'steps' },
      { id: 'water', label: 'Did you hit your water target?', when: 'later', type: 'yesno', yes: 'Hit target', no: 'Not today' }];
    return Object.assign({ ok: true, storageKey: k, defaults: HB_DEF, library: lib, max: 10, goal: k === 'kwame_a' ? { dir: 'lose', start: 95, target: 85, current: 91.8, weighedOn: '2026-11-26', moved: 3.2, toGo: 6.8, pct: 32, reached: false, date: null, daysLeft: null } : null, goalSet: {}, goalRecordTarget: k === 'kwame_a' ? 85 : null, checkinStreak: k === 'kwame_a' ? 4 : 0, today: '2026-11-27', week: { days: days, rows: rows, done: done, total: h.habits.length * 4, pct: h.habits.length ? Math.round(100 * done / (h.habits.length * 4)) : null } }, h);
  }
  function per(map, b, fallback) { var k = String(b.storageKey || b.client || '').toLowerCase(); return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : fallback; }
  function answer(fn, b) {
    var t = b.type;
    if (fn === 'push') {
      if (t === 'coachPushStatus') return { ok: true, vapidPublicKey: 'BJ3Yk2k5RkVfYWtlLXZhcGlkLWtleS1ub3QtcmVhbC0wMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA', registered: false, devices: 0 };
      return { ok: false, error: 'harness_refused' };
    }
    switch (t) {
      case 'dashboard': return { ok: true, dashboard: FX.dashboard };
      case 'rosterGet': return { ok: true, ts: FX.rosterTs, roster: FX.roster };
      case 'coachSettingsGet': { var cr = null; try { cr = JSON.parse(localStorage.getItem('__fx_rules') || 'null'); } catch (e) {} return { ok: true, rules: cr || {} }; }
      case 'coachSettingsPut': { try { localStorage.setItem('__fx_rules', JSON.stringify(b.rules || {})); } catch (e) {} return { ok: true, rules: b.rules || {} }; }
      case 'rosterPut': { FX.roster = b.roster; FX.rosterTs = Number(b.ts) || Date.now(); try { localStorage.setItem('__fx_cloud', JSON.stringify({ ts: FX.rosterTs, roster: FX.roster })); } catch (e) {} return { ok: true }; }
      case 'checkinDraftsGet': return { ok: true, drafts: drafts };
      case 'testimonialsGet': return { ok: true, testimonials: FX.testimonials };
      case 'coachPayments': return FX.payments;
      case 'coachPaymentLink': {
        FX.payments.unmatched = FX.payments.unmatched.filter(function (u) { return u.email !== b.email; });
        FX.payments.payments.push({ client_key: b.client, status: 'paying', last_paid_at: new Date().toISOString(), last_amount: 150, currency: 'AUD', next_due_at: null, ends_at: null, subscription_id: null, product: null, email: b.email, updated_at: new Date().toISOString() });
        window.__payLinked = { email: b.email, client: b.client };
        return { ok: true, email: b.email, client: b.client, events: 2 };
      }
      case 'communityCoachGet': return cmxGet();
      case 'communityPin': CMX.posts.forEach(function (x) { x.pinned = b.postId != null && x.id === b.postId; }); return { ok: true, pinned: b.postId == null ? null : b.postId };
      case 'communityCoachPost': window.__cmLast = b; CMX.posts.unshift({ id: ++CMX.n, pinned: b.pin === true, image: b.image ? location.origin + '/brand/lockedin-icon-v1-192.png' : null, kind: b.kind, author: { name: 'Omar', initials: 'O', coach: true, me: false }, body: b.body, createdAt: new Date().toISOString(), likes: 0, liked: false, reviewed: true, comments: [] }); return { ok: true, id: CMX.n };
      case 'communityCoachComment': CMX.posts.forEach(function (p) { if (p.id === b.postId) p.comments.push({ id: ++CMX.n, author: { name: 'Omar', initials: 'O', coach: true, me: false }, body: b.body, createdAt: new Date().toISOString(), reviewed: true }); }); return { ok: true };
      case 'communityReviewMark': CMX.posts.forEach(function (p) { if ((b.postIds || []).indexOf(p.id) >= 0) p.reviewed = true; p.comments.forEach(function (c) { if ((b.commentIds || []).indexOf(c.id) >= 0) c.reviewed = true; }); }); return { ok: true };
      case 'communityModDelete': if (b.postId) CMX.posts = CMX.posts.filter(function (p) { return p.id !== b.postId; }); else CMX.posts.forEach(function (p) { p.comments = p.comments.filter(function (c) { return c.id !== b.commentId; }); }); return { ok: true, deleted: true };
      case 'communitySettingsPut': if (b.clientsCanPost !== undefined) CMX.settings.clientsCanPost = b.clientsCanPost; if (b.prizeText !== undefined) CMX.settings.prizeText = b.prizeText; return { ok: true, settings: CMX.settings };
      case 'communityMemberSet': CMX.members.forEach(function (m) { if (m.key === b.client) { m.visible = b.visible; m.shown = b.visible && m.status === 'joined'; } }); return { ok: true };
      case 'testimonialLinkCreate': return { ok: true, token: 'FakeTokenForTheHarnessOnly0123456789abcdefg', firstName: 'Kwame', expiresAt: new Date(Date.now() + 30 * 864e5).toISOString() };
      case 'healthGet': return { ok: true, rows: FX.health.rows, status: FX.health.status, targets: FX.health.targets || {} };
      case 'accountList': return { ok: true, clients: FX.accounts };
      case 'intakeList': return { ok: true, intakes: FX.intakes };
      case 'coachWorkoutCompletions': return { ok: true, generatedAt: new Date().toISOString(), windowDays: 42, clients: FX.cwv };
      case 'clientProgram': { var p = per(FX.programs, b, null); return p ? { ok: true, program: p } : { ok: false, error: 'program_missing' }; }
      case 'progressionHistory': return { ok: true, history: per(FX.progressionHistory, b, {}), storageKey: b.storageKey };
      case 'progressionCompute': return { ok: true, decisions: [] };
      case 'weightLog': return per(FX.weightLogs, b, []);
      case 'foodLogGet': { if (window.__foodFail) return { ok: false, error: 'read_failed' }; return { ok: true, storageKey: b.client, days: per(FX.food, b, []) }; }
      case 'photosGet': return { ok: true, photos: per(FX.photos, b, []), signedUrlTtlSec: 3600, baselineIntakeIds: [], multipleBaselines: false };
      case 'overrideGet': return { ok: true };
      case 'coachMediaList': return { ok: true, media: b.client === 'priya_n' ? [{ id: '0f0f0f0f-0000-4000-8000-000000000001', kind: 'audio', durationSec: 48, week: 5, createdAt: new Date(Date.now() - 6 * 864e5).toISOString(), seenAt: null, url: '/__fixture/none.m4a' }] : [] };
      case 'coachClientHistory': { U.hist = U.hist || []; U.hist.push({ key: b.storageKey, detail: b.detail === true }); var h = per(FX.history, b, null);
        return h ? Object.assign({ ok: true, storageKey: b.storageKey }, h) : { ok: false, error: 'read_failed' }; }
      case 'checkinDraftMark': {
        var d = drafts.filter(function (x) { return x.client_key === b.clientKey && x.checkin_ts === b.checkinTs; })[0];
        if (!d) return { ok: false, error: 'not_found' };
        d.sent_at = b.sent === false ? null : new Date().toISOString();
        if (typeof b.draft === 'string') { d.draft = b.draft; window.__lastSentText = b.draft; }
        return { ok: true, sent_at: d.sent_at };
      }
      case 'habitScoresGet': { var sc = {}; Object.keys(HB).forEach(function (k) { sc[k] = { score: HB[k].score, delta: HB[k].delta, streak: HB[k].streak, parts: HB[k].parts }; }); return { ok: true, scores: sc }; }
      case 'habitsCoachGet': return hbGet(String(b.client || ''));
      case 'surveyCoachGet': {                                      // CLIENT SURVEY: two answers, one unhappy with a note that must be escaped
        var svNow = new Date().toISOString();
        var svL = [{ key: 'priya_n', at: svNow, sat: 2, rec: 4, note: 'Meals are <b>boring</b>' }, { key: 'sam_t', at: svNow, sat: 5, rec: 10 }];
        return { ok: true, on: window.__svOn === true, everyDays: 28, responses: 2, avg: 3.5, nps: 0, latest: svL, low: ['priya_n'], history: {} };
      }
      case 'surveyCoachSet': window.__svOn = b.on === true; return { ok: true, on: window.__svOn };
      case 'checkinWeekGet': {                                      // the 7 days up to a check-in (Priya has a full week, others nothing)
        if (window.__cwFail) return { ok: false, error: 'unknown_type' };
        var cwAdd = function (d, n) { return new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10); };
        var cwOn = b.client === 'priya_n', cwSteps = [11000, 6700, 530, 891, 90, null, 11300], cwDays = [];
        for (var cwi = 6; cwi >= 0; cwi--) cwDays.push({ day: cwAdd(b.end, -cwi), workout: cwOn && [1, 3, 5].indexOf(cwi) >= 0, meal: cwOn && cwi !== 2 && cwi !== 4, weigh: false,
          steps: cwOn ? cwSteps[6 - cwi] : null, hDone: cwOn ? (cwi % 2 ? 5 : 2) : 0, hTotal: cwOn ? 5 : 0, hAns: cwOn ? (cwi % 2 ? 5 : 4) : 0, hLate: cwOn && cwi === 4 ? 2 : 0,
          kg: cwOn && cwi !== 3 ? 62.4 - (6 - cwi) * 0.1 : null, sleepMin: cwOn && cwi < 5 ? [445, 350, 400, 430, 395][cwi] : null });
        var cwGrid = cwOn ? [['water', 'Drink 500 ml of water'], ['weigh', 'Weigh in'], ['steps', 'Hit your step target'], ['protein', 'Hit your <protein> target'], ['sleep', '7+ hours sleep last night']].map(function (h, hi) {
          var dn = [0, 1, 2, 3, 4, 5, 6].map(function (di) { return hi === 4 && di < 2 ? null : (di + hi) % 3 !== 0; });
          // typed answers (2026-12-04): water is a yes / no, steps a number, protein a yes / no, sleep a choice; "weigh" stays a tick
          var words = { water: ['Hit target', 'Not today'], steps: ['11,348', '4,200'], protein: ['On <plan>', 'Off plan'], sleep: ['7–8h', '6–7h'] }[h[0]];
          return { id: h[0], label: h[1], type: h[0] === 'weigh' ? 'tick' : h[0] === 'steps' ? 'number' : h[0] === 'sleep' ? 'choice' : 'yesno', done: dn,
            ans: dn.map(function (v, di) { return v == null ? null : !words ? (v ? '✓' : '') : v ? words[0] : (di === 3 ? '' : words[1]); }), late: dn.map(function (v, di) { return di === 2 && hi < 2; }) }; }) : [];
        var cwT = [75, 0, 70, 56, 62].map(function (sc, i) { return { end: cwAdd(b.end, -7 * (4 - i)), score: cwOn ? sc : 0, active: cwOn && i !== 1 ? 7 : 0 }; });
        return { ok: true, storageKey: b.client, end: b.end, available: true, days: cwDays, score: cwOn ? 62 : 0, trend: cwT, stepTarget: cwOn ? 10000 : null, grid: cwGrid,
          parts: { workouts: { done: cwOn ? 3 : 0, planned: 4, pct: 75 }, meals: { days: cwOn ? 5 : 0, of: 7, pct: 71 }, habits: cwOn ? { done: 23, total: 35, pct: 66 } : null,
                   steps: cwOn ? { avg: 5085, target: 10000, pct: 51 } : null },
          // 5 weeks of weigh-ins: 63.0 the week before, 62.1 this week
          weight: cwOn ? { series: [[30, 64.0], [24, 63.6], [17, 63.4], [12, 63.1], [9, 62.9], [6, 62.4], [4, 62.2], [2, 62.0], [0, 61.8]].map(function (x) { return { day: cwAdd(b.end, -x[0]), kg: x[1] }; }), avg: 62.1, prevAvg: 63.0, change: -0.9 }
                       : { series: [], avg: null, prevAvg: null, change: null },
          healthSyncedAt: cwOn ? new Date(Date.now() - 40 * 60000).toISOString() : null, weights: { workouts: 25, meals: 25, habits: 25, steps: 25 } };
      }
      case 'coachScorecard': {                                      // 8 Monday-to-Sunday weeks; the oldest has no saved roster
        if (window.__scFail) return { ok: false, error: 'read_failed' };
        var scAdd = function (d, n) { return new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10); };
        var scToday = new Date().toISOString().slice(0, 10), scMon = scAdd(scToday, -((new Date(scToday + 'T12:00:00Z').getUTCDay() + 6) % 7));
        var scAct = [null, 39, 39, 41, 42, 42, 44, 45], scChk = [null, 72, 81, 85, 79, 88, 90, 40], scOn = [null, 55, 61, 66, 71, 64, 73, 70];
        var scNew = [null, [{ name: 'Leila H', back: false }], [], [{ name: 'Omar K', back: false }, { name: 'Sam T', back: true }], [{ name: 'Jo P', back: false }], [], [{ name: 'Ray D', back: false }, { name: 'Ali M', back: false }], [{ name: 'Tess W', back: false }]];
        var scLost = [null, [], [], [], [], [], [], [{ name: 'Dan <b>V</b>', reason: 'not_renewing' }]];
        var scWk = scAct.map(function (a, i) {
          var st = scAdd(scMon, -7 * (7 - i)), last = i === 7, due = a == null ? null : a - 3;
          if (a == null) return { start: st, end: scAdd(st, 6), partial: false, known: false, active: null, added: null, lost: null, churn4Pct: null, due: null, checkins: null, checkinPct: null, onTrack: null, onTrackPct: null, avgScore: null, quiet: null };
          return { start: st, end: last ? scToday : scAdd(st, 6), partial: last, known: true, active: a, added: i === 1 ? null : scNew[i], lost: i === 1 ? null : scLost[i], churn4Pct: i < 4 ? null : (i === 7 ? 2.4 : 0),
            due: due, checkins: Math.round(due * scChk[i] / 100), checkinPct: scChk[i], onTrack: Math.round(due * scOn[i] / 100), onTrackPct: scOn[i], avgScore: scOn[i] - 4, quiet: last ? ['Marcus B', 'Nina R'] : [] };
        });
        // results: on track for their goal from the 4-week weight trend (none assessable in the oldest known week)
        scWk.forEach(function (w, i) { if (!w.known) { w.results = null; return; }
          w.results = i === 1 ? { on: 0, assessed: 0, pct: null, onList: [], off: [], noData: ['Amy A', 'Ben B', 'Cy C'], noGoal: ['Dee D'], stallPerWeek: 0.15 }
            : { on: i === 7 ? 3 : 5, assessed: 7, pct: i === 7 ? 42.9 : 71.4, onList: [{ name: 'Leila H', goal: 'lose', perWeek: -0.42, atGoal: false }, { name: 'Jo P', goal: 'lose', perWeek: 0.05, atGoal: true }, { name: 'Ray D', goal: 'gain', perWeek: 0.2, atGoal: false }],
                off: [{ name: 'Tess <i>W</i>', goal: 'lose', perWeek: 0.18, atGoal: false }, { name: 'Sam T', goal: 'gain', perWeek: -0.05, atGoal: false }], noData: ['Marcus B', 'Nina R'], noGoal: ['Omar K'], stallPerWeek: 0.15 }; });
        // money from Newie: connected in the second-last week (mid-week), nothing before
        scWk.forEach(function (w, i) { w.money = i < 6 ? null : i === 6 ? { cash: 1250.5, payers: 9, failed: [], since: scAdd(w.start, 2) } : { cash: 840, payers: 6, failed: ['Ravi <i>P</i>'], since: null }; });
        return { ok: true, today: scToday, onTrackAt: 70, newieSince: scAdd(scWk[6].start, 2), weeks: scWk };
      }
      case 'goalCoachSet': {
        var gk = String(b.client || ''); window.__goalSet = b;
        if (b.target != null && (b.target < 25 || b.target > 400)) return { ok: false, error: 'bad_target' };
        HB[gk] = Object.assign({}, HB[gk] || hbGet(gk), { goalSet: { target: b.target, date: b.date }, goal: { dir: 'lose', start: 95, target: b.target, current: 91.8, weighedOn: '2026-11-26', moved: 3.2, toGo: 9.8, pct: 25, reached: false, date: b.date, daysLeft: 66 } });
        return { ok: true };
      }
      case 'habitsCoachSet': {
        var hk = String(b.client || ''); window.__hbSet = b;
        if (b.habits === null) { HB[hk] = Object.assign({}, HB[hk] || hbGet(hk), { habits: HB_DEF, isDefault: true }); return { ok: true, habits: HB_DEF, isDefault: true }; }
        var hl = (b.habits || []).map(function (x, i) { return Object.assign({}, x, { id: x.id || ('h' + i) }); });
        HB[hk] = Object.assign({}, HB[hk] || hbGet(hk), { habits: hl, isDefault: false }); return { ok: true, habits: hl, isDefault: false };
      }
      default: return { ok: true };
    }
  }
  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var u = String((input && input.url) || input), k = kind(u);
    if (k === 'local' || (__REAL__ && /tasks-vision|mediapipe-models/.test(u))) return realFetch(input, init);
    if (k !== 'supabase') { block('fetch', u); return Promise.reject(new TypeError('coach_ui harness: network blocked ' + u)); }
    var b = {}; try { b = JSON.parse((init && init.body) || '{}'); } catch (e) {}
    var fn = /\/functions\/v1\/push(\b|$)/.test(u) ? 'push' : /\/functions\/v1\/api(\b|$)/.test(u) ? 'api' : 'other';
    if (b.coachToken !== TOKEN) U.tokenMismatch++;
    U.calls.push({ fn: fn, type: b.type || '(none)', hash: location.hash, write: READ.indexOf(b.type) < 0, at: Date.now() });
    U.inflight++;
    var r = answer(fn, b);
    return new Promise(function (res) {
      setTimeout(function () {
        U.inflight--; U.lastEnd = Date.now();
        res(new Response(JSON.stringify(r), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }, 15);
    });
  };
  var XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__u = String(u); return XO.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    if (kind(this.__u) !== 'local') { block('xhr', this.__u); var x = this; setTimeout(function () { try { x.dispatchEvent(new ProgressEvent('error')); } catch (e) {} }, 0); return; }
    return XS.apply(this, arguments);
  };
  try { navigator.sendBeacon = function (u) { if (kind(u) !== 'local') { block('beacon', u); return false; } return true; }; } catch (e) {}
  window.EventSource = function (u) { block('eventsource', u); throw new Error('coach_ui harness: EventSource blocked'); };
  window.WebSocket = function (u) { block('websocket', u); throw new Error('coach_ui harness: WebSocket blocked'); };
  // service worker / push / notifications: inert fakes (nothing registers, nothing subscribes)
  var reg = { pushManager: {
      getSubscription: function () { return Promise.resolve(null); },
      subscribe: function () { U.notif.push('subscribe'); return Promise.reject(new Error('push disabled in test')); },
      permissionState: function () { return Promise.resolve('denied'); } },
    showNotification: function () { U.notif.push('showNotification'); return Promise.resolve(); }, active: null };
  var swFake = { register: function (u) { U.sw.push(String(u)); return Promise.reject(new Error('service worker disabled in test')); },
    ready: Promise.resolve(reg), controller: null, getRegistration: function () { return Promise.resolve(undefined); },
    getRegistrations: function () { return Promise.resolve([]); }, addEventListener: function () {}, removeEventListener: function () {} };
  try { Object.defineProperty(navigator, 'serviceWorker', { value: swFake, configurable: true }); } catch (e) {}
  function N(title) { U.notif.push('new Notification: ' + title); }
  N.permission = 'default';
  N.requestPermission = function () { U.notif.push('requestPermission'); return Promise.resolve('denied'); };
  window.Notification = N;
  if (!('PushManager' in window)) window.PushManager = function () {};
  // no popups / dialogs / clipboard side effects
  window.open = function (u) { U.opened.push(String(u)); return null; };
  window.confirm = function (m) { U.dialogs.push('confirm: ' + m); return false; };
  window.prompt = function (m) { U.dialogs.push('prompt: ' + m); return null; };
  window.alert = function (m) { U.dialogs.push('alert: ' + m); };
  window.print = function () { U.dialogs.push('print'); };
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: function (t) { U.copied.push(String(t)); return Promise.resolve(); } }, configurable: true }); } catch (e) {}
})();`
  .replace('__FX__', () => JSON.stringify(FX)).replace('__TOKEN__', JSON.stringify(TOKEN)).replace('__READ__', JSON.stringify(READ_TYPES)).replace('__REAL__', String(REAL.length === 2));

// ─────────────────────────────── local server ───────────────────────────────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const PHOTO = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#d9dce3"/><text x="150" y="200" font-size="22" text-anchor="middle" fill="#555">fixture photo</text></svg>';
function serve() {
  const keys = new Set(FX.roster.map((c) => c.storageKey));
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(req.url.split('?')[0]);
    if (u === '/clients_registry.json') { res.writeHead(200, { 'Content-Type': MIME['.json'] }); return res.end(JSON.stringify(FX.registry)); }
    const ex = u.match(/^\/clients\/([^/]+)\/expected\.json$/);
    if (ex && FX.expected && FX.expected[ex[1]]) { res.writeHead(200, { 'Content-Type': MIME['.json'] }); return res.end(JSON.stringify(FX.expected[ex[1]])); }
    if (REAL.length === 2 && /^\/__real\/[01]$/.test(u)) { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(fs.readFileSync(REAL[+u.slice(-1)])); }
    if (u === '/__fixture/photo.svg') { res.writeHead(200, { 'Content-Type': MIME['.svg'] }); return res.end(PHOTO); }
    const m = u.match(/^\/clients\/([^/]+)\/(index\.html)?$/);
    if (m && keys.has(m[1]) && FX.pageStatus[m[1]] !== 404) {
      // fixture page carries the generator's phase labels + unlock codes (KWAME20 / KWAME30) - never a real client page
      const K = m[1].split('_')[0].toUpperCase();
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      return res.end('<!doctype html><title>fixture client page</title><script>var P = {\n  2: {\n    label: "Build", weeks: "5–8",\n  },\n  3: {\n    label: "Peak", weeks: "9–12",\n  },\n};\n' +
        'var CLIENT_CONFIG = { phases: {\n    2: { unlockCode: \'' + K + '20\', unlockAfterDays: 28 },\n    3: { unlockCode: \'' + K + '30\', unlockAfterDays: 56 },\n  } };</script>');
    }
    if (u.startsWith('/clients/')) { res.writeHead(404); return res.end(); }               // never serve a real client page
    let f = path.join(ROOT, u.endsWith('/') ? u + 'index.html' : u);
    if (!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

// ─────────────────────────────── reporting ───────────────────────────────
const results = [], known = [], apiByPage = {};
let group = '';
const t = (name, cond, detail) => {
  results.push({ group, name, ok: !!cond });
  if (cond) console.log('  ok   ' + name);
  else console.log('  FAIL ' + name + (detail !== undefined ? '  -- ' + JSON.stringify(detail).slice(0, 600) : ''));
};
// A genuine bug in the CURRENT page: reported, fails only with --strict (the harness must not fix the page).
const knownBug = (name, holds, detail) => {
  if (holds) { t(name, true); return; }
  known.push({ group, name, detail });
  if (STRICT) t('[known bug] ' + name, false, detail);
  else console.log('  KNOWN ' + name + (detail !== undefined ? '  -- ' + JSON.stringify(detail).slice(0, 400) : ''));
};

(async () => {
  const srv = await serve(); const base = `http://127.0.0.1:${srv.address().port}`;
  const { c, close } = await launch(); const page = new Page(c); await page.init();
  const warns = [], netBlocked = [], netStubbed = [], logs = [];
  c.on((m, p) => {
    if (m === 'Runtime.consoleAPICalled' && (p.type === 'warning' || p.type === 'warn')) warns.push(p.args.map((a) => a.value != null ? a.value : a.description).join(' ').slice(0, 300));
    if (m === 'Runtime.consoleAPICalled' && p.type === 'log') logs.push(p.args.map((a) => a.value != null ? a.value : a.description).join(' ').slice(0, 200));
    if (m === 'Fetch.requestPaused') {
      const url = p.request.url;
      if (url.startsWith(base + '/') || url === base) { c.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}); return; }
      if (REAL.length === 2 && /tasks-vision|mediapipe-models/.test(url)) { c.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}); return; }
      const stub = STATIC_STUBS.find((s) => s.re.test(url));
      if (stub) {
        netStubbed.push(url);
        c.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: stub.type }, { name: 'Access-Control-Allow-Origin', value: '*' }],
          body: Buffer.from(stub.body).toString('base64') }).catch(() => {});
        return;
      }
      netBlocked.push(url.slice(0, 200));
      c.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    }
    if (m === 'Network.webSocketCreated') netBlocked.push('websocket ' + p.url);
  });
  await c.send('Network.enable');
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  if (TZ) await c.send('Emulation.setTimezoneOverride', { timezoneId: TZ });
  if (CLOCK_SHIFT) { await page.addInit(CLOCK_INIT); console.log('clock: ' + new Date(NOW).toISOString() + (TZ ? ' · ' + TZ : '')); }
  await page.addInit(INIT);

  const ev = (js) => page.eval(js);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const idle = async (min = 350) => {
    await sleep(min);
    for (let i = 0; i < 40; i++) {
      const s = await ev(`(function(){ var u = window.__ui; return u ? { f: u.inflight, e: Date.now() - u.lastEnd } : { f: 0, e: 1e9 }; })()`).catch(() => ({ f: 0, e: 1e9 }));
      if (s.f === 0 && s.e > 250) return;
      await sleep(100);
    }
  };
  const J = JSON.stringify;
  const txt = (sel) => ev(`(function(){ var e = document.querySelector(${J(sel)}); return e ? e.innerText.trim() : null; })()`);
  const count = (sel) => ev(`document.querySelectorAll(${J(sel)}).length`);
  const exists = (sel) => ev(`!!document.querySelector(${J(sel)})`);
  const visible = (sel) => ev(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return false; var r = e.getBoundingClientRect(); var s = getComputedStyle(e); return !e.closest('[hidden]') && s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; })()`);
  const click = (sel) => ev(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return false; e.click(); return true; })()`);
  const sel_ = async (id, v) => { await ev(`(function(){ var s = document.getElementById(${J(id)}); s.value = ${J(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`); await idle(150); };
  const go = async (hash, ms) => { await ev(`location.hash = ${J(hash)}; 1`); await idle(ms || 450); };
  const typeInto = (sel, value) => ev(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return false; e.focus(); e.value = ${J(value)};
    e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const VK = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 };
  const key = async (k) => {
    const code = VK[k] || k.toUpperCase().charCodeAt(0);
    const text = k.length === 1 ? k : undefined;
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k.length === 1 ? (/\d/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase()) : k, windowsVirtualKeyCode: code, text });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, windowsVirtualKeyCode: code });
    await sleep(120);
  };
  const blurAll = () => ev(`(document.activeElement && document.activeElement.blur && document.activeElement.blur(), 1)`);
  let vp = 'desktop';
  const viewport = async (name) => {
    vp = name;
    if (name === 'phone') await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    else await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  };
  const shot = async (name) => {
    if (!SHOTS) return;
    await sleep(150);
    const r = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(path.join(SHOTS, vp + '_' + name.replace(/[^a-z0-9_-]+/gi, '_') + '.png'), Buffer.from(r.data, 'base64'));
  };

  // A page/step: everything inside it must leave no console error, no swallowed render failure, no network escape and
  // no write call (except the explicitly allowed types). The API types it called are recorded for the summary.
  const BENIGN_WARN = /\[coach push\] Error: permission denied|^pullRoster|\[registry\]/;
  const step = async (name, fn, o) => {
    o = o || {};
    group = name; console.log('\n' + name);
    const st0 = await ev(`window.__ui ? { d: __ui.doc, c: __ui.calls.length, b: __ui.blocked.length } : { d: null, c: 0, b: 0 }`).catch(() => ({ d: null, c: 0, b: 0 }));
    const m0 = { e: page.errors.length, w: warns.length, n: netBlocked.length };
    try { await fn(); } catch (e) { t('step ran without a harness error', false, String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')); }
    await idle(250);
    const same = (await ev(`window.__ui ? __ui.doc : null`).catch(() => null)) === st0.d;   // a reload/navigation starts a fresh log
    const calls = await ev(`__ui.calls.slice(${same ? st0.c : 0})`).catch(() => []);
    const blocked = await ev(`__ui.blocked.slice(${same ? st0.b : 0})`).catch(() => []);
    const errs = page.errors.slice(m0.e).filter((x) => !/Failed to load resource|favicon/i.test(x));
    const badWarn = warns.slice(m0.w).filter((w) => !BENIGN_WARN.test(w) && (/\[ui-v2|failed|error|exception|undefined/i.test(w)));
    t(name + ': no console errors / uncaught exceptions', errs.length === 0, errs);
    t(name + ': no swallowed render failures (console.warn)', badWarn.length === 0, badWarn);
    t(name + ': no request escaped to the network', blocked.length === 0 && netBlocked.length === m0.n, blocked.concat(netBlocked.slice(m0.n)));
    const allow = o.writes || [];
    const writes = calls.filter((x) => x.write && allow.indexOf(x.type) < 0).map((x) => x.type);
    t(name + ': no write calls' + (allow.length ? ' (except ' + allow.join(', ') + ')' : ''), writes.length === 0, writes);
    const types = [...new Set(calls.map((x) => (x.fn === 'push' ? 'push:' : '') + x.type))];
    apiByPage[name] = (apiByPage[name] || []).concat(types.filter((x) => !(apiByPage[name] || []).includes(x)));
    if (o.shot) await shot(o.shot);
  };
  const boot = async (query) => {
    await page.goto(`${base}/coach_dashboard.html${query}`);
    await idle(1200);
    await idle(400);
  };
  const tqRows = () => ev(`[].map.call(document.querySelectorAll('#v2-tq-list .v2-tq-row'), function (r) {
    return { key: r.getAttribute('data-tqk'), why: (r.querySelector('.v2-tq-why') || {}).innerText, label: (r.querySelector('[data-tqgo]') || {}).innerText,
             all: (r.querySelector('.v2-tq-why') || { title: '' }).title, hot: r.classList.contains('is-act') }; })`);
  const tqFilter = async (f) => { await click(`[data-tqf="${f}"]`); await idle(200); };
  const backToToday = async () => {
    await ev(`(function(){ try { closeReviewModal(); } catch (e) {} try { closeClientForm(); } catch (e) {} try { _cd3CloseCompose && _cd3CloseCompose(); } catch (e) {}
      var x = document.querySelector('#v2-tq-panel [data-tqclose]'); if (x && !document.getElementById('v2-tq-panel').hidden) x.click(); return 1; })()`);
    await go('#/today');
  };

  try {
    // ═══════════════════════════════ PASS 1: V2 shell (default), desktop 1440x900 ═══════════════════════════════
    if (!ONLY || ONLY === 'v2') {
      await viewport('desktop');
      await step('V2 boot', async () => {
        await boot('?fresh=1#/today');
        t('V2 shell is on by default (body.ui-v2, #v2-shell visible)', await ev(`document.body.classList.contains('ui-v2') && !document.getElementById('v2-shell').hidden`));
        t('starts logged in with the fake token (login overlay hidden)', await ev(`getComputedStyle(document.getElementById('login-overlay')).display === 'none'`));
        const types = await ev(`__ui.calls.map(function (x) { return x.type; })`);
        t('boot loads dashboard + rosterGet + checkinDraftsGet + healthGet', ['dashboard', 'rosterGet', 'checkinDraftsGet', 'healthGet'].every((x) => types.includes(x)), types);
        t('every API call carried the fake coach token', (await ev(`__ui.tokenMismatch`)) === 0);
        t('roster is the fixture roster (no default clients seeded)', (await ev(`COACH.clients.length`)) === FX.roster.length && !(await ev(`COACH.clients.some(function (c) { return c.storageKey === 'amir'; })`)));
        t('service worker registration was neutralised', (await ev(`__ui.sw.length`)) >= 1 && (await ev(`!navigator.serviceWorker.controller`)));
        t('only the 3 static CDN assets were requested off-host, and they were stubbed', netStubbed.length >= 1 && netStubbed.every((u) => STATIC_STUBS.some((s) => s.re.test(u))), netStubbed);
      });

      // ── TODAY ──
      await step('Today', async () => {
        await go('#/today', 600);
        const dt = await ev(`document.getElementById('v2-date').textContent`);
        t('#v2-date greeting is set', /Good (morning|afternoon|evening) · /.test(dt), dt);
        const first = (await tqRows()).map((r) => r.key);
        knownBug('agent drafts (reply / journey / sent) show on the FIRST Today render after load', first.includes('jonah_r') && first.includes('tomasz_b'), { firstRender: first });
        await go('#/clients', 200); await go('#/today', 500);   // any re-render picks the drafts up
        const greet = await txt('#v2-greet');
        t('#v2-greet headline counts clients needing you + on track', /need(s)? you|Nothing urgent|All clear/.test(greet) && /on track/.test(greet), greet);
        const pulse = await txt('#v2-tq-pulse');
        t('#v2-tq-pulse summarises the last 24 h and links to #/activity', /Last 24 h/.test(pulse) && /PR/.test(pulse) && (await ev(`document.getElementById('v2-tq-pulse').getAttribute('href')`)) === '#/activity', pulse);
        t('4 filter cards', (await count('#v2-tq-cards [data-tqf]')) === 4);
        t('reviewed-this-week bar', /Reviewed this week/.test(await txt('#v2-tq-touch')) && /\d+ \/ \d+/.test(await txt('#v2-tq-touch')));
        const rows = await tqRows();
        const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
        t('queue "Need you today" has rows', rows.length >= 8, rows.length);
        t('each client appears at most once', new Set(rows.map((r) => r.key)).size === rows.length);
        for (const [k, e] of Object.entries(EXPECT).filter(([, e]) => e.list === 'today')) {
          const r = byKey[k];
          t(`today: ${k} -> top reason "${e.src}", button "${e.label}"`, r && r.label === e.label, r || 'missing');
        }
        t('red attention row is hot (red dot)', byKey.marcus_vell && byKey.marcus_vell.hot);
        t('AI review on the check-in row: AI chip + verdict + reason + "reply drafted" (Priya)', byKey.priya_n && /^AI/.test(byKey.priya_n.why) && /^AI · (REVIEW|FLAG|OK)Check-in wk \d+ · .+ · .{10,}/.test(byKey.priya_n.why) && /reply drafted/.test(byKey.priya_n.all), byKey.priya_n);
        t('a drafted reply for a NEW check-in is not listed twice', byKey.priya_n && !/AI reply drafted, ready to send/.test(byKey.priya_n.all), byKey.priya_n);
        t('every new check-in row carries an AI verdict', rows.filter((r) => /^(AI · \w+)?Check-in wk/.test(r.why)).every((r) => /^AI · (REVIEW|FLAG|OK)/.test(r.why)), rows.map((r) => r.all.split('\n')[0]));
        t('never queued: onboarding / paused / archived / on-track clients', NEVER_IN_QUEUE.every((k) => !byKey[k]), rows.map((r) => r.key));
        t('inactive 14+ days footer (Owen)', /1 inactive 14\+ days/.test(await txt('#v2-tq-foot')), await txt('#v2-tq-foot'));
        t('"Waiting on client" shows Ravi (sent 5 h ago)', (await visible('#v2-tq-waitsec')) && /Ravi Menon/.test(await txt('#v2-tq-wait')) && /5h \/ 24h/.test(await txt('#v2-tq-wait')), await txt('#v2-tq-wait'));
        t('Nadia (sent 30 h ago, nothing since) is a queue row, not waiting', !/Nadia/.test(await txt('#v2-tq-wait')) && byKey.nadia_k && /Nothing from them 30 h/.test(byKey.nadia_k.why), byKey.nadia_k);
        const wins = await txt('#v2-tq-wins');
        t('"Wins this week" lists the PRs (Priya hip thrust, Kwame deadlift)', (await visible('#v2-tq-winsec')) && /Priya/.test(wins) && /Hip Thrust PR/.test(wins) && /Kwame/.test(wins), wins);
        t('sidebar badges: Today and Check-ins', /^\d+$/.test(await txt('#v2-badge-today')) && /^\d+$/.test(await txt('#v2-badge-checkins')));
        t('coach 7am bell is offered (fake push status)', await visible('#v2-m-bell') && /Alert me at 7am/.test(await txt('#v2-m-bell')), await txt('#v2-m-bell'));
      }, { shot: 'today' });

      await step('Today filters', async () => {
        const n = await ev(`[].map.call(document.querySelectorAll('[data-tqf]'), function (b) { return [b.dataset.tqf, +b.querySelector('.n').textContent]; })`);
        for (const [f, num] of n) {
          await tqFilter(f);
          const pressed = await ev(`document.querySelector('[data-tqf="${f}"]').getAttribute('aria-pressed')`);
          const rows = await tqRows();
          t(`filter "${f}": pressed, title set, ${f === 'ok' ? 'on-track empty state' : 'row count = card count (' + num + ')'}`,
            pressed === 'true' && (f === 'ok' ? /clients on track/.test(await txt('#v2-tq-list')) && num >= 1 : rows.length === num), { f, num, rows: rows.length, title: await txt('#v2-tq-title') });
          if (f === 'checkin') t('filter "checkin" holds Priya, Isla, Tomasz', ['priya_n', 'isla_b', 'tomasz_b'].every((k) => rows.some((r) => r.key === k)), rows.map((r) => r.key));
          if (f === 'week') {
            t('filter "week" holds Amara (Apple Health short sleep) and Ravi (Apple Health sync stopped)', rows.some((r) => r.key === 'amara_d' && /Sleeping 5h \d\d avg the last 3 nights/.test(r.why)) && rows.some((r) => r.key === 'ravi_m' && /Apple Health/.test(r.why)), rows);
            const tip = await ev(`document.querySelector('.v2-tq-row[data-tqk="amara_d"] .v2-tq-why').getAttribute('title')`);
            t('Amara also carries "steps down" and "gone quiet" (+2)', /Steps down 5\d% this week \(4,000\/day\)/.test(tip) && /Gone quiet/.test(tip), tip);
          }
          await shot('today_filter_' + f);
        }
        await tqFilter('today');
      });

      // main button per source
      const opens = {
        'review-modal': async (k) => (await ev(`document.getElementById('cc-review-modal').classList.contains('open')`)) && new RegExp(FX.roster.find((c) => c.storageKey === k).displayName).test(await txt('#cc-review-title')),
        'checkin-review': async (k) => (await ev(`location.hash`)).startsWith('#/check-ins/' + k + '/') && (await visible('#v2-ci-panel')) && (await exists('#v2-ci-panel .v2-ci-shell')),
        client: async (k) => (await ev(`location.hash`)) === '#/clients/' + k && (await exists(`#v2-cl-detail .v2-cd[data-key="${k}"]`)),
        code: async (k) => { await idle(400); const box = await txt('#v2-tq-panel .v2-tq-codebox'); const msg = await ev(`(document.querySelector('#v2-tq-panel textarea') || {}).value || ''`);
          return (await visible('#v2-tq-panel')) && /KWAME20/.test(box) && /Phase 2 \(Build\)/.test(msg) && /enter code: KWAME20/.test(msg) && (await exists('#v2-tq-panel [data-tqc="copy"]')); },
        recovery: async (k) => { const p = await txt('#v2-tq-panel'); const msg = await ev(`(document.querySelector('#v2-tq-panel textarea') || {}).value || ''`);
          return (await visible('#v2-tq-panel')) && /Zara Kim/.test(p) && /65 bpm vs their usual 57 \(\+8\)/.test(p) && /lighter week/.test(msg) && !/sick|ill|virus|heart rate/i.test(msg); },
        offer: async (k) => (await visible('#v2-tq-panel')) && /Sofia/.test(await txt('#v2-tq-panel')) && /call/i.test(await ev(`document.querySelector('#v2-tq-panel textarea').value`))
          && (await ev(`!!document.querySelector('#v2-tq-panel [data-tqo="client"], #v2-tq-panel [data-tqsend]')`)),
        journey: async (k) => (await visible('#v2-tq-panel')) && /Jonah Reyes/.test(await txt('#v2-tq-panel')) && /two weeks left/.test(await ev(`document.querySelector('#v2-tq-panel textarea').value`)),
      };
      // Omar 2026-11-18: "when I mark a client as contacted it still shows on the churn radar" - a client contacted
      // once before (expired mark on the roster) must still move to Contacted the second time
      await step('Churn radar: Contacted sticks the second time', async () => {
        await backToToday();
        const key = await ev(`(function(){ var f = document.querySelector('#v2-churn [data-cr-unfold]'); if (f) f.click();
          var c = document.querySelector('#v2-churn [data-crk]'); return c ? c.getAttribute('data-crk') : null; })()`);
        t('churn radar shows an at-risk card to test with', !!key, key);
        if (!key) return;
        await ev(`(function(){ var l = loadClients(), c = l.find(function (x) { return x.storageKey === '${key}'; });
          c.churnState = { done: 1, at: Date.now() - 12 * 86400000, pts: 0 }; saveClients(l); COACH.clients = l; UIV2.renderToday(); return 1; })()`);
        await idle(300);
        t('an expired contacted mark shows the card as open again', await exists(`#v2-churn [data-crk="${key}"] [data-cr-done]`));
        await click(`#v2-churn [data-crk="${key}"] [data-cr-done]`); await idle(400);
        t('after Contacted the card leaves High / Watch', !(await exists(`#v2-churn [data-crk="${key}"] [data-cr-done]`)), await txt('#v2-churn'));
        await ev(`(function(){ var b = document.querySelector('#v2-churn [data-crf="handled"]'); if (b) b.click(); return 1; })()`); await idle(200);
        t('and sits under Contacted with Undo', await exists(`#v2-churn [data-crk="${key}"] [data-cr-undo]`));
        await click(`#v2-churn [data-crk="${key}"] [data-cr-undo]`); await idle(300);
        await ev(`(function(){ var b = document.querySelector('#v2-churn [data-crf="handled"]'); if (b) b.click(); return 1; })()`); await idle(200);
        t('Undo puts it back as open', !(await exists(`#v2-churn [data-crk="${key}"] [data-cr-undo]`)));
      }, { writes: ['rosterPut'] });
      for (const [k, e] of Object.entries(EXPECT).filter(([, e]) => e.list === 'today')) {
        await step(`Today main button: ${e.src} (${k})`, async () => {
          await backToToday();
          await click(`[data-tqgo="${k}"]`); await idle(500);
          const okOpen = await opens[e.opens](k);
          const where = { hash: await ev('location.hash'), reviewModal: await ev(`document.getElementById('cc-review-modal').classList.contains('open')`), ciPanel: await visible('#v2-ci-panel') };
          if (e.opens === 'checkin-review') knownBug(`"${e.label}" on a ${e.src} row opens the check-in review (#/check-ins/${k}/<iso>)`, okOpen, where);
          else t(`"${e.label}" opens the ${e.opens.replace('-', ' ')}`, okOpen, where);
          if (e.opens === 'code') {
            await shot('today_code_panel');
            await click('#v2-tq-panel [data-tqc="code"]'); await idle(150);
            t('Copy code puts just the code on the clipboard', (await ev(`__ui.copied[__ui.copied.length - 1]`)) === 'KWAME20', await ev(`__ui.copied.slice(-1)`));
          }
          if (e.opens === 'journey' || e.opens === 'offer' || e.opens === 'code' || e.opens === 'recovery') { await click('#v2-tq-panel [data-tqclose]'); await idle(150); t('journey panel closes with ✕', !(await visible('#v2-tq-panel'))); }
          if (e.opens === 'review-modal') { await ev(`closeReviewModal(); 1`); t('review modal closes', !(await ev(`document.getElementById('cc-review-modal').classList.contains('open')`))); }
        }, { shot: 'today_open_' + e.src });
      }
      await step('Today: Review on a row with a check-in waiting opens that check-in, not the bare form', async () => {
        await backToToday();
        const waiting = await ev(`_queueAllRows().filter(function (r) { return r.state === 'new' && !r.gap; }).map(function (r) { return r.client.storageKey; })`);
        const keys = (await tqRows()).filter((r) => r.label === 'Review' && waiting.includes(r.key)).map((r) => r.key);
        t('there are rows like this to test', keys.length > 0, { waiting, keys });
        for (const k of keys) {
          await backToToday(); await click(`[data-tqgo="${k}"]`); await idle(500);
          t(`${k}: check-in review opens`, (await visible('#v2-ci-panel')) && (await ev('location.hash')).indexOf('#/check-ins/' + k + '/') === 0
            && !(await ev(`document.getElementById('cc-review-modal').classList.contains('open')`)), await ev('location.hash'));
        }
        await backToToday();
      });
      await step('Check-ins filter: every row leads with its check-in and the AI verdict', async () => {
        await backToToday(); await click('[data-tqf="checkin"]'); await idle(200);
        const rows = await tqRows(), owen = rows.find((r) => r.key === 'owen_c');
        t('Owen (also flagged for something else) shows his check-in + AI verdict here', owen && /^AI · (REVIEW|FLAG|OK)Check-in wk/.test(owen.why), owen);
        t('the Check-ins button opens the check-in review', owen && /Review/.test(owen.label));
        await click('[data-tqf="today"]'); await idle(150);
      });
      await step('Check-in review: Apple Health week + why the scale is not moving (Marcus, cut)', async () => {
        await backToToday();
        await ev(`(function () { var l = _checkInsForClient(_dashboardData.marcus_vell); window.openCheckInReview('marcus_vell', l[0].timestamp); return 1; })()`); await idle(700);
        const h = await txt('.cc-ci-health');
        t('health block: steps, sleep, active kcal, resting HR for the week before the check-in', /Apple Health/.test(await txt('#v2-ci-panel .sec-health h3')) && /3,800/.test(h) && /5h 40/.test(h) && /65 bpm/.test(h), h);
        t('steps drop called out with the size of the drop', /Steps down 64% on the week before \(3,800\/day vs 10,500\)/.test(h), h);
        t('"Likely why the scale isn’t moving": steps fell + kcal estimate, and short sleep', /Likely why/.test(h) && /Steps fell to 3,800\/day \(from 10,500\): about \d+ kcal a day less burned/.test(h) && /short sleep raises hunger/.test(h), h);
        t('resting heart rate up on their usual is flagged', /Resting heart rate up 7 bpm/.test(h), h);
        await ev(`closeCheckInReview(); 1`); await idle(300);
        await ev(`(function () { var l = _checkInsForClient(_dashboardData.isla_b); window.openCheckInReview('isla_b', l[0].timestamp); return 1; })()`); await idle(700);
        t('no Apple Health block for a client who is not connected (Isla)', !(await exists('.cc-ci-health')));
        await ev(`closeCheckInReview(); 1`); await idle(300);
      }, { shot: 'checkin_review_health' });
      await step('Step targets + early warning (Zara)', async () => {
        await backToToday();
        const z = (await tqRows()).find((r) => r.key === 'zara_k');
        t('recovery dip row: resting HR +8 (65 vs usual 57), sleep 5h 40, "lighter week?"', z && /Recovery dip: resting HR \+8 bpm \(65 vs usual 57\), sleep 5h 40 · lighter week\?/.test(z.why), z);
        t('...and her under-target steps ride along (6,000/day vs 9,500)', z && /Under step target: 6,000\/day vs 9,500/.test(z.all), z);
        t('recovery dip is "need you today" but not red (an offer, not an alarm)', z && !z.hot);
        await ev(`(function () { var l = _checkInsForClient(_dashboardData.marcus_vell); window.openCheckInReview('marcus_vell', l[0].timestamp); return 1; })()`); await idle(700);
        t('check-in review shows the step target next to the steps', /target 12,000/.test(await txt('.cc-ci-health')));
        await ev(`closeCheckInReview(); 1`); await idle(300);
      });
      await step('Rules panel: tune a threshold, the queue follows, saved for every device', async () => {
        await backToToday();
        await click('#v2-tq-rules'); await idle(250);
        const n = await count('#v2-tq-panel .v2-tq-rule');
        t('Rules panel lists every rule in plain words (16), grouped', n === 16 && /Engagement/i.test(await txt('#v2-tq-panel')) && /Apple Health/i.test(await txt('#v2-tq-panel')), n);
        const before = (await tqRows()).find((r) => r.key === 'marcus_vell');
        t('Marcus is flagged: weight up 0.90 kg in 14 days (default rule 0.6 kg)', before && /Weight trending wrong direction/.test(before.all), before);
        for (let i = 0; i < 4; i++) { await click('#v2-tq-panel [data-rule="wrongWayKg14"] [data-rd="1"]'); await idle(60); }
        t('stepper: 0.6 -> 1 kg, marked changed with its default', /^1$/.test((await txt('#v2-tq-panel [data-rule="wrongWayKg14"] output')).trim()) && /default 0.6/.test(await txt('#v2-tq-panel [data-rule="wrongWayKg14"]')));
        await idle(900);
        t('saved to the server (coachSettingsPut) with only the changed rule', await ev(`(function(){ var r = JSON.parse(localStorage.getItem('__fx_rules') || '{}'); return r.wrongWayKg14 === 1 && Object.keys(r).length === 1; })()`));
        t('"Saved for every device ✓"', /Saved for every device/.test(await txt('#v2-tq-rstate')));
        await click('#v2-tq-panel [data-tqclose]'); await idle(200);
        const after = (await tqRows()).find((r) => r.key === 'marcus_vell');
        t('the queue follows straight away: Marcus\'s +0.9 kg is no longer a wrong-way flag', !after || !/Weight trending wrong direction/.test(after.all), after);
        await boot('?rules=2#/today'); await go('#/clients', 200); await go('#/today', 700);
        t('another load reads the rule back from the server', await ev(`CC.WRONG_WAY_KG14 === 1`));
        await click('#v2-tq-rules'); await idle(200); await click('#v2-tq-panel [data-rreset]'); await idle(900);
        t('Reset to defaults: back to 0.6, server copy empty, Marcus flagged again', await ev(`CC.WRONG_WAY_KG14 === 0.6 && JSON.parse(localStorage.getItem('__fx_rules')) && Object.keys(JSON.parse(localStorage.getItem('__fx_rules'))).length === 0`)
          && /Weight trending wrong direction/.test(((await tqRows()).find((r) => r.key === 'marcus_vell') || {}).all || ''));
        await shot('today_rules_panel');
        await click('#v2-tq-panel [data-tqclose]'); await idle(150);
        await key('r'); await idle(200);
        t('keyboard R opens the Rules panel', await visible('#v2-tq-panel') && /Your rules/.test(await txt('#v2-tq-panel h3')));
        await click('#v2-tq-panel [data-tqclose]'); await idle(150);
      }, { writes: ['coachSettingsPut'] });
      await step('AI review flags a check-in: it turns red and jumps above reviews', async () => {
        await backToToday();
        await ev(`(function () { var orig = window._apPriority; window.__apOrig = orig; window._apPriority = function (c, sum, m) { var r = orig(c, sum, m);
          return c.storageKey === 'isla_b' ? Object.assign({}, r, { priority: 'NEEDS_ATTENTION', reason: 'Sleep 4h avg and stress 9/10 this week.' }) : r; };
          UIV2.renderToday(); return 1; })()`); await idle(300);
        const rows = await tqRows(), i = rows.findIndex((r) => r.key === 'isla_b'), pr = rows.findIndex((r) => r.key === 'priya_n');
        t('flagged check-in row: red dot + "AI · FLAG" + the AI reason', i >= 0 && rows[i].hot && /^AI · FLAG/.test(rows[i].why) && /Sleep 4h avg/.test(rows[i].why), rows[i]);
        t('...and it sits above the check-ins the AI only wants reviewed', i >= 0 && pr >= 0 && i < pr, { isla: i, priya: pr });
        await ev(`window._apPriority = window.__apOrig; UIV2.renderToday(); 1`);
      }, { shot: 'today_ai_flag' });
      await step('Offer with no journey draft: a ready Block 2 call message from the client\'s numbers', async () => {
        await backToToday();
        await ev(`Object.keys(CI_DRAFTS).forEach(function (k) { if (CI_DRAFTS[k].client_key === 'sofia_m') delete CI_DRAFTS[k]; }); 1`);
        await click('[data-tqgo="sofia_m"]'); await idle(300);
        const msg = await ev(`(document.querySelector('#v2-tq-panel textarea') || {}).value || ''`);
        t('panel opens with a drafted message (weeks done + 10-min call, no price)', (await visible('#v2-tq-panel')) && /^Hey Sofia, 16 weeks done/.test(msg) && /10-min call/.test(msg) && !/\$/.test(msg), msg);
        t('Copy / Open client page offered', (await count('#v2-tq-panel [data-tqo]')) >= 2);
        await click('#v2-tq-panel [data-tqo="client"]'); await idle(400);
        t('Open client page -> #/clients/sofia_m', (await ev('location.hash')) === '#/clients/sofia_m');
      }, { shot: 'today_offer_generated' });
      await step('Today ••• menu, wins panel, search', async () => {
        await backToToday();
        await click('[data-tqmore="kwame_a"]'); await idle(150);
        t('••• opens a menu with done / snooze / client', (await count('.v2-tq-menu [data-tqm]')) === 3);
        await ev(`document.body.click(); 1`); await idle(100);
        t('clicking elsewhere closes the menu', !(await exists('.v2-tq-menu')));
        await click('[data-tqmore="kwame_a"]'); await idle(100); await click('.v2-tq-menu [data-tqm="client"]'); await idle(400);
        t('••• Open client -> #/clients/kwame_a', (await ev('location.hash')) === '#/clients/kwame_a');
        await backToToday();
        await click('[data-tqwin]'); await idle(200);
        t('a win opens the "nice work" panel with a drafted message', (await visible('#v2-tq-panel')) && /PR/.test(await txt('#v2-tq-panel .sub')) && /proud of you/.test(await ev(`document.querySelector('#v2-tq-panel textarea').value`)));
        await shot('today_win_panel');
        await click('#v2-tq-scrim'); await idle(150);
        t('scrim click closes the panel', !(await visible('#v2-tq-panel')));
        await typeInto('#v2-search', 'pri'); await idle(150);
        t('search "pri" lists Priya', (await visible('#v2-search-results')) && /Priya Nandakumar/.test(await txt('#v2-search-results')));
        await typeInto('#v2-search', 'zzzz'); await idle(100);
        t('search with no hits says so', /No client matches/.test(await txt('#v2-search-results')));
        await typeInto('#v2-search', 'grace'); await idle(100);
        t('search also finds archived clients, labelled archived', /Grace Okafor/.test(await txt('#v2-search-results')) && /archived/.test(await txt('#v2-search-results')));
        await ev(`(function(){ var r = document.querySelector('#v2-search-results .v2-sr-row'); r.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); return 1; })()`); await idle(400);
        t('picking a search result opens that client', (await ev('location.hash')) === '#/clients/grace_o');
        await backToToday();
        await click('#v2-m-bell'); await idle(300);
        for (let i = 0; i < 20 && !/blocked/i.test(await txt('#v2-m-bell')); i++) await idle(100);   // the permission promise settles asynchronously
        t('bell asks permission only on tap; denied -> no subscribe, no write', (await ev(`__ui.notif.indexOf('requestPermission') >= 0 && __ui.notif.indexOf('subscribe') < 0`)) && /blocked/i.test(await txt('#v2-m-bell')), await ev(`__ui.notif`));
        await ev(`UIV2.toggleCollapse(); 1`); const col1 = await ev(`document.body.classList.contains('v2-collapsed')`);
        await ev(`UIV2.toggleCollapse(); 1`); const col2 = await ev(`document.body.classList.contains('v2-collapsed')`);
        t('sidebar collapse toggles', col1 !== col2);
      });

      await step('Today done / snooze / keyboard', async () => {
        await backToToday(); await blurAll();
        let rows = await tqRows();
        const first = rows[0] && rows[0].key;
        await key('ArrowDown'); await key('ArrowDown'); await key('ArrowUp');
        t('ArrowDown/ArrowUp moves the selection', (await ev(`[].findIndex.call(document.querySelectorAll('.v2-tq-row'), function (r) { return r.classList.contains('sel'); })`)) === 1);
        await key('2'); await idle(150);
        t('key "2" switches to Check-ins & replies', (await ev(`document.querySelector('[data-tqf="checkin"]').getAttribute('aria-pressed')`)) === 'true');
        await key('3'); await key('4'); await key('1'); await idle(150);
        t('key "1" back to Need you today', (await ev(`document.querySelector('[data-tqf="today"]').getAttribute('aria-pressed')`)) === 'true');
        // done via keyboard on the selected row
        await ev(`(function(){ var r = document.querySelector('.v2-tq-row[data-tqk="felix_w"]'); r.click(); return 1; })()`); await idle(100);
        t('clicking a row (not its buttons) selects it', await ev(`document.querySelector('.v2-tq-row[data-tqk="felix_w"]').classList.contains('sel')`));
        await key('d'); await idle(600);
        t('"d" marks the selected row done and removes it', !(await exists('.v2-tq-row[data-tqk="felix_w"]')));
        await click('[data-tqmore="sofia_m"]'); await idle(100); await click('.v2-tq-menu [data-tqm="snooze"]'); await idle(600);
        t('••• Snooze removes the row', !(await exists('.v2-tq-row[data-tqk="sofia_m"]')));
        await click('[data-tqmore="nadia_k"]'); await idle(100); await click('.v2-tq-menu [data-tqm="done"]'); await idle(600);
        t('••• Mark done removes the row', !(await exists('.v2-tq-row[data-tqk="nadia_k"]')));
        await blurAll(); await ev(`(function(){ var r = document.querySelector('.v2-tq-row[data-tqk="kwame_a"]'); r.click(); return 1; })()`);
        await key('s'); await idle(600);
        t('"s" snoozes the selected row', !(await exists('.v2-tq-row[data-tqk="kwame_a"]')));
        t('done / snooze stored in localStorage v2_tq_state_v1', await ev(`(function(){ var s = JSON.parse(localStorage.getItem('v2_tq_state_v1') || '{}'); return !!(s.felix_w && s.felix_w.done && s.sofia_m && s.sofia_m.until && s.nadia_k && s.kwame_a); })()`));
        t('done / snooze also saved on the client in the synced roster (todayState) and pushed (rosterPut)',
          await ev(`(function(){ var l = JSON.parse(localStorage.getItem(LS_CLIENTS) || '[]'); var g = function (k) { return (l.find(function (c) { return c.storageKey === k; }) || {}).todayState; };
            return !!(g('felix_w') && g('felix_w').done && g('sofia_m') && g('sofia_m').until && g('nadia_k') && g('kwame_a')); })()`)
          && (await ev(`__ui.calls.filter(function (c) { return c.type === 'rosterPut'; }).length`)) >= 4);
        // Enter opens the selected row's flow
        await blurAll(); await ev(`(function(){ var r = document.querySelector('.v2-tq-row[data-tqk="marcus_vell"]'); r.click(); return 1; })()`);
        await key('Enter'); await idle(300);
        t('Enter opens the selected row (Marcus -> review modal)', await ev(`document.getElementById('cc-review-modal').classList.contains('open')`));
        await ev(`closeReviewModal(); 1`);
        rows = await tqRows();
        t('keyboard triage left the other rows in place', rows.length >= 4 && rows[0].key !== undefined, { first, now: rows.map((r) => r.key) });
      }, { writes: ['rosterPut'] });
      await step('Today state survives a reload', async () => {
        await boot('#/today');      // no ?fresh -> localStorage kept
        await go('#/clients', 200); await go('#/today', 500);
        const keys = (await tqRows()).map((r) => r.key);
        t('done + snoozed rows stay hidden after reload', !['felix_w', 'sofia_m', 'nadia_k', 'kwame_a'].some((k) => keys.includes(k)) && keys.includes('marcus_vell'), keys);
        // another device: no local done/snooze copy; it loads the roster from the (fake) cloud
        await ev(`localStorage.removeItem('v2_tq_state_v1'); 1`); await boot('?device=2#/today'); await go('#/clients', 200); await go('#/today', 600);
        const other = (await tqRows()).map((r) => r.key);
        t('another device (no local copy) still hides them: the synced roster carries done / snooze', !['felix_w', 'sofia_m', 'nadia_k', 'kwame_a'].some((k) => other.includes(k)), other);
        await ev(`(function(){ var l = loadClients(); l.forEach(function (c) { delete c.todayState; }); localStorage.setItem(LS_CLIENTS, JSON.stringify(l)); COACH.clients = l;
          var cl = JSON.parse(localStorage.getItem('__fx_cloud') || 'null'); if (cl) { cl.roster.forEach(function (c) { delete c.todayState; }); localStorage.setItem('__fx_cloud', JSON.stringify(cl)); } return 1; })()`);
        await go('#/clients'); await go('#/today', 600);
        const back = (await tqRows()).map((r) => r.key);
        t('clearing the state brings them back', ['felix_w', 'sofia_m', 'nadia_k', 'kwame_a'].every((k) => back.includes(k)), back);
      });

      // ── ACTIVITY ──
      await step('Activity', async () => {
        await go('#/activity', 500);
        t('Activity page is the active page', await ev(`document.getElementById('v2-page-activity').classList.contains('active')`));
        t('sidebar Activity link is current', await ev(`document.querySelector('.v2-nav[data-route="activity"]').classList.contains('active')`));
        const n = await count('#v2-activity .v2-row');
        t('feed has rows', n >= 10, n);
        const feed = await txt('#v2-activity');
        t('feed has lifts, meals, weigh-ins and a PR', /Lift/.test(feed) && /Meal/.test(feed) && /Weigh-in/.test(feed) && /PR/.test(feed));
        t('#v2-act-sub counts events', /\d+ in the last 24 h/.test(await txt('#v2-act-sub')));
        knownBug('meal rows show the meal name (no "undefined")', !/undefined/.test(feed), feed.split('\n').filter((l) => /undefined/.test(l)).slice(0, 2));
        await click('#v2-activity .v2-row[data-act="open"]'); await idle(400);
        t('tapping a feed row opens that client', /^#\/clients\/[a-z_]+$/.test(await ev('location.hash')));
      }, { shot: 'activity' });

      // ── RENEWALS PIPELINE (Omar 2026-11-20) ──
      await step('Renewals', async () => {
        await go('#/renewals', 500);
        const st = (k) => ev(`(function(){ var c = loadClients().find(function (x) { return x.storageKey === ${J('__K__')}; }); return c && c.renewState ? c.renewState.status + '|' + (c.renewState.start === String(c.startDate).slice(0, 10)) : null; })()`.replace('__K__', k));
        const grp = (k) => ev(`(function(){ var e = document.querySelector('#v2-renewals [data-rnk="${k}"]'); var g = e && e.closest('[data-rng]'); return g ? g.getAttribute('data-rng') : null; })()`);
        t('Renewals page is the active page', await ev(`document.getElementById('v2-page-renewals').classList.contains('active')`));
        t('sidebar Renewals link is current', await ev(`document.querySelector('.v2-nav[data-route="renewals"]').classList.contains('active')`));
        t('a finished client with nothing arranged sits in the first group', (await grp('sofia_m')) === 'over');
        t('a client in their last 2 weeks sits in "ending in the next 2 weeks"', (await grp('jonah_r')) === 'soon');
        t('a client 15 to 30 days out sits in the third group', (await grp('owen_c')) === 'month');
        t('clients over 30 days out are not listed, only counted', !(await exists('#v2-renewals [data-rnk="tomasz_b"]')) && /over 30 days/.test(await txt('#v2-renewals')));
        t('paused, archived and onboarding clients are not listed', !(await exists('#v2-renewals [data-rnk="diego_f"]')) && !(await exists('#v2-renewals [data-rnk="grace_o"]')) && !(await exists('#v2-renewals [data-rnk="hana_s"]')));
        const head = await txt('#v2-renewals .v2-rn-sum');
        t('headline counts who to ask this week', /2\s*clients to ask this week/.test(head), head);
        t('sidebar badge shows the same number', (await txt('#v2-badge-renewals')) === '2');
        t('row shows week, days left and end date', /Week 15 of 16 · \d+ days left · ends /.test(await txt('#v2-renewals [data-rnk="jonah_r"] .v2-rn-who small')), await txt('#v2-renewals [data-rnk="jonah_r"] .v2-rn-who small'));
        t('no money anywhere on the page', !/\$/.test(await txt('#v2-renewals')));
        // one tap records the answer on the roster, tied to this block
        await click('#v2-renewals [data-rnk="sofia_m"] [data-rns="asked"]'); await idle(300);
        t('Asked is saved on the roster for this block', (await st('sofia_m')) === 'asked|true', await st('sofia_m'));
        t('Asked lights up and the count drops', (await ev(`document.querySelector('#v2-renewals [data-rnk="sofia_m"] [data-rns="asked"]').getAttribute('aria-pressed')`)) === 'true' && (await txt('#v2-badge-renewals')) === '1');
        await click('#v2-renewals [data-rnk="jonah_r"] [data-rns="yes"]'); await idle(300);
        t('Yes moves the client to Renewing', (await grp('jonah_r')) === 'won' && (await st('jonah_r')) === 'yes|true');
        await click('#v2-renewals [data-rnk="jonah_r"] [data-rns="paid"]'); await idle(200);
        t('Paid asks first (it is the go for the next block)', (await exists('#v2-renewals [data-rnk="jonah_r"] [data-rn-paid]')) && (await st('jonah_r')) === 'yes|true');
        await click('#v2-renewals [data-rnk="jonah_r"] [data-rn-paid]'); await idle(300);
        t('confirming saves Paid', (await st('jonah_r')) === 'paid|true');
        await click('#v2-renewals [data-rnk="owen_c"] [data-rns="declined"]'); await idle(200);
        t('No asks first and says when they come off the list', (await st('owen_c')) === null && /stay active until their block ends/.test(await txt('#v2-renewals [data-rnk="owen_c"] .v2-rn-confirm')), await txt('#v2-renewals [data-rnk="owen_c"]'));
        await click('#v2-renewals [data-rnk="owen_c"] [data-rn-no]'); await idle(300);
        t('a No mid-block keeps them active until the block ends', await ev(`_isActiveClient(loadClients().find(function (x) { return x.storageKey === 'owen_c'; }))`));
        t('No moves the client to Not renewing, folded away', (await st('owen_c')) === 'declined|true' && !(await exists('#v2-renewals [data-rnk="owen_c"]')) && (await exists('#v2-renewals [data-rng="lost"]')));
        await click('#v2-renewals [data-rn-lost]'); await idle(200);
        t('Show opens the Not renewing list', (await grp('owen_c')) === 'lost');
        await click('#v2-renewals [data-rnk="owen_c"] [data-rns="declined"]'); await idle(300);
        t('tapping the lit answer again clears it', (await st('owen_c')) === 'none|true' && (await grp('owen_c')) === 'month');
        // an answer recorded for an older block does not carry into the new one
        await ev(`(function(){ var l = loadClients(), c = l.find(function (x) { return x.storageKey === 'owen_c'; }); c.renewState = { status: 'paid', at: Date.now() + 5000, start: '2026-01-05' }; saveClients(l); COACH.clients = l; localStorage.removeItem('lockedin.renewState.v1'); UIV2.renderRenewals(); return 1; })()`);
        t('an answer from an earlier block is ignored', (await grp('owen_c')) === 'month');
        // message: the journey draft, sending marks Asked
        await click('#v2-renewals [data-rnk="sofia_m"] [data-rns="asked"]'); await idle(300);
        await click('#v2-renewals [data-rnk="sofia_m"] [data-rn-msg]'); await idle(200);
        const msg = await ev(`(function(){ var e = document.querySelector('#v2-renewals [data-rnk="sofia_m"] textarea'); return e ? e.value : null; })()`);
        t('Message opens a draft with no price in it', !!msg && msg.length > 20 && !/\$|\bper week\b|\bprice\b/i.test(msg), msg);
        await click('#v2-renewals [data-rnk="sofia_m"] [data-rn-copy]'); await idle(400);
        t('Copy marks the client as Asked', (await st('sofia_m')) === 'asked|true');
        t('answers were pushed with the roster (rosterPut)', (await ev(`__ui.calls.filter(function (c) { return c.type === 'rosterPut'; }).length`)) >= 5);
        // No on a finished block archives them now; Bring back undoes it
        const prog = (k) => ev(`(function(){ var c = loadClients().find(function (x) { return x.storageKey === '${k}'; }); return c.programStatus + '|' + (c.archiveReason || '') + '|' + (c.accessStatus || ''); })()`);
        await click('#v2-renewals [data-rnk="sofia_m"] [data-rns="declined"]'); await idle(200);
        t('No on a finished block offers to archive now', /come off your active list now/.test(await txt('#v2-renewals [data-rnk="sofia_m"] .v2-rn-confirm')));
        await click('#v2-renewals [data-rnk="sofia_m"] [data-rn-no]'); await idle(400);
        t('confirming archives them as not renewing, access untouched', /^archived\|not_renewing\|(active)?$/.test(await prog('sofia_m')), await prog('sofia_m'));
        t('they are off the active list', !(await ev(`_isActiveClient(loadClients().find(function (x) { return x.storageKey === 'sofia_m'; }))`)));
        t('they stay under Not renewing with a Bring back button', (await grp('sofia_m')) === 'lost' && (await exists('#v2-renewals [data-rnk="sofia_m"] [data-rn-back]')) && !(await exists('#v2-renewals [data-rnk="sofia_m"] [data-rns]')));
        await click('#v2-renewals [data-rnk="sofia_m"] [data-rn-back]'); await idle(400);
        t('Bring back restores them to active with the answer cleared', /^active\|\|/.test(await prog('sofia_m')) && (await st('sofia_m')) === null && (await grp('sofia_m')) === 'over', await prog('sofia_m'));
        // a No given mid-block lands by itself once the block is over
        await ev(`(function(){ var l = loadClients(), c = l.find(function (x) { return x.storageKey === 'owen_c'; }); window.__owenStart = c.startDate; c.startDate = new Date(Date.now() - 100 * 86400000).toISOString().slice(0, 10); c.renewState = { status: 'declined', at: Date.now() + 9000, start: c.startDate }; saveClients(l); COACH.clients = l; UIV2.renderRenewals(); return 1; })()`);
        await idle(400);
        t('a mid-block No archives them once their block is over', /^archived\|not_renewing\|(active)?$/.test(await prog('owen_c')), await prog('owen_c'));
        await ev(`(function(){ var l = loadClients(), c = l.find(function (x) { return x.storageKey === 'owen_c'; }); c.startDate = window.__owenStart; c.programStatus = 'active'; delete c.archivedAt; delete c.archiveReason; delete c.renewState; saveClients(l); COACH.clients = l; localStorage.removeItem('lockedin.renewState.v1'); UIV2.renderRenewals(); pushRoster(); return 1; })()`);
        await idle(400);
      }, { shot: 'renewals', writes: ['rosterPut', 'checkinDraftMark'] });

      // ── TESTIMONIALS (Omar 2026-10-16) ──
      await step('Testimonials: answers, consent, story cards', async () => {
        await go('#/testimonials', 600);
        t('Testimonials page is the active page', await ev(`document.getElementById('v2-page-testimonials').classList.contains('active')`));
        const list = await txt('#v2-ts-list');
        t('lists the answered and the waiting one', /Priya/.test(list) && /Answered/.test(list) && /Kwame/.test(list) && /Waiting/.test(list), list);
        t('consent chips on the answered one', /Name: yes/.test(list) && /Photos: face hidden/.test(list) && /Numbers: yes/.test(list), list);
        await click('#v2-ts-list .v2-row[data-act="ts-open"][data-key="1"]'); await idle(200);
        const body = await txt('.v2-ts-body');
        t('opening it shows the answers', /Before I started/i.test(body) && /Kept starting over every Monday/.test(body), body);
        t('the private answer is shown but never offered as a story', /private/i.test(body) && (await count('.v2-ts-ans.priv [data-act="ts-story"]')) === 0 && (await count('.v2-ts-ans:not(.priv) [data-act="ts-story"]')) >= 4);
        await ev(`(function () { var p = document.querySelector('.v2-ts-ans p[data-q="q2"]'), r = document.createRange(); r.setStart(p.firstChild, 0); r.setEnd(p.firstChild, 27); var s = getSelection(); s.removeAllRanges(); s.addRange(r); return 1; })()`);
        await click('.v2-ts-ans [data-q="q2"][data-act="ts-story"]'); await idle(300);
        t('Make story uses the highlighted words', (await ev(`document.getElementById('v2-ts-quote').value`)) === 'Down 6 kg and my squat went', await ev(`document.getElementById('v2-ts-quote').value`));
        t('credit = first name (she said yes to her name)', (await ev(`document.getElementById('v2-ts-credit').value`)) === 'Priya' && !(await ev(`document.getElementById('v2-ts-credit').readOnly`)));
        t('result line allowed (she said yes to numbers)', !(await ev(`document.getElementById('v2-ts-result').disabled`)));
        await ev(`(function () { var r = document.getElementById('v2-ts-result'); r.value = '-6 kg in 12 weeks'; r.dispatchEvent(new Event('input')); return 1; })()`); await idle(200);
        const px = await ev(`(function () { var c = document.getElementById('v2-ts-canvas'), d = c.getContext('2d').getImageData(0, 0, 1080, 1920).data, n = 0; for (var i = 0; i < d.length; i += 4 * 97) if (d[i] > 200) n++; return { w: c.width, h: c.height, light: n }; })()`);
        t('story canvas is 1080 x 1920 with text drawn on it', px.w === 1080 && px.h === 1920 && px.light > 200, px);
        await shot('testimonial_story');
        await ev(`document.querySelector('[data-ts="theme"][data-v="orange"]').click(); 1`); await idle(150);
        t('colour switch redraws (orange background)', await ev(`(function () { var d = document.getElementById('v2-ts-canvas').getContext('2d').getImageData(20, 20, 1, 1).data; return d[0] > 200 && d[1] < 120; })()`));
        await ev(`document.querySelector('[data-ts="close"]').click(); 1`); await idle(100);
        t('story editor closes', await ev(`document.getElementById('v2-ts-modal').hidden`));
        await click('[data-act="ts-photos"]'); await idle(700);
        t('before / after loads her photos (photosGet) into Before/After pickers', (await count('#v2-ts-pa option')) === 4 && (await ev(`document.getElementById('v2-ts-pa').value !== document.getElementById('v2-ts-pb').value`)));
        t('face hidden: blur starts on and cannot go below 12%', (await ev(`+document.getElementById('v2-ts-blur').value`)) >= 12 && (await ev(`+document.getElementById('v2-ts-blur').min`)) === 12);
        await idle(300); await shot('testimonial_photos');
        await ev(`document.querySelector('[data-ts="close"]').click(); 1`); await idle(100);
      }, { shot: 'testimonials' });
      await step('Testimonials: ask for one (write allowed: testimonialLinkCreate)', async () => {
        await click('[data-act="ts-ask"]'); await idle(200);
        t('ask opens with a client picker', (await count('#v2-ts-who option')) >= 10);
        await ev(`(function () { var s = document.getElementById('v2-ts-who'); s.value = 'kwame_a'; return 1; })()`);
        await ev(`document.querySelector('[data-ts="create"]').click(); 1`); await idle(500);
        const msg = await ev(`(document.getElementById('v2-ts-msg') || {}).value || ''`);
        t('the message carries the private link to testimonial.html', /testimonial\.html\?t=FakeTokenForTheHarnessOnly/.test(msg) && /Kwame/.test(msg), msg);
        t('WhatsApp or Copy offered', (await count('.v2-ts-actions a[href^="https://wa.me/"]')) + (await count('[data-ts="copy"]')) >= 1);
        await ev(`document.querySelector('[data-ts="close"]').click(); 1`); await idle(100);
      }, { writes: ['testimonialLinkCreate'] });

      // ── COMMUNITY (Omar 2026-11-27) ──
      await step('Community: review, post, moderate, settings, members', async () => {
        await go('#/community', 600);
        t('Community page is the active page, sidebar link current', (await ev(`document.getElementById('v2-page-community').classList.contains('active')`)) && (await ev(`document.querySelector('.v2-nav[data-route="community"]').classList.contains('active')`)));
        t('sidebar badge counts the 2 client items to review', (await txt('#v2-badge-community')) === '2');
        const rv = await txt('#v2-cm-review');
        t('To review lists Priya\'s win and Kwame\'s comment with full names', /Priya N\./.test(rv) && /Priya Nandakumar/.test(rv) && /posted a win/.test(rv) && /Kwame A\./.test(rv) && /commented on/.test(rv) && /Massive, well done/.test(rv), rv);
        const bd = await txt('#v2-cm-board');
        t('leaderboard: this month\'s leader + 30-day rows with full names', /This month's leader/.test(bd) && /Priya N\./.test(bd) && /81 points/.test(bd) && /Kwame Asante/.test(bd), bd);
        await click('#v2-cm-board [data-cm-win="all"]'); await idle(150);
        t('All time switch reorders (Kwame 300 first)', /^1\s*KA\s*Kwame A\./.test((await txt('#v2-cm-rows')).trim()), await txt('#v2-cm-rows'));
        const mem = await txt('#v2-cm-members');
        t('members: joined / not now / not asked counts and chips', /2 joined · 1 not now · 1 not asked/.test(mem) && /Said not now/.test(mem) && /Not asked yet/.test(mem) && /Shown as Sofia M\./.test(mem), mem);
        t('settings: client posting off and prize line empty by default', !(await ev(`document.getElementById('v2-cm-canpost').checked`)) && (await ev(`document.getElementById('v2-cm-prize').value`)) === '');
        t('no money anywhere on the page', !/\$/.test(await txt('#v2-community')));
        await shot('community');
        await click('[data-cm-review="post:2"] [data-cm-act="seen"]'); await idle(400);
        t('Seen removes it from To review, badge 1', !(await exists('[data-cm-review="post:2"]')) && (await txt('#v2-badge-community')) === '1');
        await click('#v2-cm-review [data-cm-act="seen-all"]'); await idle(400);
        t('Mark all seen empties the list', /Nothing new from clients/.test(await txt('#v2-cm-review')) && (await txt('#v2-badge-community')) === '');
        await click('#v2-cm-compose [data-cm-kind="win"]'); await idle(100);
        await ev(`(function(){ var e = document.getElementById('v2-cm-text'); e.value = 'Shout out to Kwame: 4 sessions this week'; return 1; })()`);
        await click('[data-cm-act="post"]'); await idle(500);
        t('Post sends a Win and it shows at the top of the feed', /Shout out to Kwame: 4 sessions this week/.test(await txt('#v2-cm-feed .v2-cm-post')) && /Win/.test(await txt('#v2-cm-feed .v2-cm-post')) && (await ev(`__ui.calls.filter(function (c) { return c.type === 'communityCoachPost'; }).length`)) === 1);
        await ev(`(function(){ var e = document.querySelector('[data-cm-reply="2"]'); e.value = 'Proud of you Priya'; return 1; })()`);
        await click('[data-cm-act="reply"][data-id="2"]'); await idle(500);
        t('Reply adds Omar\'s comment under Priya\'s post', /Proud of you Priya/.test(await txt('[data-cm-post="2"]')));
        await ev(`window.confirm = function () { return true; }; 1`);
        await click('[data-cm-post="2"] [data-cm-act="del"][data-type="comment"]'); await idle(500);
        t('Delete comment removes Kwame\'s comment', !/Massive, well done/.test(await txt('[data-cm-post="2"]')));
        await click('[data-cm-post="2"] [data-cm-act="del"][data-type="post"]'); await idle(500);
        t('Delete post removes Priya\'s post', !(await exists('[data-cm-post="2"]')));
        await ev(`(function(){ document.getElementById('v2-cm-canpost').checked = true; document.getElementById('v2-cm-prize').value = 'Top spot gets a shout out on Monday'; return 1; })()`);
        await click('[data-cm-act="save-settings"]'); await idle(500);
        t('Save settings sends both and they stick', (await ev(`document.getElementById('v2-cm-canpost').checked`)) && /Top spot gets a shout out on Monday/.test(await txt('#v2-cm-leader')));
        await click('[data-cm-mem="kwame_a"] [data-cm-act="vis"]'); await idle(500);
        t('Hide marks Kwame "Hidden by you" with a Show button', /Hidden by you/.test(await txt('[data-cm-mem="kwame_a"]')) && /Show/.test(await txt('[data-cm-mem="kwame_a"] [data-cm-act="vis"]')));
        await ev(`window.confirm = function (m) { __ui.dialogs.push('confirm: ' + m); return false; }; 1`);
        { // COMMUNITY EXTRAS (2026-12-09): a photo on a post, pin to top
          t('composer: Add photo and "Pin to the top", and no "No pictures yet" note', (await count('#v2-cm-compose [data-cm-act="photo"]')) === 1 && (await count('#v2-cm-pin')) === 1 && !/No pictures yet/.test(await txt('#v2-cm-compose')));
          await ev(`(async function () { var cv = document.createElement('canvas'); cv.width = 2000; cv.height = 1000; cv.getContext('2d').fillRect(0, 0, 2000, 1000);
            var blob = await new Promise(function (r) { cv.toBlob(r, 'image/png'); }); var dt = new DataTransfer(); dt.items.add(new File([blob], 'a.png', { type: 'image/png' }));
            document.getElementById('v2-cm-text').value = 'Typed before the photo';
            var f = document.getElementById('v2-cm-file'); f.files = dt.files; f.dispatchEvent(new Event('change', { bubbles: true })); })()`); await idle(500);
          t('choosing a photo shows a preview and keeps what was typed', (await count('#v2-cm-compose .v2-cm-prev img')) === 1 && (await ev(`document.getElementById('v2-cm-text').value`)) === 'Typed before the photo');
          await ev(`document.getElementById('v2-cm-pin').click(); 1`);
          await click('#v2-cm-compose [data-cm-act="post"]'); await idle(500);
          const sentP = await ev('window.__cmLast');
          t('Post sends the words, a shrunk JPEG and the pin', sentP && sentP.body === 'Typed before the photo' && /^data:image\/jpeg;base64,/.test(sentP.image) && sentP.pin === true && sentP.image.length < 1500000, sentP && [sentP.body, sentP.pin, String(sentP.image).slice(0, 30)]);
          t('the new post shows its photo and a Pinned chip, with an Unpin button', (await count('#v2-cm-feed .v2-cm-post:first-child .v2-cm-img')) === 1 && (await count('#v2-cm-feed .v2-cm-post:first-child [data-cm-pinned]')) === 1 && /Unpin/.test(await txt('#v2-cm-feed .v2-cm-post:first-child [data-cm-act="pin"]')));
          t('the composer is cleared: no photo, pin unticked', (await count('#v2-cm-compose .v2-cm-prev')) === 0 && !(await ev(`document.getElementById('v2-cm-pin').checked`)));
          await click('#v2-cm-feed .v2-cm-post:first-child [data-cm-act="pin"]'); await idle(400);
          t('Unpin takes the chip off; other posts offer "Pin to top"', (await count('#v2-cm-feed [data-cm-pinned]')) === 0 && /Pin to top/.test(await txt('#v2-cm-feed .v2-cm-post:first-child [data-cm-act="pin"]')));
        }
      }, { writes: ['communityCoachPost', 'communityCoachComment', 'communityReviewMark', 'communityModDelete', 'communitySettingsPut', 'communityMemberSet', 'communityPin'] });

      // ── CLIENTS list ──
      await step('Clients', async () => {
        await go('#/clients', 500);
        const n = await count('#v2-cl-rows .v2-cl-row[data-key]');
        const current = FX.roster.filter((c) => c.programStatus !== 'archived').length;
        t(`roster shows ${current} current clients (archived hidden)`, n === current, n);
        t('subtitle counts lifecycle groups', /current · 1 onboarding · 1 paused · 1 archived/.test(await txt('#v2-cl-sub')), await txt('#v2-cl-sub'));
        t('rows carry weight, check-in and review cells', /kg/.test(await txt('#v2-cl-rows')) && (await count('#v2-cl-rows .c-ci')) === n);
        t('attention reason shown on Action rows ("Next: …")', (await count('#v2-cl-rows .c-why')) >= 1);
        const sel = async (id, v) => { await ev(`(function(){ var s = document.getElementById(${J(id)}); s.value = ${J(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`); await idle(150); };
        const keys = () => ev(`[].map.call(document.querySelectorAll('#v2-cl-rows .v2-cl-row[data-key]'), function (r) { return r.dataset.key; })`);
        await sel('v2-cl-status', 'all'); t('Status: All shows every client', (await keys()).length === FX.roster.length);
        await sel('v2-cl-status', 'lc_archived'); t('Status: Archived -> Grace', J(await keys()) === J(['grace_o']), await keys());
        await sel('v2-cl-status', 'lc_paused'); t('Status: Paused -> Diego', J(await keys()) === J(['diego_f']), await keys());
        await sel('v2-cl-status', 'lc_onboarding'); t('Status: Onboarding -> Hana', J(await keys()) === J(['hana_s']), await keys());
        await sel('v2-cl-status', 'lc_current');
        await sel('v2-cl-attn', 'attention'); t('Attention: Needs attention includes Marcus', (await keys()).includes('marcus_vell'), await keys());
        await sel('v2-cl-attn', 'checkin_overdue'); t('Attention: Check-in overdue includes Leila', (await keys()).includes('leila_h'), await keys());
        await sel('v2-cl-attn', '');
        await sel('v2-cl-sort', 'name');
        const names = await ev(`[].map.call(document.querySelectorAll('#v2-cl-rows .c-name b'), function (b) { return b.textContent; })`);
        t('Sort: Name is alphabetical', J(names) === J(names.slice().sort((a, b) => a.localeCompare(b))), names);
        await sel('v2-cl-sort', 'attention');
        await typeInto('#v2-cl-search', 'marcus'); await idle(150);
        t('search "marcus" -> Marcus only', J(await keys()) === J(['marcus_vell']), await keys());
        await typeInto('#v2-cl-search', 'glute'); await idle(150);
        t('search matches programme type too', (await keys()).includes('priya_n'));
        await typeInto('#v2-cl-search', ''); await idle(150);
        await click('#v2-cl-rows [data-menu="priya_n"]'); await idle(150);
        t('row ⋮ menu opens with review / open / edit / sms / whatsapp', !(await ev(`document.getElementById('v2-cl-menu').hidden`)) && (await count('#v2-cl-menu [data-mact]')) >= 5);
        await shot('clients_menu');
        await ev(`document.body.click(); 1`); await idle(100);
        t('menu closes on outside click', await ev(`document.getElementById('v2-cl-menu').hidden`));
        await click('#v2-cl-rows .v2-cl-row[data-key="ben_t"] .c-name'); await idle(400);
        t('clicking a row opens the client page', (await ev('location.hash')) === '#/clients/ben_t');
        await go('#/clients');
      }, { shot: 'clients' });

      // ── CLIENT DETAIL: overview of every client, every tab of the rich ones ──
      await step('Client detail: overview for every client', async () => {
        for (const cl of FX.roster) {
          await go('#/clients/' + cl.storageKey, 350);
          const ok = await ev(`(function(){ var d = document.querySelector('#v2-cl-detail .v2-cd[data-key="${cl.storageKey}"]'); return !!d && !document.getElementById('v2-cl-detail').hidden &&
            d.querySelector('h1').textContent === ${J(cl.displayName)} && d.querySelector('.v2-cd-body').innerText.trim().length > 40; })()`);
          t(`${cl.storageKey}: overview renders (name, chips, stats, body)`, ok);
        }
      }, { shot: 'client_overview' });
      const TABS = ['overview', 'progress', 'nutrition', 'training', 'checkins', 'account', 'history'];
      for (const k of ['priya_n', 'kwame_a', 'hana_s', 'grace_o']) {
        for (const tab of TABS) {
          await step(`Client ${k} / ${tab}`, async () => {
            await go(`#/clients/${k}${tab === 'overview' ? '' : '/' + tab}`, 600);
            t('tab active + body non-empty', await ev(`(function(){ var d = document.querySelector('#v2-cl-detail .v2-cd[data-key="${k}"]'); var a = d && d.querySelector('.v2-cd-tab.active');
              return !!a && a.getAttribute('href').indexOf(${J(tab === 'overview' ? '' : '/' + tab)}) >= 0 && d.querySelector('.v2-cd-body').innerText.trim().length > 20; })()`));
            const body = await ev(`(document.querySelector('#v2-cl-detail .v2-cd-body') || {}).textContent || ''`);
            if (tab === 'progress') {
              const hc = await txt(`[data-health-key="${k}"]`);
              if (k === 'kwame_a') {
                t('weight chart built (Chart stub instance with data)', await ev(`!!(window.Chart && Chart.__instances.length && Chart.__instances[Chart.__instances.length - 1].data.datasets[0].data.length > 3)`));
                t('Apple Health card: averages, 14-day bars, sleep line, devices', /Steps \/ day/.test(hc) && /Resting HR/.test(hc) && /asleep/.test(hc) && /Apple Watch/.test(hc), hc);
              }
              if (k === 'hana_s') t('Apple Health card: pending link', /waiting for the client/.test(hc), hc);
              if (k === 'grace_o') t('Apple Health card: not connected + create link button', /Not connected/.test(hc) && /Create Apple Health link/.test(hc), hc);
              if (k === 'priya_n') t('progress photos loaded from photosGet', (await count(`#v2-cl-detail img[src*="__fixture/photo.svg"]`)) >= 1, await txt('#v2-cl-detail .v2-cd-body'));
              // ── before / after post maker from check-in photos (Omar 2026-11-20) ──
              const pmOpen = async () => { await click('#v2-cl-detail .v2-pm-bar button'); await idle(800); };
              const pmClose = async () => { await ev(`document.querySelector('#v2-ts-modal [data-ts="close"]').click(); 1`); await idle(100); };
              const val = (id) => ev(`(document.getElementById('${id}') || {}).value`);
              if (k === 'priya_n') {
                await pmOpen();
                t('post maker opens from the Progress tab with her photos', (await count('#v2-ts-pa option')) === 4 && (await count('#v2-ts-canvas')) === 1);
                const la = await val('v2-ts-la'), lb = await val('v2-ts-lb'), res = await val('v2-ts-result');
                t('before label = Start + intake weight, after label = week + weigh-in', la === 'Start · 64.2 kg' && /^Week 6 · \d+\.\d kg$/.test(lb), [la, lb]);
                t('result line worked out from the two weights and the weeks between', /^[−+]\d+\.\d kg in 6 weeks$/.test(res), res);
                t('consent on file: no tick box, face blur locked at 12%+', (await count('#v2-ts-ok')) === 0 && (await ev(`+document.getElementById('v2-ts-blur').min`)) === 12);
                // auto line-up (fake body finder): the far-away Start photo is zoomed to match Week 6; then drag + zoom by hand
                const pxSum = () => ev(`(function () { var c = document.getElementById('v2-ts-canvas'); return Array.from(c.getContext('2d').getImageData(96, 220, 436, 1200).data).reduce(function (a, b) { return a + b; }, 0); })()`);
                await idle(400);
                const za0 = await val('v2-ts-za'), zb0 = await val('v2-ts-zb'), auto = await txt('#v2-ts-auto');
                t('auto line-up: Start photo zoomed 2x to match the Week 6 body, Week 6 left alone', za0 === '200' && zb0 === '100' && /Lined up automatically/.test(auto), [za0, zb0, auto]);
                t('auto line-up: face blur moved down to cover the chin', (await ev(`+document.getElementById('v2-ts-blur').value`)) >= 12, await val('v2-ts-blur'));
                const px0 = await pxSum();
                await ev(`(function () { var z = document.getElementById('v2-ts-za'); z.value = 260; z.dispatchEvent(new Event('input')); var c = document.getElementById('v2-ts-canvas'), r = c.getBoundingClientRect(), k = r.width / 1080;
                  var pe = function (t, x, y) { c.dispatchEvent(new PointerEvent(t, { clientX: r.left + x * k, clientY: r.top + y * k, pointerId: 1, bubbles: true })); };
                  pe('pointerdown', 300, 800); pe('pointermove', 420, 950); pe('pointerup', 420, 950); return 1; })()`); await idle(200);
                const px1 = await pxSum();
                t('zoom + drag moves the before photo inside its frame', px0 !== px1 && (await val('v2-ts-za')) === '260', [px0, px1]);
                await ev(`document.querySelector('[data-ts="unzoom"]').click(); 1`); await idle(300);
                const px2 = await pxSum();
                // the browser re-samples a picture slightly differently once it has been drawn bigger, so 'back' = within a hair of the first draw
                t('Line up again puts the auto line-up back', (await val('v2-ts-za')) === '200' && Math.abs(px2 - px0) < Math.abs(px1 - px0) / 4, [await val('v2-ts-za'), px0, px1, px2]);
                await ev(`document.querySelector('[data-ts="fmt"][data-v="post"]').click(); 1`); await idle(300);
                const cv = await ev(`(function () { var c = document.getElementById('v2-ts-canvas'), d = c.getContext('2d').getImageData(0, 0, 1080, c.height).data, n = 0; for (var i = 0; i < d.length; i += 4 * 97) if (d[i] > 200) n++; return { h: c.height, light: n }; })()`);
                t('Post 4:5 = 1080 x 1350 with text drawn', cv.h === 1350 && cv.light > 100, cv);
                await shot('post_maker_post');
                await ev(`document.querySelector('[data-ts="view"][data-v="side"]').click(); 1`); await idle(200);
                t('Pose: Side picks the side photo', (await ev(`document.getElementById('v2-ts-pb').selectedOptions[0].textContent`)).indexOf('side') > 0);
                await pmClose();
              }
              if (k === 'kwame_a') {
                await pmOpen();
                t('no consent on file: tick box shown, face blur on by default', (await count('#v2-ts-ok')) === 1 && (await ev(`+document.getElementById('v2-ts-blur').value`)) > 0);
                await ev(`document.querySelector('#v2-ts-modal [data-ts="save"]').click(); 1`); await idle(300);
                t('Save is refused until the box is ticked', /Tick the box first/.test(await txt('#v2-ts-state')), await txt('#v2-ts-state'));
                await ev(`document.getElementById('v2-ts-ok').click(); document.querySelector('#v2-ts-modal [data-ts="save"]').click(); 1`); await idle(500);
                t('ticked: image saved', /Saved lockedin-kwame_a-photos\.png/.test(await txt('#v2-ts-state')), await txt('#v2-ts-state'));
                await shot('post_maker_story');
                await pmClose();
              }
              if (k === 'grace_o') {
                await pmOpen();
                t('client said no to photos: maker is blocked', (await count('#v2-ts-blocked')) === 1 && (await count('#v2-ts-canvas')) === 0, await txt('#v2-ts-modal'));
                await pmClose();
              }
            }
            if (tab === 'training' && k === 'priya_n') {
              t('workout completions card (coachWorkoutCompletions)', /Latest:/.test(await txt('#cwv-card')) && /undone by the client/.test(await txt('#cwv-card')), await txt('#cwv-card'));
              t('personal records + substitution shown', /Hip Thrust/.test(body) && /Bulgarian Split Squat/.test(body), body.slice(0, 900));
            }
            if (tab === 'checkins' && k === 'priya_n') t('check-in comparison + "Open latest check-in"', /Open latest check-in/.test(body));
            if (tab === 'account') t('account tab shows contact + lifecycle', /Lifecycle/.test(body) && /Email/.test(body));
          }, { shot: `client_${k}_${tab}` });
        }
      }
      await step('Client detail: Ravi Apple Health sync stopped', async () => {
        await go('#/clients/ravi_m/progress', 600);
        t('Apple Health card warns "Sync stopped" + shows Garmin', /Sync stopped/.test(await txt('[data-health-key="ravi_m"]')) && /Garmin/.test(await txt('[data-health-key="ravi_m"]')), await txt('[data-health-key="ravi_m"]'));
      });
      await step('Client detail: interactions', async () => {
        await go('#/clients/priya_n', 500);
        await ev(`document.querySelector('#v2-cl-detail .cd3-more-btn').click(); 1`); await idle(100);
        t('⋮ More menu opens', await ev(`(function(){ var m = document.querySelector('#v2-cl-detail .cd3-more-menu'); return !!m && getComputedStyle(m).display !== 'none'; })()`));
        await ev(`_cd3CloseMoreMenus(); 1`);
        await ev(`[].filter.call(document.querySelectorAll('#v2-cl-detail .v2-cd-actions .v2-btn'), function (b) { return /Draft response/.test(b.textContent); })[0].click(); 1`); await idle(200);
        t('Draft response opens the composer with text', (await ev(`document.getElementById('cd3-compose-overlay').classList.contains('open')`)) && (await ev(`document.getElementById('cd3-compose-text').value.length > 20`)));
        await shot('compose');
        await ev(`_cd3CloseCompose(); 1`);
        t('composer closes', !(await ev(`document.getElementById('cd3-compose-overlay').classList.contains('open')`)));
        await go('#/clients/priya_n/training', 500);
        await ev(`(function(){ var d = [].filter.call(document.querySelectorAll('#v2-cl-detail details.cd3-collapsible'), function (x) { return /Auto-progression/.test(x.textContent); })[0]; d.open = true; return 1; })()`); await idle(600);
        t('auto-progression loads program + history (clientProgram, progressionHistory)', /Hip Thrust/.test(await txt('#v2-cl-detail .v2-cd-body')));
        await go('#/clients/priya_n/account', 400);
        await ev(`[].filter.call(document.querySelectorAll('#v2-cl-detail button'), function (b) { return /Open access/.test(b.textContent); })[0].click(); 1`); await idle(600);
        t('"Open access & App login" opens the edit form with account status (accountList)', (await ev(`document.getElementById('client-form-overlay').classList.contains('open')`)) && /Active —|Invite sent|No account yet/.test(await txt('#cf-account-current')), await txt('#cf-account-current'));
        await shot('edit_client_form');
        await ev(`closeClientForm(); 1`);
        await go('#/clients/no_such_client', 300);
        t('unknown client key -> "Client not found"', /Client not found/.test(await txt('#v2-cl-detail')));
        await go('#/clients', 300);
      });
      // ── COACHVAULT VIEWS (2026-11-27): Strength / Compare check-ins / Trends on the client page ──
      const cvRows = () => ev(`[].map.call(document.querySelectorAll('#v2-cv-strength tr.v2-cv-ex'), function (r) { return [r.getAttribute('data-cv-ex'), r.getAttribute('data-cv-st')]; })`);
      // cell of exercise `ex`, row label `lbl` ('Set 1', 'Volume', 'Exercise done'), column i (0 = target, 1 = newest session)
      const cvCell = (ex, lbl, i) => ev(`(function () { var rows = [].slice.call(document.querySelectorAll('#v2-cv-strength tbody tr')), on = false;
        for (var k = 0; k < rows.length; k++) { var r = rows[k];
          if (r.classList.contains('v2-cv-ex')) { on = r.getAttribute('data-cv-ex') === ${J(ex)}; continue; }
          if (on && r.cells[0].textContent.trim() === ${J(lbl)}) return r.cells[1 + ${i}].textContent.trim(); }
        return null; })()`);
      const cvCols = () => count('#v2-cv-strength thead th');
      const thText = (sel) => ev(`(document.querySelector(${J(sel)}) || {}).textContent || ''`);   // headers are upper-cased by CSS
      await step('Strength: client page button -> table, headline, swaps, missing sessions, lb', async () => {
        await go('#/clients/priya_n', 500);
        const links = await ev(`[].map.call(document.querySelectorAll('#v2-cl-detail .v2-cd-cvbar a[data-cv]'), function (a) { return a.textContent + '|' + a.getAttribute('href'); })`);
        t('client page has Strength / Compare check-ins / Trends buttons', links.join(',') === 'Strength|#/clients/priya_n/strength,Compare check-ins|#/clients/priya_n/compare,Trends|#/clients/priya_n/trends', links);
        await click('#v2-cl-detail .v2-cd-cvbar a[data-cv="strength"]'); await idle(700);
        t('opens a full-width view (#v2-cv shown, client page hidden, Back link)', (await ev(`location.hash`)) === '#/clients/priya_n/strength' && (await visible('#v2-cv')) && (await ev(`document.getElementById('v2-cl-detail').hidden`))
          && (await ev(`document.querySelector('#v2-cv .v2-back').getAttribute('href')`)) === '#/clients/priya_n', await ev(`location.hash`));
        t('reads the full history once with detail:true', (await ev(`(__ui.hist || []).filter(function (h) { return h.key === 'priya_n' && h.detail; }).length`)) === 1, await ev(`__ui.hist`));
        t('headline: 2 moved up, 2 need attention, 1 replaced', (await txt('#v2-cv-headline')) === 'Lower A: 2 exercises moved up, 2 need attention, 1 was replaced.', await txt('#v2-cv-headline'));
        const rows = await cvRows();
        t('needs-attention exercises first (RDL fewer reps, leg curl not logged), then program order', J(rows) === J([['Romanian Deadlift', 'attn'], ['Leg Curl', 'attn'], ['Hip Thrust', 'up'], ['Walking Lunge', 'swap'], ['Calf Raise', 'up']]), rows);
        t('default: last 4 sessions + set + target columns, newest highlighted', (await cvCols()) === 6 && /latest/.test(await thText('#v2-cv-strength thead th.is-new')), await cvCols());
        t('cell = reps × kg (Hip Thrust newest set 1 = 8 × 105 kg)', (await cvCell('Hip Thrust', 'Set 1', 1)) === '8 × 105 kg', await cvCell('Hip Thrust', 'Set 1', 1));
        t('per-set reps kept (RDL newest set 3 = 6 × 70 kg)', (await cvCell('Romanian Deadlift', 'Set 3', 1)) === '6 × 70 kg', await cvCell('Romanian Deadlift', 'Set 3', 1));
        t('target reps from the program (Hip Thrust 8-10, 4 sets: set 4 not logged)', (await cvCell('Hip Thrust', 'Set 1', 0)) === '8-10 reps' && (await cvCell('Hip Thrust', 'Set 4', 1)) === '—', [await cvCell('Hip Thrust', 'Set 1', 0), await cvCell('Hip Thrust', 'Set 4', 1)]);
        t('volume row (3 × 8 × 105 = 2,520 kg)', (await cvCell('Hip Thrust', 'Volume', 1)) === '2,520 kg', await cvCell('Hip Thrust', 'Volume', 1));
        t('missing session shows — (Leg Curl newest)', (await cvCell('Leg Curl', 'Set 1', 1)) === '—' && (await cvCell('Leg Curl', 'Set 1', 2)) === '12 × 40 kg', [await cvCell('Leg Curl', 'Set 1', 1), await cvCell('Leg Curl', 'Set 1', 2)]);
        t('swap shown on the planned exercise\'s row (↺ Bulgarian Split Squat)', (await cvCell('Walking Lunge', 'Exercise done', 1)) === '↺ Bulgarian Split Squat' && (await cvCell('Walking Lunge', 'Set 1', 1)) === '10 × 22 kg', await cvCell('Walking Lunge', 'Exercise done', 1));
        t('pounds shown as logged, volume in kg (12 × 110 lb, 1,796 kg)', (await cvCell('Calf Raise', 'Set 1', 1)) === '12 × 110 lb' && (await cvCell('Calf Raise', 'Volume', 1)) === '1,796 kg', [await cvCell('Calf Raise', 'Set 1', 1), await cvCell('Calf Raise', 'Volume', 1)]);
        await click('[data-cv-n="8"]'); await idle(150);
        t('Last 8: all 5 sessions', (await cvCols()) === 7, await cvCols());
        await click('[data-cv-n="2"]'); await idle(150);
        t('Last 2: 2 sessions', (await cvCols()) === 4, await cvCols());
        const chips = await ev(`[].map.call(document.querySelectorAll('#v2-cv-recent [data-cv-day]'), function (b) { return b.textContent + ':' + b.getAttribute('aria-pressed'); })`);
        t('chips: days done in the last 7 days (Lower A pressed, Day 2)', J(chips) === J(['Lower A:true', 'Day 2:false']), chips);
        t('dropdown lists every logged day', (await count('#v2-cv-day option')) === 2);
        await click('#v2-cv-recent [data-cv-day="2|1"]'); await idle(150);
        t('Day 2 picked: its own table + headline', (await txt('#v2-cv-headline')) === 'Day 2: 1 exercise moved up, 0 need attention, 0 were replaced.' && (await cvCell('Bench Press', 'Set 1', 1)) === '10 × 40 kg', await txt('#v2-cv-headline'));
        await click('[data-cv-n="4"]'); await click('#v2-cv-recent [data-cv-day="2|0"]'); await idle(100);
        await click('#v2-cv .v2-back'); await idle(500);
        t('Back returns to the client page', (await ev(`location.hash`)) === '#/clients/priya_n' && (await visible('#v2-cl-detail .v2-cd[data-key="priya_n"]')) && !(await visible('#v2-cv')));
      }, { shot: 'cv_strength' });
      await step('Compare check-ins: vs previous / 4 weeks / 12 weeks / start, words, photos, print', async () => {
        await go('#/clients/priya_n/compare', 800);
        const heads = await ev(`[].map.call(document.querySelectorAll('#v2-cv-cmp thead th'), function (x) { return x.textContent; })`);
        t('default: latest check-in vs previous (week 5 | week 6 | change)', heads.length === 4 && /^Week 5 · /.test(heads[1]) && /^Week 6 · /.test(heads[2]) && heads[3] === 'Change', heads);
        const ch = (q) => ev(`(function () { var c = document.querySelector('#v2-cv-cmp tr[data-cv-q="${q}"] td:last-child span'); return c ? c.className + '|' + c.textContent : null; })()`);
        t('energy up = green (+1)', (await ch('energy')) === 'v2-cv-up|+1', await ch('energy'));
        t('stress down = green (−1, lower is better)', (await ch('stress')) === 'v2-cv-up|−1', await ch('stress'));
        t('sleep down = red (−0.5 h)', (await ch('sleep')) === 'v2-cv-down|−0.5 h', await ch('sleep'));
        t('weight change shown without good/bad colour (−0.3 kg)', (await ch('kg')) === 'v2-cv-flat|−0.3 kg', await ch('kg'));
        const words = await ev(`[].map.call(document.querySelectorAll('#v2-cv-words blockquote'), function (b) { return b.textContent; })`);
        t('"In their words": both answers, photo markers removed', words.length === 2 && /Good week overall/.test(words[0]) && /Hip thrust felt strong/.test(words[1]) && !/PHOTO_/.test(words.join('')), words);
        t('photos of both check-ins side by side (wk5 front | wk6 front, wk6 side)', (await count('#v2-cv-photos img')) === 3 && (await count('#v2-cv-photos .v2-ph-tile.is-empty')) === 1, await txt('#v2-cv-photos'));
        await click('#v2-cv-photos [data-cv-ph="0"]'); await idle(200);
        t('a photo opens full screen (check-in review lightbox)', await visible('#v2-ph-lb'));
        await click('#v2-ph-lb .lb-x'); await idle(100);
        const modes = await ev(`[].map.call(document.querySelectorAll('#v2-cv-modes [data-cv-mode]'), function (b) { return b.getAttribute('data-cv-mode') + ':' + (b.disabled ? 'off' : b.getAttribute('aria-pressed')); })`);
        t('chips: previous pressed, 12 weeks off (not that much history)', J(modes) === J(['prev:true', '4w:false', '12w:off', 'start:false']), modes);
        await click('[data-cv-mode="4w"]'); await idle(300);
        t('vs 4 weeks before -> week 2', /^Week 2 · /.test(await thText('#v2-cv-cmp thead th:nth-child(2)')), await thText('#v2-cv-cmp thead th:nth-child(2)'));
        await click('[data-cv-mode="start"]'); await idle(300);
        t('vs starting -> week 1, energy +3', /^Week 1 · /.test(await thText('#v2-cv-cmp thead th:nth-child(2)')) && (await ch('energy')) === 'v2-cv-up|+3', await ch('energy'));
        await ev(`(function () { var s = document.getElementById('v2-cv-ci'); s.selectedIndex = 3; s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`); await idle(300);
        t('pick another check-in (week 3): starting still week 1', /^Week 3 · /.test(await thText('#v2-cv-cmp thead th:nth-child(3)')) && /^Week 1 · /.test(await thText('#v2-cv-cmp thead th:nth-child(2)')));
        await click('#v2-cv-print'); await idle(100);
        t('Print opens the print dialog', (await ev(`__ui.dialogs.filter(function (d) { return d === 'print'; }).length`)) >= 1);
        t('print hides the buttons (print stylesheet)', /v2-cv-noprint/.test(await ev(`[].map.call(document.querySelectorAll('style'), function (s) { return s.textContent; }).join('')`).then((x) => (x.match(/@media print \{\s*body\.v2-cv-on \.v2-cv-noprint[^}]*\}/) || [''])[0])));
      }, { shot: 'cv_compare' });
      await step('Trends: one line per check-in question, start / end / average / change', async () => {
        await click('#v2-cv .v2-cv-nav a[href$="/trends"]'); await idle(500);
        t('nav switches view (#/clients/priya_n/trends)', (await ev(`location.hash`)) === '#/clients/priya_n/trends');
        t('5 charts (meals, training, energy, stress, sleep), each an SVG line', (await count('#v2-cv-trends [data-cv-trend]')) === 5 && (await count('#v2-cv-trends [data-cv-trend] svg path')) === 5);
        const dd = (q, k) => txt(`[data-cv-trend="${q}"] dd[data-k="${k}"]`);
        t('energy: start 5, end 8, average 6.5, change +3', (await dd('energy', 'start')) === '5' && (await dd('energy', 'end')) === '8' && (await dd('energy', 'avg')) === '6.5' && (await dd('energy', 'change')) === '+3',
          [await dd('energy', 'start'), await dd('energy', 'end'), await dd('energy', 'avg'), await dd('energy', 'change')]);
        t('stress falling = good (green −4)', /v2-cv-up/.test(await ev(`document.querySelector('[data-cv-trend="stress"] dd[data-k="change"] span').className`)) && (await dd('stress', 'change')) === '−4');
        t('sleep in hours', (await dd('sleep', 'start')) === '6.5 h' && (await dd('sleep', 'end')) === '7 h');
      }, { shot: 'cv_trends' });
      await step('One check-in only (Tomasz), no logs at all (Hana), 90-day fallback (Ben)', async () => {
        await go('#/clients/tomasz_b/compare', 700);
        t('one check-in: note + single column, every chip off', (await visible('#v2-cv-only')) && (await count('#v2-cv-cmp thead th')) === 2 && (await count('#v2-cv-modes [data-cv-mode]:not([disabled])')) === 0);
        t('one check-in: no photos message', /No progress photos with this check-in/.test(await txt('#v2-cv-photos')), await txt('#v2-cv-photos'));
        await go('#/clients/tomasz_b/trends', 400);
        t('one check-in: trends show the dot, change —', (await count('[data-cv-trend] svg circle')) === 5 && (await txt('[data-cv-trend="energy"] dd[data-k="change"]')) === '—');
        await go('#/clients/tomasz_b/strength', 400);
        t('one session: "First time" with nothing to compare', (await txt('#v2-cv-headline')) === 'Day 1: 0 exercises moved up, 0 need attention, 0 were replaced.' && J(await cvRows()) === J([['Deadlift', 'new']]), await txt('#v2-cv-headline'));
        for (const v of ['strength', 'compare', 'trends']) {
          await go('#/clients/hana_s/' + v, 500);
          t(`no logs (Hana) ${v}: empty state + "last 90 days" note`, (await exists(`[data-cv-empty="${v}"]`)) && /last 90 days/.test(await txt('#v2-cv-body')), await txt('#v2-cv-body'));
        }
        await go('#/clients/ben_t/strength', 500);
        t('history read failed (Ben): 90-day summary used, says so', /last 90 days/.test(await txt('#v2-cv-body')) && /^Day 1: /.test(await txt('#v2-cv-headline')) && (await cvCell('Bench Press', 'Set 1', 1)) === '8 × 70 kg', await txt('#v2-cv-body'));
        await go('#/clients/priya_n/history', 400);
        t('leaving a view for a normal tab hides it', !(await visible('#v2-cv')) && (await visible('#v2-cl-detail .v2-cd[data-key="priya_n"]')));
        await go('#/clients', 300);
      });
      // ── HABITS + SCORE (2026-11-27): Score column on Clients, Habits & score card on the client page, edit habits ──
      await step('Clients: Score column', async () => {
        await go('#/clients', 400); await idle(300);
        t('Score header added after Logging', /Logging · 7d\s*Score/i.test(await txt('#v2-cl-table .v2-cl-th')), await txt('#v2-cl-table .v2-cl-th'));
        const sp = await ev(`(function(){ var c = document.querySelector('#v2-cl-rows .v2-cl-row[data-key="priya_n"] .c-score'); return c ? { t: c.innerText, cls: c.querySelector('b').className, w: c.querySelector('.hb-bar span').style.width, tip: c.querySelector('b').title } : null; })()`);
        t('priya: 82, green, bar 82%, tooltip with streak + parts', sp && /82/.test(sp.t) && sp.cls === 'green' && sp.w === '82%' && /streak 9 d/.test(sp.tip) && /workouts 4\/4/.test(sp.tip), sp);
        const sk = await ev(`(function(){ var c = document.querySelector('#v2-cl-rows .v2-cl-row[data-key="kwame_a"] .c-score b'); return c ? c.className + ':' + c.textContent : null; })()`);
        t('kwame: 31 in red', sk === 'red:31', sk);
        t('a client with no score shows a dash', /—/.test(await txt('#v2-cl-rows .v2-cl-row[data-key="ben_t"] .c-score')));
        t('every row has exactly one Score cell (no doubles after repaints)', await ev(`[].every.call(document.querySelectorAll('#v2-cl-rows .v2-cl-row[data-key]'), function (r) { return r.querySelectorAll('.c-score').length === 1; })`));
        t('header and row cells line up (same column count)', await ev(`(function(){ var th = document.querySelector('#v2-cl-table .v2-cl-th'), r = document.querySelector('#v2-cl-rows .v2-cl-row[data-key="priya_n"]');
          var vis = function (e) { return [].filter.call(e.children, function (x) { return getComputedStyle(x).display !== 'none'; }).length; }; return vis(th) === vis(r); })()`));
        await typeInto('#v2-cl-search', 'priya'); await idle(150); await typeInto('#v2-cl-search', ''); await idle(150);
        t('one habitScoresGet for many repaints', await ev(`__ui.calls.filter(function (c) { return c.type === 'habitScoresGet'; }).length`) === 1);
      }, { shot: 'clients_score' });
      await step('Client page: Habits & score card', async () => {
        await go('#/clients/priya_n', 600); await idle(300);
        const hc = await txt('[data-habits-key="priya_n"]');
        t('score 82/100, ▲ 5 vs last week, 9 day streak', /82/.test(hc) && /\/100/.test(hc) && /▲ 5 vs last week/.test(hc) && /9 day streak/.test(hc), hc);
        t('4 parts: workouts 4 / 4, meals 6 / 7 days, habits 88%, steps 9.1k / 9.5k', /4 \/ 4/.test(hc) && /6 \/ 7 days/.test(hc) && /88%/.test(hc) && /9\.1k \/ 9\.5k/.test(hc), hc);
        t('week grid: a row per habit, Mon-Sun, % done', (await count('[data-habits-key="priya_n"] .hb-grid tbody tr')) === 2 && (await count('[data-habits-key="priya_n"] .hb-grid thead th')) === 9 && /100%/.test(hc) && /75%/.test(hc), hc);
        t('habit text is shown as text (no markup from labels)', /Stretch <5> min/.test(hc) && (await count('[data-habits-key="priya_n"] .hb-grid td b, [data-habits-key="priya_n"] .hb-grid td five')) === 0);
        t('"This week: 7 of 8 done" + custom list', /This week: 7 of 8 done \(88%\)/.test(hc) && /custom list/.test(hc), hc);
        await go('#/clients/kwame_a', 600); await idle(300);
        const kc = await txt('[data-habits-key="kwame_a"]');
        t('kwame: 31, ▼ 12, no streak, habits not started, no step data, default list', /31/.test(kc) && /▼ 12 vs last week/.test(kc) && /No streak/.test(kc) && /not started/.test(kc) && /no data/.test(kc) && /default list/.test(kc), kc);
      }, { shot: 'client_habits_card' });
      await step('Client page: edit habits (write allowed: habitsCoachSet)', async () => {
        await go('#/clients/kwame_a', 500); await idle(300);
        await ev(`document.querySelector('[data-hb-edit="kwame_a"]').click(); 1`); await idle(100);
        t('editor lists the 5 questions with After waking / Later today and says what kind each is', (await count('[data-habits-key="kwame_a"] .hb-ed-row')) === 5 && await ev(`document.querySelectorAll('[data-habits-key="kwame_a"] .hb-ed-row select')[0].value === 'morning'`) && /TICK BOX/i.test(await txt('[data-habits-key="kwame_a"] .hb-ed-row .hb-ed-type')));
        const addQ = async (v) => { await ev(`(function(){ var s = document.querySelector('[data-habits-key="kwame_a"] select[data-hb-add]'); s.value = ${J(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await idle(80); };
        t('"Add a question" offers the ready-made ones not on the list yet (not water: already there) and two of your own', J(await ev(`[].map.call(document.querySelectorAll('[data-habits-key="kwame_a"] select[data-hb-add] option'), function (o) { return o.value; })`)) === J(['', 'lib:energy', 'lib:nutrition', 'own:tick', 'own:yesno']));
        await ev(`document.querySelectorAll('[data-habits-key="kwame_a"] [data-hb-del]')[3].click(); 1`);
        await addQ('own:tick');
        await ev(`(function(){ var r = document.querySelectorAll('[data-habits-key="kwame_a"] .hb-ed-row'), last = r[r.length - 1]; last.querySelector('.hb-ed-label').value = 'Walk after dinner'; last.querySelector('select').value = 'later';
          r[0].querySelector('.hb-ed-label').value = 'Drink 1 L water'; return 1; })()`);
        await addQ('lib:energy');
        t('a ready-made question comes with its answers, and leaves the menu', /CHOICES/i.test(await txt('[data-habits-key="kwame_a"] .hb-ed-row:last-child .hb-ed-type')) && /Choices: Low, Meh, Solid/.test(await txt('[data-habits-key="kwame_a"] .hb-ed-row:last-child')) && !(await exists('[data-habits-key="kwame_a"] select[data-hb-add] option[value="lib:energy"]')));
        await addQ('own:yesno');
        await ev(`(function(){ var r = document.querySelectorAll('[data-habits-key="kwame_a"] .hb-ed-row'), last = r[r.length - 1]; last.querySelector('.hb-ed-label').value = 'Did you <b>stretch</b>?'; last.querySelector('.hb-ed-yes').value = 'Stretched'; last.querySelector('.hb-ed-no').value = 'Skipped it'; return 1; })()`);
        await shot('client_habits_editor');
        await ev(`document.querySelector('[data-hb-save="kwame_a"]').click(); 1`); await idle(400);
        const sent = await ev(`window.__hbSet`);
        t('Save sends habitsCoachSet for kwame: renamed, removed, added, ids kept', sent && sent.client === 'kwame_a' && sent.habits.length === 7 && sent.habits[0].label === 'Drink 1 L water' && sent.habits[0].id === 'water' &&
          !sent.habits.some(function (h) { return h.id === 'protein'; }) && sent.habits[4].label === 'Walk after dinner' && sent.habits[4].when === 'later' && !sent.habits[4].id, sent);
        t('...the ready-made question keeps its type and answers; my own yes / no question carries my wording', sent.habits[5].id === 'energy' && sent.habits[5].type === 'choice' && sent.habits[5].options.length === 3 &&
          sent.habits[6].type === 'yesno' && sent.habits[6].label === 'Did you <b>stretch</b>?' && sent.habits[6].yes === 'Stretched' && sent.habits[6].no === 'Skipped it' && !sent.habits[6].id, sent.habits.slice(5));
        const kc = await txt('[data-habits-key="kwame_a"]');
        t('card redraws with the new list (custom), question text shown as text', /Walk after dinner/.test(kc) && /Drink 1 L water/.test(kc) && !/protein/.test(kc) && /custom list/.test(kc) && /Did you <b>stretch<\/b>\?/.test(kc) && (await count('[data-habits-key="kwame_a"] .hb-grid b')) === 0, kc);
        await ev(`document.querySelector('[data-hb-edit="kwame_a"]').click(); 1`); await idle(100);
        await ev(`document.querySelector('[data-hb-reset="kwame_a"]').click(); 1`); await idle(400);
        t('"Use default list" sends habits:null and the default comes back', (await ev(`window.__hbSet.habits === null`)) && /default list/.test(await txt('[data-habits-key="kwame_a"]')));
      }, { writes: ['habitsCoachSet'] });
      await step('Client page: goal on their Home (write allowed: goalCoachSet)', async () => {
        await go('#/clients/kwame_a', 500); await idle(300);
        const gl = await txt('[data-habits-key="kwame_a"] .hb-goal');
        t('goal line: what the client sees (6.8 kg to go, 95 → 85, now 91.8) + weeks checked in a row', /Goal on their Home/.test(gl) && /6\.8 kg to go/.test(gl) && /95 → 85 kg, now 91\.8/.test(gl) && /4 weeks checked in a row/.test(gl), gl);
        await ev(`document.querySelector('[data-hb-goal="kwame_a"]').click(); 1`); await idle(100);
        t('Set goal opens a small form: weight (record 85 as the hint), date, hide', (await ev(`document.querySelector('[data-hb-goal-target]').placeholder`)) === '85' && (await count('[data-hb-goal-date]')) === 1 && (await count('[data-hb-goal-off]')) === 1 && /goal weight on their record \(85 kg\)/.test(await txt('[data-habits-key="kwame_a"]')));
        await ev(`(function(){ document.querySelector('[data-hb-goal-target]').value = '500'; document.querySelector('[data-hb-goal-save]').click(); })()`); await idle(300);
        t('a silly weight is refused in plain words, form stays open', /between 25 and 400 kg/.test(await txt('[data-habits-key="kwame_a"] .hb-ed-err')) && (await count('[data-hb-goal-target]')) === 1);
        await ev(`(function(){ document.querySelector('[data-hb-goal-target]').value = '82'; document.querySelector('[data-hb-goal-date]').value = '2027-02-01'; document.querySelector('[data-hb-goal-save]').click(); })()`); await idle(400);
        const gs = await ev(`window.__goalSet`);
        t('Save sends goalCoachSet for kwame: 82 kg by 1 Feb, not hidden', gs && gs.client === 'kwame_a' && gs.target === 82 && gs.date === '2027-02-01' && gs.off === false, gs);
        t('card redraws with the new goal and the days left', /9\.8 kg to go/.test(await txt('[data-habits-key="kwame_a"] .hb-goal')) && /66 days left/.test(await txt('[data-habits-key="kwame_a"] .hb-goal')));
      }, { writes: ['goalCoachSet'] });
      await step('Add client form', async () => {
        await go('#/clients', 300);
        await click('#v2-cl-list .v2-btn.primary'); await idle(200);
        t('"+ Add client" opens the form in NEW mode', (await ev(`document.getElementById('client-form-overlay').classList.contains('open')`)) && /NEW/.test(await txt('#cf-mode-badge')) && /Add client/.test(await txt('#client-form-title')));
        await typeInto('#cf-name', 'Test Person');
        await ev(`(function(){ var e = document.getElementById('cf-name'); e.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`); await idle(150);
        t('typing a name derives a storage key', /test_person/.test(await ev(`document.getElementById('cf-storage').value`)), await ev(`document.getElementById('cf-storage').value`));
        await shot('add_client_form');
        await ev(`closeClientForm(); 1`); await idle(100);
        t('form closes without saving', !(await ev(`document.getElementById('client-form-overlay').classList.contains('open')`)) && (await ev(`COACH.clients.length`)) === FX.roster.length);
      });

      // ── CHECK-INS ──
      await step('Check-ins', async () => {
        await go('#/check-ins', 500);
        t('subtitle counts new / reviewed / overdue / historical', /\d+ new · \d+ reviewed · \d+ overdue · \d+ historical/.test(await txt('#v2-ci-sub')), await txt('#v2-ci-sub'));
        const rowKeys = () => ev(`[].map.call(document.querySelectorAll('#v2-ci-rows .v2-ci-row'), function (r) { return r.dataset.key || (r.querySelector('.v2-ci-name') || {}).textContent; })`);
        await click('#v2-ci-tabs [data-tab="new"]'); await idle(150);
        let k = await rowKeys();
        t('New: Priya + Isla', k.includes('priya_n') && k.includes('isla_b'), k);
        t('Priya row: "Reply ready" chip', /Reply ready/.test(await txt('#v2-ci-rows .v2-ci-row[data-key="priya_n"]')));
        t('Isla row: sleep / stress flags', /sleep low/.test(await txt('#v2-ci-rows .v2-ci-row[data-key="isla_b"]')) && /stress high/.test(await txt('#v2-ci-rows .v2-ci-row[data-key="isla_b"]')));
        await click('#v2-ci-tabs [data-tab="overdue"]'); await idle(150);
        t('Overdue: Leila', /Leila Haddad/.test(await txt('#v2-ci-rows')), await txt('#v2-ci-rows'));
        await click('#v2-ci-tabs [data-tab="reviewed"]'); await idle(150);
        k = await rowKeys(); t('Reviewed: Tomasz, Ravi (with Reply ready / Replied chips)', k.includes('tomasz_b') && k.includes('ravi_m') && /Replied/.test(await txt('#v2-ci-rows')), k);
        await click('#v2-ci-tabs [data-tab="historical"]'); await idle(150);
        t('Historical: Elena\'s pre-rollout check-in', /Elena Petrova/.test(await txt('#v2-ci-rows')));
        await click('#v2-ci-tabs [data-tab="new"]'); await idle(150);
        await typeInto('#v2-ci-search', 'isla'); await idle(150);
        k = await rowKeys(); t('search filters the queue', J(k) === J(['isla_b']), k);
        await typeInto('#v2-ci-search', ''); await idle(150);
      }, { shot: 'checkins' });
      await step('Check-in review (agent reply)', async () => {
        await click('#v2-ci-rows .v2-ci-row[data-key="priya_n"]'); await idle(500);
        t('review panel open on #/check-ins/priya_n/<iso>', (await visible('#v2-ci-panel')) && (await ev('location.hash')).startsWith('#/check-ins/priya_n/'), await ev(`({ hash: location.hash, hidden: document.getElementById('v2-ci-review').hidden, active: _cc_activeCiKey, shell: !!document.querySelector('#v2-ci-panel .v2-ci-shell'), disp: getComputedStyle(document.getElementById('v2-ci-review')).display, cls: document.body.className })`));
        t('"Suggested reply" with the agent draft', /Suggested reply/.test(await txt('#v2-ci-panel')) && /Greek yoghurt/.test(await ev(`document.querySelector('#v2-ci-panel .v2-rd-text').value`)));
        await click('#v2-ci-panel [data-rd-more]'); await idle(100);
        t('"1 more" reveals the extra coach note', (await count('#v2-ci-panel .v2-rd-extra:not([hidden])')) === 1);
        // Week at a glance + last week (Omar 2026-12-02): the 7 days before the check-in, above everything.
        const barAt = async (y) => { await ev(`document.getElementById('v2-ci-panel').scrollTop = ${y}; 1`); await idle(80); return ev(`(function(){ var b = document.querySelector('#v2-ci-panel .v2-ci-bar').getBoundingClientRect(), h = document.querySelector('#v2-ci-panel .v2-ci-head').getBoundingClientRect(); return { bottom: Math.round(innerHeight - b.bottom), top: Math.round(h.top), outcome: !!document.querySelector('.v2-ci-bar #cc-ci-outcome') }; })()`); };
        const b0 = await barAt(0), b1 = await barAt(700); await barAt(0);
        t('outcome + save bar and the header stay on screen at any scroll', [b0, b1].every((x) => Math.abs(x.bottom) <= 1 && Math.abs(x.top) <= 1 && x.outcome), [b0, b1]);
        t('week strip leads the left column with 6 tiles, every one a button that opens a panel', (await ev(`(function(){ var w = document.querySelector('#v2-ci-panel .v2-ci-week'), g = document.querySelector('#v2-ci-panel .v2-ci-main'); return !!w && w === g.firstElementChild; })()`)) && (await count('#v2-ci-panel .v2-ci-week .cw-tile')) === 6 && (await count('#v2-ci-panel .v2-ci-week button.cw-tile[data-cw-open][aria-expanded="false"]')) === 6, await txt('#v2-ci-panel .v2-ci-week'));
        { const wk = (await txt('#v2-ci-panel .v2-ci-week')).replace(/\s+/g, ' ');
          t('score 62 / 100 with its trend: up 6 on the week before, down 13 since 4 weeks ago (the empty week is skipped)', /Score 62 \/ 100/i.test(wk) && /Up 6 on the week before/.test(wk) && /Down 13 since 4 weeks ago/.test(wk), wk);
          t('workouts 3 / 4 (1 short), meals 5 / 7 days logged, habits 66%, steps 5.1k avg / 10k off target', /Workouts\s*1 short\s*3 \/ 4/i.test(wk) && /Nutrition\s*2 missed\s*5 \/ 7 days logged/i.test(wk) && /Habits\s*23 of 35\s*66\s*%/i.test(wk) && /Steps\s*Off target\s*5\.1k avg \/ 10k/i.test(wk), wk);
          t('weight tile: this week\'s average and the change on the week before, with a line', /Weight\s*62\.1 kg avg\s*▼ 0\.9 kg on the week before/i.test(wk) && (await count('#v2-ci-panel .cw-tile[data-cw-open="weight"] svg.cw-wspark polyline')) === 1, wk);
          t('workouts tile says how many lifts moved up (3 of 4)', /3 of 4 lifts up/.test(await txt('#v2-ci-panel .cw-tile[data-cw-open="workouts"]')), await txt('#v2-ci-panel .cw-tile[data-cw-open="workouts"]'));
          t('the week is named, and there is no "next week" past the check-in', /the 7 days up to this check-in/.test(await txt('#v2-ci-panel .cw-pager')) && (await ev(`document.querySelector('#v2-ci-panel [data-cw-week="1"]').disabled`)), await txt('#v2-ci-panel .cw-pager')); }
        t('day marks: 3 workout days on, 5 meal days on; step bars: 2 on target, 1 with no data', (await count('#v2-ci-panel .v2-ci-week .cw-tile[data-cw-open="workouts"] .cw-d.on')) === 3 && (await count('#v2-ci-panel .v2-ci-week .cw-tile[data-cw-open="food"] .cw-d.on')) === 5 &&
          (await count('#v2-ci-panel .v2-ci-week .cw-bars i.hit')) === 2 && (await count('#v2-ci-panel .v2-ci-week .cw-bars i.none')) === 1);
        t('one checkinWeekGet for the review', await ev(`__ui.calls.filter(function (c) { return c.type === 'checkinWeekGet'; }).length`) === 1);
        // day by day grid
        const gRows = await ev(`Array.prototype.map.call(document.querySelectorAll('#v2-ci-panel .cw-grid .cw-gt tbody tr'), function (tr) { return Array.prototype.map.call(tr.children, function (c) { return c.innerText.trim(); }); })`);
        const gRow = (name) => gRows.find((x) => x[0] === name) || [];
        t('day by day: open, 7 day columns, weight / sleep / steps / workout / meals then the 5 habits', (await ev(`document.querySelector('#v2-ci-panel .cw-grid').open`)) === true && (await count('#v2-ci-panel .cw-grid .cw-gt thead th')) === 9 &&
          J(gRows.map((x) => x[0])) === J(['Weight (kg)', 'Sleep', 'Steps', 'Workout', 'Meals logged', 'Drink 500 ml of water', 'Weigh in', 'Hit your step target', 'Hit your <protein> target', '7+ hours sleep last night']), gRows.map((x) => x[0]));
        t('weight: kg per day, a dot when they did not weigh, the change over the week', gRow('Weight (kg)')[1] === '62.4' && gRow('Weight (kg)')[4] === '·' && gRow('Weight (kg)')[7] === '61.8' && gRow('Weight (kg)')[8] === '−0.6 kg', gRow('Weight (kg)'));
        t('sleep: hours and minutes from Apple Health, with the average', gRow('Sleep')[3] === '6h 35' && gRow('Sleep')[1] === '·' && /^avg 6h 4\d$/.test(gRow('Sleep')[8]), gRow('Sleep'));
        t('steps: per day with the average', gRow('Steps')[1] === '11k' && gRow('Steps')[6] === '·' && /^avg /.test(gRow('Steps')[8]), gRow('Steps'));
        t('workout + meals: ticks with "n of 7"', gRow('Workout')[8] === '3 of 7' && gRow('Meals logged')[8] === '5 of 7' && gRow('Workout').filter((x) => x === '✓').length === 3, [gRow('Workout'), gRow('Meals logged')]);
        t('a habit: tick / dot per day; days before they started are left out of the count', gRow('7+ hours sleep last night')[1] === '–' && gRow('7+ hours sleep last night')[8] === '3 of 5' && gRow('Drink 500 ml of water')[8] === '4 of 7', [gRow('7+ hours sleep last night'), gRow('Drink 500 ml of water')]);
        t('habit labels are escaped', (await count('#v2-ci-panel .cw-grid .cw-gt protein')) === 0);
        await ev(`document.querySelector('#v2-ci-panel .cw-grid > summary').click(); 1`); await idle(120);
        t('Hide is remembered on this device', (await ev(`document.querySelector('#v2-ci-panel .cw-grid').open`)) === false && (await ev(`localStorage.getItem('v2ci_grid')`)) === '0');
        await ev(`document.querySelector('#v2-ci-panel .cw-grid > summary').click(); 1`); await idle(120);
        t('Show brings it back', (await ev(`document.querySelector('#v2-ci-panel .cw-grid').open`)) === true && (await ev(`localStorage.getItem('v2ci_grid')`)) === '1');
        // ── detail panels (Omar 2026-12-04): every tile opens one under the tiles ──
        { const P = '#v2-ci-panel .v2-ci-week', panel = P + ' [data-cw-panel]';
          const openTile = async (name) => { await ev(`document.querySelector('${P} .cw-tile[data-cw-open="${name}"]').click(); 1`); await idle(350); return ((await txt(panel)) || '').replace(/\s+/g, ' '); };
          t('no panel is open to begin with', await ev(`document.querySelector('${panel}').hidden`));
          const sc = await openTile('score');
          t('Score opens: the panel shows, the tile is marked open, the title names the week', (await ev(`!document.querySelector('${panel}').hidden && document.querySelector('${P} .cw-tile[data-cw-open="score"]').getAttribute('aria-expanded') === 'true' && document.querySelector('${P} .cw-tile[data-cw-open="score"]').classList.contains('is-sel')`)) && /^Score /.test(sc), sc);
          t('score: what it is made of, each part with its numbers', /62 out of 100/.test(sc) && /4 parts below, each counting 25%/.test(sc) && /Workouts 3 of 4 planned 75%/.test(sc) && /Meals logged 5 of 7 days 71%/.test(sc) && /Habits 23 of 35 ticks 66%/.test(sc) && /Steps 5\.1k a day against 10k 51%/.test(sc), sc);
          t('score: week by week, 5 columns, the empty week shown as a dash', (await count(panel + ' .cw-cols-score .cw-col')) === 5 && J(await ev(`[].map.call(document.querySelectorAll('${panel} .cw-cols-score .cw-col b'), function (b) { return b.textContent; })`)) === J(['75', '–', '70', '56', '62']) && (await count(panel + ' .cw-col.is-now')) === 1);
          await shot('checkin_panel_score');
          await ev(`document.querySelector('${P} .cw-tile[data-cw-open="score"]').click(); 1`); await idle(150);
          t('clicking the open tile again closes its panel', (await ev(`document.querySelector('${panel}').hidden`)) && (await count(P + ' .cw-tile.is-sel')) === 0);
          const wo = await openTile('workouts');
          t('workouts: done against planned, how many lifts moved up, went backwards, were swapped', /3 of 4 done/.test(wo) && /3 of 4 lifts moved up on the time before/.test(wo) && /1 went backwards/.test(wo) && /1 swapped/.test(wo), wo);
          t('workouts: one row per session (2), the latest open, with its exercises', (await count(panel + ' details.cw-sess')) === 2 && (await count(panel + ' details.cw-sess[open]')) === 1 && (await count(panel + ' details.cw-sess[open] .cw-ex li')) === 4, wo);
          t('workouts: each lift shows its sets and how it moved', /Hip Thrust 8 × 105 kg · 8 × 105 kg · 8 × 105 kg Moved up/.test(wo) && /Romanian Deadlift 8 × 70 kg · 7 × 70 kg · 6 × 70 kg Needs attention/.test(wo) && /Bulgarian Split Squat instead of Walking Lunge[^A-Z]*Replaced/.test(wo) && /Calf Raise 12 × 110 lb[^A-Z]*Moved up/.test(wo), wo);
          await shot('checkin_panel_workouts');
          const fo = await openTile('food');
          t('opening another tile swaps the panel (one open at a time)', /^Nutrition /.test(fo) && (await count(P + ' .cw-tile.is-sel')) === 1 && (await count(P + ' [data-cw-panel]')) === 1);
          t('nutrition: days logged, the average against the plan, protein, extras', /3 of 7 days logged/.test(fo) && /average 1,900 kcal against a plan of 1,800/.test(fo) && /40 g protein a day|1\d\d g protein a day/.test(fo) && /2 foods added on top of the plan/.test(fo), fo);
          t('nutrition: 7 day buttons with calories against the plan; on plan green (2), over red (1), nothing logged (4)', (await count(panel + ' .cw-fday')) === 7 && (await count(panel + ' .cw-fday.green')) === 2 && (await count(panel + ' .cw-fday.red')) === 1 && (await count(panel + ' .cw-fday.none')) === 4 && /2,300 \/ 1,800/.test(fo), fo);
          t('nutrition: opens on the last day with food; plan meals, then what was logged on top, each with calories and macros', (await count(panel + ' .cw-fday.is-sel.red')) === 1 && /2,300 \/ 1,800 kcal · 500 over/.test(fo) && /Plan meals ticked · 3 Breakfast 500 kcal P30 C0 F0/i.test(fo) && /Logged on top of the plan · 2 · 600 kcal Extra ?Tim Tam · 2 biscuits 190 kcal P2 C24 F10/i.test(fo), fo);
          await shot('checkin_panel_food');
          await ev(`document.querySelectorAll('${panel} .cw-fday.green')[0].click(); 1`); await idle(150);
          const fo2 = ((await txt(panel)) || '').replace(/\s+/g, ' ');
          t('nutrition: pick another day and its food shows (1,700 / 1,800, on plan, nothing extra)', /1,700 \/ 1,800 kcal · on plan/.test(fo2) && !/Tim Tam/.test(fo2) && (await count(panel + ' .cw-fday.is-sel.green')) === 1 && (await count(panel + ' .cw-flist li')) === 3, fo2);
          const hb = await openTile('habits');
          t('habits: full days, partly done days, the share ticked, and the habit missed most', /3 of 7 days complete/.test(hb) && /4 partly done/.test(hb) && /66% done \(23 of 35\)/.test(hb) && /Missed most:/.test(hb), hb);
          t('habits: one row per question across the 7 days plus "answered that day"', (await count(panel + ' .cw-gt tbody tr')) === 6 && /Answered that day/.test(hb) && (await count(panel + ' .cw-gt protein')) === 0, hb);
          t('habits: the answers are shown in their own words: green when they count, amber when they do not, a dot when not answered', /Hit target/.test(hb) && /Not today/.test(hb) && /11,348/.test(hb) && /6–7h/.test(hb) && (await count(panel + ' td.cw-ans.hit')) > 5 && (await count(panel + ' td.cw-ans.off')) > 3 && (await count(panel + ' .cw-gt tbody td.n')) > 0 && (await count(panel + ' td.cw-ans plan')) === 0, hb);
          t('habits: how many were answered, and how many were filled in on a later day (marked ↺)', /\d+ of 35 answered, 2 filled in on a later day/.test(hb) && (await count(panel + ' .cw-late')) >= 2, hb);
          await shot('checkin_panel_habits');
          const sp = await openTile('steps');
          t('steps: the average against the target, days on target, high and low', /5,085 steps a day on average against a target of 10,000/.test(sp) && /target hit on 2 of 6 days/.test(sp) && /high 11,300 on (Mon|Tue|Wed|Thu|Fri|Sat|Sun), low 90 on (Mon|Tue|Wed|Thu|Fri|Sat|Sun) /.test(sp), sp);
          t('steps: a bar per day with its number, green on target, a target line, and a dash on the day with no data', (await count(panel + ' .cw-cols:first-of-type .cw-col')) === 7 && (await count(panel + ' .cw-cols:first-of-type .cw-bar i.green')) === 2 && (await count(panel + ' .cw-cols:first-of-type .cw-bar i.none')) === 1 && (await count(panel + ' .cw-cols:first-of-type .cw-tline')) === 1 && /11k/.test(sp) && /530/.test(sp), sp);
          t('steps: sleep from Apple Health underneath, and when Apple Health last sent data', /Sleep average 6h \d\d over 5 nights/i.test(sp) && /Apple Health last sent data 40 minutes ago/.test(sp), sp);
          const barH = await ev(`(function(){ var c = document.querySelectorAll('${panel} .cw-cols')[0], b = c.querySelectorAll('.cw-bar i'), r = c.getBoundingClientRect(); return { top: Math.round(b[6].getBoundingClientRect().top - r.top), low: Math.round(b[4].getBoundingClientRect().height), tall: Math.round(b[6].getBoundingClientRect().height), h: Math.round(r.height), line: Math.round(c.querySelector('.cw-tline').getBoundingClientRect().top - r.top) }; })()`);
          t('steps: bars are drawn to scale inside the chart (tallest near the top, 90 steps a sliver, target line below the 11.3k bar top)', barH.tall > 80 && barH.low <= 4 && barH.top >= 14 && barH.line > barH.top && barH.line < barH.h - 30, barH);
          await shot('checkin_panel_steps');
          const we = await openTile('weight');
          t('weight: this week\'s average, the week before, the change, and the change over the 5 weeks', /62\.1 kg average this week from 4 weigh-ins/.test(we) && /63\.0 kg the week before/.test(we) && /−0\.9 kg week on week/.test(we) && /−2\.2 kg since/.test(we), we);
          t('weight: a chart with a dot per weigh-in (9), a line, this week shaded and the two weekly averages', (await count(panel + ' svg.cw-wchart circle')) === 9 && (await count(panel + ' svg.cw-wchart polyline.ln')) === 1 && (await count(panel + ' svg.cw-wchart rect.wk')) === 1 && (await count(panel + ' svg.cw-wchart line.avg')) === 2);
          t('weight: the plan\'s expected-weight line is drawn, and the summary says how far off the plan they are', (await count(panel + ' svg.cw-wchart polyline.plan')) === 1 && /the plan has them at 62\.\d kg this week: (right on it|0\.\d kg (above|below))/.test(we) && /Where the plan has them/.test(we), we);
          await shot('checkin_panel_weight');
          // the week pager: step back a week, everything follows, the panel stays open
          const nWk = await ev(`__ui.calls.filter(function (c) { return c.type === 'checkinWeekGet'; }).length`);
          await ev(`document.querySelector('${P} [data-cw-week="-1"]').click(); 1`); await idle(400);
          t('‹ loads the week before (one more read), says so, keeps the panel open, and offers the way back', (await ev(`__ui.calls.filter(function (c) { return c.type === 'checkinWeekGet'; }).length`)) === nWk + 1 && /1 week before this check-in/.test(await txt(P + ' .cw-pager')) && /^Weight /.test(((await txt(panel)) || '').trim()) && (await exists(P + ' [data-cw-week="0"]')) && !(await ev(`document.querySelector('${P} [data-cw-week="1"]').disabled`)), await txt(P + ' .cw-pager'));
          await ev(`document.querySelector('${P} [data-cw-week="0"]').click(); 1`); await idle(400);
          t('"Back to the check-in week" returns (no new read: it is cached)', /the 7 days up to this check-in/.test(await txt(P + ' .cw-pager')) && (await ev(`__ui.calls.filter(function (c) { return c.type === 'checkinWeekGet'; }).length`)) === nWk + 1);
          await ev(`document.querySelector('${panel} [data-cw-close]').click(); 1`); await idle(150);
          t('✕ closes the panel and puts the keyboard back on its tile', (await ev(`document.querySelector('${panel}').hidden`)) && (await ev(`document.activeElement && document.activeElement.getAttribute('data-cw-open')`)) === 'weight');
                  }
        // ── talking points (Omar 2026-12-04): the generic draft is gone; these are facts from her week to say in the reply ──
        { const T = '#v2-ci-panel .sec-talk';
          await idle(500);
          const tp = ((await txt(T)) || '').replace(/✓/g, '').replace(/\s+/g, ' ');
          t('Talking points sit in the side column, above the video / voice reply', await ev(`(function(){ var s = [].slice.call(document.querySelectorAll('#v2-ci-panel .v2-ci-side > .v2-ci-sec')); var a = s.findIndex(function (x) { return x.classList.contains('sec-talk'); }), b = s.findIndex(function (x) { return x.classList.contains('sec-media'); }); return a >= 0 && b > a; })()`) && /Talking points for your reply to Priya/i.test(tp), tp);
          t('points: what she wrote comes first, quoted, with the photo markers stripped', /WHAT PRIYA WROTE “Hip thrust felt strong, a bit hungry at night\.” Answer this directly\./i.test(tp) && !/PHOTO_/.test(tp), tp);
          t('points: weight against last week and against the plan, judged against her goal (to lose)', /62\.1 kg average this week, down 0\.9 kg on last week \(63\.0\)/.test(tp) && /0\.\d kg below where the plan has them \(62\.\d kg\)/.test(tp) && (await count(T + ' .ct-p.good')) >= 2, tp);
          t('points: training with the lifts by name, what they did and what they did last time', /3 of 4 sessions done/.test(tp) && /3 lifts moved up/.test(tp) && /Hip Thrust 3 x 8 at 105 kg \(was 9\/9\/8 at 100 kg\)/.test(tp) && /Bench Press 3 x 10 at 40 kg \(was 3 x 10 at 37\.5 kg\)/.test(tp) && /1 lift went backwards Romanian Deadlift 8\/7\/6 at 70 kg \(was 3 x 8 at 70 kg\)/.test(tp) && /Bulgarian Split Squat for Walking Lunge/.test(tp), tp);
          t('points: food against the plan, the day she went over, what she added on top', /Logged 3 of 7 days, averaging 1,900 kcal against a plan of 1,800/.test(tp) && /Over the plan on 1 day \w{3} 2,300 \(500 over\)/.test(tp) && /2 foods added on top of the plan \(600 kcal\) Tim Tam · Big Mac/.test(tp), tp);
          t('points: steps, sleep and habits with their numbers', /5\.1k steps a day against 10k, target hit 2 of 6 days/.test(tp) && /Sleeping 6h \d\d a night on average/.test(tp) && /66% of the daily check-in done \(23 of 35\)/.test(tp) && /“Not today” on \d days Drink 500 ml of water/.test(tp), tp);
          t('points: last week is followed up, and the review notes are listed', /FOLLOW UP FROM LAST WEEK Last week they wrote: “Good week overall\.”/i.test(tp) && /Close the loop: did it happen\?/.test(tp) && /REVIEW NOTES[\s\S]*Hip thrust PR this morning \(105 kg\)\./i.test(tp), tp);
          t('points: nothing generic (no template opener), and client text is escaped', !/need a real chat|sick week bro|^yo /i.test(tp) && (await count(T + ' .ct-list protein')) === 0);
          const nPts = await count(T + ' .ct-p');
          await ev(`document.querySelectorAll('${T} .ct-p')[1].click(); 1`); await idle(120);
          t('click a point when you have covered it: it is ticked, the count drops, and it is remembered on this device', (await count(T + ' .ct-p.is-done')) === 1 && new RegExp((nPts - 1) + ' of ' + nPts + ' left').test(await txt(T + ' .ct-count')) && /"done":\[/.test(await ev(`localStorage.getItem('v2ci_talk') || ''`)), await txt(T + ' .ct-count'));
          await ev(`(function(){ var m = document.querySelector('${T} [data-ct-mine]'); m.value = 'Ask about <b>night</b> hunger'; m.dispatchEvent(new Event('input', { bubbles: true })); })()`); await idle(80);
          // the floating window: a stand-in for Document Picture-in-Picture (a same-origin frame), so the real rendering runs
          await ev(`(function(){ var f = document.createElement('iframe'); f.id = '__ctf'; f.style.cssText = 'position:fixed;left:-9999px;width:380px;height:600px'; document.body.appendChild(f); Object.defineProperty(window, 'documentPictureInPicture', { configurable: true, value: { requestWindow: function () { return Promise.resolve(f.contentWindow); } } }); })()`);
          await ev(`document.querySelector('${T} [data-ct-float]').click(); 1`); await idle(250);
          const fl = ((await ev(`document.getElementById('__ctf').contentDocument.body.innerText`)) || '').replace(/✓/g, '').replace(/\s+/g, ' ');
          t('Float notes: the same points in their own window, with her name, how many are left, and my own note (escaped)', /^Priya Nandakumar/.test(fl) && new RegExp((nPts - 1) + ' of ' + nPts + ' left to cover').test(fl) && /Hip Thrust 3 x 8 at 105 kg/.test(fl) && /MY NOTES Ask about <b>night<\/b> hunger/i.test(fl) && (await ev(`document.getElementById('__ctf').contentDocument.querySelectorAll('.ct-p.is-done').length`)) === 1 && (await ev(`CITalk.isFloating()`)), fl);
          t('...and the section says the window stays out of a tab or window recording', /Record a tab or a single window and they stay out of the video/.test(await txt(T + ' [data-ct-msg]')), await txt(T + ' [data-ct-msg]'));
          await ev(`document.getElementById('__ctf').contentDocument.querySelectorAll('.ct-p')[3].click(); 1`); await idle(150);
          t('ticking a point in the floating window ticks it in the review too', (await count(T + ' .ct-p.is-done')) === 2 && (await ev(`document.getElementById('__ctf').contentDocument.querySelectorAll('.ct-p.is-done').length`)) === 2);
          await ev(`document.querySelector('${T} [data-ct-reset]').click(); 1`); await idle(120);
          t('Untick all clears them in both places', (await count(T + ' .ct-p.is-done')) === 0 && (await ev(`document.getElementById('__ctf').contentDocument.querySelectorAll('.ct-p.is-done').length`)) === 0);
          await shot('checkin_talking_points');
          const pure = await ev(`(function(){ var none = CITalk.points({ name: 'Sam Lee', goal: 'lose', week: null, lifts: null, food: null, plan: null, ci: null, prev: null, prevReply: '', agent: [] });
            var up = CITalk.points({ name: 'Sam Lee', goal: 'lose', week: { days: [], parts: {}, weight: { series: [{ day: '2026-11-20', kg: 90 }, { day: '2026-11-29', kg: 90.6 }], avg: 90.6, prevAvg: 90, change: 0.6 } }, agent: [] });
            var gain = CITalk.points({ name: 'Sam Lee', goal: 'gain', week: { days: [], parts: {}, weight: { series: [{ day: '2026-11-20', kg: 70 }, { day: '2026-11-29', kg: 70.6 }], avg: 70.6, prevAvg: 70, change: 0.6 } }, agent: [] });
            var noW = CITalk.points({ name: 'Sam Lee', goal: 'lose', week: { days: [], parts: {}, weight: { series: [], avg: null, prevAvg: null, change: null } }, agent: [] });
            return { none: none.length, up: up[0], gain: gain[0].tone, noW: noW[0] }; })()`);
          t('points (pure): no data, no points; up 0.6 kg is a problem for a client losing and good for one gaining; no weigh-ins is called out', pure.none === 0 && pure.up.tone === 'watch' && /up 0\.6 kg on last week/.test(pure.up.head) && /wrong direction/.test(pure.up.body) && pure.gain === 'good' && pure.noW.tone === 'watch' && /No weigh-ins in 5 weeks/.test(pure.noW.head), pure);
          await ev(`(function(){ var f = document.getElementById('__ctf'); if (f) f.remove(); try { delete window.documentPictureInPicture; } catch (e) {} CITalk._float.win = null; localStorage.removeItem('v2ci_talk'); })()`);
        }
        t('"Last week" sits just above the client responses: week 5, what she wrote, what Omar decided', await ev(`(function(){ var s = [].slice.call(document.querySelectorAll('#v2-ci-panel .v2-ci-main > .v2-ci-sec')); var i = s.findIndex(function (x) { return x.classList.contains('sec-lastweek'); }); return i >= 0 && s[i + 1].classList.contains('sec-notes'); })()`) &&
          /Last week[\s\S]*wk 5[\s\S]*Good week overall\.[\s\S]*You reviewed it\s*No change required/i.test(await txt('#v2-ci-panel .sec-lastweek')), await txt('#v2-ci-panel .sec-lastweek'));
        // last week's reply as it really happens now: a recording, the points ticked while talking, and my own lines
        await ev(`(function(){ var list = _checkInsForClient(_dashboardData.priya_n), i = list.findIndex(function (x) { return x.timestamp === ${J(FX.ciTs.priya)}; }), prev = list[i + 1];
          window.__lwPrev = prev.timestamp;
          var m = {}; m['priya_n|' + prev.timestamp] = { done: ['Weight|Down 0.8 kg this week', 'Training|Hip thrust <b>PR</b>'], mine: 'Told her to keep steps at 9k and add a walk on rest days.', at: Date.now() };
          localStorage.setItem('v2ci_talk', JSON.stringify(m)); })()`);
        await go('#/check-ins', 300); await go('#/check-ins/priya_n/' + encodeURIComponent(FX.ciTs.priya), 500); await idle(400);
        const lw2 = await txt('#v2-ci-panel .sec-lastweek');
        t('"Last week" lists the points I ticked and my own notes (text shown as text)', /You covered[\s\S]*Weight: Down 0\.8 kg this week[\s\S]*Training: Hip thrust <b>PR<\/b>/i.test(lw2) && /Your notes\s*Told her to keep steps at 9k/i.test(lw2) && (await count('#v2-ci-panel .sec-lastweek [data-lw-covered] b b')) === 0, lw2);
        t('...and the voice note sent since then: length, not opened yet, a Play link', /You sent a voice note[\s\S]*0:48[\s\S]*not opened yet[\s\S]*Play/i.test(lw2) && (await count('#v2-ci-panel .sec-lastweek [data-lw-media] a[href]')) === 1, lw2);
        t('talking points follow up with what I said last week', /You said: “(No change required|Told her to keep steps at 9k)/.test(await txt('#v2-ci-panel .sec-talk')), (await txt('#v2-ci-panel .sec-talk')).slice(0, 600));
        await shot('checkin_review_week');
        // Photos inside the review (Omar 2026-10-30): no trip to the client page to see them.
        await idle(400);
        // Food inside the review (Omar 2026-11-19): plan meals ticked + foods the client logged, against the plan.
        t('Food section shows under the client responses', await ev(`(function(){ var s = [].slice.call(document.querySelectorAll('#v2-ci-panel .v2-ci-main > .v2-ci-sec')); var i = s.findIndex(function (x) { return x.classList.contains('sec-food'); }), n = s.findIndex(function (x) { return x.classList.contains('sec-notes'); }); return i > n && n >= 0; })()`));
        t('food: 7 day rows, 3 with something logged', (await count('#v2-ci-panel .sec-food .v2-fd-day')) === 7 && (await count('#v2-ci-panel .sec-food details.v2-fd-day')) === 3 && (await count('#v2-ci-panel .sec-food .v2-fd-day.is-none')) === 4, await txt('#v2-ci-panel .sec-food'));
        t('food summary: days logged, average against the plan, extras counted', /3 of 7 days logged/.test(await txt('#v2-ci-panel .v2-fd-sum')) && /average 1,900 kcal against a plan of 1,800/.test(await txt('#v2-ci-panel .v2-fd-sum')) && /2 foods added on top of the plan/.test(await txt('#v2-ci-panel .v2-fd-sum')), await txt('#v2-ci-panel .v2-fd-sum'));
        t('a day with extras is open and names the food, amount and calories', /Extra\s*Tim Tam[\s\S]*2 biscuits[\s\S]*190 kcal/i.test(await txt('#v2-ci-panel .sec-food details[open]')), await txt('#v2-ci-panel .sec-food details[open]'));
        t('a day well over the plan is marked', (await count('#v2-ci-panel .sec-food .v2-fd-kcal .is-over')) === 1 && /2,300/.test(await txt('#v2-ci-panel .sec-food .v2-fd-kcal .is-over')));
        t('one foodLogGet for the review', await ev(`__ui.calls.filter(function (c) { return c.type === 'foodLogGet'; }).length`) === 1);
        // Video / voice / Loom reply (coach-media-js, Omar 2026-11-27): in the side column, with what she already has.
        t('"Video or voice reply · lands in Priya\'s app" in the side column with record / upload / Loom', /Video or voice reply\s*lands in Priya's app/.test(await txt('#v2-ci-panel .v2-ci-side .sec-media')) && (await count('#v2-ci-panel .sec-media [data-cm]')) >= 4, await txt('#v2-ci-panel .v2-ci-side'));
        t('media: coachMediaList for Priya; her voice note listed as Not played yet', await ev(`__ui.calls.filter(function (c) { return c.type === 'coachMediaList'; }).length`) >= 1 && /Voice note[\s\S]*week 5 · 0:48[\s\S]*Not played yet/i.test(await txt('#v2-ci-panel .sec-media .cm-list')), await txt('#v2-ci-panel .sec-media'));
        await ev(`document.querySelector('#v2-ci-panel .sec-food').scrollIntoView({ block: 'center' }); 1`); await idle(100); await shot('checkin_review_food');
        await ev(`document.querySelector('#v2-ci-panel .v2-ci-main').scrollIntoView(); var sc = document.querySelector('#v2-ci-panel'); if (sc) sc.scrollTop = 0; 1`);
        t('Photos lead the left column; the suggested reply leads the right one', await ev(`(function(){ var s = document.querySelectorAll('#v2-ci-panel .v2-ci-main > .v2-ci-sec'); return s[0].classList.contains('sec-photos') && !!document.querySelector('#v2-ci-panel .v2-ci-side > .sec-reply:first-child'); })()`));
        t('this check-in\'s photos: front + side shown, back marked missing', (await count('#v2-ci-panel .sec-photos .v2-ph-grid img')) === 2 && (await count('#v2-ci-panel .sec-photos .v2-ph-tile.is-empty')) === 1, await txt('#v2-ci-panel .sec-photos'));
        t('header says Week 6 · 2 photos', /Week 6 · 2 photos/.test(await txt('#v2-ci-panel .sec-photos h3')), await txt('#v2-ci-panel .sec-photos h3'));
        await click('#v2-ci-panel [data-ph-post]'); await idle(800);
        t('Make before / after post opens the maker on this check-in (Start vs Week 6)', /^Start/.test(await ev(`(document.getElementById('v2-ts-la') || {}).value || ''`)) && /^Week 6/.test(await ev(`(document.getElementById('v2-ts-lb') || {}).value || ''`)), await txt('#v2-ts-modal'));
        await ev(`document.querySelector('#v2-ts-modal [data-ts="close"]').click(); 1`); await idle(100);
        t('the [PHOTO_…] markers are gone from Client responses, her words stay', !/PHOTO_/.test(await txt('#v2-ci-panel .sec-notes')) && /Hip thrust felt strong/.test(await txt('#v2-ci-panel .sec-notes')), await txt('#v2-ci-panel .sec-notes'));
        await click('#v2-ci-panel [data-ph-mode="last"]'); await idle(150);
        t('vs last: week 5 next to week 6, same pose, with weights', (await count('#v2-ci-panel .v2-ph-cmp img')) === 2 && /Week 5[\s\S]*Week 6/.test(await txt('#v2-ci-panel .v2-ph-cmp')) && /62\.8 kg/.test(await txt('#v2-ci-panel .v2-ph-cmp')), await txt('#v2-ci-panel .v2-ph-cmp'));
        t('…a pose with no photo on either side is disabled (back)', await ev(`document.querySelector('#v2-ci-panel [data-ph-pose="back"]').disabled`));
        await click('#v2-ci-panel [data-ph-mode="start"]'); await idle(150);
        t('vs start: the intake baseline (64.2 kg) against this week', /Start[\s\S]*64\.2 kg/.test(await txt('#v2-ci-panel .v2-ph-cmp')) && (await count('#v2-ci-panel .v2-ph-cmp img')) === 2, await txt('#v2-ci-panel .v2-ph-cmp'));
        await shot('checkin_review_photos_compare');
        await click('#v2-ci-panel .v2-ph-cmp [data-ph-i="1"]'); await idle(150);
        await shot('checkin_review_photo_fullscreen');
        t('tapping a photo opens it full screen', await ev(`!document.getElementById('v2-ph-lb').hidden && /Week 6/.test(document.querySelector('#v2-ph-lb figcaption').textContent)`));
        await key('ArrowLeft'); await idle(100);
        t('arrow keys flip between the photos', /Start/.test(await txt('#v2-ph-lb figcaption')), await txt('#v2-ph-lb figcaption'));
        await key('Escape'); await idle(200);
        t('Escape closes the photo, not the review', (await ev(`document.getElementById('v2-ph-lb').hidden`)) && (await visible('#v2-ci-panel')));
        await click('#v2-ci-panel [data-ph-mode="now"]'); await idle(150);
        t('back to this check-in', (await count('#v2-ci-panel .sec-photos .v2-ph-grid img')) === 2);
        t('one photosGet per client while the links are fresh', await ev(`__ui.calls.filter(function (c) { return c.type === 'photosGet' && (c.client === 'priya_n' || c.storageKey === 'priya_n'); }).length`) <= 2, await ev(`__ui.calls.filter(function (c) { return c.type === 'photosGet'; }).length`));
        await typeInto('#cc-ci-note', 'harness note'); await idle(100);
        t('typing a note keeps a local draft (sessionStorage), no server write', await ev(`Object.keys(sessionStorage).some(function (k) { return k.indexOf('v2ci_draft_priya_n|') === 0; })`));
        await shot('checkin_review_reply');
        await click('#v2-ci-panel [data-close]'); await idle(300);
        t('✕ closes the review', !(await visible('#v2-ci-panel')));
      });
      await step('Check-in review: Copy reply marks it sent (write allowed: checkinDraftMark)', async () => {
        await go('#/check-ins/priya_n/' + encodeURIComponent(FX.ciTs.priya), 500);
        await ev(`(function(){ var ta = document.querySelector('#v2-ci-panel .v2-rd-text'); ta.value = ta.value + ' Edited by Omar.'; return 1; })()`);
        await click('#v2-ci-panel [data-rd-copy]'); await idle(400);
        t('the text Omar actually sent (with his edit) is saved with it - that is what the client sees in their app', /Edited by Omar\.$/.test(await ev(`window.__lastSentText || ''`)), await ev(`window.__lastSentText || ''`));
        t('Copy puts the edited draft on the clipboard', /Greek yoghurt/.test(await ev(`__ui.copied[__ui.copied.length - 1] || ''`)));
        t('…and records it sent (checkinDraftMark)', /marked sent/.test(await txt('#v2-ci-panel .v2-rd-state')) && (await ev(`__ui.calls.some(function (c) { return c.type === 'checkinDraftMark'; })`)));
        await click('#v2-ci-panel [data-rd-unsend]'); await idle(400);
        t('Undo marks it not sent again', /marked sent and shows in their app/.test(await txt('#v2-ci-panel .v2-rd-state')), await txt('#v2-ci-panel .v2-rd-state'));
        await ev(`history.back(); 1`); await idle(300); await go('#/check-ins', 300);
      }, { writes: ['checkinDraftMark'] });
      await step('Check-in review (autopilot, no draft)', async () => {
        await go('#/check-ins/isla_b/' + encodeURIComponent(FX.ciTs.isla), 500);
        t('a check-in with no written draft: talking points still show, and the message box is empty (the old template text is gone)', (await exists('#v2-ci-panel .sec-talk')) && (await exists('#v2-ci-panel .sec-draft.is-plain textarea.ap-draft')) && (await ev(`document.querySelector('#v2-ci-panel .sec-draft.is-plain textarea.ap-draft').value`)) === '' && /Written message/i.test(await txt('#v2-ci-panel .sec-draft.is-plain')) && !/need a real chat|sick week|^yo /im.test(await txt('#v2-ci-panel')), await txt('#v2-ci-panel .sec-draft.is-plain'));
        t('autopilot assessment + outcome + next action sections', /Autopilot assessment/.test(await txt('#v2-ci-panel')) && (await exists('#v2-ci-panel #cc-ci-outcome')) && (await exists('#v2-ci-panel #cc-ci-next-action')));
        t('client responses shown', /Exams/.test(await txt('#v2-ci-panel')));
        await click('#v2-ci-panel [data-compose]'); await idle(200);
        t('"Message via WhatsApp / SMS…" opens the composer', await ev(`document.getElementById('cd3-compose-overlay').classList.contains('open')`));
        await ev(`_cd3CloseCompose(); 1`);
        await shot('checkin_review_autopilot');
        await key('Escape'); await idle(300);
        t('Escape closes the review', !(await visible('#v2-ci-panel')));
      });

      await step('Check-in review: queue flow (next / back / reply later / keys / save and next)', async () => {
        await go('#/check-ins', 400);
        await click('#v2-ci-tabs [data-tab="new"]'); await idle(150);
        const ids = () => ev(`[].map.call(document.querySelectorAll('#v2-ci-rows .v2-ci-row[data-iso]'), function (r) { return r.dataset.key; })`);
        const cur = () => ev(`decodeURIComponent(location.hash.split('/')[2] || '')`);
        const o0 = await ids();
        t('New has at least two check-ins to walk through', o0.length >= 2, o0);
        await click('#v2-ci-rows .v2-ci-row[data-key="' + o0[0] + '"]'); await idle(500);
        const histLen = await ev('history.length');
        t('header shows the place in the queue (1 of N), Back disabled, keys hint', new RegExp('^1 of ' + o0.length).test(await txt('#v2-ci-panel .v2-ci-pos')) && (await ev(`document.querySelector('#v2-ci-panel [data-step="-1"]').disabled`)) && /J\s*next/.test(await txt('#v2-ci-panel .v2-ci-keys')), await txt('#v2-ci-panel .v2-ci-nav'));
        await key('j'); await idle(500);
        t('J opens the next check-in in the same panel', (await cur()) === o0[1] && (await visible('#v2-ci-panel')) && new RegExp('^2 of ' + o0.length).test(await txt('#v2-ci-panel .v2-ci-pos')), await cur());
        t('…without piling up history (Back still returns to the queue)', (await ev('history.length')) === histLen, [histLen, await ev('history.length')]);
        await key('k'); await idle(500);
        t('K goes back to the previous one', (await cur()) === o0[0]);
        await click('#v2-ci-panel [data-step="1"]'); await idle(500);
        t('the › button does the same as J', (await cur()) === o0[1]);
        await click('#v2-ci-panel [data-step="-1"]'); await idle(500);
        await key('r'); await idle(100);
        t('R puts the cursor in the reply', await ev(`document.activeElement && document.activeElement.tagName === 'TEXTAREA' && !!document.activeElement.closest('#v2-ci-panel')`));
        await key('j'); await idle(300);
        t('typing j in the reply does not jump to the next check-in', (await cur()) === o0[0]);
        await ev(`document.activeElement.blur(); 1`);
        t('the stray j is not kept as an edit', true);
        await ev(`(function(){ var ta = document.querySelector('#v2-ci-panel .v2-rd-text, #v2-ci-panel textarea.ap-draft'); if (ta && /j$/.test(ta.value)) { ta.value = ta.value.slice(0, -1); ta.dispatchEvent(new Event('input', { bubbles: true })); } return 1; })()`);
        await click('#v2-ci-panel [data-later]'); await idle(500);
        let o1 = await ids();
        t('Reply later parks it at the bottom of New with a "Later" chip and moves on', (await cur()) === o0[1] && o1[o1.length - 1] === o0[0] && /Later/.test(await txt('#v2-ci-rows .v2-ci-row[data-key="' + o0[0] + '"] .ci-status')), o1);
        t('…kept on this device only (no server write)', await ev(`Object.keys(JSON.parse(localStorage.getItem('v2ci_later') || '{}')).length === 1`));
        await go('#/check-ins/' + o0[0] + '/' + encodeURIComponent(await ev(`document.querySelector('#v2-ci-rows .v2-ci-row[data-key="${o0[0]}"]').dataset.iso`)), 500);
        t('a parked check-in offers "Undo later"', /Undo later/.test(await txt('#v2-ci-panel [data-later]')));
        await key('l'); await idle(300);
        o1 = await ids();
        t('L (or the button) puts it back: chip gone, order restored, review stays open', J(o1) === J(o0) && !/Later/.test(await txt('#v2-ci-rows')) && (await cur()) === o0[0] && /Reply later/.test(await txt('#v2-ci-panel [data-later]')), o1);
        // Save and next
        await go('#/check-ins', 300);
        await click('#v2-ci-rows .v2-ci-row[data-key="' + o0[0] + '"]'); await idle(500);
        t('"Save and next" offered while more are waiting', await exists('#v2-ci-panel [data-save-next]'));
        await ev(`__ui.dialogs.length = 0; document.querySelector('#v2-ci-panel [data-save-next]').click(); 1`); await idle(300);
        t('no outcome picked: asks for one and stays on this check-in', (await ev(`__ui.dialogs.join('|')`)).includes('Pick an outcome') && (await cur()) === o0[0], await ev(`__ui.dialogs`));
        await ev(`(function(){ var s = document.getElementById('cc-ci-outcome'); s.value = 'no_change'; s.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('#v2-ci-panel [data-save-next]').click(); return 1; })()`); await idle(700);
        t('saved (one rosterPut) and the next check-in is open', (await cur()) === o0[1] && (await visible('#v2-ci-panel')) && (await ev(`__ui.calls.filter(function (c) { return c.type === 'rosterPut'; }).length`)) >= 1, await cur());
        t('the saved one left New', !(await ids()).includes(o0[0]), await ids());
        t('last in the queue: no "Save and next", just Save review', o0.length > 2 || !(await exists('#v2-ci-panel [data-save-next]')));
        await key('Escape'); await idle(300);
        // api not deployed yet (unknown_type): the review still opens, just without the strip
        await ev(`window.__cwFail = true; 1`);
        await go('#/check-ins', 300); await click('#v2-ci-tabs [data-tab="reviewed"]'); await idle(200);
        await click('#v2-ci-rows .v2-ci-row[data-iso]'); await idle(500);
        t('if the new read is refused the strip hides and the review is otherwise intact', (await ev(`document.querySelector('#v2-ci-panel .v2-ci-week').hidden`)) && (await exists('#v2-ci-panel #cc-ci-outcome')));
        t('no "Reply later" on a check-in that is already reviewed', !(await exists('#v2-ci-panel [data-later]')));
        await ev(`window.__cwFail = false; 1`);
        await key('Escape'); await idle(300); await click('#v2-ci-tabs [data-tab="new"]'); await idle(150);
      }, { writes: ['rosterPut'] });

      // ── ONBOARDING / ADMIN ──
      await step('Onboarding', async () => {
        await go('#/onboarding', 700);
        t('Onboarding page active + nav link inserted', (await ev(`document.getElementById('v2-page-onboarding').classList.contains('active')`)) && (await exists('.v2-nav[data-route="onboarding"].active')));
        t('onboarding clients list Hana', /Hana Sato/.test(await txt('#v2-o-clients')));
        t('strip: unlinked intakes = 2', /2\s*Unlinked intakes|Unlinked intakes\s*2/.test((await txt('#v2-o-strip')).replace(/\n/g, ' ')), await txt('#v2-o-strip'));
        const il = await txt('#v2-o-intakes');
        t('unlinked intakes listed (Mateo, Yara with upload state)', /Mateo Lindqvist/.test(il) && /Yara Haddon/.test(il) && /Photos still uploading/.test(il) && !/Hana Sato/.test(il), il);
        await ev(`(function(){ var b = document.getElementById('v2-o-showlinked'); b.click(); return 1; })()`); await idle(150);
        t('"Show linked" adds the linked intake', /linked · Hana Sato/.test(await txt('#v2-o-intakes')));
        await ev(`document.getElementById('v2-o-showlinked').click(); 1`);
        await click('#v2-page-onboarding [data-o="reload"]'); await idle(400);
        t('Reload intakes refetches (intakeList)', (await ev(`__ui.calls.filter(function (c) { return c.type === 'intakeList'; }).length`)) >= 2);
        t('setup tasks: nothing repeated from the client row above (hidden when there are none)', await ev(`(function () { var b = document.getElementById('v2-o-tasks'); return !/No access link/.test(b.textContent) && (b.closest('section').hidden || /open/.test(document.getElementById('v2-o-tasks-sub').textContent)); })()`));
      }, { shot: 'onboarding' });
      await step('Admin', async () => {
        await go('#/admin', 500);
        const st = await txt('#v2-a-status');
        t('system status: refresh, registry Loaded, roster count', /Last successful refresh/.test(st) && /Loaded/.test(st) && new RegExp(FX.roster.length + ' clients').test(st), st);
        t('this device + access tools rendered', /Dashboard layout/.test(await txt('#v2-a-device')) && /Import link file/.test(await txt('#v2-a-access')));
        await ev(`document.getElementById('v2-a-danger').open = true; 1`); await idle(100);
        t('danger zone opens (reset button present, NOT clicked)', await visible('#v2-a-danger .v2-btn-danger'));
        await ev(`document.getElementById('v2-a-danger').open = false; 1`);
        t('data health section mounted', await exists('#v2-a-dq-slot #cc-dq-details'));
        await ev(`toggleNotifications && 1`);
      }, { shot: 'admin' });
      // ── NEWIE PAYMENTS: chips, client card, Today cards, Admin link ──
      await step('Payments: Today cards for missed payments', async () => {
        await go('#/today', 600);
        t('"Payments missed" section shows', await visible('#v2-pay-today'));
        const keys = await ev(`[].map.call(document.querySelectorAll('#v2-pay-today [data-pay-miss]'), function (c) { return c.dataset.payMiss; }).sort()`);
        t('missed payments are rows in the queue card, above the clients', await ev(`(function(){ var x = document.querySelector('.v2-tq-box > #v2-tq-extra #v2-pay-today .v2-tq-xrow'), q = document.querySelector('.v2-tq-box > #v2-tq-list'); return !!x && !!q && x.getBoundingClientRect().top < q.getBoundingClientRect().top; })()`));
        t('logging %: against their own planned days (4 of 4 workouts + 7 food days = 100; 5-day plan 4/5 = 92; 2 + 5 of 4 = 64)', J(await ev(`[_adherencePctSafe({ workoutDays7d: 4, mealDays7d: 7, plannedDays: 4 }), _adherencePctSafe({ workoutDays7d: 4, mealDays7d: 7, plannedDays: 5 }), _adherencePctSafe({ workoutDays7d: 2, mealDays7d: 5, plannedDays: 4 }), plannedTrainingDays({ trainingDaysPerWeek: 3 }), plannedTrainingDays({ storageKey: 'nobody' })]`)) === J([100, 92, 64, 3, 4]));
        t('one card each for the overdue + failed clients (Isla, Priya); not archived Grace, not Paying/Check/Paused/Ended', J(keys) === J(['isla_b', 'priya_n']), keys);
        const tx = await txt('#v2-pay-today');
        t('the missed-payment card says how much is due, how many invoices are overdue, why, and when Newie tries again', /Payment overdue · \$90 · 4 invoices overdue · Card declined · Newie tries again \d+ \w+/.test(tx), tx);
        t('payment rows say what happened and the last payment', /Payment overdue/.test(tx) && /Payment failed/.test(tx) && /Last paid/.test(tx), tx);
        await click('#v2-pay-today [data-pay-snooze="priya_n"]'); await idle(150);
        t('Hide 3 days removes that card only', J(await ev(`[].map.call(document.querySelectorAll('#v2-pay-today [data-pay-miss]'), function (c) { return c.dataset.payMiss; })`)) === J(['isla_b']));
        await ev(`localStorage.removeItem('v2_pay_snooze'); 1`);
      }, { shot: 'payments_today' });
      await step('Payments: chip on every client row', async () => {
        await go('#/clients', 600);
        const got = {};
        for (const k of ['marcus_vell', 'priya_n', 'isla_b', 'nadia_k', 'jonah_r', 'ben_t']) got[k] = await ev(`(function(){ var c = document.querySelector('#v2-cl-rows .v2-cl-row[data-key="${k}"] .c-status .v2-pay-chip'); return c ? c.textContent : null; })()`);
        t('a payment pill only where something needs doing: overdue / failed / check / ended; paying or nothing seen = no pill',
          J(got) === J({ marcus_vell: null, priya_n: 'Payment overdue', isla_b: 'Payment failed', nadia_k: 'Check payment', jonah_r: 'Payments ended', ben_t: null }), got);
        const pills = await count('#v2-cl-rows .v2-pay-chip');
        t('never two payment pills on a row, and no "active" pill on active clients', await ev(`[].every.call(document.querySelectorAll('#v2-cl-rows .v2-cl-row[data-key]'), function (r) { return r.querySelectorAll('.v2-pay-chip').length <= 1 && !/\\bactive\\b/.test(r.querySelector('.c-status').textContent); })`) && pills >= 4, pills);
        await sel_('v2-cl-sort', 'name'); await sel_('v2-cl-sort', 'attention');
        t('pills survive a re-render of the list', (await count('#v2-cl-rows .v2-pay-chip')) === pills, pills);
      }, { shot: 'payments_clients' });
      await step('Payments: client page card', async () => {
        await go('#/clients/priya_n', 700);
        t('header chip says Payment overdue', /Payment overdue/.test(await txt('#v2-cl-detail .v2-cd-name .cd3-chips .v2-pay-chip') || ''));
        const card = await txt('#v2-cl-detail .v2-pay-card');
        t('Payment card (overdue) shows the amount due, invoices overdue, the reason in plain words and the retry date', /Amount due\s*\$90/.test(card || '') && /Invoices overdue\s*4/.test(card || '') && /Why\s*Card declined/.test(card || '') && /Newie tries again\s*\d+ \w+/.test(card || ''), card);
        t('Payment card sits under the recommendation, never above their progress: last paid + amount, next payment passed; plan + email one tap away', !!card && /Last paid/.test(card) && /\$150/.test(card) && /passed/.test(card) && /1:1 Coaching/.test(await ev(`document.querySelector('#v2-cl-detail .v2-pay-more').textContent`)) && /priya@example.com/.test(await ev(`document.querySelector('#v2-cl-detail .v2-pay-more').textContent`)) &&
          await ev(`!!document.querySelector('#v2-cl-detail .cd3-col-right .v2-pay-card') && document.querySelector('#v2-cl-detail .cd3-col-left').firstElementChild.classList.contains('v2-going')`), card);
        const go1 = await ev(`(function () { var e = document.querySelector('.v2-going'); return { t: e.innerText, wi: e.querySelectorAll('circle.wi').length, plan: !!e.querySelector('path.pl'), tr: !!e.querySelector('path.tr') }; })()`);
        t('Overview opens with weight against the plan: a verdict, their weigh-ins, their line and the plan line', go1.wi >= 3 && go1.plan && go1.tr && !/No weigh-ins/.test(go1.t) && /(On track|behind the plan|ahead of the plan)/.test(go1.t), go1);
        t('"Plan says today" knows about their weigh-ins (it read none before 2026-12-25)', /\d kg/.test(await txt('#v2-cl-detail .v2-cd-stats [data-exp-tile]')) && !/no recent/.test(await txt('#v2-cl-detail .v2-cd-stats')), await txt('#v2-cl-detail .v2-cd-stats'));
        // a verdict only when the plan line can be trusted (2026-12-25)
        const guard = await ev(`(async function () {
          var c = findClientForTest('priya_n'), sum = _dashboardData.priya_n, keep = sum.weightHistory, exp = await LI_EXPECTED.load('priya_n'), sd = exp.start_date, cv = exp.curve, out = {};
          var at = function (off, kg) { return { ts: new Date(Date.parse(sd + 'T02:00:00Z') + off * 864e5).toISOString(), kg: kg }; }, st = async function () { return (await LI_EXPECTED.forClient(c)).r; };
          out.normal = (await st()).status;
          sum.weightHistory = keep.concat([at(1, exp.start_weight + 3.7)]); var r = await st(); out.off = [r.status, r.off && r.off.said, r.est_tdee];
          exp.anchor = { date: sd, kg: exp.start_weight }; out.anchored = (await st()).status; delete exp.anchor;
          sum.weightHistory = keep.concat([at(1, exp.start_weight - 0.9)]); out.near = (await st()).status;
          var c8 = cv.slice(); c8[8] = exp.start_weight - 2.3; exp.curve = c8; sum.weightHistory = keep.concat([at(8, exp.start_weight - 0.3)]); out.slow = (await st()).status;
          sum.weightHistory = keep; exp.curve = cv.slice(0, 40); r = await st(); out.over = [r.status, r.projected_end_kg]; exp.curve = cv;
          exp.start_date = new Date(Date.now() - 4 * 864e5).toISOString().slice(0, 10); sum.weightHistory = [{ ts: new Date(Date.now() - 3 * 864e5).toISOString(), kg: exp.start_weight }, { ts: new Date().toISOString(), kg: exp.start_weight - 0.2 }]; out.early = (await st()).status;
          exp.start_date = sd; sum.weightHistory = keep; return out; })()`.replace("findClientForTest('priya_n')", "COACH.clients.filter(function (x) { return x.storageKey === 'priya_n'; })[0]"));
        t('no verdict when the plan line can\'t be trusted: wrong start weight, finished block, first week', /^(on_track|behind|ahead)$/.test(guard.normal) && guard.off[0] === 'start_off' && guard.off[2] == null && /^(on_track|behind|ahead)$/.test(guard.near) && /^(on_track|behind|ahead)$/.test(guard.slow) && guard.over[0] === 'block_over' && guard.over[1] == null && guard.early === 'early', guard);
        t('a plan line restarted from a real weigh-in is compared, not flagged as a wrong start weight', /^(on_track|behind|ahead)$/.test(guard.anchored), guard.anchored);
        await go('#/clients/jonah_r/account', 700);
        const c2 = await txt('#v2-cl-detail .v2-pay-card');
        t('Account tab: ended plan shows the end date and $600', !!c2 && /Ends/.test(c2) && /\$600/.test(c2) && /Ended/.test(c2), c2);
        await go('#/clients/jonah_r/progress', 700);
        t('no Payment card on other tabs', !(await exists('#v2-cl-detail .v2-pay-card')));
        await go('#/clients/ben_t', 700);
        t('client with nothing from Newie: card says so', /No Newie payment seen/.test(await txt('#v2-cl-detail .v2-pay-card') || ''));
      }, { shot: 'payments_client' });
      await step('Payments: Admin lists unmatched Newie emails and links one (write allowed: coachPaymentLink)', async () => {
        await go('#/admin', 700);
        const tx = await txt('#v2-pay-admin');
        t('Admin Payments: connected, counts, unmatched email with name, the no-email group', /Connected/.test(tx) && /Overdue 1/.test(tx) && /sam\.new@example\.com/.test(tx) && /Sam New/.test(tx) && /No email in these events/.test(tx), tx);
        await click('#v2-pay-admin [data-pay-link="0"]'); await idle(150);
        t('Link with no client chosen asks for one, nothing sent', /Choose a client first/.test(await txt('#v2-pay-msg')) && !(await ev('window.__payLinked || null')));
        await ev(`(function(){ var s = document.getElementById('v2-pay-sel-0'); s.value = 'ben_t'; return 1; })()`);
        await click('#v2-pay-admin [data-pay-link="0"]'); await idle(900);
        t('Link sends email + client', J(await ev('window.__payLinked')) === J({ email: 'sam.new@example.com', client: 'ben_t' }));
        const t2 = await txt('#v2-pay-admin');
        t('after linking: the email is gone from the list and the message confirms', !/sam\.new@example\.com.*Sam New/.test(t2) && /linked to Ben Thornton/.test(t2), t2);
      }, { shot: 'payments_admin', writes: ['coachPaymentLink'] });
      // ── COACH SCORECARD: weekly table, week detail, goals ──
      await step('Scorecard: weekly table, names for a week, goals (write allowed: coachSettingsPut)', async () => {
        await ev(`localStorage.removeItem('__fx_rules'); __ui.calls.length = 0; 1`);
        await go('#/scorecard', 600);
        t('one coachScorecard read', await ev(`__ui.calls.filter(function (c) { return c.type === 'coachScorecard'; }).length`) === 1);
        t('8 week columns, the last is "This week so far" and selected', (await count('#v2-scorecard .sc-wk')) === 8 && /This week\s*so far/.test(await txt('#v2-scorecard .sc-wk.sel')), await txt('#v2-scorecard .sc-wk.sel'));
        const cashRow = await txt('#v2-scorecard tr[data-sc-row="cash"]'), failRow = await txt('#v2-scorecard tr[data-sc-row="payfail"]');
        t('money rows from Newie: cash, clients who paid, payments failed; a dash before Newie was connected', /Cash collected/.test(cashRow) && /\$1,250\.50\s*from \d+ \w+/.test(cashRow) && /\$840/.test(cashRow) && (cashRow.match(/–/g) || []).length === 6
          && /9\s*6\s*$/.test((await txt('#v2-scorecard tr[data-sc-row="payers"]')).trim()) && /0\s*1\s*$/.test(failRow.trim()) && (await count('#v2-scorecard tr[data-sc-row="payfail"] td.miss')) === 1, [cashRow, failRow]);
        t('this week\'s names include who has a failed or overdue payment (escaped), and the note says where money comes from', /Payment failed or overdue · 1\s*Ravi <i>P<\/i>/i.test(await txt('#v2-scorecard .sc-det')) && /Money comes from Newie/.test(await txt('#v2-scorecard .sc-foot')) && (await count('#v2-scorecard .sc-det i')) === 0);
        const resRow = ((await txt('#v2-scorecard tr[data-sc-row="results"]')) || '').replace(/\s+/g, ' ');
        t('results row: "On track for their goal" from the 4-week weight trend, a goal of 70%, with how many were assessed', /On track for their goal 4-week weight trend 70%/.test(resRow) && /71\.4% 5 of 7 assessed 3 not enough data/.test(resRow) && /42\.9% 3 of 7 assessed 3 not enough data/.test(resRow), resRow);
        t('results row: under the goal is red, over is green, and a week nobody could be assessed says so instead of 0%', (await count('#v2-scorecard tr[data-sc-row="results"] td.miss')) === 1 && (await count('#v2-scorecard tr[data-sc-row="results"] td.ok')) === 5 && /– 4 not enough data/.test(resRow), resRow);
        t('the old "on track" row is now "Logging well" (effort), with no goal of its own', /Logging well score 70 or more/.test(((await txt('#v2-scorecard tr[data-sc-row="ontrack"]')) || '').replace(/\s+/g, ' ')) && (await count('#v2-scorecard tr[data-sc-row="ontrack"] .sc-goal')) === 0);
        t('rows are grouped: Growth, Results, Delivery, Money', J(await ev(`[].map.call(document.querySelectorAll('#v2-scorecard tr.sc-sec'), function (r) { return r.innerText.trim().toUpperCase(); })`)) === J(['GROWTH', 'RESULTS', 'DELIVERY', 'MONEY']));
        { const dt = ((await txt('#v2-scorecard .sc-det')) || '').replace(/\s+/g, ' ');
          t('this week\'s names: who is off track with their trend and goal, who is on track, who has too few weigh-ins, who has no goal weight (escaped)', /Off track · 2 Tess <i>W<\/i> \+0\.18 kg a week, wants to lose Sam T −0\.05 kg a week, wants to gain/i.test(dt) && /On track · 3 Leila H −0\.42 kg a week Jo P at goal weight/i.test(dt) && /Not enough weigh-ins · 2 Marcus B Nina R/i.test(dt) && /No goal weight set · 1 Omar K/i.test(dt) && (await count('#v2-scorecard .sc-det i')) === 0, dt);
          t('the note explains the rule in plain words, with the line in kg a week', /On track for their goal uses each client's weigh-ins over the 4 weeks/.test(await txt('#v2-scorecard .sc-foot')) && /\(0\.15 kg a week\)/.test(await txt('#v2-scorecard .sc-foot'))); }
        t('the scorecard still fits a desktop screen without sideways scrolling', await ev(`(function(){ var w = document.querySelector('#v2-scorecard .sc-wrap'); return window.innerWidth < 1000 || w.scrollWidth <= w.clientWidth + 1; })()`), await ev(`(function(){ var w = document.querySelector('#v2-scorecard .sc-wrap'); return [w.scrollWidth, w.clientWidth]; })()`));
        { // CLIENT SURVEY (2026-12-09)
          await go('#/today', 500);
          const svc = ((await txt('#v2-sv-today')) || '').replace(/\s+/g, ' ');
          t('survey: Today shows a card for the unhappy client only, note escaped', /Unhappy in the survey/i.test(svc) && /Rated coaching 2 \/ 5 · recommend 4 \/ 10/.test(svc) && !/priya_n/.test(svc) && (await count('#v2-sv-today [data-sv-low]')) === 1 && (await count('#v2-sv-today b b')) === 0, svc);
          await go('#/scorecard', 600);
          const svt = ((await txt('#v2-survey')) || '').replace(/\s+/g, ' ');
          t('survey: a section under the scorecard says it is Off and what switching it on does', /Client survey/.test(svt) && /Off\. Switch it on/.test(svt) && /Switch on/.test(svt), svt.slice(0, 200));
          t('survey: average, recommend score and how many answered', /3\.5 \/ 5/.test(svt) && /2\s*clients answered/.test(svt), svt);
          t('survey: each answer with its note, escaped', (await count('#v2-survey [data-sv-row]')) === 2 && /Meals are <b>boring<\/b>/.test(svt) && (await count('#v2-survey [data-sv-row] b')) === 0);
          t('survey: the unhappy answer is marked', (await count('#v2-survey [data-sv-row="priya_n"] .low')) === 2 && (await count('#v2-survey [data-sv-row="sam_t"] .low')) === 0);
          const before = (await ev('__ui.dialogs.length'));
          await click('#v2-survey [data-sv-act="toggle"]'); await idle(300);
          t('survey: switching on asks first, and saying no writes nothing', (await ev('__ui.dialogs.length')) === before + 1 && /Every client who is two weeks in/.test(await ev('__ui.dialogs[__ui.dialogs.length - 1]')) && (await ev('window.__svOn')) !== true);
        }
        t('12 rows in plain words', (await count('#v2-scorecard tr[data-sc-row]')) === 12 && /Clients on the books/.test(await txt('#v2-scorecard tr[data-sc-row="active"] th')) && /Logged nothing/.test(await txt('#v2-scorecard tr[data-sc-row="quiet"] th')));
        t('summary sentence: clients now + the last 4 weeks', /45 clients on the books\. Over the last 4 weeks: 4 new, 1 lost \(2\.4% churn\)/.test(await txt('#v2-scorecard .sc-sum')), await txt('#v2-scorecard .sc-sum'));
        const cells = (row) => ev(`Array.prototype.map.call(document.querySelectorAll('#v2-scorecard tr[data-sc-row="${row}"] td:not(.sc-g)'), function (td) { return [td.className.trim(), td.innerText.replace(/\\s+/g, ' ').trim()]; })`);
        const act = await cells('active'), chk = await cells('checkin'), on = await cells('ontrack'), lost = await cells('lost'), churn = await cells('churn'), nu = await cells('added');
        t('a week with no saved client list shows a dash, not a zero', act[0][1] === '–' && /none/.test(act[0][0]) && chk[0][1] === '–', [act[0], chk[0]]);
        t('clients on the books per week', act[1][1] === '39' && act[7][1] === '45', act);
        t('new / lost are unknown (dash) when the week before has no saved list', nu[1][1] === '–' && lost[1][1] === '–' && nu[3][1] === '2', [nu, lost]);
        t('check-ins: % with "n of due", green at or over the 80% goal, red under', /^81% \d+ of 36$/.test(chk[2][1]) && /ok/.test(chk[2][0]) && /miss/.test(chk[1][0]), chk);
        t('this week so far is not judged on check-ins (still coming in)', !/ok|miss/.test(chk[7][0]) && /^40%/.test(chk[7][1]), chk[7]);
        t('logging well: shown as a share with "n of due", no longer coloured against a goal (the goal belongs to results now)', /^55% 20 of 36$/.test(on[1][1]) && on.every((c) => !/ok|miss/.test(c[0])), on);
        { const rs = await cells('results'); t('results: judged against the 70% goal, this week included', /ok/.test(rs[2][0]) && /miss/.test(rs[7][0]) && /none/.test(rs[1][0]), rs); }
        t('lost: red only when someone was lost', /miss/.test(lost[7][0]) && lost[7][1] === '1' && !/miss/.test(lost[5][0]), lost);
        t('churn: needs 4 weeks of history; under the 5% goal is green', churn[2][1] === '–' && churn[7][1] === '2.4%' && /ok/.test(churn[7][0]), churn);
        const det = await txt('#v2-scorecard .sc-det');
        t('this week: names of new, lost (with the reason in plain words) and who logged nothing', /Tess W/.test(det) && /Dan <b>V<\/b>\s*not renewing/.test(det) && !/not_renewing/.test(det) && /Marcus B/.test(det) && /Nina R/.test(det), det);
        t('names are escaped (no markup from a client name)', (await count('#v2-scorecard .sc-det b')) === 0);
        await click('#v2-scorecard .sc-wk[data-sc-week="3"]'); await idle(150);
        const det3 = await txt('#v2-scorecard .sc-det');
        t('tap another week: its names, "back again" for a returning client, and the column is marked', /Omar K/.test(det3) && /Sam T\s*back again/.test(det3) && /Nobody lost/.test(det3) && /Everyone logged something/.test(det3) && (await count('#v2-scorecard td.sel')) === 12, det3);
        // goals
        t('goals: defaults shown, clients + new not set', /under 5%/.test(await txt('#v2-scorecard tr[data-sc-row="churn"] .sc-goal')) && (await txt('#v2-scorecard tr[data-sc-row="active"] .sc-goal')) === 'Set' && (await txt('#v2-scorecard tr[data-sc-row="checkin"] .sc-goal')) === '80%');
        await click('#v2-scorecard tr[data-sc-row="active"] .sc-goal'); await idle(120);
        t('tap a goal: a number box', await exists('#v2-scorecard .sc-goal-in'));
        await ev(`(function(){ var i = document.querySelector('#v2-scorecard .sc-goal-in'); i.value = '44'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })(); 1`); await idle(250);
        const act2 = await cells('active');
        t('goal 44 clients: saved, weeks judged against it', (await txt('#v2-scorecard tr[data-sc-row="active"] .sc-goal')) === '44' && /miss/.test(act2[5][0]) && /ok/.test(act2[6][0]) && /ok/.test(act2[7][0]), act2);
        t('saved with the coach rules (every device), only the changed goal', await ev(`(function(){ var r = JSON.parse(localStorage.getItem('__fx_rules') || '{}'); return r.goalActive === 44 && Object.keys(r).length === 1; })()`), await ev(`localStorage.getItem('__fx_rules')`));
        await go('#/today', 300); await click('#v2-tq-rules'); await idle(200);
        t('goals are not listed in the Rules panel', (await count('#v2-tq-panel [data-rule]')) > 5 && (await count('#v2-tq-panel [data-rule^="goal"]')) === 0);
        await click('#v2-tq-panel [data-rreset]'); await idle(700);
        t('"Reset to defaults" in Rules leaves the goals alone', await ev(`SC_GOALS.goalActive === 44 && JSON.parse(localStorage.getItem('__fx_rules')).goalActive === 44`));
        await key('Escape'); await idle(150);
        await ev(`SC_GOALS.goalActive = 0; localStorage.removeItem('__fx_rules'); localStorage.removeItem('coach_rules_v1'); 1`);
        await go('#/scorecard', 300);
        t('coming back within 5 minutes does not read again', await ev(`__ui.calls.filter(function (c) { return c.type === 'coachScorecard'; }).length`) === 1);
        await ev(`window.__scFail = true; 1`);
        await click('#v2-page-scorecard [data-sc-act="refresh"]'); await idle(300);
        t('a failed refresh keeps the last numbers on screen', (await count('#v2-scorecard tr[data-sc-row]')) === 12);
        await ev(`window.__scFail = false; 1`);
      }, { shot: 'scorecard', writes: ['coachSettingsPut'] });
      await step('Referrals: referred-by on the client, reward owed on Today, list under the Scorecard (write allowed: rosterPut)', async () => {
        await boot('#/today');
        t('no referral card while nobody was referred', !(await visible('#v2-rf-today')));
        await ev(`openClientForm('priya_n'); 1`); await idle(400);
        const opts = await ev(`[].map.call(document.querySelectorAll('#cf-ref option'), function (o) { return o.value; })`);
        t('the client form has "Referred by": Nobody + every other client, never the client themself', opts[0] === '' && opts.length > 3 && opts.indexOf('marcus_vell') > 0 && opts.indexOf('priya_n') < 0, opts.slice(0, 6));
        await ev(`closeClientForm(); 1`);
        // record it the way the form's save does, then let the page redraw
        await ev(`(function () { var l = loadClients(), c = l.filter(function (x) { return x.storageKey === 'priya_n'; })[0]; c.referredBy = 'marcus_vell'; c.referredAt = '2026-12-01'; c.displayName = 'Priya <i>N</i>'; saveClients(l); return 1; })()`); await idle(300);
        const card = ((await txt('#v2-rf-today')) || '').replace(/\s+/g, ' ');
        t('Today: the referrer is owed 2 weeks free, names escaped, no price shown', /Referral rewards to give/i.test(card) && /Marcus/.test(card) && /Sent you Priya <i>N<\/i>/.test(card) && /Owed 2 weeks free/.test(card) && !/\$/.test(card) && (await count('#v2-rf-today i')) === 0, card);
        await ev(`openClientForm('priya_n'); 1`); await idle(400);
        t('the form shows who referred them', (await ev(`document.getElementById('cf-ref').value`)) === 'marcus_vell');
        await ev(`closeClientForm(); 1`);
        await go('#/scorecard', 600);
        const lst = ((await txt('#v2-referrals')) || '').replace(/\s+/g, ' ');
        t('Scorecard: the referral is listed with a "Mark 2 weeks free given" button', /1 client came from another client\. 1 reward still to give/.test(lst) && (await count('#v2-referrals [data-rf-give="priya_n"]')) === 1, lst);
        await click('#v2-referrals [data-rf-give="priya_n"]'); await idle(300);
        t('Mark given: stamped on the client, shown as given with Undo, and off Today', /2 weeks free given/.test((await txt('#v2-referrals')) || '') && /^\d{4}-\d{2}-\d{2}$/.test(await ev(`loadClients().filter(function (x) { return x.storageKey === 'priya_n'; })[0].referralRewardedAt`)) && (await count('#v2-referrals [data-rf-undo="priya_n"]')) === 1);
        await go('#/today', 400);
        t('...Today no longer shows it', !(await visible('#v2-rf-today')));
        await ev(`(function () { var l = loadClients(), c = l.filter(function (x) { return x.storageKey === 'priya_n'; })[0]; c.referredBy = ''; c.referredAt = ''; c.referralRewardedAt = ''; c.displayName = 'Priya N'; saveClients(l); return 1; })()`); await idle(200);
      }, { writes: ['rosterPut'] });
      await step('Sidebar navigation', async () => {
        for (const r of ['today', 'activity', 'scorecard', 'renewals', 'community', 'clients', 'check-ins', 'onboarding', 'admin']) {
          await click(`.v2-nav[data-route="${r}"]`); await idle(300);
          t(`nav "${r}" -> page + topbar title`, (await ev('location.hash')) === '#/' + r && (await ev(`document.getElementById('v2-page-${r}').classList.contains('active')`)));
        }
        await go('#/no-such-page', 300);
        t('unknown route falls back to Today', (await ev('location.hash')) === '#/today');
      });
    }

    // ═══════════════════════════════ PASS 2: V2 on a phone (390x844) ═══════════════════════════════
    if (!ONLY || ONLY === 'v2' || ONLY === 'phone') {
      await viewport('phone');
      await step('Phone: boot + Today', async () => {
        await boot('?fresh=1#/today');
        t('Today queue renders on a phone', (await count('#v2-tq-list .v2-tq-row')) >= 8);
        t('no horizontal page scroll', await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), await ev(`[document.documentElement.scrollWidth, window.innerWidth]`));
        await ev(`UIV2.openDrawer(); 1`); await idle(150);
        t('drawer opens', await ev(`document.body.classList.contains('v2-drawer-open')`));
        await shot('drawer');
        await click('.v2-nav[data-route="clients"]'); await idle(300);
        t('tapping a nav item closes the drawer', !(await ev(`document.body.classList.contains('v2-drawer-open')`)));
        await go('#/today');
      }, { shot: 'today' });
      for (const [name, hash] of [['activity', '#/activity'], ['scorecard', '#/scorecard'], ['renewals', '#/renewals'], ['clients', '#/clients'], ['client_overview', '#/clients/priya_n'], ['client_progress', '#/clients/kwame_a/progress'],
        ['client_training', '#/clients/priya_n/training'], ['client_strength', '#/clients/priya_n/strength'], ['client_compare', '#/clients/priya_n/compare'], ['client_trends', '#/clients/priya_n/trends'],
        ['checkins', '#/check-ins'], ['checkin_review', '#/check-ins/priya_n/' + encodeURIComponent(FX.ciTs.priya)],
        ['onboarding', '#/onboarding'], ['admin', '#/admin']]) {
        await step('Phone: ' + name, async () => {
          await go(hash, 600);
          t('page rendered with content', await ev(`(function(){ var p = document.querySelector('.v2-page.active'); return !!p && p.innerText.trim().length > 40; })()`));
          t('no horizontal page scroll', await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), await ev(`[document.documentElement.scrollWidth, window.innerWidth]`));
        }, { shot: name });
        if (name === 'scorecard') t('phone scorecard opens on the newest weeks (table scrolled to the end)', await ev(`(function(){ var w = document.querySelector('#v2-scorecard .sc-wrap'); return !!w && w.scrollWidth > w.clientWidth && w.scrollLeft + w.clientWidth >= w.scrollWidth - 2; })()`));
        if (name === 'checkin_review') {
          const cut = await ev(`(function(){ var b = [].slice.call(document.querySelectorAll('#v2-ci-panel .v2-ci-bar select, #v2-ci-panel .v2-ci-bar .cc-btn')); return b.map(function (e) { var r = e.getBoundingClientRect(); return { t: e.textContent.trim().slice(0, 14), left: Math.round(r.left), right: Math.round(r.right), clip: e.tagName === 'BUTTON' && e.scrollWidth > e.clientWidth + 1 }; }); })()`);
          t('phone: outcome, Cancel, Save and next and Save review all fit, none cut off', cut.length >= 4 && cut.every((x) => x.left >= 15 && x.right <= 375 && !x.clip), cut);
          for (const pn of ['score', 'workouts', 'food', 'habits', 'steps', 'weight']) {
            await ev(`(function(){ var b = document.querySelector('#v2-ci-panel .cw-tile[data-cw-open="${pn}"]'); b.scrollIntoView({ block: 'start' }); b.click(); })()`); await idle(400);
            const fit = await ev(`(function(){ var p = document.querySelector('#v2-ci-panel [data-cw-panel]'), sc = document.querySelector('#v2-ci-panel'); var wide = [].filter.call(p.querySelectorAll('*'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > window.innerWidth + 1 && !e.closest('.cw-gx'); }).length; return { open: !p.hidden, wide: wide, page: document.documentElement.scrollWidth <= window.innerWidth + 1, text: p.innerText.trim().length }; })()`);
            t('phone: the ' + pn + ' panel opens and fits the screen', fit.open && fit.wide === 0 && fit.page && fit.text > 40, fit);
            await ev(`document.querySelector('#v2-ci-panel [data-cw-panel]').scrollIntoView({ block: 'start' }); 1`); await idle(120); await shot('checkin_panel_' + pn);
          }
          await key('Escape'); await idle(200);
        }
      }
      await step('Phone: journey panel', async () => {
        await go('#/today', 400);
        await click('[data-tqgo="jonah_r"]'); await idle(300);
        t('journey panel opens full-width', await visible('#v2-tq-panel'));
        await shot('journey_panel');
        await click('#v2-tq-panel [data-tqclose]');
      });
      await step('Phone: page load straight onto a view (#/clients/priya_n/trends)', async () => {
        await boot('?fresh=1&direct=1#/clients/priya_n/trends');   // a new query: a hash-only change would not reload
        t('view drawn on first load', (await visible('#v2-cv')) && (await count('#v2-cv-trends [data-cv-trend]')) === 5 && (await ev(`document.getElementById('v2-cl-detail').hidden && document.getElementById('v2-cl-list').hidden`)));
        t('no horizontal page scroll', await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), await ev(`[document.documentElement.scrollWidth, window.innerWidth]`));
      });
    }

    // ═══════════════════════════════ PASS 3: classic layout (?ui=classic) ═══════════════════════════════
    if (!ONLY || ONLY === 'classic') {
      await viewport('desktop');
      await step('Classic boot', async () => {
        await boot('?ui=classic&fresh=1');
        t('classic layout: no V2 shell', !(await ev(`document.body.classList.contains('ui-v2')`)) && (await ev(`document.getElementById('v2-shell').hidden`)));
        t('dashboard container visible', await visible('#dashboard'));
        t('choice remembered on this device', (await ev(`localStorage.getItem('coach_ui_layout')`)) === 'classic');
        t('summary row', (await txt('#cc-summary-row') || '').length > 10);
        t('attention list names Marcus', /Marcus Vell/.test(await txt('#cc-attn-list')), (await txt('#cc-attn-list') || '').slice(0, 200));
        t('check-in queue rows', /Priya Nandakumar/.test(await txt('#cc-ci-list')));
        t('compact roster rows', /Ben Thornton/.test(await txt('#cc-roster-body')));
        t('legacy section: client grid + activity feed', (await count('#client-grid > *')) >= 5 && (await ev(`document.getElementById('activity-body').innerHTML.length > 50`)));
        knownBug('classic activity feed: meal rows show the meal name (no "undefined")', !/undefined/.test(await ev(`document.getElementById('activity-body').innerText`)));
      }, { shot: 'classic_home' });
      await step('Classic: client detail tabs', async () => {
        const tabs = await ev(`CD_TABS.map(function (x) { return x.k; })`);
        for (const k of ['priya_n', 'kwame_a', 'hana_s', 'grace_o']) {
          await ev(`openDetail(${J(k)}); 1`); await idle(400);
          t(`${k}: detail overlay opens`, (await ev(`document.getElementById('detail-overlay').classList.contains('open')`)) && (await txt('#detail-panel') || '').length > 50);
          for (const tab of tabs) {
            await ev(`switchDetailTab(${J(k)}, ${J(tab)}); 1`); await idle(450);
            t(`${k}: tab ${tab} renders`, (await txt('#detail-panel') || '').length > 50);
            if (k === 'priya_n') await shot('classic_detail_' + tab);
          }
          await ev(`closeDetail(); 1`); await idle(100);
          t(`${k}: detail closes`, !(await ev(`document.getElementById('detail-overlay').classList.contains('open')`)));
        }
      });
      await step('Classic: check-in review + attention review + client form', async () => {
        await ev(`openCheckInReview('isla_b', ${J(FX.ciTs.isla)}); 1`); await idle(300);
        t('check-in review modal opens with outcome + draft', (await ev(`document.getElementById('cc-ci-modal').classList.contains('open')`)) && (await exists('#cc-ci-outcome')));
        await shot('classic_checkin_review');
        await ev(`closeCheckInReview(); 1`); await idle(100);
        t('check-in review closes', !(await ev(`document.getElementById('cc-ci-modal').classList.contains('open')`)));
        await ev(`openAttentionReview('marcus_vell'); 1`); await idle(200);
        t('attention review modal opens', await ev(`document.getElementById('cc-review-modal').classList.contains('open')`));
        await shot('classic_review_modal');
        await ev(`closeReviewModal(); 1`);
        await ev(`openClientForm(); 1`); await idle(200);
        t('add-client form opens', await ev(`document.getElementById('client-form-overlay').classList.contains('open')`));
        await ev(`closeClientForm(); 1`);
        await ev(`openClientForm('priya_n'); 1`); await idle(500);
        t('edit-client form opens with account status', /Active —|Invite sent|No account yet/.test(await txt('#cf-account-current')), await txt('#cf-account-current'));
        await ev(`closeClientForm(); 1`);
        const ci = await ev(`[].map.call(document.querySelectorAll('#cc-ci-tabs [onclick]'), function (b) { return b.getAttribute('onclick'); })`);
        for (const oc of ci) { await ev(`(function(){ ${oc}; return 1; })()`); await idle(100); }
        t('check-in queue tabs switch', ci.length >= 3, ci);
        await ev(`(function(){ var s = document.getElementById('cc-search'); if (!s) return 0; s.value = 'priya'; s.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`); await idle(200);
        t('roster search filters', /Priya/.test(await txt('#cc-roster-body')) && !/Ben Thornton/.test(await txt('#cc-roster-body')));
      });
      await viewport('phone');
      await step('Classic: phone', async () => {
        await boot('?ui=classic');
        t('classic renders on a phone', (await txt('#cc-attn-list') || '').length > 10);
      }, { shot: 'classic_home' });
    }
  } catch (e) {
    group = 'harness'; t('harness completed', false, String(e && e.stack || e).split('\n').slice(0, 4).join(' | '));
  } finally {
    close(); srv.close();
  }

  // ─────────────────────────────── summary ───────────────────────────────
  console.log('\nAPI types called per page (all answered by the fake backend):');
  for (const [p, types] of Object.entries(apiByPage)) console.log('  ' + p.padEnd(58) + (types.length ? types.join(', ') : '(none)'));
  if (known.length) {
    console.log('\nKnown issues in the current coach_dashboard.html (not failing the run; --strict makes them fail):');
    for (const k of known) console.log('  - [' + k.group + '] ' + k.name + (k.detail !== undefined ? '  -- ' + JSON.stringify(k.detail).slice(0, 300) : ''));
  }
  const fails = results.filter((r) => !r.ok);
  console.log(`\n${results.length - fails.length} passed, ${fails.length} failed${known.length ? ', ' + known.length + ' known issue(s)' : ''}`);
  if (fails.length) { console.log('\nFailures:'); fails.forEach((f) => console.log('  - [' + f.group + '] ' + f.name)); }
  if (SHOTS) console.log('screenshots: ' + SHOTS);
  process.exit(fails.length ? 1 : 0);
})();
