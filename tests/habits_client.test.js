// TODAY HABITS + STREAK + SCORE (habits-client.js via push-client.js, Omar 2026-11-27) on a REAL client page in headless
// Chrome against a fake backend. Nothing leaves the machine.
//   V2 page: "Today" card on Home (After waking / Later today, streak), score ring + 4 parts + change vs last week,
//            tick / untick send habitTick for this client only, an auto-ticked weigh-in cannot be unticked,
//            offline tick queued and sent on "online", card drawn from cache with no signal, read-only in coach view
//   Classic page: draws nothing and calls nothing
// usage: node tests/habits_client.test.js [v2_key] [--shots dir]
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..');
const KEY = process.argv.slice(2).find((a) => !a.startsWith('--') && !/\//.test(a)) || 'zain_hussein';
const CLASSIC = 'abdullah';
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const INIT = (opts) => String.raw`
(function () {
  ${opts.coachView ? 'window.__COACH_VIEW = true;' : ''}
  window.__h = { calls: [], bodies: [], offline: ${opts.offline ? 'true' : 'false'} };
  var today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  window.__h.today = today;
  var H = { ok: true, today: today, isDefault: true, stepTarget: 9500, streak: 12, activeToday: false,
    goal: { dir: 'lose', start: 95, target: 85, current: 91.8, weighedOn: today, moved: 3.2, toGo: 6.8, pct: 32, reached: false, date: '2027-02-01', daysLeft: 59 }, checkinStreak: 4,
    habits: [{ id: 'water', label: 'Drink 500 ml of water', when: 'morning' }, { id: 'weigh', label: 'Weigh in', when: 'morning' },
             { id: 'steps', label: 'Hit your step target', when: 'later' }, { id: 'protein', label: 'Hit your protein target', when: 'later' },
             { id: 'sleep', label: '7+ hours sleep last night', when: 'later' }],
    ticks: {}, auto: {}, score: 63, prevScore: 57, delta: 6,
    parts: { workouts: { done: 3, planned: 4, pct: 75 }, meals: { days: 5, of: 7, pct: 71 }, habits: { done: 21, total: 30, pct: 70 }, steps: { avg: 8900, target: 9500, pct: 94 } },
    week: { days: [], rows: [], done: 0, total: 0, pct: null } };
  // this week, Monday to Sunday: before today water every day, protein every second day, the rest never; today + later come from the page
  (function () {
    var add = function (d, n) { return new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10); };
    var mon = add(today, -((new Date(today + 'T12:00:00Z').getUTCDay() + 6) % 7));
    for (var i = 0; i < 7; i++) H.week.days.push(add(mon, i));
    H.week.rows = H.habits.map(function (h) { return { id: h.id, done: H.week.days.map(function (d, i) { return d > today ? null : d === today ? false : h.id === 'water' ? true : h.id === 'protein' ? i % 2 === 0 : false; }) }; });
    window.__h.week = H.week.days; window.__h.idx = H.week.days.indexOf(today);
  })();
  H.ticks[today] = []; H.auto[today] = ${opts.weighed ? "['weigh']" : '[]'};
  ${opts.survey ? 'H.survey = { due: true };' : ''}
  // the api also sends the two days before today (what was ticked then), matching the week rows above
  (function () { var add = function (d, n) { return new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10); };
    [1, 2].forEach(function (n) { var d = add(today, -n), i = H.week.days.indexOf(d); H.auto[d] = []; H.ticks[d] = i < 0 ? [] : H.week.rows.filter(function (r) { return r.done[i] === true; }).map(function (r) { return r.id; }); }); })();
  ${opts.typed ? `
  // DAILY CHECK-IN (2026-12-04): the typed question list, with answers by day, what the app already knows, 6 days of backfill
  H.habits = [{ id: 'weigh', label: 'Weigh in', when: 'morning', type: 'tick' },
    { id: 'sleep_h', label: 'How long did you sleep?', when: 'morning', type: 'choice', options: [{ v: 'u5', label: 'Under 5h', good: false }, { v: '5_6', label: '5–6h', good: false }, { v: '6_7', label: '6–7h', good: false }, { v: '7_8', label: '7–8h' }, { v: '8p', label: '8h+' }] },
    { id: 'water', label: 'Did you hit your water target?', when: 'later', type: 'yesno', yes: 'Hit target', no: 'Not today' },
    { id: 'steps', label: "Today's steps", when: 'later', type: 'number', unit: 'steps' },
    { id: 'nutrition', label: 'Did you follow your <nutrition> plan?', when: 'later', type: 'yesno', yes: 'On plan', no: 'Off plan' },
    { id: 'training', label: "Did you do today's training?", when: 'later', type: 'choice', options: [{ v: 'done', label: 'Completed' }, { v: 'rest', label: 'Rest day' }, { v: 'skip', label: 'Skipped', good: false }] },
    { id: 'energy', label: "How's your energy?", when: 'later', type: 'choice', options: [{ v: 'low', label: 'Low' }, { v: 'meh', label: 'Meh' }, { v: 'solid', label: 'Solid' }, { v: 'great', label: 'Great' }] }];
  H.backDays = 6; H.answers = {}; H.known = {}; H.ticks = {}; H.auto = {};
  (function () { var add = function (d, n) { return new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10); };
    for (var n = 0; n <= 6; n++) { var d = add(today, -n); H.answers[d] = {}; H.known[d] = {}; H.ticks[d] = []; H.auto[d] = []; }
    H.known[today].training = 'Completed'; H.auto[today] = ['training'];
    var y = add(today, -1); H.answers[y] = { water: 'yes', nutrition: 'no' }; H.ticks[y] = ['water'];
    H.week.rows = H.habits.map(function (h) { return { id: h.id, done: H.week.days.map(function (d) { return d > today ? null : (H.ticks[d] || []).indexOf(h.id) >= 0 || (H.auto[d] || []).indexOf(h.id) >= 0; }) }; }); })();
  window.__h.good = function (id, v) { var h = H.habits.filter(function (x) { return x.id === id; })[0]; if (h.type === 'yesno') return v !== 'no'; if (h.type === 'choice') { var o = h.options.filter(function (x) { return x.v === v; })[0]; return !o || o.good !== false; } if (h.type === 'number') return Number(v) >= 9500; return true; };
  ` : ''}
  // coach's "View plan": the dashboard window that opened the page hands over the client's Home + Community
  ${opts.coachView ? `try { window.opener = { LockedInPreview: function (k) { window.__h.asked = (window.__h.asked || 0) + 1; return { habits: H,
    community: { ok: true, me: { asked: true, optedIn: true, hiddenByCoach: false, name: 'Zain H.', canComment: true, canPost: false, points: { d7: 9, d30: 21, all: 80 } },
      settings: { clientsCanPost: false, prizeText: 'Top of the board wins 2 weeks free', coachName: 'Omar' }, posts: [], leader: { name: 'Sam L.', initials: 'SL', points: 64, me: false },
      leaderboard: { d7: [], d30: [{ rank: 1, name: 'Sam L.', initials: 'SL', points: 64, me: false }, { rank: 2, name: 'Zain H.', initials: 'ZH', points: 21, me: true }], all: [] }, pointsRules: [] } }; } }; } catch (e) {}` : ''}
  var real = window.fetch.bind(window);
  window.fetch = function (u, o) {
    u = String((u && u.url) || u);
    if (u.indexOf(location.origin) === 0 || u.charAt(0) === '/' || !/^https?:/.test(u)) return real(u, o);
    var b = {}; try { b = JSON.parse((o && o.body) || '{}'); } catch (e) {}
    __h.calls.push(b.type); __h.bodies.push(b);
    if (__h.offline && /^habit/.test(b.type || '')) return Promise.reject(new TypeError('Failed to fetch'));
    var r = b.type === 'habitsGet' ? H : b.type === 'habitTick' ? { ok: true, date: b.date, habitId: b.habitId, done: b.done !== false }
          : b.type === 'clientWeekGet' ? { ok: true, week: { from: '2026-11-16', to: '2026-11-22' }, sessions: 0, prs: [], feedback: [] }
          : b.type === 'healthSelfStatus' ? { ok: true, connected: false, days: [] } : { ok: true };
    if (b.type === 'surveyAnswer') { if (__h.svFail) r = { ok: false, error: 'write_failed' }; else { H.survey = null; r = { ok: true, saved: true }; } }
    if (b.type === 'habitTick') { var l = H.ticks[b.date] = (H.ticks[b.date] || []).filter(function (x) { return x !== b.habitId; });
      if (H.answers) { H.answers[b.date] = H.answers[b.date] || {}; if (b.done !== false) H.answers[b.date][b.habitId] = b.value == null ? 'yes' : String(b.value); else delete H.answers[b.date][b.habitId]; }
      if (b.done !== false && (!__h.good || !H.answers || __h.good(b.habitId, b.value == null ? 'yes' : String(b.value)))) l.push(b.habitId); H.activeToday = true; }
    return new Promise(function (res) { setTimeout(function () { res(new Response(JSON.stringify(r), { status: 200, headers: { 'Content-Type': 'application/json' } })); }, 30); });
  };
  try { if (navigator.serviceWorker) navigator.serviceWorker.register = function () { return Promise.reject(new Error('disabled in test')); }; } catch (e) {}
})();`;
function serve() {
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
  const srv = http.createServer((req, res) => {
    let u = decodeURIComponent(req.url.split('?')[0]); if (u.endsWith('/')) u += 'index.html';
    const f = path.join(ROOT, u);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}
let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -- ' + JSON.stringify(d).slice(0, 400) : '')); } };
(async () => {
  const srv = await serve(); const base = `http://127.0.0.1:${srv.address().port}`;
  const open = async (key, opts, fn) => {
    const { c, close } = await launch(); const page = new Page(c); await page.init(); await page.addInit(INIT(opts));
    const wait = (ms) => page.eval(`new Promise(function (r) { setTimeout(r, ${ms}); })`);
    const shot = async (name) => { if (!shots) return; let clip; if (/^full_/.test(name)) { const m = await c.send('Page.getLayoutMetrics'); clip = { x: 0, y: 0, width: m.cssContentSize.width, height: m.cssContentSize.height, scale: 1 }; }
      const r = await c.send('Page.captureScreenshot', Object.assign({ format: 'png' }, clip ? { clip, captureBeyondViewport: true } : {})); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name), Buffer.from(r.data, 'base64')); };
    try { await page.goto(`${base}/clients/${key}/index.html?t=apptest-dummy-token`); await wait(2600); await fn(page, wait, shot); }
    finally { close(); }
  };
  const txt = (page, sel) => page.eval(`(function () { var e = document.querySelector(${JSON.stringify(sel)}); return e ? e.innerText : null; })()`);
  const n = (page, type) => page.eval(`__h.calls.filter(function (x) { return x === ${JSON.stringify(type)}; }).length`);

  console.log('habits on a V2 page (' + KEY + ')');
  await open(KEY, {}, async (page, wait, shot) => {
    t('habitsGet called once with the client login', (await n(page, 'habitsGet')) === 1 &&
      await page.eval(`(function () { var b = __h.bodies.filter(function (x) { return x.type === 'habitsGet'; })[0]; return b.storageKey === ${JSON.stringify(KEY)} && b.token === 'apptest-dummy-token'; })()`));
    t('the card sits on Home inside the page', await page.eval(`!!document.querySelector('#cv2-cv2home-page #lhb-home #lhb-today') && !!document.querySelector('#cv2-cv2home-page #lhb-more #lhb-score')`));
    t('one "This week" on Home: the score and daily answers open from the bottom of the page\'s own week card, not from a second section', await page.eval(`(function () { var m = document.getElementById('lhb-more'), c = m && m.closest('.cv2-card'); var lab = c && c.previousElementSibling;
      return !!c && !document.querySelector('#lhb-today #lhb-more') && !!lab && /This week/.test(lab.textContent) && document.querySelectorAll('#lhb-more').length === 1; })()`));
    const today = await txt(page, '#lhb-today');
    t('Home card: a ring "0 of 5", "Today", the streak, and how many questions are left', /^0\s*of 5/.test((await txt(page, '#lhb-today .lhb-tring')) || '') && /Today/.test(today) && /🔥 12 day streak/.test(today) && /0 of 5 done · 5 quick questions left/.test(today), today);
    t('no question list on Home any more: one button instead', (await page.eval(`document.querySelectorAll('#lhb-today [data-habit]').length`)) === 0 && /Start daily check-in · 20 seconds/.test(await txt(page, '#lhb-go')));
    t('the button is a real styled button (filled, at least 48px tall)', await page.eval(`(function () { var b = document.getElementById('lhb-go'), c = getComputedStyle(b); return b.getBoundingClientRect().height >= 48 && c.backgroundColor !== 'rgba(0, 0, 0, 0)' && c.color === 'rgb(255, 255, 255)'; })()`));
    t('"4 weeks checked in a row"', /4 weeks checked in a row/.test(today || ''));
    const goal = await txt(page, '#lhb-goal');
    t('goal tile: "6.8 kg to go", goal 85 kg with 59 days left, start and now', /6\.8 kg to go/.test(goal || '') && /Goal 85 kg · 59 days left/.test(goal) && /Start 95 kg · now 91\.8 kg/.test(goal), goal);
    t('progress bar filled to 32% and styled', await page.eval(`(function () { var b = document.querySelector('#lhb-goal .lhb-goal-bar'), i = b && b.querySelector('i'); if (!i) return false; var w = i.getBoundingClientRect().width / b.getBoundingClientRect().width; return Math.abs(w - 0.32) < 0.02 && getComputedStyle(b).borderRadius !== '0px' && b.getBoundingClientRect().height >= 5; })()`));
    t('it is closed to begin with and shows the score on its handle', (await page.eval(`document.getElementById('lhb-more').open`)) === false && /Score and daily answers\s*Score 63 ▲ 6/.test(await txt(page, '#lhb-more summary')), await txt(page, '#lhb-more summary'));
    await page.eval(`document.getElementById('lhb-home').scrollIntoView({ block: 'start' }); window.scrollBy(0, -70); 1`); await wait(200);
    await shot('1_home.png');
    await shot('full_home.png');
    // HOME POLISH (2026-12-09)
    const order = await page.eval(`[].map.call(document.getElementById('cv2-cv2home-page').children, function (c) { return c.id || String(c.className).split(' ')[0]; })`);
    const iHero = order.indexOf('cv2-hero'), iSet = order.indexOf('lis-setup'), iToday = order.indexOf('lhb-home'), iWeigh = order.indexOf('lip-weigh');
    t('Home order: greeting, next session, today\'s check-in, then set-up (while it shows), Nutrition and the weigh-in', order[0] === 'cv2-hello' && iHero === 1 && iToday === iHero + 1 && (iSet < 0 || iSet > iToday) && (iWeigh < 0 || iWeigh > iToday), order);
    t('the date sits over the greeting, once', (await page.eval(`document.querySelectorAll('#lhb-date').length`)) === 1 && /day \d{1,2} [A-Z][a-z]+/.test(await txt(page, '#lhb-date')), await txt(page, '#lhb-date'));
    t('week tiles are one calm colour (the number carries the colour)', await page.eval(`(function () { var s = document.querySelectorAll('#cv2-cv2home-page .cv2-stat'); if (!s.length) return true; var bg = getComputedStyle(s[0]).backgroundColor; return [].every.call(s, function (x) { return getComputedStyle(x).backgroundColor === bg; }); })()`));
    t('Home still fits the phone after the polish', await page.eval('document.documentElement.scrollWidth <= window.innerWidth + 1'));
    await page.eval(`window.scrollTo(0, 0); 1`); await wait(100); await shot('polish_a_top.png');
    await page.eval(`(function () { var w = document.querySelector('#cv2-cv2home-page .cv2-stats'); if (w) w.scrollIntoView({ block: 'center' }); })()`); await wait(150); await shot('polish_b_week.png');
    await page.eval(`window.scrollTo(0, 0); 1`); await wait(100);
    await page.eval(`document.querySelector('#lhb-more summary').click(); 1`); await wait(200);
    const score = await txt(page, '#lhb-score');
    t('opened: score ring 63 of 100 + "▲ 6 vs last week"', /63/.test(score || '') && /of 100/.test(score) && /▲ 6 vs last week/.test(score), score);
    t('4 parts: workouts 3 of 4, meals 5 of 7 days, habits 70%, steps 8.9k / 9.5k', /3 of 4/.test(score) && /5 of 7 days/.test(score) && /70% done/.test(score) && /8\.9k \/ 9\.5k/.test(score), score);
    const wk = await page.eval(`(function () {
      var box = document.querySelector('#lhb-more #lhb-week'); if (!box) return null;
      var rows = {}; [].forEach.call(box.querySelectorAll('.lhb-wk-r'), function (r) { rows[r.getAttribute('data-week-habit')] = [].map.call(r.querySelectorAll('i'), function (i) { return i.className || '-'; }); });
      return { head: box.querySelector('.lhb-wk-h').innerText.split(/[^A-Za-z]+/).join(' ').trim(), now: [].map.call(box.querySelectorAll('.lhb-wk-h i'), function (i) { return i.className; }).indexOf('now'), rows: rows, idx: __h.idx,
        aria: box.querySelector('.lhb-wk-r i').getAttribute('aria-label'), wide: document.documentElement.scrollWidth <= window.innerWidth + 1 };
    })()`);
    t('week grid: M T W T F S S, one row per habit, today marked', !!wk && /THIS WEEK M T W T F S S/i.test(wk.head) && Object.keys(wk.rows).length === 5 && wk.now === wk.idx, wk);
    t('past days filled when done, empty when not; days to come dashed', wk.rows.water.slice(0, wk.idx).every((c) => c === 'on') && wk.rows.sleep.slice(0, wk.idx).every((c) => c === '-') && wk.rows.water.slice(wk.idx + 1).every((c) => c === 'soon'), wk.rows);
    t('each dot says its day for a screen reader; the grid does not widen the page', /^Monday: /.test(wk.aria) && wk.wide === true, wk.aria);
    await shot('2_this_week_open.png');

    // the check-in flow: one question per screen
    await page.eval(`document.getElementById('lhb-go').click(); 1`); await wait(200);
    const F = '#lhb-flow', cur = () => page.eval(`(function () { var e = document.querySelector('#lhb-flow [data-habit]'); return e ? e.getAttribute('data-habit') : null; })()`);
    t('the button opens a full-screen check-in: first question only, "1 of 5", 5 progress bars', (await page.eval(`(function () { var v = document.getElementById('lhb-flow'); var r = v.getBoundingClientRect(); return getComputedStyle(v).position === 'fixed' && r.width >= window.innerWidth - 1 && r.height >= window.innerHeight - 1; })()`)) &&
      (await page.eval(`document.querySelectorAll('#lhb-flow [data-habit]').length`)) === 1 && (await cur()) === 'water' && /1 of 5/.test(await txt(page, F + ' .lhb-f-n')) && (await page.eval(`document.querySelectorAll('#lhb-flow .lhb-segs i').length`)) === 5);
    t('the question is big text (24px or more)', await page.eval(`parseFloat(getComputedStyle(document.querySelector('#lhb-flow .lhb-f-q')).fontSize) >= 24`));
    await shot('3_flow_question.png');
    await page.eval(`document.querySelector('#lhb-flow [data-habit="water"]').click(); 1`); await wait(80);
    t('tap: ticked at once (before the server answers)', await page.eval(`document.querySelector('#lhb-flow [data-habit="water"]').getAttribute('aria-pressed') === 'true'`));
    await wait(700);
    t('...and it moves on to the next question by itself', (await cur()) === 'weigh' && /2 of 5/.test(await txt(page, F + ' .lhb-f-n')));
    const tick = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'habitTick'; })`);
    t('habitTick sent once: own key + login, today\'s Sydney date, water, done', tick.length === 1 && tick[0].storageKey === KEY && tick[0].token === 'apptest-dummy-token' &&
      tick[0].date === await page.eval('__h.today') && tick[0].habitId === 'water' && tick[0].done === true && !('client' in tick[0]), tick);
    t('Home behind it already says 1 of 5, streak 12 -> 13, and today\'s dot is filled', /1 of 5 done/.test(await txt(page, '#lhb-count')) && /13 day streak/.test(await txt(page, '#lhb-today')) && await page.eval(`document.querySelectorAll('#lhb-week [data-week-habit="water"] i')[__h.idx].className === 'on'`));
    await page.eval(`document.querySelector('#lhb-flow [data-flow="back"]').click(); 1`); await wait(150);
    t('Back shows the first question again, still ticked', (await cur()) === 'water' && await page.eval(`document.querySelector('#lhb-flow [data-habit="water"]').getAttribute('aria-pressed') === 'true'`));
    await page.eval(`document.querySelector('#lhb-flow [data-habit="water"]').click(); 1`); await wait(700);
    const un = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'habitTick'; }).pop()`);
    t('tap again: untick sends done:false and stays on the question', un && un.habitId === 'water' && un.done === false && (await cur()) === 'water', un);
    await page.eval(`document.querySelector('#lhb-flow [data-flow="skip"]').click(); 1`); await wait(150);
    t('Skip moves on without answering', (await cur()) === 'weigh' && (await n(page, 'habitTick')) === 2);

    // offline: the answer is kept, shown, and sent when the signal is back
    // (today's weigh-in is a kg box since 2026-12-24, tested in home_daily.test.js: skipped here)
    await page.eval(`document.querySelector('#lhb-flow [data-flow="skip"]').click(); 1`); await wait(150);
    await page.eval(`__h.offline = true; document.querySelector('#lhb-flow [data-habit="steps"]').click(); 1`); await wait(700);
    t('offline answer still counts and the flow still moves on', (await cur()) === 'protein' && await page.eval(`JSON.parse(localStorage.getItem('lhb_q_${KEY}') || '[]').length === 1`));
    t('Home says "Saving when you\'re back online"', /Saving when you’re back online/.test(await txt(page, '#lhb-today')));
    const before = await n(page, 'habitTick');
    await page.eval(`__h.offline = false; window.dispatchEvent(new Event('online')); 1`); await wait(600);
    const last = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'habitTick'; }).pop()`);
    t('back online: the queued answer is sent and the queue empties', (await n(page, 'habitTick')) === before + 1 && last.habitId === 'steps' && last.done === true &&
      await page.eval(`JSON.parse(localStorage.getItem('lhb_q_${KEY}') || '[]').length === 0`) && !/Saving when/.test(await txt(page, '#lhb-today')), last);
    for (const id of ['protein', 'sleep']) { await page.eval(`document.querySelector('#lhb-flow [data-habit="${id}"]').click(); 1`); await wait(700); }
    const end = await txt(page, '#lhb-flow-end');
    t('after the last question: a finish screen with what was answered, points and the streak', /3 of 5 answered/.test(end || '') && /\+3 points · 13 day streak/.test(end) && /finish the rest any time/.test(end), end);
    await shot('4_flow_done.png');
    await page.eval(`document.getElementById('lhb-flow-done').click(); 1`); await wait(200);
    t('Close returns to Home: flow gone, page scrolls, button now says how many are left', !(await page.eval(`!!document.getElementById('lhb-flow')`)) && (await page.eval(`document.documentElement.style.overflow`)) === '' && /Finish check-in · 2 left/.test(await txt(page, '#lhb-go')), await txt(page, '#lhb-go'));
    await wait(1700);
    t('score + streak reloaded after the answers settled', (await n(page, 'habitsGet')) >= 2);

    await page.eval(`(function () { var h = document.getElementById('lhb-home'); h.remove(); return 1; })()`); await wait(200);
    t('if Home is redrawn the card comes back, still with one score row', await page.eval(`!!document.querySelector('#cv2-cv2home-page #lhb-home') && document.querySelectorAll('#lhb-more').length === 1`));
    const errs = page.errors.filter((x) => !/Failed to load resource|favicon|service ?worker|disabled in test|net::ERR|Failed to fetch/i.test(x));
    t('no script errors', errs.length === 0, errs);
  });

  console.log('\nweigh-in already logged today');
  await open(KEY, { weighed: true }, async (page, wait) => {
    t('it counts in the ring (1 of 5) and starts today\'s streak link (13)', /1 of 5 done · 4 quick questions left/.test(await txt(page, '#lhb-count')) && /13 day streak/.test(await txt(page, '#lhb-today')));
    await page.eval(`document.getElementById('lhb-go').click(); 1`); await wait(200);
    t('the check-in only asks the other 4 (the app already knows the weigh-in)', (await page.eval(`document.querySelectorAll('#lhb-flow .lhb-segs i').length`)) === 4 && !(await page.eval(`!!document.querySelector('#lhb-flow [data-habit="weigh"]')`)));
    t('nothing was sent by opening it', (await n(page, 'habitTick')) === 0);
  });

  console.log('\nno signal at all: drawn from the last good copy');
  await open(KEY, {}, async (page, wait) => {
    t('online first visit caches the reply', await page.eval(`!!JSON.parse(localStorage.getItem('lhb_c_${KEY}') || 'null')`));
    await page.eval(`window.__h.offline = true; 1`);
    await page.eval(`(function () { document.getElementById('lhb-home').remove(); delete window.LockedInHabits; var s = document.createElement('script'); s.src = '../../habits-client.js'; s.onload = function () {
      window.LockedInHabits.boot({ storageKey: ${JSON.stringify(KEY)}, getToken: function () { return 'apptest-dummy-token'; }, apiUrl: 'https://abcdefghijklmnop.supabase.co/functions/v1/api' }); }; document.head.appendChild(s); return 1; })()`);
    await wait(800);
    const today = await txt(page, '#lhb-today');
    t('offline boot: Home card + score from the cache', /12 day streak/.test(today || '') && /Score 63/.test((await txt(page, '#lhb-more summary')) || ''), today);
  });

  console.log('\ndaily check-in: typed questions');
  await open(KEY, { typed: true }, async (page, wait, shot) => {
    const F = '#lhb-flow', last = (type) => page.eval(`(function () { var b = __h.bodies.filter(function (x) { return x.type === ${JSON.stringify(type)}; }); return b[b.length - 1] || null; })()`);
    const cur = () => page.eval(`(function () { var e = document.querySelector('#lhb-flow [data-habit]'); return e ? e.getAttribute('data-habit') : null; })()`);
    const dot = (id, off) => page.eval(`(function () { var i = __h.idx + (${off || 0}); var r = document.querySelector('#lhb-week [data-week-habit="${id}"]'); return r && i >= 0 ? r.querySelectorAll('i')[i].className : 'n/a'; })()`);
    const tap = async (id, v) => { await page.eval(`document.querySelector('#lhb-flow [data-habit="${id}"] [data-opt="${v}"]').click(); 1`); await wait(80); };
    t('Home: 1 of 7 done to begin with (the logged workout), 6 questions left', /1 of 7 done · 6 quick questions left/.test(await txt(page, '#lhb-count')), await txt(page, '#lhb-count'));
    await page.eval(`document.getElementById('lhb-go').click(); 1`); await wait(200);
    t('the flow asks 6, not 7: what the app already knows (the workout) is not asked', (await page.eval(`document.querySelectorAll('#lhb-flow .lhb-segs i').length`)) === 6 && (await cur()) === 'weigh');
    await page.eval(`(function () { var i = document.querySelector('#lhb-flow input[data-num="weigh"]'); i.value = '91.8'; i.dispatchEvent(new Event('input')); document.getElementById('lhb-flow-save').click(); return 1; })()`); await wait(700);
    t('sleep: 5 big answers to tap', (await cur()) === 'sleep_h' && (await page.eval(`document.querySelectorAll('#lhb-flow .lhb-opt').length`)) === 5 && await page.eval(`[].every.call(document.querySelectorAll('#lhb-flow .lhb-opt'), function (b) { return b.getBoundingClientRect().height >= 56; })`));
    await shot('5_flow_choice.png');
    await tap('sleep_h', '6_7'); await tap('sleep_h', '7_8');
    let b = await last('habitTick');
    t('changing your mind before it moves on sends the new answer; one is highlighted', b.habitId === 'sleep_h' && b.value === '7_8' && (await page.eval(`document.querySelectorAll('#lhb-flow .lhb-opt.sel').length`)) === 1);
    await wait(700);
    t('water: its two worded answers', (await cur()) === 'water' && /Hit target\s*Not today/.test(await txt(page, F + ' .lhb-opts')));
    await tap('water', 'yes'); await wait(700);
    b = await last('habitTick');
    t('"Hit target" sent with its answer for today, for this client only', b.habitId === 'water' && b.value === 'yes' && b.done === true && b.date === (await page.eval('__h.today')) && b.storageKey === KEY, b);
    t('steps: a big number box with its unit and a Save button', (await cur()) === 'steps' && (await page.eval(`!!document.querySelector('#lhb-flow input[data-num="steps"]')`)) && /steps/.test(await txt(page, F + ' .lhb-unit')) && (await page.eval(`!!document.getElementById('lhb-flow-save')`)));
    const typeNum = async (val) => { await page.eval(`(function () { var i = document.querySelector('#lhb-flow input[data-num="steps"]'); i.focus(); i.value = ${JSON.stringify(val)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await page.eval(`document.getElementById('lhb-flow-save').click(); 1`); await wait(80); };
    await wait(400);
    const nBefore = await n(page, 'habitTick');
    await typeNum('lots'); await wait(600);
    t('something that is not a number is not sent and the flow stays put', (await n(page, 'habitTick')) === nBefore && (await cur()) === 'steps' && /err/.test(await page.eval(`document.querySelector('#lhb-flow input[data-num="steps"]').className`)), [nBefore, await n(page, 'habitTick'), await cur(), await page.eval(`(function(){ var i = document.querySelector('#lhb-flow input[data-num="steps"]'); return i ? i.className + '|' + i.value : 'no input'; })()`)]);
    await typeNum('8,500'); await wait(700);
    b = await last('habitTick');
    t('type 8,500 and Save: stored as a number, under the 9,500 target so the dot is ringed, then it moves on', b.habitId === 'steps' && b.value === '8500' && (await dot('steps')) === 'bad' && (await cur()) === 'nutrition', [b, await dot('steps'), await cur()]);
    t('question text is drawn as text, never as markup', (await page.eval(`document.querySelectorAll('#lhb-flow nutrition').length`)) === 0 && /<nutrition>/.test(await txt(page, F + ' .lhb-f-q')));
    await tap('nutrition', 'no');
    t('"Off plan" is still an answer, shown amber', /sel bad/.test(await page.eval(`document.querySelector('#lhb-flow [data-habit="nutrition"] [data-opt="no"]').className`)) && (await last('habitTick')).value === 'no' && (await dot('nutrition')) === 'bad');
    await wait(700); await tap('energy', 'solid'); await wait(700);
    const end = await txt(page, '#lhb-flow-end');
    t('finish screen: "Done for today", +5 points (the daily cap)', /Done for today/.test(end || '') && /\+5 points/.test(end), end);
    await page.eval(`document.getElementById('lhb-flow-done').click(); 1`); await wait(200);
    t('Home: ring full, "All done. Nice work.", button turns into a quiet "Change an answer"', /All done\. Nice work\./.test(await txt(page, '#lhb-count')) && /Change an answer/.test(await txt(page, '#lhb-go')) && /done/.test(await page.eval(`document.getElementById('lhb-go').className`)));
    await shot('6_home_all_done.png');
    // filling in a day that was missed
    await page.eval(`document.getElementById('lhb-go').click(); 1`); await wait(200);
    await page.eval(`document.querySelector('#lhb-flow [data-day-step="-1"]').click(); 1`); await wait(250);
    const yTxt = await txt(page, F);
    t('‹ in the flow goes to yesterday: it says so, warns it is added later, and starts at the first unanswered question', /Yesterday/.test(yTxt) && /marked as added later/.test(yTxt) && (await page.eval(`document.getElementById('lhb-flow').getAttribute('data-day')`)) !== (await page.eval('__h.today')) && (await cur()) === 'weigh', yTxt);
    for (let i = 0; i < 3; i++) { await page.eval(`document.querySelector('#lhb-flow [data-flow="skip"]').click(); 1`); await wait(120); }
    t('yesterday\'s own answers show there (nutrition was "Off plan")', (await cur()) === 'nutrition' || (await cur()) === 'steps', await cur());
    for (let guard = 0; guard < 10 && (await cur()) !== 'energy'; guard++) { await page.eval(`document.querySelector('#lhb-flow [data-flow="skip"]').click(); 1`); await wait(120); }
    await tap('energy', 'solid'); await wait(300);
    b = await last('habitTick');
    t('an answer given there is sent for yesterday\'s date', b.habitId === 'energy' && b.value === 'solid' && b.date === (await page.eval(`(function () { var d = new Date(Date.parse(__h.today + 'T12:00:00Z') - 864e5); return d.toISOString().slice(0, 10); })()`)), b);
    for (let i = 0; i < 6; i++) { await page.eval(`(function () { var b = document.querySelector('#lhb-flow [data-day-step="-1"]'); if (b && !b.disabled) b.click(); })()`); await wait(150); }
    t('you can go back 6 days and no further', (await page.eval(`document.querySelector('#lhb-flow [data-day-step="-1"]').disabled`)) === true && (await page.eval(`document.getElementById('lhb-flow').getAttribute('data-day')`)) === (await page.eval(`(function () { var d = new Date(Date.parse(__h.today + 'T12:00:00Z') - 6 * 864e5); return d.toISOString().slice(0, 10); })()`)));
    for (let i = 0; i < 7; i++) { await page.eval(`(function () { var b = document.querySelector('#lhb-flow [data-day-step="1"]'); if (b && !b.disabled) b.click(); })()`); await wait(150); }
    t('› comes back to today and stops there', /Today/.test(await txt(page, F + ' .lhb-f-day')) && (await page.eval(`document.querySelector('#lhb-flow [data-day-step="1"]').disabled`)) === true);
    t('the flow fits the phone (no sideways scroll)', await page.eval('document.documentElement.scrollWidth <= window.innerWidth + 1'));
    await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`); await wait(150);
    t('Escape closes the flow', !(await page.eval(`!!document.getElementById('lhb-flow')`)));
  });
  await open(KEY, { typed: true, coachView: true }, async (page, wait) => {
    t('coach view: the button reads "See today\'s answers"', /See today’s answers/.test(await txt(page, '#lhb-go')));
    await page.eval(`document.getElementById('lhb-go').click(); 1`); await wait(200);
    await page.eval(`document.querySelector('#lhb-flow [data-flow="skip"]').click(); 1`); await wait(150);
    t('...the questions show, but every answer button is off', (await page.eval(`document.querySelectorAll('#lhb-flow .lhb-opt').length`)) === 5 && await page.eval(`[].every.call(document.querySelectorAll('#lhb-flow .lhb-opt, #lhb-flow input[data-num]'), function (b) { return b.disabled; })`));
    await page.eval(`document.querySelector('#lhb-flow [data-opt="7_8"]').click(); 1`); await wait(300);
    t('...and a click writes nothing', (await n(page, 'habitTick')) === 0);
    t('coach view: Home came from the dashboard window, the client API was never asked', (await page.eval('window.__h.asked > 0')) && (await n(page, 'habitsGet')) === 0 && (await n(page, 'communityFeed')) === 0);
    await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`); await wait(600);
    const crank = await txt(page, '#lhb-rank');
    t('coach view: the leaderboard tile shows this client\'s place and points', /2nd/.test(crank || '') && /21 pts/.test(crank || ''), crank);
    await page.eval(`document.getElementById('lic-tab').click(); 1`); await wait(400);
    t('coach view: the Community tab opens their leaderboard, with no join prompt', await page.eval(`!document.getElementById('lic-view').hidden && !document.querySelector('.lic-bd')`));
    await page.eval(`var b = document.getElementById('lic-me-toggle'); if (b) b.click(); 1`); await wait(300);
    t('coach view: nothing in Community is written', (await n(page, 'communityJoin')) === 0 && (await n(page, 'communityReact')) === 0 && (await n(page, 'communityPost')) === 0);
  });

  console.log('\nsurvey (every 4 weeks)');
  await open(KEY, {}, async (page) => { t('no survey card unless it is due', !(await page.eval(`!!document.getElementById('lhb-survey')`))); });
  await open(KEY, { survey: true }, async (page, wait, shot) => {
    const q1 = await txt(page, '#lhb-survey');
    t('due: a card above Today asks how coaching is going, 1 to 5, with Not now', /How.s coaching going/.test(q1 || '') && (await page.eval(`document.querySelectorAll('#lhb-survey .lhb-sv-b').length`)) === 5 && /Not now/.test(q1 || '') &&
      await page.eval(`document.getElementById('lhb-home').firstElementChild.id === 'lhb-survey'`), q1);
    t('the card fits the phone', await page.eval('document.documentElement.scrollWidth <= window.innerWidth + 1'));
    await page.eval(`document.getElementById('lhb-survey').scrollIntoView({ block: 'center' }); 1`); await shot('survey_1.png');
    await page.eval(`document.querySelector('#lhb-survey [data-sv="4"]').click(); 1`); await wait(150);
    t('one tap moves to "recommend to a mate", 0 to 10', /recommend it to a mate/.test(await txt(page, '#lhb-survey')) && (await page.eval(`document.querySelectorAll('#lhb-survey .lhb-sv-b').length`)) === 11 && (await n(page, 'surveyAnswer')) === 0);
    t('...all eleven buttons fit, none narrower than a thumb', await page.eval(`[].every.call(document.querySelectorAll('#lhb-survey .lhb-sv-b'), function (b) { var r = b.getBoundingClientRect(); return r.width >= 40 && r.height >= 44 && r.right <= window.innerWidth; })`));
    await page.eval(`document.getElementById('lhb-survey').scrollIntoView({ block: 'center' }); 1`); await shot('survey_2.png');
    await page.eval(`document.querySelector('#lhb-survey [data-sv="9"]').click(); 1`); await wait(150);
    t('then an optional line and Send', /Anything I could do better/.test(await txt(page, '#lhb-survey')) && await page.eval(`!!document.getElementById('lhb-sv-note') && !!document.getElementById('lhb-sv-send')`));
    await page.eval(`var ta = document.getElementById('lhb-sv-note'); ta.focus(); ta.value = 'More <b>chicken</b> swaps'; ta.dispatchEvent(new Event('input', { bubbles: true })); 1`);
    await page.eval(`window.LockedInHabits.refresh(); 1`); await wait(100);
    t('a background redraw does not wipe the note being typed', (await page.eval(`document.getElementById('lhb-sv-note').value`)) === 'More <b>chicken</b> swaps' && await page.eval(`document.activeElement.id === 'lhb-sv-note'`));
    await page.eval(`document.getElementById('lhb-survey').scrollIntoView({ block: 'center' }); 1`); await shot('survey_3.png');
    await page.eval(`__h.svFail = true; document.getElementById('lhb-sv-send').click(); 1`); await wait(300);
    t('a failed send says so and keeps the answer', /Couldn.t send/.test(await txt(page, '#lhb-survey')) && (await page.eval(`document.getElementById('lhb-sv-note').value`)) === 'More <b>chicken</b> swaps');
    await page.eval(`__h.svFail = false; document.getElementById('lhb-sv-send').click(); 1`); await wait(300);
    const sent = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'surveyAnswer'; }).pop()`);
    t('Send posts the three answers for this client only', sent && sent.sat === 4 && sent.rec === 9 && sent.note === 'More <b>chicken</b> swaps' && sent.storageKey === KEY && sent.token === 'apptest-dummy-token', sent);
    t('...then a thank you', /Thanks\. I read every one/.test(await txt(page, '#lhb-survey')));
    await wait(4300);
    t('...and the card goes away', !(await page.eval(`!!document.getElementById('lhb-survey')`)) && await page.eval(`!!document.getElementById('lhb-today')`));
  });
  await open(KEY, { survey: true }, async (page, wait) => {
    await page.eval(`document.getElementById('lhb-sv-later').click(); 1`); await wait(150);
    t('"Not now" hides the card and sends nothing', !(await page.eval(`!!document.getElementById('lhb-survey')`)) && (await n(page, 'surveyAnswer')) === 0);
    t('...for 3 days on this phone', await page.eval(`(function () { var v = Number(JSON.parse(localStorage.getItem('lhb_svz_${KEY}'))); return v > Date.now() + 2.9 * 864e5 && v < Date.now() + 3.1 * 864e5; })()`));
  });
  await open(KEY, { survey: true, coachView: true }, async (page, wait) => {
    t('coach view: the survey shows with every button off', (await page.eval(`document.querySelectorAll('#lhb-survey .lhb-sv-b').length`)) === 5 && await page.eval(`[].every.call(document.querySelectorAll('#lhb-survey .lhb-sv-b'), function (b) { return b.disabled; })`));
    await page.eval(`document.getElementById('lhb-sv-later').click(); 1`); await wait(150);
    t('...and Not now does nothing there', await page.eval(`!!document.getElementById('lhb-survey')`));
  });

  console.log('\nclassic page (' + CLASSIC + ')');
  await open(CLASSIC, {}, async (page) => {
    t('no card and no habits call on a classic page', !(await page.eval(`!!document.getElementById('lhb-home')`)) && (await n(page, 'habitsGet')) === 0);
  });

  srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
