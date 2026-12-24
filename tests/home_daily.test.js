// HOME + WORKOUT (2026-12-24) on REAL client pages in headless Chrome, every backend call answered in the page.
//   Home order (workout, today's check-in, plan update, set-up) · weigh-in asked once: the kg box inside the daily check-in saves a real
//   weight (off-trend asks twice, nothing sent for rubbish) · the weigh-in card is the trend only · set-up shows one step · weekly
//   check-in starts from today's weight · workout: last time carried across phases, target only from the program's own rule, never in a deload
// usage: node tests/home_daily.test.js [client_key] [--shots dir]
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..');
const KEY = process.argv.slice(2).find((a) => !a.startsWith('--') && !/\//.test(a)) || 'hassan_abdulkader';
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const INIT = String.raw`(function () {
  var D = 864e5, now = Date.now(), none = /noweights=1/.test(location.search);
  var today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  var rows = []; if (!none) for (var i = 14; i >= 1; i--) rows.push({ timestamp: new Date(now - i * D).toISOString(), weightKg: 80 + i * 0.05 });
  window.__p = { calls: [], bodies: [], weights: rows, offline: false };
  var H = { ok: true, today: today, stepTarget: 9000, streak: 3, activeToday: false, backDays: 6, checkinStreak: 0, answers: {}, known: {}, ticks: {}, auto: {}, score: 60, delta: 2, parts: {}, week: { days: [], rows: [] },
    habits: [{ id: 'weigh', label: 'Weigh in', when: 'morning', type: 'tick' }, { id: 'water', label: 'Did you hit your water target?', when: 'later', type: 'yesno', yes: 'Hit target', no: 'Not today' }] };
  var real = window.fetch.bind(window);
  window.fetch = function (u, o) {
    u = String((u && u.url) || u); if (u.indexOf(location.origin) === 0 || u.charAt(0) === '/' || !/^https?:/.test(u)) return real(u, o);
    var b = {}; try { b = JSON.parse((o && o.body) || '{}'); } catch (e) {}
    __p.calls.push(b.type); __p.bodies.push(b);
    if (__p.offline) return Promise.reject(new TypeError('Failed to fetch'));
    var r = { ok: true };
    if (b.type === 'weightLog') r = __p.weights;
    else if (b.type === 'weight') { __p.weights.push({ timestamp: new Date().toISOString(), weightKg: b.weightKg }); r = { ok: true, id: 1 }; }
    else if (b.type === 'habitsGet') r = H;
    else if (b.type === 'clientWeekGet' || b.type === 'communityFeed') r = { ok: false };
    return new Promise(function (res) { setTimeout(function () { res(new Response(JSON.stringify(r), { status: 200, headers: { 'Content-Type': 'application/json' } })); }, 30); });
  };
  try { if (navigator.serviceWorker) navigator.serviceWorker.register = function () { return Promise.reject(new Error('off')); }; } catch (e) {}
  window.__errs = []; window.addEventListener('error', function (e) { __errs.push(e.message); });
})();`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
const srv = http.createServer((q, r) => {
  let u = decodeURIComponent(q.url.split('?')[0]); if (u.endsWith('/')) u += 'index.html'; const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});
let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -- ' + JSON.stringify(d).slice(0, 500) : '')); } };
srv.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${srv.address().port}/clients/${KEY}/index.html?t=apptest-dummy-token`;
  const open = async (qs, fn) => {
    const { c, close } = await launch(); const p = new Page(c);
    try {
      await p.init(); await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await p.addInit(INIT);
      const wait = (ms) => p.eval(`new Promise(function (r) { setTimeout(r, ${ms}); })`);
      const q = (s) => p.eval(`(function () { var e = document.querySelector(${JSON.stringify(s)}); return e && e.getClientRects().length ? e.innerText : null; })()`);
      const click = (s) => p.eval(`(function () { var e = document.querySelector(${JSON.stringify(s)}); if (!e) return false; e.click(); return true; })()`);
      const shot = async (n) => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); const s = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, n + '.png'), Buffer.from(s.data, 'base64')); };
      await p.goto(base + qs); await wait(3200); await fn({ p, wait, q, click, shot });
      t('no script errors', (await p.eval('__errs.length')) === 0, await p.eval('__errs'));
    } finally { close(); }
  };
  const sent = (p, ty) => p.eval(`__p.bodies.filter(function (b) { return b.type === ${JSON.stringify(ty)}; })`);
  const type = (p, v) => p.eval(`(function () { var i = document.querySelector('#lhb-flow input[data-num="weigh"]'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input')); document.getElementById('lhb-flow-save').click(); return 1; })()`);

  console.log('Home (' + KEY + ')');
  await open('', async ({ p, wait, q, click, shot }) => {
    const order = () => p.eval(`[].map.call(document.getElementById('cv2-cv2home-page').children, function (c) { return c.id || String(c.className).split(' ')[0]; })`);
    const o1 = await order(); const rel = (o) => ['cv2-hero', 'lhb-home', 'cv2-wc', 'lis-setup'].map((k) => o.indexOf(k)).filter((x) => x >= 0);
    t('workout, then today\'s check-in, then plan update and set-up', o1[1] === 'cv2-hero' && o1[2] === 'lhb-home' && rel(o1).every((x, i, a) => !i || x > a[i - 1]), o1);
    await wait(2500); t('the order holds (nothing keeps moving the cards)', JSON.stringify(await order()) === JSON.stringify(o1), await order());
    t('the check-in button is on the first screen', await p.eval(`(function () { var b = document.getElementById('lhb-go').getBoundingClientRect(); return b.bottom < innerHeight - 64; })()`), await p.eval(`document.getElementById('lhb-go').getBoundingClientRect().bottom`));
    await shot('home');
    if (await p.eval(`!!document.getElementById('lis-setup')`)) {
      t('set-up shows one step', (await p.eval(`document.querySelectorAll('#lis-setup .lis-step').length`)) === 1);
      await click('#lis-all'); await wait(150); t('"See all" shows every step', (await p.eval(`document.querySelectorAll('#lis-setup .lis-step').length`)) >= 2);
    }
    t('weigh-in card: trend, no second box', /kg trend/.test(await q('#lip-weigh')) && !(await p.eval(`!!document.querySelector('#lip-weigh .lip-in')`)), await q('#lip-weigh'));
    await click('#lip-weigh .lip-log'); await wait(250);
    t('its button opens the check-in on the weight question', /What do you weigh today\?/.test(await q('#lhb-flow') || '') && await p.eval(`!!document.querySelector('#lhb-flow input[data-num="weigh"]')`), await q('#lhb-flow'));
    await shot('kg_box');
    await type(p, 'abc'); await wait(150);
    t('rubbish: says so, sends nothing, stays put', /Enter your weight in kg/.test(await q('#lhb-flow')) && (await sent(p, 'weight')).length === 0);
    await type(p, '90'); await wait(150);
    t('10 kg off the trend: asks again, sends nothing', /off your trend\. Tap Save again/.test(await q('#lhb-flow')) && (await sent(p, 'weight')).length === 0, await q('#lhb-flow'));
    await type(p, '79.8'); await wait(700);
    const w = await sent(p, 'weight');
    t('79.8 is saved once, as a real weigh-in, and the check-in moves on', w.length === 1 && w[0].weightKg === 79.8 && w[0].notes === 'daily weigh-in' && /water target/.test(await q('#lhb-flow')), [w, await q('#lhb-flow')]);
    t('no separate "weighed in" tick is sent', (await sent(p, 'habitTick')).filter((b) => b.habitId === 'weigh').length === 0);
    await click('#lhb-flow [data-opt="yes"]'); await wait(800);
    t('finish screen counts the weigh-in: "Done for today"', /Done for today/.test(await q('#lhb-flow') || ''), await q('#lhb-flow'));
    await click('#lhb-flow-done'); await wait(300);
    t('Home: 2 of 2, all done', /All done/.test(await q('#lhb-count')), await q('#lhb-count'));
    t('weigh-in card: ✓ 79.8 kg today, with Change', /✓ 79\.8 kg today/.test(await q('#lip-weigh')) && /Change/.test(await q('#lip-weigh')), await q('#lip-weigh'));
    await p.eval(`window.LockedInCheckin.open ? LockedInCheckin.open() : scrollToCheckin(); 1`); await wait(500);
    t('weekly check-in starts from today\'s weight', (await p.eval(`(document.getElementById('lci-kg') || {}).value`)) === '79.8', await p.eval(`(document.getElementById('lci-kg') || {}).value`));
  });
  console.log('new client, no weigh-ins; then no signal');
  await open('&noweights=1', async ({ p, wait, q, click }) => {
    t('no empty weigh-in card on Home', (await q('#lip-weigh')) === null);
    await p.eval(`LockedInHabits.openWeigh(); __p.offline = true; 1`); await wait(200); await type(p, '82'); await wait(800);
    t('no signal: kept on the phone and counted', /82\.0 kg today/.test(await p.eval(`document.getElementById('lip-weigh').innerText`)) && /water/.test(await q('#lhb-flow')), await p.eval(`document.getElementById('lip-weigh').innerText`));
  });

  console.log('workout');
  await open('', async ({ p, wait, q, click, shot }) => {
    await p.eval(`cv2Go('training'); 1`); await wait(400); await p.eval(`tv2Open(0); 1`); await wait(500);
    const ex = await p.eval(`(function () { var c = document.querySelector('#tv2-workout .tv2-ex'); return { n: c.querySelector('.tv2-exname').textContent.trim(), pres: c.querySelector('.tv2-pres').textContent }; })()`);
    const all = await q('#tv2-workout');
    t('nothing says "week 1: find load"', !/find load · after|Wk \d/i.test(all), all.slice(0, 300));
    t('no history: no made-up last time', !(await p.eval(`!!document.querySelector('.lip-aim')`)));
    const m = ex.pres.match(/(\d+) sets? × (\d+)[–-](\d+)/); const [, n, lo, hi] = m.map(Number);
    const seed = (reps, kg) => p.eval(`(function () { var k = CLIENT_CONFIG.client.storageKey + '_workout_sessions', t0 = new Date(Date.now() - 9 * 864e5).toISOString(), en = {};
      en[${JSON.stringify(ex.n)}] = { setLog: ${JSON.stringify(reps)}.map(function (r) { return { w: '${kg}kg', r: String(r), ts: t0 }; }) };
      localStorage.setItem(k, JSON.stringify({ 'p9.d6': [{ sid: 1, startedAt: t0, completedAt: t0, status: 'complete', exs: [], entries: en }] })); tv2Open(0); return 1; })()`);
    const L = await p.eval('({ rule: LockedInPlus._t.programRule(), deload: LockedInPlus._t.deloadNow() })'); console.log('    program rule ' + L.rule + ', deload week now ' + L.deload);
    await seed(Array.from({ length: n }, (_, i) => (i ? lo : lo + 1)), 40); await wait(400);
    const a1 = await q('.lip-aim');
    t('last time comes from another phase: weight, every set, date', a1 && a1.indexOf('Last time 40 kg × ' + (lo + 1)) === 0 && /\d+ [A-Z][a-z]{2}/.test(a1), a1);
    t('the load wording is gone once there is a last time', !/find/i.test(await q('.tv2-pres')), await q('.tv2-pres'));
    t('the page\'s own "Last logged" line is not shown twice', (await p.eval(`[].filter.call(document.querySelectorAll('.tv2-prev'), function (e) { return e.getClientRects().length; }).length`)) === 0);
    if (L.deload) t('deload week: told to keep it easy', /Deload week: keep it easy/.test(a1), a1);
    await p.eval(`document.querySelector('.tv2-ex').scrollIntoView(); window.scrollBy(0, -120); 1`); await wait(150); await shot('workout');
    await seed(Array(n).fill(hi), 40); await wait(400);
    t('top of the range last time: ' + (L.rule && !L.deload ? 'told to go up, and last time\'s reps are not filled in' : 'no push to go up'), L.rule && !L.deload ? /go up in weight/.test(await q('.lip-aim')) && (await p.eval(`document.querySelector('#tv2-workout .tv2-set.now input[id^="tv2-r"]').value`)) === '' : !/go up/.test(await q('.lip-aim')), await q('.lip-aim'));
    const A = (sets, nn, rule, dl, pr) => p.eval(`LockedInPlus._t.aimFor({ t: 1, full: true, n: ${sets.length}, sets: ${JSON.stringify(sets.map(([kg, r]) => ({ kg, r })))} }, ${JSON.stringify(pr || '8–12 reps')}, ${nn}, ${rule}, ${dl})`);
    t('rule: top of the range on every set -> go up, restart at 8', /go up in weight and aim for 8\+/.test(await A([[40, 12], [40, 12], [40, 12]], 3, true, false)));
    t('rule: one set short of the top -> beat it by a rep', /beat that by a rep/.test(await A([[40, 12], [40, 12], [40, 11]], 3, true, false)));
    t('rule: only 2 of 3 sets done at the top -> does not say go up', !/go up/.test(await A([[40, 12], [40, 12]], 3, true, false)));
    t('a program without the rule gets no target', (await A([[40, 12], [40, 12], [40, 12]], 3, false, false)) === '');
    t('deload never asks for more', /keep it easy/.test(await A([[40, 12], [40, 12], [40, 12]], 3, true, true)));
    t('bodyweight, timed work and a much lower rep range get no target', (await A([[null, 12]], 1, true, false)) === '' && (await A([[40, 40]], 1, true, false, '30-45 sec')) === '' && (await A([[100, 5], [100, 5], [100, 5]], 3, true, false)) === '');
  });
  console.log('held plans');
  for (const k of ['salman_abdallah', 'zayne_ali', 'muhamad_amarni']) {
    const s = fs.readFileSync(path.join(ROOT, 'clients', k, 'index.html'), 'utf8'), src = fs.readFileSync(path.join(ROOT, 'plus-client.js'), 'utf8');
    const phases = s.slice(s.indexOf('const phases = {'), s.indexOf('let currentPhase')), fn = src.slice(src.indexOf('function programRule()'), src.indexOf('function deloadNow()'));
    t(k + ' (told not to add load) never gets a target', new Function(phases + ';' + fn + ';return programRule();')() === false);
  }
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
});
