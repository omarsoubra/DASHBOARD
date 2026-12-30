// THE LOOK (2026-12-25) on a REAL client page in headless Chrome, every backend call answered in the page.
//   coach photo wherever his initial was (initial stays if the picture can't load) · no blue-tinted boxes or titles in pop-ups ·
//   overdue banner with its button on its own line · one page title at a time · line icons, no emoji, on the food buttons
// usage: node tests/look.test.js [client_key]
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..'), KEY = process.argv[2] || 'hassan_abdulkader';
const INIT = `(function () { var real = window.fetch.bind(window); window.__errs = []; window.addEventListener('error', function (e) { __errs.push(e.message); });
  window.fetch = function (u, o) { u = String((u && u.url) || u); if (u.indexOf(location.origin) === 0 || u.charAt(0) === '/' || !/^https?:/.test(u)) return real(u, o);
    var b = {}; try { b = JSON.parse((o && o.body) || '{}'); } catch (e) {}
    return Promise.resolve(new Response(JSON.stringify(b.type === 'weightLog' ? [] : { ok: true }), { status: 200 })); }; })();`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
let noPhoto = false, pass = 0, fail = 0;
const srv = http.createServer((q, r) => {
  let u = decodeURIComponent(q.url.split('?')[0]); if (u.endsWith('/')) u += 'index.html'; const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory() || (noPhoto && /coach-omar/.test(f))) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + '  -- ' + JSON.stringify(d === undefined ? null : d).slice(0, 400)); } };
srv.listen(0, '127.0.0.1', async () => {
  const open = async (fn) => {
    const { c, close } = await launch(); const p = new Page(c);
    try { await p.init(); await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await p.addInit(INIT);
      await p.goto(`http://127.0.0.1:${srv.address().port}/clients/${KEY}/index.html?t=apptest-dummy-token`);
      const wait = (ms) => p.eval(`new Promise(function (r) { setTimeout(r, ${ms}); })`); await wait(3000); await fn(p, wait); t('no script errors', (await p.eval('__errs.length')) === 0, await p.eval('__errs')); } finally { close(); }
  };
  const av = (p) => p.eval(`(function () { var e = document.querySelector('.cv2-coachrow .cv2-av'), s = getComputedStyle(e); return { img: s.backgroundImage, col: s.color, txt: e.textContent }; })()`);
  const neutral = (p, sel) => p.eval(`[].filter.call(document.querySelectorAll(${JSON.stringify(sel)}), function (e) { return e.getClientRects().length; }).map(function (e) { var s = getComputedStyle(e), c = (e.tagName[0] === 'H' ? s.color : s.backgroundColor).match(/[\\d.]+/g).map(Number); return [e.tagName, c, c[2] - c[0]]; })`);
  await open(async (p, wait) => {
    const a = await av(p); t('Home: coach photo instead of his initial', /coach-omar-v1\.jpg/.test(a.img), a);
    const b = await p.eval(`(function () { var e = document.querySelector('.cv2-checkin.overdue'); if (!e) return null; var r = e.getBoundingClientRect(), i = e.querySelector('.ic').getBoundingClientRect(), x = e.querySelector('.tx').getBoundingClientRect(), g = e.querySelector('.cv2-btn').getBoundingClientRect(); return { inset: i.left - r.left, below: g.top >= x.bottom, wide: g.width > r.width * .8 }; })()`);
    if (b) t('overdue banner: icon inside the box, button full width underneath', b.inset >= 10 && b.below && b.wide, b); else console.log('  skip no overdue banner on this page today');
    await p.eval(`cv2Go('training'); 1`); await wait(500);
    const o = (sel) => p.eval(`getComputedStyle(document.querySelector('#cv2-top .t')).opacity`);
    t('Train: only the page\'s own title at the top', Number(await o()) < 0.1, await o());
    await p.eval(`window.scrollTo(0, 300); 1`); await wait(500); t('...and the bar takes over once it has scrolled away', Number(await o()) > 0.9, await o());
    await p.eval(`cv2Go('nutrition'); 1`); await wait(400); await p.eval(`LockedInFood && document.querySelector('[id^=lif-open],#lif-bar,.lif-bar') ? 1 : 0`);
    await p.eval(`[].filter.call(document.querySelectorAll('button'), function (b) { return /Log food/.test(b.innerText) && b.offsetParent; })[0].click(); 1`); await wait(500);
    let n = await neutral(p, '.lif-sh h3,.lif-sh h2,.lif-sh input'); t('Log food: no blue tint on its title or box', n.length >= 2 && n.every((x) => x[2] <= 6), n);
    t('Log food: line icons, no symbols typed as text', await p.eval(`!!document.querySelector('#lif-scan svg') && document.getElementById('lif-scan').textContent === '' && document.getElementById('lif-scan').getAttribute('aria-label') === 'Scan a barcode' && document.getElementById('lif-new').textContent === 'Add a food from its label'`));
    await p.goto(await p.eval('location.href')); await wait(2500); await p.eval(`LockedInCheckin.open ? LockedInCheckin.open() : scrollToCheckin(); 1`); await wait(500);
    n = await neutral(p, '.lci-sh h3,.lci-sh h4,.lci-sh input'); t('weekly check-in: no blue tint', n.length >= 3 && n.every((x) => x[2] <= 6), n);
  });
  noPhoto = true;
  await open(async (p) => { const a = await av(p); t('photo can\'t load: his initial stays readable', !/coach-omar/.test(a.img) && a.txt === 'O' && !/, 0\)$/.test(a.col), a); });
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
});
