// PHONE TOUCH (Omar 2026-12-30: zooms when tapped fast, "goes out of touch"). Headless Chrome posing as an iPhone, fake backend.
// The app keeps one size, fast taps add a food once, and only the food list scrolls while Log food is open.
// usage: node tests/touch.test.js
const fs = require('fs'), path = require('path'), http = require('http');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..');
const INIT = fs.readFileSync(path.join(__dirname, 'food_client.test.js'), 'utf8').match(/const INIT = String\.raw`([\s\S]*?)`;/)[1] +
  `;(function(){var v=visualViewport;window.__kb=0;window.__sc=1;Object.defineProperty(v,'height',{get:function(){return (innerHeight-__kb)/__sc}});Object.defineProperty(v,'scale',{get:function(){return __sc}})})();`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});
srv.listen(0, '127.0.0.1', async () => {
  let ok = 0, bad = 0; const t = (n, v, d) => { v ? ok++ : bad++; console.log((v ? '  ok   ' : '  FAIL ') + n + (v ? '' : '  -> ' + JSON.stringify(d))); };
  const { c, close } = await launch(); const p = new Page(c); await p.init(); await p.addInit(INIT);
  await c.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const w = (ms) => p.eval(`new Promise(function(r){setTimeout(r,${ms})})`);
  const swipe = async (y, d) => { await c.send('Input.synthesizeScrollGesture', { x: 120, y, yDistance: d, gestureSourceType: 'touch', speed: 1200 }); await w(400); };
  const pageY = () => p.eval(`document.scrollingElement.scrollTop`), listY = () => p.eval(`document.getElementById('lif-res').scrollTop`);
  const rect = () => p.eval(`(function(){var r=document.getElementById('lif-sh').getBoundingClientRect();return r.top+'/'+r.height})()`);
  const pinch = `(function(){var e=new Event('gesturestart',{bubbles:true,cancelable:true});document.body.dispatchEvent(e);return e.defaultPrevented})()`;
  try {
    await p.goto(`http://127.0.0.1:${srv.address().port}/clients/omar/index.html?t=apptest-dummy-token`); await w(2500);
    t('fast taps never count as double-tap zoom', await p.eval(`getComputedStyle(document.documentElement).touchAction`) === 'manipulation');
    t('iPhone: tapping a small box does not zoom in', /maximum-scale=1/.test(await p.eval(`document.querySelector('meta[name=viewport]').content`)));
    t('pinch does not zoom the app', await p.eval(pinch) === true);
    t('already zoomed: pinching back out still works', await p.eval(`__sc=1.5;var z=${pinch};__sc=1;z`) === false);
    await p.eval(`document.querySelector('#cv2-nav [data-id="nutrition"]').click();1`); await w(800);
    await p.eval(`document.getElementById('lif-add').click();1`); await w(900);
    const r0 = await rect();
    await p.eval(`__sc=1.6;visualViewport.dispatchEvent(new Event('resize'));1`); await w(100);
    t('a zoomed page does not resize the sheet', await rect() === r0, [r0, await rect()]);
    await p.eval(`__sc=1;__kb=336;visualViewport.dispatchEvent(new Event('resize'));var e=document.getElementById('lif-q');e.value='eggs';e.dispatchEvent(new Event('input'));1`); await w(500);
    t('keyboard open: the sheet ends above it and its top does not jump', await p.eval(`(function(){var r=document.getElementById('lif-sh').getBoundingClientRect();return Math.round(r.bottom)<=innerHeight-336&&r.top===${r0.split('/')[0]}})()`), await rect());
    await p.eval(`__kb=0;visualViewport.dispatchEvent(new Event('resize'));1`); await w(200);
    const n0 = await p.eval(`document.querySelectorAll('#lif-box .lif-rm').length`);
    const pt = await p.eval(`(function(){var r=document.querySelector('.lif-plus').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    for (let i = 0; i < 4; i++) { await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] }); await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
    await w(300); const n1 = await p.eval(`document.querySelectorAll('#lif-box .lif-rm').length`);
    t('four fast taps on + add the food once', n1 - n0 === 1, n1 - n0);
    const y = await pageY();
    await swipe(130, -300); await swipe(740, -300); t('dragging the header or the Undo bar does not move the page behind', await pageY() === y, await pageY() - y);
    await swipe(500, -400); t('the food list scrolls', await listY() > 100, await listY());
    await swipe(300, 1200); await swipe(300, 600); await w(300); t('pulling down past the top closes the pop-up, the page behind stays put', await pageY() === y && await p.eval(`!document.getElementById('lif-bd')`), await pageY() - y);
    await swipe(600, -300);
    t('sheet closed: the page scrolls again', await pageY() > y, await pageY() - y);
  } catch (e) { bad++; console.log('  FAIL crashed ' + e.message); }
  close(); srv.close(); console.log(`\n${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
});
