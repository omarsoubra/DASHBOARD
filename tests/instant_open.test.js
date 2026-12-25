// INSTANT OPEN (sw.js openFast + tidy-client.js newerPage, 2026-12-25) on a REAL client page with the REAL service worker.
//   second open comes from the phone even when the network takes 4 s · a changed plan replaces the old page by itself, once ·
//   a client mid-use gets a bar instead, nothing reloads under them · no signal still opens · an unchanged page never reloads ·
//   the link token is not kept in the saved copy · another client's page is never served
// usage: node tests/instant_open.test.js [client_key]
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..'), KEY = process.argv[2] || 'zain_hussein', OTHER = KEY === 'zain_hussein' ? 'harman_dhaliwal' : 'zain_hussein';
const INIT = `(function () { var real = window.fetch.bind(window); window.__errs = []; window.addEventListener('error', function (e) { __errs.push(e.message); });
  window.fetch = function (u, o) { u = String((u && u.url) || u); if (u.indexOf(location.origin) === 0 || u.charAt(0) === '/' || !/^https?:/.test(u)) return real(u, o); return Promise.resolve(new Response('{"ok":true}', { status: 200 })); }; })();`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const N = { version: 1, delay: 0, down: false, html: 0, notModified: 0 };
const srv = http.createServer((q, r) => {
  let u = decodeURIComponent(q.url.split('?')[0]); if (u.endsWith('/')) u += 'index.html'; const f = path.join(ROOT, u), html = u.endsWith('.html');
  if (N.down) return q.socket.destroy();
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  let b = fs.readFileSync(f); if (html) b = Buffer.from(b.toString().replace('</body>', `<i id="ver" hidden>${N.version}</i></body>`));
  const tag = '"' + crypto.createHash('md5').update(b).digest('hex') + '"', h = { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', ETag: tag, 'Cache-Control': 'max-age=600' };
  const send = () => { if (html) N.html++; if (q.headers['if-none-match'] === tag) { if (html) N.notModified++; r.writeHead(304, h); return r.end(); } r.writeHead(200, h); r.end(b); };
  html && N.delay ? setTimeout(send, N.delay) : send();
});
let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + '  -- ' + JSON.stringify(d === undefined ? null : d).slice(0, 400)); } };
srv.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${srv.address().port}`, url = (k) => `${base}/clients/${k}/index.html?t=apptest-dummy-token`;
  const { c, close } = await launch(); const p = new Page(c); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ver = () => p.eval(`(document.getElementById('ver') || {}).textContent`), loads = () => p.eval(`Number(sessionStorage.getItem('n') || 0)`);
  try {
    await p.init(); await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await p.addInit(INIT + `try { sessionStorage.setItem('n', Number(sessionStorage.getItem('n') || 0) + 1); } catch (e) {}`);
    await p.goto(url(KEY)); await p.eval('navigator.serviceWorker.ready.then(function () { return 1; })'); await wait(1500);
    await p.goto(url(KEY)); await wait(1500);                       // the worker now has a saved copy
    const keys = await p.eval(`caches.keys().then(function (k) { return Promise.all(k.map(function (n) { return caches.open(n).then(function (c) { return c.keys(); }); })); }).then(function (a) { return [].concat.apply([], a).map(function (r) { return r.url; }).filter(function (u) { return /clients\\//.test(u); }); })`);
    t('saved copy is stored, without the link token', keys.some((k) => k === `${base}/clients/${KEY}/`) && !keys.some((k) => /[?&]t=/.test(k)), keys);

    N.delay = 4000; let n0 = await loads(); let s = Date.now(); await p.goto(url(KEY)); const took = Date.now() - s;
    t(`a 4 s network: the app opens from the phone (${took} ms)`, took < 3000 && (await ver()) === '1', took);
    await wait(6500); t('nothing changed: no reload, no bar', (await loads()) === n0 + 1 && !(await p.eval(`!!document.getElementById('lit-newer')`)), await loads());
    N.delay = 0; const h0 = N.html, m0 = N.notModified; await p.goto(url(KEY)); await wait(800);
    t('unchanged page is still checked on every open, without downloading it again', N.html > h0 && N.notModified > m0, N);

    await p.eval(`sessionStorage.removeItem('lit_swapped')`); N.version = 2; N.delay = 700; n0 = await loads(); await p.goto(url(KEY));
    t('plan changed: the old page shows first', (await ver()) === '1', await ver());
    await wait(5000); t('...and the new one replaces it by itself', (await ver()) === '2' && (await loads()) === n0 + 2, [await ver(), await loads() - n0]);
    await wait(6000); t('...once, no reload loop', (await loads()) === n0 + 2, await loads() - n0);

    await p.eval(`sessionStorage.removeItem('lit_swapped')`); N.version = 3; N.delay = 2500; n0 = await loads(); await p.goto(url(KEY)); await wait(300);
    await p.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '7' })); 1`); await wait(6000);
    t('client already using it: a bar, the page stays put', (await ver()) === '2' && (await loads()) === n0 + 1 && /just updated/.test(await p.eval(`(document.getElementById('lit-newer') || {}).textContent`) || ''), [await ver(), await loads() - n0]);
    N.delay = 0; await p.eval(`document.getElementById('lit-newer').click(); 1`); await wait(3000);
    t('tapping the bar shows the new page', (await ver()) === '3', await ver());

    N.down = true; await p.goto(url(KEY)); await wait(1200);
    t('no signal: the app still opens', (await ver()) === '3' && await p.eval(`!!document.getElementById('cv2-nav')`), await ver());
    N.down = false; await p.goto(url(OTHER)); await wait(1200);
    t('another client\'s link opens their own page', await p.eval(`CLIENT_CONFIG.client.storageKey`) === OTHER, await p.eval(`CLIENT_CONFIG.client.storageKey`));
    t('no script errors', (await p.eval('__errs.length')) === 0, await p.eval('__errs'));
  } catch (e) { t('ran to the end', false, String(e)); } finally { close(); }
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
});
