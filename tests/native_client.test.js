// APP FEEL (Omar 2026-12-30: "It needs to behave like a normal app. That's your baseline"). Headless Chrome with real touch
// gestures, fake backend. usage: node tests/native_client.test.js [shots-dir]
const fs = require('fs'), path = require('path'), http = require('http');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..'), SHOTS = process.argv[2];
// the food test's fake backend, minus its stand-in for confirm: this test is about the real one
const INIT = fs.readFileSync(path.join(__dirname, 'food_client.test.js'), 'utf8').match(/const INIT = String\.raw`([\s\S]*?)`;/)[1].replace(/window\.confirm = function[^\n]*\n/, '\n');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});
const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36';
srv.listen(0, '127.0.0.1', async () => {
  let ok = 0, bad = 0; const t = (n, v, d) => { v ? ok++ : bad++; console.log((v ? '  ok   ' : '  FAIL ') + n + (v ? '' : '  -> ' + JSON.stringify(d))); };
  const { c, close } = await launch(); const p = new Page(c); await p.init(); await p.addInit(INIT);
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const ev = (s) => p.eval(s), w = (ms) => ev(`new Promise(function(r){setTimeout(r,${ms})})`);
  const shot = async (n) => { if (!SHOTS) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); };
  const T = (type, pts) => c.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const drag = async (y0, y1, ms = 12) => { await T('touchStart', [{ x: 150, y: y0 }]); for (let i = 1; i <= 12; i++) { await T('touchMove', [{ x: 150, y: y0 + (y1 - y0) * i / 12 }]); await w(ms); } await T('touchEnd', []); await w(550); };
  const tap = async (sel) => { const q = await ev(`(function(){var e=${sel.startsWith('(') ? sel : `document.querySelector(${JSON.stringify(sel)})`};if(!e)return null;e.scrollIntoView({block:'center',behavior:'instant'});var r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`); if (!q) throw new Error('not found: ' + sel); await w(60); await T('touchStart', [q]); await T('touchEnd', []); await w(450); };
  const has = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)})`), Y = () => ev(`Math.round(window.scrollY)`);
  const nav = async (id) => { await tap(`#cv2-nav [data-id="${id}"]`); await w(400); };
  const byText = (scope, re) => `([].find.call(document.querySelectorAll('${scope}'),function(e){return ${re}.test(e.innerText)&&e.getClientRects().length}))`;
  const load = async (ua, k = 'karim') => { await c.send('Emulation.setUserAgentOverride', { userAgent: ua }); await p.goto(`http://127.0.0.1:${srv.address().port}/clients/${k}/index.html?t=apptest-dummy-token`); await w(3000);
    await ev(`(function(){var n=[].find.call(document.querySelectorAll('.lic-bd,.lip-ask,.lia-ask,.lis-bd'),function(){return 1});if(n)n.remove()})();window.__dlg=0;1`); };
  let native = 0; if (c.ws) c.ws.addEventListener && c.ws.addEventListener('message', (m) => { if (/javascriptDialogOpening/.test(String(m.data))) { native++; c.send('Page.handleJavaScriptDialog', { accept: false }); } });
  try {
    await load(IOS);
    console.log('basics');
    t('the layer is on', await has('#lin-css'));
    t('text is not selectable, boxes you type in are', await ev(`getComputedStyle(document.querySelector('#cv2-nav button span')).userSelect==='none'&&getComputedStyle(document.querySelector('textarea')).userSelect==='text'`));
    await w(2500); t('nothing covers the tab bar', await ev(`[].every.call(document.querySelectorAll('#cv2-nav button'),function(b){var r=b.getBoundingClientRect();return !r.width||b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})`)); await shot('note');
    await ev(`(function(){var d=document.querySelector('body > div[style*="bottom: 14px"]');if(d)d.click()})();1`);
    console.log('tabs');
    await nav('nutrition'); await ev(`window.scrollTo({top:700,behavior:'instant'});1`); await w(150); const y1 = await Y();
    await nav('training'); t('a tab opened for the first time starts at the top', await Y() === 0, await Y());
    await nav('nutrition'); t('going back to a tab returns to where you were', Math.abs(await Y() - y1) < 3 && y1 > 300, [y1, await Y()]);
    await nav('nutrition'); t('tapping the open tab goes to the top', await Y() === 0, await Y());
    console.log('pop-ups');
    const sheet = async (name, sel, open) => {
      await open(); if (!await has(sel)) return t(name + ' opens', false);
      await w(400); const y = await Y();
      const r = await ev(`(function(){var r=document.querySelector('${sel}').firstElementChild.getBoundingClientRect();return {t:r.top,h:r.height}})()`), top = r.t + 24;
      await drag(top, top + 45, 40); t(name + ': a small pull springs back', await has(sel) && Math.abs(await ev(`document.querySelector('${sel}').firstElementChild.getBoundingClientRect().top`) - r.t) < 2);
      await drag(top + 40, top - 200 < 5 ? 5 : top - 200); t(name + ': the page behind stays still', await Y() === y, [y, await Y()]);
      await drag(top, Math.min(830, top + 320)); t(name + ': swipe down closes it', !await has(sel));
      await w(200);
    };
    await sheet('Log food', '.lif-bd', () => tap('#lif-add'));
    await sheet('Eating out', '.lip-bd', () => tap(byText('#cv2-nutri button', '/Eating out/')));
    await sheet('Swap meal', '.lsw-bd', () => tap(byText('#cv2-nutri .cv2-btn', '/^Swap/')));
    await nav('tracker'); await sheet('Check-in', '.lci-bd', () => tap('#lci-open'));
    await nav('nutrition'); await tap('#lif-add'); await drag(700, 300); const ly = await ev(`document.getElementById('lif-res').scrollTop`);
    t('the list inside a pop-up scrolls', ly > 30, ly);
    await drag(400, 470); t('pulling a scrolled list scrolls it, it does not close', await has('.lif-bd')); await tap('#lif-done');
    console.log('questions');
    await nav('training');
    const start = byText('#section-training button', '/^(Start|Continue|Open|Resume)/i'); await tap(start);
    const fin = byText('#section-training button', '/^Finish workout/'); if (!await ev(`!!${fin}`)) await tap(start);
    await tap(fin); await shot('dialog');
    t('Finish workout asks inside the app, not in a browser pop-up', await has('.lin-bd') && native === 0, native);
    await tap(byText('.lin-b', '/Cancel/')); t('Cancel leaves the workout open', !await has('.lin-bd') && await ev(`!!${fin}`));
    await tap(fin); await ev(`document.querySelector('.lin-b.go').click();1`); await w(500);
    t('yes finishes it, asked once', !await has('.lin-bd') && !await ev(`!!${fin}`) && native === 0, native);
    t('and it was saved', await ev(`Object.keys(localStorage).some(function(k){return /"wc":\\{"ref"/.test(localStorage.getItem(k)||'')})`));
    await ev(`window.alert('Could not process that image.');1`); await w(400); t('messages show in the app too', await has('.lin-bd') && native === 0); await tap(byText('.lin-b', '/OK/'));
    console.log('Android back button');
    await load(DROID); await nav('nutrition'); await tap('#lif-add'); t('Log food is open', await has('.lif-bd'));
    await ev(`history.back();1`); await w(700); t('back closes the pop-up, stays on the tab', !await has('.lif-bd') && await ev(`document.querySelector('#cv2-nav [aria-current="page"]').dataset.id`) === 'nutrition');
    await ev(`history.back();1`); await w(700); t('back again goes Home', await ev(`document.querySelector('#cv2-nav [aria-current="page"]').dataset.id`) === 'cv2home');
    await load(IOS); await nav('nutrition'); t('iPhone history is left alone', await ev(`!(history.state&&history.state.lin)`));
  } catch (e) { bad++; console.log('  FAIL crashed ' + e.message); await shot('crash'); }
  close(); srv.close(); console.log(`\n${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
});
