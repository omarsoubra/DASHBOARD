// A NEW BLOCK STARTS CLEAN (tidy-client.js #8, 2026-12-09, Salman G: "why's everything already logged").
// A renewed client keeps the same page and the same phone storage, so meal ticks from the old block (kept by week + day
// + meal) showed as already eaten in the new block. On a REAL client page in headless Chrome, fake backend:
//   ticks made before the block's start date are moved aside (kept, not deleted), newer ticks stay, the Nutrition
//   screen shows only the new ones, nothing is sent, and before the start date nothing is touched.
// usage: node tests/old_block_ticks.test.js [client_key]
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..');
const KEY = process.argv.slice(2).find((a) => !a.startsWith('--')) || 'salman_ghanem';
const INIT = String.raw`
(function () {
  window.__posts = [];
  var real = window.fetch.bind(window);
  window.fetch = function (u, o) {
    u = String((u && u.url) || u);
    if (u.indexOf(location.origin) === 0 || u.charAt(0) === '/' || !/^https?:/.test(u)) return real(u, o);
    var b = {}; try { b = JSON.parse((o && o.body) || '{}'); } catch (e) {}
    window.__posts.push(b.type || '?');
    return Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'not_in_test' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  };
  try { if (navigator.serviceWorker) navigator.serviceWorker.register = function () { return Promise.reject(new Error('disabled in test')); }; } catch (e) {}
})();`;
let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -- ' + JSON.stringify(d).slice(0, 500) : '')); } };
(async () => {
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
  const srv = http.createServer((req, res) => {
    let u = decodeURIComponent(req.url.split('?')[0]); if (u.endsWith('/')) u += 'index.html';
    if (u === '/__blank') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>b</title>'); }
    const f = path.join(ROOT, u);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const html = fs.readFileSync(path.join(ROOT, 'clients', KEY, 'index.html'), 'utf8');
  const start = (html.match(/startDate:\s*'(\d{4}-\d{2}-\d{2})'/) || [])[1];
  if (!start) { console.log('SKIP ' + KEY + ' has no startDate'); process.exit(0); }
  const { c, close } = await launch(); const page = new Page(c); await page.init(); await page.addInit(INIT);
  const wait = (ms) => page.eval(`new Promise(function (r) { setTimeout(r, ${ms}); })`);
  const seed = async (logs, extra) => { await page.goto(base + '/__blank'); await page.eval(`localStorage.clear(); localStorage.setItem(${JSON.stringify(KEY + '_meal_log')}, ${JSON.stringify(JSON.stringify(logs))}); ${extra || ''} 1`); };
  const open = async () => { await page.goto(`${base}/clients/${KEY}/index.html?t=apptest-dummy-token`); await wait(3200); };
  const store = (k) => page.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(KEY)} + ${JSON.stringify(k)}) || '{}')`);
  try {
    console.log('old block ticks on ' + KEY + ' (block starts ' + start + ')');
    const oldTs = new Date(Date.parse(start + 'T00:00:00Z') - 40 * 864e5).toISOString(), newTs = new Date().toISOString(), edge = new Date(Date.parse(start + 'T00:00:00Z') - 13 * 3600e3).toISOString();
    const logs = {};
    for (let w = 1; w <= 4; w++) for (let d = 0; d < 7; d++) for (let m = 0; m < 4; m++) logs['w' + w + '.d' + d + '.m' + m] = { week: w, dayIdx: d, mealIdx: m, mealName: 'Old meal', status: 'ate', cal: 340, p: 25, c: 40, f: 8, ts: oldTs, synced: true };
    logs['w9.d0.m0'] = { week: 9, dayIdx: 0, mealIdx: 0, mealName: 'This block', status: 'ate', cal: 400, p: 30, c: 40, f: 10, ts: newTs, synced: true };
    logs['w9.d1.m1'] = { week: 9, dayIdx: 1, mealIdx: 1, mealName: 'Night before start', status: 'ate', cal: 400, p: 30, c: 40, f: 10, ts: edge, synced: true };
    logs['w9.d2.m2'] = { week: 9, dayIdx: 2, mealIdx: 2, mealName: 'No time on it', status: 'ate', cal: 1, p: 1, c: 1, f: 1 };
    await seed(logs); await open();
    const now = await store('_meal_log'), prev = await store('_meal_log_prev');
    t('the 112 ticks from before this block are gone from the live list', Object.keys(now).filter((k) => /^w[1-4]\./.test(k)).length === 0, Object.keys(now));
    t('a tick made in this block stays, so does one from the evening before it starts, and one with no time on it', !!now['w9.d0.m0'] && !!now['w9.d1.m1'] && !!now['w9.d2.m2']);
    t('the old ticks are kept aside, not deleted', Object.keys(prev).length === 112 && Object.values(prev).every((e) => e.mealName === 'Old meal'), Object.keys(prev).length);
    await page.eval(`(function () { try { showSection('nutrition'); } catch (e) {} })()`); await wait(500);
    const head = await page.eval(`(function () { var b = document.body.innerText; var m = b.match(/(\\d+)\\s*\\/\\s*(\\d+)\\s*meals/); return m ? [Number(m[1]), Number(m[2])] : null; })()`);
    t('Nutrition no longer shows old meals as eaten today', !head || head[0] <= 1, head);
    t('nothing was sent to the server about it', (await page.eval(`__posts.filter(function (x) { return x === 'meal'; }).length`)) === 0);
    await open();
    t('opening again changes nothing more', Object.keys(await store('_meal_log_prev')).length === 112 && Object.keys(await store('_meal_log')).length === 3);
    // an old client renews twice: a second batch is added to the kept pile, not overwritten
    const again = { 'w1.d0.m0': { week: 1, dayIdx: 0, mealIdx: 0, mealName: 'Older still', status: 'ate', cal: 1, p: 1, c: 1, f: 1, ts: new Date(Date.parse(oldTs) - 5 * 864e5).toISOString() } };
    await page.eval(`localStorage.setItem(${JSON.stringify(KEY + '_meal_log')}, ${JSON.stringify(JSON.stringify(again))}); 1`); await open();
    t('a later clean-up adds to the kept pile', Object.keys(await store('_meal_log_prev')).length === 113);
    // an unfinished workout from the old block must not come back as today's session
    const sess = { 'p1.d0': [{ sid: 1, startedAt: oldTs, completedAt: null, status: 'open', exs: [], entries: { 'Old lift': { setLog: [{ w: '50kg', r: '8', ts: oldTs }] } } },
                             { sid: 2, startedAt: oldTs, completedAt: oldTs, status: 'complete', exs: [], entries: {} }],
                   'p1.d1': [{ sid: 1, startedAt: newTs, completedAt: null, status: 'open', exs: [], entries: {} }] };
    await page.eval(`localStorage.setItem(${JSON.stringify(KEY + '_workout_sessions')}, ${JSON.stringify(JSON.stringify(sess))}); 1`); await open();
    const led = await store('_workout_sessions');
    t('a workout left open in the old block is closed as abandoned, with its sets kept', led['p1.d0'][0].status === 'abandoned' && led['p1.d0'][0].entries['Old lift'].setLog.length === 1, led['p1.d0'][0]);
    t('a finished old workout and one started today are untouched', led['p1.d0'][1].status === 'complete' && led['p1.d1'][0].status === 'open');

    // a page with no start date in it: weeks count from the day the phone first opened it
    const OLDPAGE = 'mayank';
    if (fs.existsSync(path.join(ROOT, 'clients', OLDPAGE, 'index.html')) && !/startDate:\s*'\d{4}/.test(fs.readFileSync(path.join(ROOT, 'clients', OLDPAGE, 'index.html'), 'utf8'))) {
      console.log('page with no start date (' + OLDPAGE + '), client past the last program week');
      const day = (n) => new Date(Date.now() - n * 864e5).toISOString();
      const first = new Date(Date.now() - 200 * 864e5).toISOString().slice(0, 10);
      const L = { 'w12.d0.m0': { week: 12, dayIdx: 0, mealIdx: 0, mealName: 'Last week', status: 'ate', cal: 1, p: 1, c: 1, f: 1, ts: day(8) },
                  'w12.d1.m0': { week: 12, dayIdx: 1, mealIdx: 0, mealName: 'Ten days ago', status: 'ate', cal: 1, p: 1, c: 1, f: 1, ts: day(10) },
                  'w12.d2.m1': { week: 12, dayIdx: 2, mealIdx: 1, mealName: 'Just now', status: 'ate', cal: 1, p: 1, c: 1, f: 1, ts: new Date().toISOString() },
                  'w5.d3.m0': { week: 5, dayIdx: 3, mealIdx: 0, mealName: 'Week 5 history', status: 'ate', cal: 1, p: 1, c: 1, f: 1, ts: day(160) } };
      await page.goto(base + '/__blank');
      await page.eval(`localStorage.clear(); localStorage.setItem('${OLDPAGE}_start', '${first}'); localStorage.setItem('${OLDPAGE}_meal_log', ${JSON.stringify(JSON.stringify(L))}); 1`);
      await page.goto(`${base}/clients/${OLDPAGE}/index.html?t=apptest-dummy-token`); await wait(3200);
      const now2 = await page.eval(`JSON.parse(localStorage.getItem('${OLDPAGE}_meal_log') || '{}')`), prev2 = await page.eval(`JSON.parse(localStorage.getItem('${OLDPAGE}_meal_log_prev') || '{}')`);
      t('past the last week: ticks from earlier calendar weeks no longer show as eaten', !now2['w12.d0.m0'] && !now2['w12.d1.m0'], Object.keys(now2));
      t('...a tick made just now stays, and so does the history of earlier program weeks', !!now2['w12.d2.m1'] && !!now2['w5.d3.m0']);
      t('...and the moved ticks are kept aside', Object.keys(prev2).length === 2);
      t('the phone\'s own start date is not changed', (await page.eval(`localStorage.getItem('${OLDPAGE}_start')`)) === first);
    }
    const errs = page.errors.filter((x) => !/Failed to load resource|favicon|service ?worker|disabled in test|net::ERR/i.test(x));
    t('no script errors', errs.length === 0, errs);
  } finally { close(); srv.close(); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
