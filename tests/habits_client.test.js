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
window.__LI_TEST_CV_CLIENT = true;   // client side is off in production until Omar's second GO
(function () {
  ${opts.coachView ? 'window.__COACH_VIEW = true;' : ''}
  window.__h = { calls: [], bodies: [], offline: ${opts.offline ? 'true' : 'false'} };
  var today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  window.__h.today = today;
  var H = { ok: true, today: today, isDefault: true, stepTarget: 9500, streak: 12, activeToday: false,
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
    if (b.type === 'habitTick') { var l = H.ticks[b.date] = (H.ticks[b.date] || []).filter(function (x) { return x !== b.habitId; }); if (b.done !== false) l.push(b.habitId); H.activeToday = true; }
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
    t('the card sits on Home inside the page', await page.eval(`!!document.querySelector('#cv2-cv2home-page #lih-home #lih-today') && !!document.querySelector('#cv2-cv2home-page #lih-home #lih-score')`));
    const today = await txt(page, '#lih-today');
    t('"Today" with "After waking" and "Later today"', /Today/.test(today || '') && /AFTER WAKING|After waking/i.test(today) && /LATER TODAY|Later today/i.test(today), today);
    t('morning habits under After waking, the rest under Later today', await page.eval(`(function () {
      var kids = [].slice.call(document.querySelectorAll('#lih-today > *')), order = kids.map(function (k) { return k.getAttribute('data-habit') || (k.classList.contains('lih-group') ? '|' + k.textContent : ''); }).filter(Boolean).join(',');
      return order === '|After waking,water,weigh,|Later today,steps,protein,sleep'; })()`), await page.eval(`[].slice.call(document.querySelectorAll('#lih-today > *')).map(function (k) { return k.getAttribute('data-habit') || k.className; }).join(',')`));
    t('flame streak "12 day streak"', /🔥 12 day streak/.test(today || ''), today);
    t('"0 of 5 done"', /0 of 5 done/.test(today || ''));
    const score = await txt(page, '#lih-score');
    t('score ring 63 of 100 + "▲ 6 vs last week"', /63/.test(score || '') && /of 100/.test(score) && /▲ 6 vs last week/.test(score), score);
    t('4 parts: workouts 3 of 4, meals 5 of 7 days, habits 70%, steps 8.9k / 9.5k', /3 of 4/.test(score) && /5 of 7 days/.test(score) && /70% done/.test(score) && /8\.9k \/ 9\.5k/.test(score), score);
    t('ring arc drawn at 63%', await page.eval(`(function () { var c = document.querySelectorAll('#lih-score svg circle')[1]; var d = c.getAttribute('stroke-dasharray').split(' ').map(Number); return Math.abs(d[0] / d[1] - 0.63) < 0.01; })()`));
    await page.eval(`document.getElementById('lih-home').scrollIntoView({ block: 'start' }); 1`); await wait(200);
    // This week grid
    const wk = await page.eval(`(function () {
      var box = document.querySelector('#lih-today #lih-week'); if (!box) return null;
      var rows = {}; [].forEach.call(box.querySelectorAll('.lih-wk-r'), function (r) { rows[r.getAttribute('data-week-habit')] = [].map.call(r.querySelectorAll('i'), function (i) { return i.className || '-'; }); });
      return { head: box.querySelector('.lih-wk-h').innerText.split(/[^A-Za-z]+/).join(' ').trim(), now: [].map.call(box.querySelectorAll('.lih-wk-h i'), function (i) { return i.className; }).indexOf('now'), rows: rows, idx: __h.idx,
        aria: box.querySelector('.lih-wk-r i').getAttribute('aria-label'), wide: document.documentElement.scrollWidth <= window.innerWidth + 1 };
    })()`);
    t('"This week" grid inside the Today card: M T W T F S S, one row per habit', !!wk && /THIS WEEK M T W T F S S/i.test(wk.head) && Object.keys(wk.rows).length === 5, wk);
    t('today\'s column is marked', wk.now === wk.idx, [wk.now, wk.idx]);
    t('past days: filled when done, empty when not', wk.rows.water.slice(0, wk.idx).every((c) => c === 'on') && wk.rows.sleep.slice(0, wk.idx).every((c) => c === '-'), wk.rows);
    t('days still to come are dashed, never shown as missed', wk.rows.water.slice(wk.idx + 1).every((c) => c === 'soon'), wk.rows.water);
    t('each dot says its day for a screen reader', /^Monday: /.test(wk.aria), wk.aria);
    t('the grid does not widen the page', wk.wide === true);
    await shot('1_home_today_and_score.png');

    await page.eval(`document.querySelector('#lih-today [data-habit="water"]').click(); 1`); await wait(80);
    t('tap: ticked at once (before the server answers)', await page.eval(`document.querySelector('#lih-today [data-habit="water"]').getAttribute('aria-pressed') === 'true'`));
    t('...and today\'s dot in the This week grid fills at once', await page.eval(`document.querySelectorAll('#lih-week [data-week-habit="water"] i')[__h.idx].className === 'on'`));
    t('first tick of the day: streak 12 -> 13', /13 day streak/.test(await txt(page, '#lih-today')));
    await wait(400);
    const tick = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'habitTick'; })`);
    t('habitTick sent once: own key + login, today\'s Sydney date, water, done', tick.length === 1 && tick[0].storageKey === KEY && tick[0].token === 'apptest-dummy-token' &&
      tick[0].date === await page.eval('__h.today') && tick[0].habitId === 'water' && tick[0].done === true && !('client' in tick[0]), tick);
    t('"1 of 5 done"', /1 of 5 done/.test(await txt(page, '#lih-today')));
    await wait(1800);
    t('score + streak reloaded after the tick settled', (await n(page, 'habitsGet')) === 2);
    t('...and the tick is still on after the reload', await page.eval(`document.querySelector('#lih-today [data-habit="water"]').getAttribute('aria-pressed') === 'true'`));
    await page.eval(`document.querySelector('#lih-today [data-habit="water"]').click(); 1`); await wait(400);
    const un = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'habitTick'; }).pop()`);
    t('tap again: untick sends done:false', un && un.habitId === 'water' && un.done === false, un);
    t('...and the grid dot empties again', await page.eval(`document.querySelectorAll('#lih-week [data-week-habit="water"] i')[__h.idx].className === ''`));
    t('...and shows unticked', await page.eval(`document.querySelector('#lih-today [data-habit="water"]').getAttribute('aria-pressed') === 'false'`));

    // offline: tick is kept, shown, and sent when the signal is back
    await page.eval(`__h.offline = true; document.querySelector('#lih-today [data-habit="protein"]').click(); 1`); await wait(400);
    t('offline tick still shows as done', await page.eval(`document.querySelector('#lih-today [data-habit="protein"]').getAttribute('aria-pressed') === 'true'`));
    t('offline: "Saving when you\'re back online" + kept in the queue', /Saving when you’re back online/.test(await txt(page, '#lih-today')) &&
      await page.eval(`JSON.parse(localStorage.getItem('lih_q_${KEY}') || '[]').length === 1`));
    await shot('2_offline_tick.png');
    const before = await n(page, 'habitTick');
    await page.eval(`__h.offline = false; window.dispatchEvent(new Event('online')); 1`); await wait(600);
    const last = await page.eval(`__h.bodies.filter(function (x) { return x.type === 'habitTick'; }).pop()`);
    t('back online: the queued tick is sent and the queue empties', (await n(page, 'habitTick')) === before + 1 && last.habitId === 'protein' && last.done === true &&
      await page.eval(`JSON.parse(localStorage.getItem('lih_q_${KEY}') || '[]').length === 0`), last);
    t('the "Saving" note is gone', !/Saving when/.test(await txt(page, '#lih-today')));

    // re-render survives the page redrawing Home
    await page.eval(`(function () { var h = document.getElementById('lih-home'); h.remove(); return 1; })()`); await wait(200);
    t('if Home is redrawn the card comes back', await page.eval(`!!document.querySelector('#cv2-cv2home-page #lih-home')`));
    const errs = page.errors.filter((x) => !/Failed to load resource|favicon|service ?worker|disabled in test|net::ERR|Failed to fetch/i.test(x));
    t('no script errors', errs.length === 0, errs);
  });

  console.log('\nweigh-in already logged today');
  await open(KEY, { weighed: true }, async (page, wait, shot) => {
    const w = await page.eval(`(function () { var b = document.querySelector('#lih-today [data-habit="weigh"]'); return { on: b.getAttribute('aria-pressed'), dis: b.disabled, txt: b.innerText }; })()`);
    t('"Weigh in" ticked by itself, says Logged, cannot be unticked', w.on === 'true' && w.dis === true && /Logged/.test(w.txt), w);
    await page.eval(`document.querySelector('#lih-today [data-habit="weigh"]').click(); 1`); await wait(300);
    t('tapping it sends nothing', (await n(page, 'habitTick')) === 0);
    t('it counts in "1 of 5 done" and starts today\'s streak link (13)', /1 of 5 done/.test(await txt(page, '#lih-today')) && /13 day streak/.test(await txt(page, '#lih-today')));
  });

  console.log('\nno signal at all: drawn from the last good copy');
  await open(KEY, {}, async (page, wait) => {
    t('online first visit caches the reply', await page.eval(`!!JSON.parse(localStorage.getItem('lih_c_${KEY}') || 'null')`));
    await page.eval(`localStorage.setItem('__keep', '1'); 1`);
    await page.eval(`window.__h.offline = true; 1`);
    // a fresh boot of the add-on with the network down
    await page.eval(`(function () { document.getElementById('lih-home').remove(); delete window.LockedInHabits; var s = document.createElement('script'); s.src = '../../habits-client.js'; s.onload = function () {
      window.LockedInHabits.boot({ storageKey: ${JSON.stringify(KEY)}, getToken: function () { return 'apptest-dummy-token'; }, apiUrl: 'https://abcdefghijklmnop.supabase.co/functions/v1/api' }); }; document.head.appendChild(s); return 1; })()`);
    await wait(800);
    const today = await txt(page, '#lih-today');
    t('offline boot: Today card + score from the cache', /12 day streak/.test(today || '') && /63/.test(await txt(page, '#lih-score') || ''), today);
  });

  console.log('\ncoach "View plan" (read-only)');
  await open(KEY, { coachView: true }, async (page, wait) => {
    t('card shows', await page.eval(`!!document.getElementById('lih-today')`));
    t('rows are disabled', await page.eval(`[].slice.call(document.querySelectorAll('#lih-today .lih-row')).every(function (b) { return b.disabled; })`));
    await page.eval(`document.querySelector('#lih-today [data-habit="water"]').click(); 1`); await wait(300);
    t('a click writes nothing', (await n(page, 'habitTick')) === 0);
  });

  console.log('\nclassic page (' + CLASSIC + ')');
  await open(CLASSIC, {}, async (page) => {
    t('no card and no habits call on a classic page', !(await page.eval(`!!document.getElementById('lih-home')`)) && (await n(page, 'habitsGet')) === 0);
  });

  srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
