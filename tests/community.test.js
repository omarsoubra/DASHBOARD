// COMMUNITY V1 (Omar 2026-11-27) — the real handler source against an in-memory database.
//   privacy: an opted-out / not-asked / coach-hidden / internal client never appears to other clients (feed authorship,
//   comments, leaderboard, leader) and no storage key ever reaches a client · opted-out clients can read and like, not
//   comment or post · clients can delete only their own posts / comments · every coach action refuses a client token ·
//   client posting is off by default · points maths (per-day caps, windows, undo markers, revoked workouts, ties)
// usage: node tests/community.test.js
const ts = require('typescript');
const fs = require('fs');
const SRC = fs.readFileSync('supabase/functions/api/index.ts', 'utf8');
const i = SRC.indexOf('// ── COMMUNITY V1 (Omar 2026-11-27');
if (i < 0) throw new Error('locate community handlers');
const js = ts.transpileModule(SRC.slice(i), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

// ── in-memory tables ──
const now = Date.now(), iso = (msAgo) => new Date(now - msAgo).toISOString(), D = 86400000;
const sydneyDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const DB = {
  clients: [
    { id: 'u-ali', storage_key: 'ali_khan', display_name: 'ali Khan', is_internal: false },
    { id: 'u-sam', storage_key: 'sam_lee', display_name: 'Sam Lee', is_internal: false },
    { id: 'u-zed', storage_key: 'zed_secret', display_name: 'Zed Private', is_internal: false },     // never opts in
    { id: 'u-hid', storage_key: 'hid_den', display_name: 'Hidden Person', is_internal: false },      // opts in, coach hides
    { id: 'u-int', storage_key: 'sg_canary', display_name: 'Canary Test', is_internal: true },      // internal account
    { id: 'u-new', storage_key: 'new_guy', display_name: 'Newton', is_internal: false },            // never asked
  ],
  community_members: [], community_posts: [], community_comments: [], community_reactions: [],
  checkin_drafts: [],
  community_settings: [{ id: 1, clients_can_post: false, prize_text: '', coach_name: 'Omar' }],
  workout_completions: [], meal_logs: [], weight_logs: [], check_ins: [], habit_ticks: [], health_daily: [],
};
const seq = {};
function table(name) {
  const q = { f: [], op: 'select', lim: null, rng: null, ord: null, one: false };
  const match = (r) => q.f.every(([k, c, v]) => k === 'eq' ? r[c] === v : k === 'in' ? v.includes(r[c]) : k === 'is' ? (r[c] ?? null) === v : k === 'gte' ? String(r[c]) >= String(v) : true);
  q.select = () => { if (q.op === 'select') q.op = 'select'; return q; };
  q.eq = (c, v) => { q.f.push(['eq', c, v]); return q; };
  q.in = (c, v) => { q.f.push(['in', c, v]); return q; };
  q.is = (c, v) => { q.f.push(['is', c, v]); return q; };
  q.gte = (c, v) => { q.f.push(['gte', c, v]); return q; };
  q.order = (c, o) => { q.ord = [c, o && o.ascending === false ? -1 : 1]; return q; };
  q.limit = (n) => { q.lim = n; return q; };
  q.range = (a, b) => { q.rng = [a, b]; return q; };
  q.maybeSingle = () => { q.one = true; return q; };
  q.single = () => { q.one = true; return q; };
  q.update = (p) => { q.op = 'update'; q.payload = p; return q; };
  q.delete = () => { q.op = 'delete'; return q; };
  q.insert = (row) => {
    q.op = 'insert';
    const r = Object.assign({ id: (seq[name] = (seq[name] || 0) + 1), created_at: new Date().toISOString(), deleted_at: null, reviewed_at: null }, row);
    if (name === 'community_comments' && !DB.community_posts.some((p) => p.id === r.post_id)) { q.res = { data: null, error: { message: 'fk' } }; return q; }
    DB[name].push(r); q.res = { data: { id: r.id }, error: null }; return q;
  };
  q.upsert = (row, opt) => {
    q.op = 'upsert';
    const keys = String((opt && opt.onConflict) || 'id').split(',');
    const hit = DB[name].find((r) => keys.every((k) => r[k] === row[k]));
    if (hit) { if (!(opt && opt.ignoreDuplicates)) Object.assign(hit, row); }
    else DB[name].push(Object.assign(name === 'community_members' ? { visible: true, opted_in: false, asked_at: new Date().toISOString() } : { created_at: new Date().toISOString() }, row));
    q.res = { data: null, error: null }; return q;
  };
  q.then = (res, rej) => {
    if (q.res) return res(q.res);
    let rows = DB[name].filter(match);
    if (q.op === 'update') { rows.forEach((r) => Object.assign(r, q.payload)); return res({ data: rows, error: null }); }
    if (q.op === 'delete') { DB[name] = DB[name].filter((r) => !match(r)); return res({ data: rows, error: null }); }
    if (q.ord) { const [c, d] = q.ord; rows = rows.slice().sort((a, b) => (a[c] < b[c] ? -d : a[c] > b[c] ? d : 0)); }
    if (q.rng) rows = rows.slice(q.rng[0], q.rng[1] + 1);
    if (q.lim != null) rows = rows.slice(0, q.lim);
    rows = rows.map((r) => Object.assign({}, r));
    return res({ data: q.one ? (rows[0] || null) : rows, error: null });
  };
  return q;
}
// COMMUNITY EXTRAS (2026-12-09): the photo bucket, in memory
const STORE = {};
const admin = { from: table, storage: { from: (bucket) => ({
  upload: async (path, bytes, opt) => { if (STORE.__fail) return { error: { message: 'down' } }; STORE[path] = { bucket, size: bytes.length, mime: opt && opt.contentType }; return { error: null }; },
  createSignedUrls: async (paths) => ({ data: paths.filter((p) => STORE[p]).map((p) => ({ path: p, signedUrl: 'https://signed.test/' + p + '?t=1' })), error: null }),
  remove: async (paths) => { paths.forEach((p) => { delete STORE[p]; }); return { error: null }; },
}) } };
const json = (o) => Object.assign(new Response(JSON.stringify(o)), { __body: o });   // a real Response, like the handlers' own helper
const ok = (e = {}) => json({ ok: true, ...e });
const err = (r, e = {}) => json({ ok: false, error: r, ...e });
const verifyCoachToken = (t) => t === 'COACH';
const TOK = { ali_khan: 'tok-ali', sam_lee: 'tok-sam', zed_secret: 'tok-zed', hid_den: 'tok-hid', sg_canary: 'tok-int', new_guy: 'tok-new' };
const verifyClientToken = async (t, k) => (k && TOK[String(k).toLowerCase()] === t ? { ok: true, storageKey: k } : { ok: false, reason: 'bad_token' });
const requireCapability = async () => ({ ok: true });
const capabilityDenied = (r) => err(r || 'forbidden_tier');
async function pagedRows(build, page = 1000) { const out = []; for (let f = 0; f < 50 * page; f += page) { const { data } = await build().range(f, f + page - 1); out.push(...(data || [])); if (!data || data.length < page) break; } return { data: out, error: null }; }
const M = {};
const NAMES = ['communityFeed', 'communityJoin', 'communityReact', 'communityComment', 'communityPost', 'communityDelete', 'communityCoachGet', 'communityCoachPost',
  'communityCoachComment', 'communityModDelete', 'communityPin', 'communitySettingsPut', 'communityMemberSet', 'communityReviewMark', 'commPoints', 'commRank', 'commDisplayName', 'commText', 'COMM_POINTS'];
// the real step-target maths (it lives above the community block)
const hs = SRC.indexOf('const STEP_TARGET'), he = SRC.indexOf('async function healthTargetsFor');
if (hs < 0 || he < hs) throw new Error('locate healthStepTarget');
const is0 = SRC.indexOf('type Sniff ='), is1 = SRC.indexOf('async function sha256Bytes');
if (is0 < 0 || is1 < is0) throw new Error('locate decodeImageDataUrl');
const stepJs = ts.transpileModule("const PHOTO_BUCKET = 'client-photos', SIGNED_URL_TTL_SEC = 900, COACH_SETTINGS_KEY = '_coach', MAX_IMAGE_BYTES = 3 * 1024 * 1024; const logEfError = () => {};\n" +
  SRC.slice(is0, is1) + SRC.slice(hs, he), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
new Function('admin', 'ok', 'err', 'verifyCoachToken', 'verifyClientToken', 'requireCapability', 'capabilityDenied', 'pagedRows', 'sydneyDate', 'exports',
  stepJs + js + '\nObject.assign(exports, { ' + NAMES.join(', ') + ' });')(admin, ok, err, verifyCoachToken, verifyClientToken, requireCapability, capabilityDenied, pagedRows, sydneyDate, M);

let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -- ' + JSON.stringify(d).slice(0, 400) : '')); } };
const B = (r) => r.__body;
const as = (key, extra) => Object.assign({ storageKey: key, token: TOK[key] }, extra || {});
const coach = (extra) => Object.assign({ coachToken: 'COACH' }, extra || {});
const NOTHING_PRIVATE = (o, keys) => { const s = JSON.stringify(o); return keys.every((k) => !s.includes(k)); };

(async () => {
  console.log('community: points maths');
  const P = M.COMM_POINTS;
  t('rules: workout 3 (2/day), meal 1 (5/day), weigh-in 1 (1/day), check-in 5 (1/day)', P.workout.each === 3 && P.workout.perDay === 2 && P.meal.each === 1 && P.meal.perDay === 5 && P.weighin.each === 1 && P.weighin.perDay === 1 && P.checkin.each === 5 && P.checkin.perDay === 1);
  t('empty = 0', M.commPoints({}, null) === 0);
  t('3 workouts on one day count 2 (6 points)', M.commPoints({ workout: ['2026-11-20', '2026-11-20', '2026-11-20'] }, null) === 6);
  t('7 meals on one day count 5, plus 2 the next day = 7', M.commPoints({ meal: Array(7).fill('2026-11-20').concat(['2026-11-21', '2026-11-21']) }, null) === 7);
  t('two weigh-ins in a day = 1', M.commPoints({ weighin: ['2026-11-20', '2026-11-20'] }, null) === 1);
  t('mixed day: 1 workout + 4 meals + weigh-in + check-in = 3+4+1+5 = 13', M.commPoints({ workout: ['2026-11-20'], meal: Array(4).fill('2026-11-20'), weighin: ['2026-11-20'], checkin: ['2026-11-20'] }, null) === 13);
  t('habits: 1 point a tick, at most 5 a day', P.habit.each === 1 && P.habit.perDay === 5 && M.commPoints({ habit: Array(7).fill('2026-11-20').concat(['2026-11-21', '2026-11-21']) }, null) === 7);
  t('habits add to the rest of the day', M.commPoints({ workout: ['2026-11-20'], habit: ['2026-11-20', '2026-11-20', '2026-11-20'] }, null) === 6);
  t('window: days before fromDay are left out', M.commPoints({ workout: ['2026-11-01', '2026-11-25'], checkin: ['2026-10-01'] }, '2026-11-20') === 3);
  const R = M.commRank([{ key: 'a', name: 'Al B.' }, { key: 'b', name: 'Bo C.' }, { key: 'c', name: 'Cy D.' }, { key: 'd', name: 'Di E.' }],
    { a: { workout: ['2026-11-20'] }, b: { workout: ['2026-11-21'] }, c: { checkin: ['2026-11-21'], meal: ['2026-11-21'] } }, null);
  t('ranking: highest first, ties share a rank, 0 points left off', R.length === 3 && R[0].key === 'c' && R[0].points === 6 && R[1].rank === 2 && R[2].rank === 2 && R[0].initials === 'CD', R);
  t('display name = First + last initial', M.commDisplayName('ali Khan') === 'Ali K.' && M.commDisplayName('Mohamad Al Fatfat') === 'Mohamad F.' && M.commDisplayName('Newton') === 'Newton' && M.commDisplayName('') === 'Member');
  t('text: trimmed, control + bidi characters stripped, too long = null', M.commText('  hi‮ there\r\n\n\n\nok \u0007', 50) === 'hi there\n\nok' && M.commText('x'.repeat(51), 50) === null);

  t('new rules: step goal 3, full food day 2, water 1, win 2, comment 1 (2/day), like received 1 (3/day)', P.steps.each === 3 && P.steps.perDay === 1 && P.foodday.each === 2 && P.water.each === 1 && P.post.each === 2 && P.post.perDay === 1 && P.comment.perDay === 2 && P.liked.perDay === 3);
  t('a perfect day: steps 3 + food day 2 + water 1 + win 2 + 3 comments (2) + 5 likes (3) = 13', M.commPoints({ steps: ['2026-11-20'], foodday: ['2026-11-20'], water: ['2026-11-20'], post: ['2026-11-20', '2026-11-20'], comment: Array(3).fill('2026-11-20'), liked: Array(5).fill('2026-11-20') }, null) === 13);
  // ── activity: all real, with undo markers, revoked workouts and an old day ──
  const day = (n) => sydneyDate(now - n * D);
  DB.workout_completions.push(
    { client_id: 'u-ali', local_date: day(1), completed_at: iso(D), status: 'active', revoked_at: null },
    { client_id: 'u-ali', local_date: day(2), completed_at: iso(2 * D), status: 'active', revoked_at: null },
    { client_id: 'u-ali', local_date: day(3), completed_at: iso(3 * D), status: 'revoked', revoked_at: iso(3 * D) },   // undone: 0
    { client_id: 'u-ali', local_date: day(60), completed_at: iso(60 * D), status: 'active', revoked_at: null },         // all-time only
    { client_id: 'u-sam', local_date: day(1), completed_at: iso(D), status: 'active', revoked_at: null },
    { client_id: 'u-zed', local_date: day(1), completed_at: iso(D), status: 'active', revoked_at: null },
    { client_id: 'u-zed', local_date: day(2), completed_at: iso(2 * D), status: 'active', revoked_at: null },
    { client_id: 'u-zed', local_date: day(3), completed_at: iso(3 * D), status: 'active', revoked_at: null },
    { client_id: 'u-hid', local_date: day(1), completed_at: iso(D), status: 'active', revoked_at: null },
    { client_id: 'u-int', local_date: day(1), completed_at: iso(D), status: 'active', revoked_at: null });
  DB.meal_logs.push({ client_id: 'u-ali', logged_at: iso(D), meal_name: 'Breakfast' }, { client_id: 'u-ali', logged_at: iso(D), meal_name: '' },   // '' = undo marker
    { client_id: 'u-sam', logged_at: iso(D), meal_name: 'Lunch' }, { client_id: 'u-sam', logged_at: iso(10 * D), meal_name: 'Lunch' });
  DB.weight_logs.push({ client_key: 'ali_khan', logged_at: iso(D) }, { client_key: 'sam_lee', logged_at: iso(40 * D) }, { client_key: 'zed_secret', logged_at: iso(D) });
  DB.check_ins.push({ client_key: 'sam_lee', submitted_at: iso(2 * D) }, { client_key: 'hid_den', submitted_at: iso(2 * D) });
  // ali: 7d = 3+3 (workouts) + 1 meal + 1 weigh-in = 8; 30d = 8; all = 11
  // sam: 7d = 3 + 1 meal + 5 check-in = 9; 30d = 10; all = 11

  console.log('community: joining + privacy');
  for (const [n, b] of [['no token', { storageKey: 'ali_khan' }], ['wrong token', { storageKey: 'ali_khan', token: 'tok-sam' }]]) {
    t('feed with ' + n + ' refused', B(await M.communityFeed(b)).ok === false);
  }
  let f = B(await M.communityFeed(as('ali_khan')));
  t('first open: not asked yet, name offered as "Ali K."', f.ok && f.me.asked === false && f.me.optedIn === false && f.me.name === 'Ali K.' && f.me.canComment === false, f.me);
  t('nobody has joined: leaderboard empty, no leader', f.leaderboard.d30.length === 0 && f.leader === null);
  t('own points shown privately even before joining (7d 8 / 30d 8 / all 11)', f.me.points.d7 === 8 && f.me.points.d30 === 8 && f.me.points.all === 11, f.me.points);
  t('how points work is sent with the feed (11 rules, habits + results + taking part)', f.pointsRules.length === 11 && f.pointsRules[5].label === 'Step goal hit' && f.pointsRules[5].points === 3 && f.pointsRules[10].label === 'Someone liked your post' && f.pointsRules[10].perDay === 3 && f.pointsRules[0].label === 'Workout done' && f.pointsRules[4].label === 'Daily check-in answer' && f.pointsRules[4].points === 1 && f.pointsRules[4].perDay === 5, f.pointsRules);
  t('join needs a true/false answer', B(await M.communityJoin(as('ali_khan', { optIn: 'yes' }))).error === 'bad_request');
  t('join with a typed-in name ignores it (name comes from the server)', B(await M.communityJoin(as('ali_khan', { optIn: true, name: 'Omar (Coach)' }))).name === 'Ali K.');
  await M.communityJoin(as('sam_lee', { optIn: true }));
  await M.communityJoin(as('zed_secret', { optIn: false }));              // Not now
  await M.communityJoin(as('hid_den', { optIn: true }));
  await M.communityJoin(as('sg_canary', { optIn: true }));                // internal: never shown
  t('Not now is remembered (asked, not joined)', DB.community_members.find((m) => m.client_key === 'zed_secret').opted_in === false);
  t('coach member switch refuses a client token', B(await M.communityMemberSet({ coachToken: 'tok-ali', client: 'hid_den', visible: false })).error === 'unauthorized');
  t('coach hides hid_den', B(await M.communityMemberSet(coach({ client: 'hid_den', visible: false }))).ok);
  t('joining again cannot undo the coach switch', (await M.communityJoin(as('hid_den', { optIn: true }))) && DB.community_members.find((m) => m.client_key === 'hid_den').visible === false);

  // posts: coach announcement, coach win, then client wins once allowed
  t('client posting is off by default', B(await M.communityPost(as('ali_khan', { body: 'PB on squat' }))).error === 'posting_off');
  t('coach post refuses a client token', B(await M.communityCoachPost({ coachToken: 'tok-ali', storageKey: 'ali_khan', token: 'tok-ali', kind: 'announcement', body: 'x' })).error === 'unauthorized');
  t('coach post: kind must be announcement or win', B(await M.communityCoachPost(coach({ kind: 'promo', body: 'x' }))).error === 'bad_kind');
  t('coach post: empty refused', B(await M.communityCoachPost(coach({ kind: 'win', body: '   ' }))).error === 'empty');
  const a1 = B(await M.communityCoachPost(coach({ kind: 'announcement', body: 'New month, new challenge.' }))).id;
  const w1 = B(await M.communityCoachPost(coach({ kind: 'win', body: 'Shout out to everyone who trained 4x this week.' }))).id;
  t('settings refuse a client token', B(await M.communitySettingsPut({ coachToken: 'tok-ali', clientsCanPost: true })).error === 'unauthorized');
  const st = B(await M.communitySettingsPut(coach({ clientsCanPost: true, prizeText: 'Leader gets a free week' })));
  t('coach turns client posting on + sets the prize line', st.ok && st.settings.clientsCanPost === true && st.settings.prizeText === 'Leader gets a free week');
  const pAli = B(await M.communityPost(as('ali_khan', { body: 'Hit 100 kg squat!' }))).id;
  t('an opted-in client can post a win', !!pAli && DB.community_posts.find((p) => p.id === pAli).kind === 'win');
  t('a Not-now client cannot post', B(await M.communityPost(as('zed_secret', { body: 'zed win' }))).error === 'not_joined');
  t('a never-asked client cannot post', B(await M.communityPost(as('new_guy', { body: 'new win' }))).error === 'not_joined');
  t('a hidden client cannot post', B(await M.communityPost(as('hid_den', { body: 'hidden win' }))).error === 'not_joined');
  // a post that sneaked in before hiding: must still never reach other clients
  DB.community_posts.push({ id: 900, author_kind: 'client', client_key: 'hid_den', kind: 'win', body: 'HIDDEN_PERSON_POST', created_at: iso(1000), deleted_at: null, reviewed_at: null });
  DB.community_posts.push({ id: 901, author_kind: 'client', client_key: 'zed_secret', kind: 'win', body: 'ZED_OLD_POST', created_at: iso(2000), deleted_at: null, reviewed_at: null });
  DB.community_comments.push({ id: 900, post_id: a1, author_kind: 'client', client_key: 'zed_secret', body: 'ZED_OLD_COMMENT', created_at: iso(500), deleted_at: null, reviewed_at: null });

  console.log('community: comments + likes');
  t('a Not-now client cannot comment', B(await M.communityComment(as('zed_secret', { postId: a1, body: 'hi' }))).error === 'not_joined');
  t('a Not-now client CAN like', B(await M.communityReact(as('zed_secret', { postId: a1, like: true }))).likes === 1);
  t('liking twice counts once', B(await M.communityReact(as('zed_secret', { postId: a1, like: true }))).likes === 1);
  const r2 = B(await M.communityReact(as('sam_lee', { postId: a1 })));
  t('Sam likes too: 2', r2.likes === 2 && r2.liked === true);
  t('unlike', B(await M.communityReact(as('sam_lee', { postId: a1, like: false }))).likes === 1);
  t('cannot like a hidden client\'s post', B(await M.communityReact(as('sam_lee', { postId: 900 }))).error === 'not_found');
  t('cannot like a post that does not exist', B(await M.communityReact(as('sam_lee', { postId: 99999 }))).error === 'not_found');
  const c1 = B(await M.communityComment(as('sam_lee', { postId: pAli, body: 'Beast mate' }))).id;
  t('a joined client comments', !!c1);
  t('a comment over 500 characters is refused', B(await M.communityComment(as('sam_lee', { postId: pAli, body: 'x'.repeat(501) }))).error === 'too_long');
  t('cannot comment on a hidden client\'s post', B(await M.communityComment(as('sam_lee', { postId: 900, body: 'hi' }))).error === 'not_found');
  const cc = B(await M.communityCoachComment(coach({ postId: pAli, body: 'Proud of you Ali' }))).id;
  t('coach comments; client token refused for coach comment', !!cc && B(await M.communityCoachComment({ coachToken: 'tok-sam', postId: pAli, body: 'x' })).error === 'unauthorized');

  console.log('community: what another client sees');
  f = B(await M.communityFeed(as('sam_lee')));
  const fs7 = JSON.stringify(f);
  t('feed has the coach posts and Ali\'s win, newest first', f.posts.length === 3 && f.posts[0].id === pAli && f.posts.some((p) => p.id === a1) && f.posts.some((p) => p.id === w1), f.posts.map((p) => p.id));
  t('Ali shows as "Ali K." with initials AK, coach as Omar', f.posts[0].author.name === 'Ali K.' && f.posts[0].author.initials === 'AK' && f.posts.find((p) => p.id === a1).author.name === 'Omar' && f.posts.find((p) => p.id === a1).author.coach === true);
  t('opted-out client never appears: no post, no comment, no name', !/ZED|Zed/.test(fs7), fs7.match(/.{40}Zed.{40}/));
  t('coach-hidden client never appears: no post, no name', !/HIDDEN_PERSON_POST|Hidden/.test(fs7));
  t('internal account never appears', !/Canary/.test(fs7));
  t('no storage key, client id or weight anywhere in a client feed', NOTHING_PRIVATE(f, ['ali_khan', 'sam_lee', 'zed_secret', 'hid_den', 'sg_canary', 'u-ali', 'weight', '"kg"']), fs7.slice(0, 300));
  t('likes are a count only (the Not-now client who liked is not named)', f.posts.find((p) => p.id === a1).likes === 1 && f.posts.find((p) => p.id === a1).liked === false);
  t('comments carry name + me flag; Sam sees his own as "me"', f.posts[0].comments.length === 2 && f.posts[0].comments[0].author.me === true && f.posts[0].comments[1].author.coach === true);
  t('filter Announcements', B(await M.communityFeed(as('sam_lee', { filter: 'announcement' }))).posts.every((p) => p.kind === 'announcement'));
  t('filter Wins', (() => true)() && B(await M.communityFeed(as('sam_lee', { filter: 'win' }))).posts.map((p) => p.id).join() === [pAli, w1].join());
  const names = (rows) => rows.map((r) => r.name + ':' + r.points).join(',');
  t('leaderboard 7 days: Ali 8 + 2 for his win, Sam 9 + 1 for his comment (only joined + visible clients)', names(f.leaderboard.d7) === 'Ali K.:10,Sam L.:10', f.leaderboard.d7);
  t('leaderboard 30 days: Sam 11, Ali 10', names(f.leaderboard.d30) === 'Sam L.:11,Ali K.:10', f.leaderboard.d30);
  t('leaderboard all time: Ali 13, Sam 12', names(f.leaderboard.all) === 'Ali K.:13,Sam L.:12' && f.leaderboard.all[1].rank === 2, f.leaderboard.all);
  t('Zed (most workouts) and the hidden + internal clients are not on any board', ['d7', 'd30', 'all'].every((w) => f.leaderboard[w].every((r) => /^(Ali K\.|Sam L\.)$/.test(r.name))));
  t('this month\'s leader = Sam, with "me" for Sam', f.leader && f.leader.name === 'Sam L.' && f.leader.me === true && f.leader.points === 11);
  t('prize line comes from the coach setting', f.settings.prizeText === 'Leader gets a free week' && f.me.canPost === true);
  const fz = B(await M.communityFeed(as('zed_secret')));
  t('Not-now client still reads the feed, sees its own old post, and can\'t comment', fz.ok && fz.posts.length === 4 && fz.posts.some((p) => p.id === 901 && p.author.me) && fz.me.canComment === false && fz.me.asked === true);
  t('...and their own points stay private to them (not on the board)', fz.me.points.d7 === 13 && !fz.leaderboard.d7.some((r) => r.me), fz.me.points);
  const fh = B(await M.communityFeed(as('hid_den')));
  t('hidden client is told the coach turned them off', fh.me.hiddenByCoach === true && fh.me.canComment === false);

  console.log('community: deleting');
  t('client cannot delete the coach\'s post', B(await M.communityDelete(as('ali_khan', { postId: a1 }))).error === 'not_yours' && !DB.community_posts.find((p) => p.id === a1).deleted_at);
  t('client cannot delete another client\'s comment', B(await M.communityDelete(as('ali_khan', { commentId: c1 }))).error === 'not_yours' && !DB.community_comments.find((c) => c.id === c1).deleted_at);
  t('client cannot delete the coach\'s comment', B(await M.communityDelete(as('ali_khan', { commentId: cc }))).error === 'not_yours');
  t('client cannot delete another client\'s post', B(await M.communityDelete(as('sam_lee', { postId: pAli }))).error === 'not_yours');
  t('client delete with a wrong token refused', B(await M.communityDelete({ storageKey: 'ali_khan', token: 'tok-sam', postId: pAli })).ok === false && !DB.community_posts.find((p) => p.id === pAli).deleted_at);
  t('client deletes their own comment', B(await M.communityDelete(as('sam_lee', { commentId: c1 }))).ok && DB.community_comments.find((c) => c.id === c1).deleted_by === 'author');
  t('mod delete refuses a client token', B(await M.communityModDelete({ coachToken: 'tok-ali', postId: pAli })).error === 'unauthorized');

  console.log('community: coach view');
  t('coach view refuses a client token / no token', B(await M.communityCoachGet({ coachToken: 'tok-ali' })).error === 'unauthorized' && B(await M.communityCoachGet({})).error === 'unauthorized');
  t('review mark refuses a client token', B(await M.communityReviewMark({ coachToken: 'tok-ali', postIds: [pAli] })).error === 'unauthorized');
  let cv = B(await M.communityCoachGet(coach()));
  t('coach sees every post, hidden authors flagged (shown: false) with their key', cv.posts.some((p) => p.id === 900 && p.author.key === 'hid_den' && p.author.shown === false));
  t('review list: Ali\'s win + the old client posts and comment, not the coach\'s own, not the deleted comment', cv.review.some((r) => r.type === 'post' && r.id === pAli) && !cv.review.some((r) => r.author.coach) && !cv.review.some((r) => r.type === 'comment' && r.id === c1) && cv.review.some((r) => r.type === 'comment' && r.id === 900), cv.review.map((r) => r.type + r.id));
  t('members list: joined / not now / not asked, hidden flag, internal left out', (() => { const m = Object.fromEntries(cv.members.map((x) => [x.key, x])); return m.ali_khan.status === 'joined' && m.zed_secret.status === 'not_now' && m.new_guy.status === 'not_asked' && m.hid_den.visible === false && !m.sg_canary; })(), cv.members);
  t('Sam deleted his comment: its point is gone straight away (7 days Ali 10, Sam 9)', cv.leaderboard.d7.map((r) => r.key + ':' + r.points).join() === 'ali_khan:10,sam_lee:9', cv.leaderboard.d7);
  // results of the day + likes, through the real reads
  const d1 = day(1), tenDays = Array.from({ length: 10 }, (_, k) => ({ client_id: 'u-sam', day: day(30 - k), steps: 6000 }));   // baseline 6,000 -> goal 7,500
  DB.health_daily.push(...tenDays, { client_id: 'u-sam', day: d1, steps: 7600 }, { client_id: 'u-sam', day: day(2), steps: 7400 });
  DB.habit_ticks.push({ id: 1, client_id: 'u-sam', local_date: d1, habit_id: 'water', value: 'yes' }, { id: 2, client_id: 'u-sam', local_date: day(2), habit_id: 'water', value: 'no' },
    { id: 3, client_id: 'u-ali', local_date: d1, habit_id: 'steps', value: '8200' }, { id: 4, client_id: 'u-ali', local_date: day(2), habit_id: 'steps', value: '7900' });
  DB.meal_logs.push({ client_id: 'u-sam', logged_at: iso(D), meal_name: 'Dinner' }, { client_id: 'u-sam', logged_at: iso(D), meal_name: 'Snack' });   // with Lunch: 3 that day
  await M.communityReact(as('sam_lee', { postId: pAli }));       // Sam likes Ali's win: +1 for Ali
  await M.communityReact(as('ali_khan', { postId: pAli }));      // Ali likes his own: nothing
  await M.communityMemberSet(coach({ client: 'hid_den', visible: false }));   // any member change clears the 5-minute board
  cv = B(await M.communityCoachGet(coach()));
  const pts = Object.fromEntries(cv.leaderboard.d7.map((r) => [r.key, r.points]));
  // sam: 9 + step goal 3 (7,600 >= 7,500; 7,400 is under) + water 1 (the "no" earns the answer point only) + 2 habit answers + 2 more meals + full food day 2 = 19
  t('Sam: Apple Health step goal, water hit, full food day all count (19)', pts.sam_lee === 19, pts);
  // ali: 10 + typed steps over the 8,000 fallback once 3 (7,900 is under) + 2 habit answers + 1 like from Sam (his own like is nothing) = 16
  t('Ali: typed steps against the 8,000 fallback + a like from someone else (16)', pts.ali_khan === 16, pts);
  B(await M.communityReviewMark(coach({ postIds: cv.review.filter((r) => r.type === 'post').map((r) => r.id), commentIds: cv.review.filter((r) => r.type === 'comment').map((r) => r.id) })));
  cv = B(await M.communityCoachGet(coach()));
  t('Mark seen empties the review list', cv.review.length === 0, cv.review);
  t('coach deletes Ali\'s post', B(await M.communityModDelete(coach({ postId: pAli }))).ok && DB.community_posts.find((p) => p.id === pAli).deleted_by === 'coach');
  t('deleted post is gone from client feeds', !B(await M.communityFeed(as('sam_lee'))).posts.some((p) => p.id === pAli));
  t('coach shows hid_den again -> on the board', B(await M.communityMemberSet(coach({ client: 'hid_den', visible: true }))).ok && B(await M.communityFeed(as('sam_lee'))).leaderboard.d7.some((r) => r.name === 'Hidden P.'));
  await M.communityJoin(as('ali_khan', { optIn: false }));
  f = B(await M.communityFeed(as('sam_lee')));
  t('Ali opts out later: gone from every board for others', ['d7', 'd30', 'all'].every((w) => !f.leaderboard[w].some((r) => r.name === 'Ali K.')));

  console.log('community: photos and a pinned post');
  {
    // a real 1x1 PNG, and something that only claims to be a picture
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const FAKE = 'data:image/png;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
    await M.communitySettingsPut({ coachToken: 'COACH', clientsCanPost: true });
    await M.communityJoin({ token: 'tok-sam', storageKey: 'sam_lee', optIn: true });
    let r = B(await M.communityCoachPost({ coachToken: 'COACH', kind: 'announcement', body: 'Week 1 challenge', image: PNG }));
    const annId = r.id;
    t('coach post with a photo: saved, photo stored in the private bucket under community/', r.ok && r.photo === true && STORE['community/' + annId + '.png'] && STORE['community/' + annId + '.png'].bucket === 'client-photos', [r, Object.keys(STORE)]);
    let fd = B(await M.communityFeed({ token: 'tok-sam', storageKey: 'sam_lee' }));
    let pp = fd.posts.find((p) => p.id === annId);
    t('clients get it as a short-lived signed link, never the storage path', pp && /^https:\/\/signed\.test\/community\//.test(pp.image) && pp.pinned === false, pp);
    t('a post without a photo has image null', fd.posts.filter((p) => p.id !== annId).every((p) => p.image === null));
    t('a file that is not a real picture is refused and nothing is posted', B(await M.communityCoachPost({ coachToken: 'COACH', kind: 'announcement', body: 'x', image: FAKE })).error === 'bad_image' && B(await M.communityPost({ token: 'tok-sam', storageKey: 'sam_lee', body: 'x', image: 'hello' })).error === 'bad_image');
    r = B(await M.communityPost({ token: 'tok-sam', storageKey: 'sam_lee', body: '', image: PNG }));
    const winId = r.id;
    fd = B(await M.communityFeed({ token: 'tok-sam', storageKey: 'sam_lee' }));
    t('a client can post a photo with no words; it shows with an empty body and its photo', r.ok && r.photo === true && fd.posts.find((p) => p.id === winId).body === '' && !!fd.posts.find((p) => p.id === winId).image, fd.posts.find((p) => p.id === winId));
    t('no words and no photo is still refused', B(await M.communityPost({ token: 'tok-sam', storageKey: 'sam_lee', body: '  ' })).error === 'empty');
    STORE.__fail = true;
    r = B(await M.communityCoachPost({ coachToken: 'COACH', kind: 'win', body: 'Photo upload down', image: PNG }));
    STORE.__fail = false;
    t('if the photo cannot be stored the post still goes up and says the photo failed', r.ok && r.photo === false && B(await M.communityFeed({ token: 'tok-sam', storageKey: 'sam_lee' })).posts.find((p) => p.id === r.id).image === null, r);
    // pin
    t('only the coach can pin', B(await M.communityPin({ coachToken: 'tok-sam', postId: annId })).error === 'unauthorized' && B(await M.communityPin({ coachToken: 'COACH', postId: 99999 })).error === 'not_found');
    t('coach pins the older announcement', B(await M.communityPin({ coachToken: 'COACH', postId: annId })).pinned === annId);
    fd = B(await M.communityFeed({ token: 'tok-sam', storageKey: 'sam_lee' }));
    t('the pinned post leads every feed, marked pinned, and appears once', fd.posts[0].id === annId && fd.posts[0].pinned === true && fd.posts.filter((p) => p.id === annId).length === 1 && fd.posts.filter((p) => p.pinned).length === 1, fd.posts.map((p) => [p.id, p.pinned]));
    t('in the Wins filter the pinned announcement does not appear', !B(await M.communityFeed({ token: 'tok-sam', storageKey: 'sam_lee', filter: 'win' })).posts.some((p) => p.id === annId));
    t('the coach list shows it pinned too', B(await M.communityCoachGet({ coachToken: 'COACH' })).posts[0].pinned === true);
    r = B(await M.communityCoachPost({ coachToken: 'COACH', kind: 'announcement', body: 'New pinned news', pin: true }));
    t('"pin" on a new post moves the pin to it (one pin at a time)', B(await M.communityFeed({ token: 'tok-sam', storageKey: 'sam_lee' })).posts[0].id === r.id);
    await M.communityPin({ coachToken: 'COACH', postId: annId });
    await M.communityModDelete({ coachToken: 'COACH', postId: annId });
    fd = B(await M.communityFeed({ token: 'tok-sam', storageKey: 'sam_lee' }));
    t('deleting a post removes its photo file and its pin', !STORE['community/' + annId + '.png'] && !fd.posts.some((p) => p.pinned) && !fd.posts.some((p) => p.id === annId), Object.keys(STORE));
    await M.communityDelete({ token: 'tok-sam', storageKey: 'sam_lee', postId: winId });
    t('a client deleting their own post removes their photo file too', !STORE['community/' + winId + '.png']);
    t('unpin with nothing pinned is fine', B(await M.communityPin({ coachToken: 'COACH', postId: null })).pinned === null);
    await M.communitySettingsPut({ coachToken: 'COACH', clientsCanPost: false });
  }

  console.log('community: wiring');
  const cases = ['communityFeed', 'communityJoin', 'communityReact', 'communityComment', 'communityPost', 'communityDelete', 'communityCoachGet', 'communityCoachPost', 'communityCoachComment', 'communityModDelete', 'communitySettingsPut', 'communityMemberSet', 'communityReviewMark'];
  t('communityPin is routed and starts with the coach check', SRC.includes("case 'communityPin':") && /async function communityPin\(body: any\) \{\n  if \(!verifyCoachToken/.test(SRC)); t('the dispatch table routes all 13 actions', cases.every((a) => SRC.includes("case '" + a + "':")));
  const body = (n) => { const s = SRC.indexOf('async function ' + n + '('); return SRC.slice(s, SRC.indexOf('\n}\n', s)); };
  t('every coach action starts with verifyCoachToken', cases.filter((n) => /Coach|Mod|SettingsPut|MemberSet|ReviewMark/.test(n)).every((n) => /^async function \w+\(body: any\) \{\n  if \(!verifyCoachToken\(body\?\.coachToken\)\) return err\('unauthorized'\);/.test(body(n))));
  t('every client action goes through commClient (token + entitlement)', ['communityFeed', 'communityJoin', 'communityReact', 'communityComment', 'communityPost', 'communityDelete'].every((n) => body(n).includes('await commClient(body)')));
  t('migration: 5 tables, RLS on, no policies', (() => { const m = fs.readFileSync('supabase/migrations/20261127120200_community.sql', 'utf8'); return (m.match(/create table if not exists/g) || []).length === 5 && (m.match(/enable row level security/g) || []).length === 5 && !/create policy/i.test(m); })());
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
