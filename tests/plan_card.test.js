// PLAN UPDATED CARD (Home): nothing on the card may run off its edge, on every client page that carries one, at 390 and 320 px.
// Real pages, headless Chrome, every backend call answered in the page. usage: node tests/plan_card.test.js [--shots dir] [--no-fix]
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..');
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const noFix = process.argv.includes('--no-fix');   // proves the check: drops the tidy-client.js rule
const PAGES = fs.readdirSync(path.join(ROOT, 'clients')).map((k) => {
  const f = path.join(ROOT, 'clients', k, 'index.html'); if (!fs.existsSync(f)) return null;
  const m = fs.readFileSync(f, 'utf8').match(/window\.CV2_PLAN_UPDATE=(\{.*?\});<\/script>/s); return m ? { k, date: JSON.parse(m[1]).date } : null;
}).filter(Boolean);
const INIT = (date) => `(function () {
  var RD = Date, off = new RD(${JSON.stringify(date)} + 'T10:00:00').getTime() + 864e5 - RD.now();
  function FD() { if (!(this instanceof FD)) return new RD(RD.now() + off).toString(); return arguments.length ? new (Function.prototype.bind.apply(RD, [null].concat([].slice.call(arguments))))() : new RD(RD.now() + off); }
  FD.prototype = RD.prototype; FD.now = function () { return RD.now() + off; }; FD.parse = RD.parse; FD.UTC = RD.UTC; window.Date = FD;
  var real = window.fetch.bind(window);
  window.fetch = function (u, o) { u = String((u && u.url) || u); if (u.indexOf(location.origin) === 0 || u.charAt(0) === '/' || !/^https?:/.test(u)) return real(u, o);
    return Promise.resolve(new Response('{"ok":true}', { status: 200 })); };
})();`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
const srv = http.createServer((q, r) => {
  let u = decodeURIComponent(q.url.split('?')[0]); if (u.endsWith('/')) u += 'index.html'; const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  if (noFix && /tidy-client\.js$/.test(f)) return r.end(fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/\.cv2-wc /.test(l)).join('\n'));
  fs.createReadStream(f).pipe(r);
});
let pass = 0, fail = 0;
srv.listen(0, '127.0.0.1', async () => {
  for (const { k, date } of PAGES) {
    const { c, close } = await launch(); const p = new Page(c);
    try {
      await p.init(); await p.addInit(INIT(date));
      for (const width of [390, 320]) {
        await c.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
        await p.goto(`http://127.0.0.1:${srv.address().port}/clients/${k}/index.html?t=apptest-dummy-token`);
        await p.eval('new Promise(function (r) { setTimeout(r, 3200); })');
        const r = await p.eval(`(function () { var w = document.getElementById('cv2-wc'); if (!w) return null; var e = w.getBoundingClientRect().right - 8;
          return [].slice.call(w.querySelectorAll('h2,.rows .k,.rows .v,.rows b,p,button')).filter(function (x) { var b = x.getBoundingClientRect(); return b.right > e || x.scrollWidth > x.clientWidth + 2 && getComputedStyle(x).display !== 'inline'; }).map(function (x) { return x.innerText.slice(0, 50); }); })()`);
        const ok = r && !r.length; ok ? pass++ : fail++;
        console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${k} ${width}px${r === null ? ' (no card shown)' : ''}${ok ? '' : ' ' + JSON.stringify(r)}`);
        if (shots && width === 390) { fs.mkdirSync(shots, { recursive: true }); await p.eval(`(function () { var w = document.getElementById('cv2-wc'); if (w) window.scrollTo(0, w.getBoundingClientRect().top + scrollY - 70); return 1; })()`); await p.eval('new Promise(function (r) { setTimeout(r, 1500); })');
          const s = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, k + '.png'), Buffer.from(s.data, 'base64')); }
      }
    } finally { close(); }
  }
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
});
