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
    const shot = async (name) => { if (!shots) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name), Buffer.from(r.data, 'base64')); };
    try { await page.goto(`${base}/clients/${key}/index.html?t=apptest-dummy-token`); await wait(2600); await fn(page, wait, shot); }
    finally { close(); }
  };
  const txt = (page, sel) => page.eval(`(function () { var e = document.querySelector(${JSON.stringify(sel)}); return e ? e.innerText : null; })()`);
  const n = (page, type) => page.eval(`__h.calls.filter(function (x) { return x === ${JSON.stringify(type)}; }).length`);

  console.log('habits on a V2 page (' + KEY + ')');
  await open(KEY, {}, async (page, wait, shot) => {
    t('habitsGet called once with the client login', (await n(page, 'habitsGet')) === 1 &&
      await page.eval(`(function () { var b = __h.bodies.filter(function (x) { return x.type === 'habitsGet'; })[0]; return b.storageKey === ${JSON.stringify(KEY)} && b.token === 'apptest-dummy-token'; })()`));
    t('the card sits on Home inside the page', await page.eval(`!!document.querySelector('#cv2-cv2home-page #lhb-home #lhb-today') && !!document.querySelector('#cv2-cv2home-page #lhb-home #lhb-score')`));
    const today = await txt(page, '#lhb-today');
    t('"Today" with "After waking" and "Later today"', /Today/.test(today || '') && /AFTER WAKING|After waking/i.test(today) && /LATER TODAY|Later today/i.test(today), today);
    t('morning habits under After waking, the rest under Later today', await page.eval(`(function () {
      var kids = [].slice.call(document.querySelectorAll('#lhb-today > *')), order = kids.map(function (k) { return k.getAttribute('data-habit') || (k.classList.contains('lhb-group') ? '|' + k.textContent : ''); }).filter(Boolean).join(',');
      return order === '|After waking,water,weigh,|Later today,steps,protein,sleep'; })()`), await page.eval(`[].slice.call(document.querySelectorAll('#lhb-today > *')).map(function (k) { return k.getAttribute('data-habit') || k.className; }).join(',')`));
    t('flame streak "12 day streak"', /🔥 12 day streak/.test(today || ''), today);
    t('"0 of 5 answered"', /0 of 5 answered/.test(today || ''));
    const goal = await txt(page, '#lhb-goal');
    t('goal block: "6.8 kg to go", goal 85 kg with 59 days left, start and now', /6\.8 kg to go/.test(goal || '') && /Goal 85 kg · 59 days left/.test(goal) && /Start 95 kg/.test(goal) && /Now 91\.8 kg/.test(goal), goal);
    t('progress bar filled to 32% and styled (not a bare line of text)', await page.eval(`(function () { var b = document.querySelector('#lhb-goal .lhb-goal-bar'), i = b && b.querySelector('i'); if (!i) return false; var w = i.getBoundingClientRect().width / b.getBoundingClientRect().width; return Math.abs(w - 0.32) < 0.02 && getComputedStyle(b).borderRadius !== '0px' && b.getBoundingClientRect().height >= 6; })()`));
    t('"4 weeks checked in a row"', /4 weeks checked in a row/.test(goal || ''));
    const score = await txt(page, '#lhb-score');
    t('score ring 63 of 100 + "▲ 6 vs last week"', /63/.test(score || '') && /of 100/.test(score) && /▲ 6 vs last week/.test(score), score);
    t('4 parts: workouts 3 of 4, meals 5 of 7 days, habits 70%, steps 8.9k / 9.5k', /3 of 4/.test(score) && /5 of 7 days/.test(score) && /70% done/.test(score) && /8\.9k \/ 9\.5k/.test(score), score);
    t('ring arc drawn at 63%', await page.eval(`(function () { var c = document.querySelectorAll('#lhb-score svg circle')[1]; var d = c.getAttribute('stroke-dasharray').split(' ').map(Number); return Math.abs(d[0] / d[1] - 0.63) < 0.01; })()`));
    await page.eval(`document.getElementById('lhb-home').scrollIntoView({ block: 'start' }); 1`); await wait(200);
    // This week grid
    const wk = await page.eval(`(function () {
      var box = document.querySelector('#lhb-today #lhb-week'); if (!box) return null;
      var rows = {}; [].forEach.call(box.querySelectorAll('.lhb-wk-r'), function (r) { rows[r.getAttribute('data-week-habit')] = [].map.call(r.querySelectorAll('i'), function (i) { return i.className || '-'; }); });
      return { head: box.querySelector('.lhb-wk-h').innerText.split(/[^A-Za-z]+/).join(' ').trim(), now: [].map.call(box.querySelectorAll('.lhb-wk-h i'), function (i) { return i.className; }).indexOf('now'), rows: rows, idx: __h.idx,
        aria: box.querySelector('.lhb-wk-r i').getAttribute('aria-label'), wide: document.documentElement.scrollWidth <= window.innerWidth + 1 };
    })()`);
    t('"This week" grid inside the Today card: M T W T F S S, one row per habit', !!wk && /THIS WEEK M T W T F S S/i.test(wk.head) && Object.keys(wk.rows).length === 5, wk);
    t('today\'s column is marked', wk.now === wk.idx, [wk.now, wk.idx]);
    t('past days: filled when done, empty when not', wk.rows.water.slice(0, wk.idx).every((c) => c === 'on') && wk.rows.sleep.slice(0, wk.idx).every((c) => c === '-'), wk.rows);
    t('days still to come are dashed, never shown as missed', wk.rows.water.slice(wk.idx + 1).every((c) => c === 'soon'), wk.rows.water);
    t('each dot says its day for a screen reader', /^Monday: /.test(wk.aria), wk.aria);
    t('the grid does not widen the page', wk.wide === true);
    await shot('1_home_today_and_score.png');

    await page.eval(`document.querySelector('#lhb-today [data-habit="water"]').click(); 1`); await wait(80);
    t('tap: ticked at once (before the server answers)', await page.eval(`document.querySelector('#lhb-today [data-habit="water"]').getAttribute('aria-pressed') === 'true'`));
    t('...and today\'s dot in the This week grid fills at once', await page.eval(`document.querySelectorAll('#lhb-week [data-week-habit="water"] i')[__h.idx].className === 'on'`));
    t('first tick of the day: streak 12 -> 13', /13 day streak/.test(await txt(page, '#lhb-today')));
    await wait(400);
    const tick = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'habitTick'; })`);
    t('habitTick sent once: own key + login, today\'s Sydney date, water, done', tick.length === 1 && tick[0].storageKey === KEY && tick[0].token === 'apptest-dummy-token' &&
      tick[0].date === await page.eval('__h.today') && tick[0].habitId === 'water' && tick[0].done === true && !('client' in tick[0]), tick);
    t('"1 of 5 answered"', /1 of 5 answered/.test(await txt(page, '#lhb-today')));
    await wait(1800);
    t('score + streak reloaded after the tick settled', (await n(page, 'habitsGet')) === 2);
    t('...and the tick is still on after the reload', await page.eval(`document.querySelector('#lhb-today [data-habit="water"]').getAttribute('aria-pressed') === 'true'`));
    await page.eval(`document.querySelector('#lhb-today [data-habit="water"]').click(); 1`); await wait(400);
    const un = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'habitTick'; }).pop()`);
    t('tap again: untick sends done:false', un && un.habitId === 'water' && un.done === false, un);
    t('...and the grid dot empties again', await page.eval(`document.querySelectorAll('#lhb-week [data-week-habit="water"] i')[__h.idx].className === ''`));
    t('...and shows unticked', await page.eval(`document.querySelector('#lhb-today [data-habit="water"]').getAttribute('aria-pressed') === 'false'`));

    // offline: tick is kept, shown, and sent when the signal is back
    await page.eval(`__h.offline = true; document.querySelector('#lhb-today [data-habit="protein"]').click(); 1`); await wait(400);
    t('offline tick still shows as done', await page.eval(`document.querySelector('#lhb-today [data-habit="protein"]').getAttribute('aria-pressed') === 'true'`));
    t('offline: "Saving when you\'re back online" + kept in the queue', /Saving when you’re back online/.test(await txt(page, '#lhb-today')) &&
      await page.eval(`JSON.parse(localStorage.getItem('lhb_q_${KEY}') || '[]').length === 1`));
    await shot('2_offline_tick.png');
    const before = await n(page, 'habitTick');
    await page.eval(`__h.offline = false; window.dispatchEvent(new Event('online')); 1`); await wait(600);
    const last = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'habitTick'; }).pop()`);
    t('back online: the queued tick is sent and the queue empties', (await n(page, 'habitTick')) === before + 1 && last.habitId === 'protein' && last.done === true &&
      await page.eval(`JSON.parse(localStorage.getItem('lhb_q_${KEY}') || '[]').length === 0`), last);
    t('the "Saving" note is gone', !/Saving when/.test(await txt(page, '#lhb-today')));

    // re-render survives the page redrawing Home
    await page.eval(`(function () { var h = document.getElementById('lhb-home'); h.remove(); return 1; })()`); await wait(200);
    t('if Home is redrawn the card comes back', await page.eval(`!!document.querySelector('#cv2-cv2home-page #lhb-home')`));
    const errs = page.errors.filter((x) => !/Failed to load resource|favicon|service ?worker|disabled in test|net::ERR|Failed to fetch/i.test(x));
    t('no script errors', errs.length === 0, errs);
  });

  console.log('\nweigh-in already logged today');
  await open(KEY, { weighed: true }, async (page, wait, shot) => {
    const w = await page.eval(`(function () { var b = document.querySelector('#lhb-today [data-habit="weigh"]'); return { on: b.getAttribute('aria-pressed'), dis: b.disabled, txt: b.innerText }; })()`);
    t('"Weigh in" ticked by itself, says Logged, cannot be unticked', w.on === 'true' && w.dis === true && /Logged/.test(w.txt), w);
    await page.eval(`document.querySelector('#lhb-today [data-habit="weigh"]').click(); 1`); await wait(300);
    t('tapping it sends nothing', (await n(page, 'habitTick')) === 0);
    t('it counts in "1 of 5 answered" and starts today\'s streak link (13)', /1 of 5 answered/.test(await txt(page, '#lhb-today')) && /13 day streak/.test(await txt(page, '#lhb-today')));
  });

  console.log('\nno signal at all: drawn from the last good copy');
  await open(KEY, {}, async (page, wait) => {
    t('online first visit caches the reply', await page.eval(`!!JSON.parse(localStorage.getItem('lhb_c_${KEY}') || 'null')`));
    await page.eval(`localStorage.setItem('__keep', '1'); 1`);
    await page.eval(`window.__h.offline = true; 1`);
    // a fresh boot of the add-on with the network down
    await page.eval(`(function () { document.getElementById('lhb-home').remove(); delete window.LockedInHabits; var s = document.createElement('script'); s.src = '../../habits-client.js'; s.onload = function () {
      window.LockedInHabits.boot({ storageKey: ${JSON.stringify(KEY)}, getToken: function () { return 'apptest-dummy-token'; }, apiUrl: 'https://abcdefghijklmnop.supabase.co/functions/v1/api' }); }; document.head.appendChild(s); return 1; })()`);
    await wait(800);
    const today = await txt(page, '#lhb-today');
    t('offline boot: Today card + score from the cache', /12 day streak/.test(today || '') && /63/.test(await txt(page, '#lhb-score') || ''), today);
  });

  console.log('\ndaily check-in: typed questions');
  await open(KEY, { typed: true }, async (page, wait, shot) => {
    const T = '#lhb-today', last = (type) => page.eval(`(function () { var b = __h.bodies.filter(function (x) { return x.type === ${JSON.stringify(type)}; }); return b[b.length - 1] || null; })()`);
    const cls = (sel) => page.eval(`(function () { var e = document.querySelector(${JSON.stringify(sel)}); return e ? e.className : null; })()`);
    const dot = (id, off) => page.eval(`(function () { var i = __h.idx + (${off || 0}); var r = document.querySelector('#lhb-week [data-week-habit="${id}"]'); return r && i >= 0 ? r.querySelectorAll('i')[i].className : 'n/a'; })()`);
    t('7 questions, each with its own kind of answer: a tick, choices, yes / no, a number', await page.eval(`(function () { var k = [].slice.call(document.querySelectorAll('${T} [data-habit]')).map(function (e) { return e.getAttribute('data-habit') + ':' + (e.getAttribute('data-type') || 'tick'); }).join(','); return k === 'weigh:tick,sleep_h:choice,water:yesno,steps:number,nutrition:yesno,training:choice,energy:choice'; })()`),
      await page.eval(`[].slice.call(document.querySelectorAll('${T} [data-habit]')).map(function (e) { return e.getAttribute('data-habit') + ':' + (e.getAttribute('data-type') || 'tick'); }).join(',')`));
    t('sleep has its 5 answers, water its two worded answers, steps a number box with its unit', (await page.eval(`document.querySelectorAll('${T} [data-habit="sleep_h"] .lhb-opt').length`)) === 5 && /Hit target\s*Not today/.test(await txt(page, T + ' [data-habit="water"] .lhb-opts')) && (await page.eval(`!!document.querySelector('${T} [data-habit="steps"] input[data-num="steps"]')`)) && /steps/.test(await txt(page, T + ' [data-habit="steps"] .lhb-unit')));
    t('what the app already knows is not asked: a logged workout shows "Completed" with no buttons', /Completed/.test(await txt(page, T + ' [data-habit="training"] .lhb-auto')) && (await page.eval(`document.querySelectorAll('${T} [data-habit="training"] .lhb-opt').length`)) === 0);
    t('"1 of 7 answered" to begin with (the workout)', /1 of 7 answered/.test(await txt(page, T)), await txt(page, T + ' .lhb-foot'));
    t('question text is drawn as text, never as markup', (await page.eval(`document.querySelectorAll('${T} nutrition').length`)) === 0 && /<nutrition>/.test(await txt(page, T + ' [data-habit="nutrition"]')));
    await page.eval(`document.getElementById('lhb-today').scrollIntoView({ block: 'start' }); window.scrollBy(0, -70); 1`); await wait(150);
    await shot('3_daily_checkin.png');
    await page.eval(`document.querySelector('${T} [data-habit="water"] [data-opt="yes"]').click(); 1`); await wait(400);
    let b = await last('habitTick');
    t('tap "Hit target": sent with its answer for today, for this client only', b && b.habitId === 'water' && b.value === 'yes' && b.done === true && b.date === (await page.eval('__h.today')) && b.storageKey === KEY, b);
    t('...the answer is highlighted, the count goes up, and today\'s dot fills', /sel/.test(await cls(T + ' [data-habit="water"] [data-opt="yes"]')) && !/bad/.test(await cls(T + ' [data-habit="water"] [data-opt="yes"]')) && /2 of 7 answered/.test(await txt(page, T)) && (await dot('water')) === 'on');
    await page.eval(`document.querySelector('${T} [data-habit="nutrition"] [data-opt="no"]').click(); 1`); await wait(400);
    b = await last('habitTick');
    t('tap "Off plan": still an answer (3 of 7), shown as not done: amber button, ringed dot', b.habitId === 'nutrition' && b.value === 'no' && /sel bad/.test(await cls(T + ' [data-habit="nutrition"] [data-opt="no"]')) && /3 of 7 answered/.test(await txt(page, T)) && (await dot('nutrition')) === 'bad', [b, await dot('nutrition')]);
    await page.eval(`document.querySelector('${T} [data-habit="sleep_h"] [data-opt="6_7"]').click(); 1`); await wait(300);
    await page.eval(`document.querySelector('${T} [data-habit="sleep_h"] [data-opt="7_8"]').click(); 1`); await wait(400);
    b = await last('habitTick');
    t('changing an answer sends the new one; only one is highlighted', b.habitId === 'sleep_h' && b.value === '7_8' && (await page.eval(`document.querySelectorAll('${T} [data-habit="sleep_h"] .lhb-opt.sel').length`)) === 1 && (await dot('sleep_h')) === 'on');
    await page.eval(`document.querySelector('${T} [data-habit="sleep_h"] [data-opt="7_8"]').click(); 1`); await wait(400);
    b = await last('habitTick');
    t('tapping the chosen answer again clears it', b.habitId === 'sleep_h' && b.done === false && (await page.eval(`document.querySelectorAll('${T} [data-habit="sleep_h"] .lhb-opt.sel').length`)) === 0 && /3 of 7 answered/.test(await txt(page, T)));
    const typeNum = (val) => page.eval(`(function () { var i = document.querySelector('${T} input[data-num="steps"]'); i.focus(); i.value = ${JSON.stringify(val)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await typeNum('8,500'); await wait(400);
    b = await last('habitTick');
    t('steps: type 8,500 and it is saved as a number; under the 9,500 target it says so and the dot is ringed', b.habitId === 'steps' && b.value === '8500' && /Under target/.test(await txt(page, T + ' [data-habit="steps"]')) && (await dot('steps')) === 'bad', [b, await txt(page, T + ' [data-habit="steps"]')]);
    await typeNum('12000'); await wait(400);
    t('steps: 12000 reaches the target: "Saved", dot filled', (await last('habitTick')).value === '12000' && /Saved/.test(await txt(page, T + ' [data-habit="steps"]')) && (await dot('steps')) === 'on');
    const nBefore = await n(page, 'habitTick');
    await typeNum('lots'); await wait(300);
    t('steps: something that is not a number is not sent', (await n(page, 'habitTick')) === nBefore && /err/.test(await cls(T + ' input[data-num="steps"]')));
    await shot('4_daily_checkin_answered.png');
    // filling in a day that was missed
    t('yesterday\'s answers show on the week: water done, nutrition answered but off plan', (await dot('water', -1)) === 'on' && (await dot('nutrition', -1)) === 'bad' || (await page.eval('__h.idx')) === 0);
    await page.eval(`document.querySelector('${T} [data-day-step="-1"]').click(); 1`); await wait(250);
    const yTxt = await txt(page, T);
    t('‹ goes to yesterday: it says so, shows what was answered then, and warns that it is being filled in later', /Yesterday/.test(yTxt) && /Filling in yesterday/.test(yTxt) && /sel/.test(await cls(T + ' [data-habit="water"] [data-opt="yes"]')) && /sel bad/.test(await cls(T + ' [data-habit="nutrition"] [data-opt="no"]')) && /2 of 7 answered/.test(yTxt), yTxt);
    await page.eval(`document.querySelector('${T} [data-habit="energy"] [data-opt="solid"]').click(); 1`); await wait(400);
    b = await last('habitTick');
    t('an answer given there is sent for yesterday\'s date', b.habitId === 'energy' && b.value === 'solid' && b.date === (await page.eval(`(function () { var d = new Date(Date.parse(__h.today + 'T12:00:00Z') - 864e5); return d.toISOString().slice(0, 10); })()`)), b);
    for (let i = 0; i < 5; i++) { await page.eval(`(function () { var b = document.querySelector('${T} [data-day-step="-1"]'); if (!b.disabled) b.click(); })()`); await wait(120); }
    t('you can go back 6 days and no further', (await page.eval(`document.querySelector('${T} [data-day-step="-1"]').disabled`)) === true && (await page.eval(`document.querySelector('${T}').getAttribute('data-day')`)) === (await page.eval(`(function () { var d = new Date(Date.parse(__h.today + 'T12:00:00Z') - 6 * 864e5); return d.toISOString().slice(0, 10); })()`)));
    for (let i = 0; i < 6; i++) { await page.eval(`(function () { var b = document.querySelector('${T} [data-day-step="1"]'); if (!b.disabled) b.click(); })()`); await wait(120); }
    t('› comes back to today and stops there', /Today/.test(await txt(page, T + ' .lhb-day')) && (await page.eval(`document.querySelector('${T} [data-day-step="1"]').disabled`)) === true);
    t('the card fits the phone (no sideways scroll)', await page.eval('document.documentElement.scrollWidth <= window.innerWidth + 1'));
  });
  await open(KEY, { typed: true, coachView: true }, async (page, wait) => {
    t('coach view: the typed questions show, but every answer button and the number box are off', (await page.eval(`document.querySelectorAll('#lhb-today .lhb-opt').length`)) > 5 && await page.eval(`[].slice.call(document.querySelectorAll('#lhb-today .lhb-opt, #lhb-today input[data-num]')).every(function (b) { return b.disabled; })`));
    await page.eval(`document.querySelector('#lhb-today [data-habit="water"] [data-opt="yes"]').click(); 1`); await wait(300);
    t('...and a click writes nothing', (await n(page, 'habitTick')) === 0);
  });

  console.log('\ncoach "View plan" (read-only)');
  await open(KEY, { coachView: true }, async (page, wait) => {
    t('card shows', await page.eval(`!!document.getElementById('lhb-today')`));
    t('rows are disabled', await page.eval(`[].slice.call(document.querySelectorAll('#lhb-today .lhb-row')).every(function (b) { return b.disabled; })`));
    await page.eval(`document.querySelector('#lhb-today [data-habit="water"]').click(); 1`); await wait(300);
    t('a click writes nothing', (await n(page, 'habitTick')) === 0);
  });

  console.log('\nclassic page (' + CLASSIC + ')');
  await open(CLASSIC, {}, async (page) => {
    t('no card and no habits call on a classic page', !(await page.eval(`!!document.getElementById('lhb-home')`)) && (await n(page, 'habitsGet')) === 0);
  });

  srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
