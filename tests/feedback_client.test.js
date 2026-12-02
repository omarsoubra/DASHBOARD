// COACH VIDEO / VOICE FEEDBACK (feedback-client.js via push-client.js, Omar 2026-11-27) on a REAL client page in
// headless Chrome against a fake backend. Nothing leaves the machine: the API is faked in the page, and every
// *.supabase.co / loom.com request the page makes (the <video> / <audio> files, the Loom embed) is answered by the test
// through the DevTools Fetch domain. The media files are REAL: Chrome's own MediaRecorder makes a short H.264 MP4 and an
// AAC voice note first, so the test proves the page actually loads and plays what the coach dashboard records.
//   Home: "Omar's feedback on your check-in" card with the newest video, week/date/length, "New" dot, playsinline,
//         "Your coach has reviewed your check-in" · playing it -> clientMediaSeen(own id) and the dot goes
//   Coach: "Video feedback" lists all of them (video, voice note, Loom behind a tap) · links that are not coach-media
//          signed URLs / Loom share links are dropped · old + played = not on Home · no media = nothing drawn · no errors
// usage: node tests/feedback_client.test.js [client_key] [--shots dir]
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..');
const KEY = process.argv.slice(2).find((a) => !a.startsWith('--') && !/\//.test(a)) || 'zain_hussein';
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const ID = { v: '11111111-1111-4111-8111-111111111111', a: '22222222-2222-4222-8222-222222222222', l: '33333333-3333-4333-8333-333333333333', x: '44444444-4444-4444-8444-444444444444' };
const SIGN = (id, ext) => `https://abcdefgh.supabase.co/storage/v1/object/sign/coach-media/${KEY}/${id}.${ext}?token=eyJhbGciOiJIUzI1NiJ9.fake.sig`;
function mediaList(scenario) {
  const hAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  if (scenario === 'none') return [];
  if (scenario === 'old') return [{ id: ID.v, kind: 'video', mime: 'video/mp4', url: SIGN(ID.v, 'mp4'), durationSec: 74, week: 2, createdAt: hAgo(24 * 20), seenAt: hAgo(24 * 19), urlExpiresAt: hAgo(-1) }];
  return [
    { id: ID.v, kind: 'video', mime: 'video/mp4', url: SIGN(ID.v, 'mp4'), durationSec: 74, week: 6, checkinTs: hAgo(30), createdAt: hAgo(3), seenAt: null, urlExpiresAt: hAgo(-1) },
    { id: ID.x, kind: 'video', mime: 'video/mp4', url: 'https://evil.example/steal.mp4', durationSec: 10, week: 6, createdAt: hAgo(4), seenAt: null },
    { id: ID.a, kind: 'audio', mime: 'audio/mp4', url: SIGN(ID.a, 'm4a'), durationSec: 41, week: 5, createdAt: hAgo(24 * 8), seenAt: hAgo(24 * 7), urlExpiresAt: hAgo(-1) },
    { id: ID.l, kind: 'loom', mime: null, url: 'https://www.loom.com/share/0123456789abcdef0123456789abcdef', durationSec: null, week: 4, createdAt: hAgo(24 * 15), seenAt: null, urlExpiresAt: null },
  ];
}
const INIT = (scenario) => String.raw`
window.__LI_TEST_CV_CLIENT = true;   // client side is off in production until Omar's second GO
(function () {
  window.__f = { calls: [] };
  var MEDIA = ${JSON.stringify(mediaList(scenario))};
  var real = window.fetch.bind(window);
  window.fetch = function (u, o) {
    u = String((u && u.url) || u);
    if (u.indexOf(location.origin) === 0 || u.charAt(0) === '/' || !/^https?:/.test(u)) return real(u, o);
    var b = {}; try { b = JSON.parse((o && o.body) || '{}'); } catch (e) {}
    __f.calls.push(b);
    var r = b.type === 'clientMediaList' ? { ok: true, media: MEDIA, signedUrlTtlSec: 3600 } : b.type === 'clientMediaSeen' ? { ok: true, updated: 1 }
      : b.type === 'clientWeekGet' ? { ok: true, week: { from: '2026-11-17', to: '2026-11-23' }, sessions: 0, prs: [], mealDays: 0, feedback: [] }
      : b.type === 'healthSelfStatus' ? { ok: true, connected: false, days: [] } : { ok: true };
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
// Real media made by Chrome's MediaRecorder (what the coach dashboard records): an H.264 MP4 and an AAC voice note.
const MAKE_MEDIA = `(async function () {
  async function rec(stream, type, ms) {
    var r = new MediaRecorder(stream, { mimeType: type }), ch = [], done = new Promise(function (res) { r.onstop = res; });
    r.ondataavailable = function (e) { if (e.data.size) ch.push(e.data); }; r.start(250);
    await new Promise(function (res) { setTimeout(res, ms); }); r.stop(); await done;
    stream.getTracks().forEach(function (t) { t.stop(); });
    var b = new Blob(ch), bytes = new Uint8Array(await b.arrayBuffer()), s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { type: r.mimeType, b64: btoa(s) };
  }
  var cv = document.createElement('canvas'); cv.width = 320; cv.height = 240; var g = cv.getContext('2d'), n = 0;
  var iv = setInterval(function () { g.fillStyle = 'hsl(' + (n++ * 12) + ',70%,50%)'; g.fillRect(0, 0, 320, 240); }, 40);
  var v = await rec(cv.captureStream(25), 'video/mp4;codecs=avc1.42E01E', 1500); clearInterval(iv);
  var ac = new AudioContext(), osc = ac.createOscillator(), dst = ac.createMediaStreamDestination(); osc.connect(dst); osc.start();
  var a = await rec(dst.stream, 'audio/mp4;codecs=mp4a.40.2', 1200);   // AAC: plain 'audio/mp4' gives Opus in Chrome osc.stop();
  return { video: v, audio: a };
})()`;
let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? '  -- ' + JSON.stringify(d).slice(0, 400) : '')); } };
(async () => {
  const srv = await serve(); const base = `http://127.0.0.1:${srv.address().port}`;
  let MEDIA_BYTES;
  { const { c, close } = await launch(['--autoplay-policy=no-user-gesture-required']); const p = new Page(c); await p.init(); await p.goto(base + '/feedback-client.js');
    MEDIA_BYTES = await p.eval(MAKE_MEDIA); close(); }
  console.log('media made by Chrome MediaRecorder: ' + MEDIA_BYTES.video.type + ' (' + Math.round(MEDIA_BYTES.video.b64.length * 0.75 / 1024) + ' KB), ' + MEDIA_BYTES.audio.type);
  for (const scenario of ['new', 'old', 'none']) {
    const { c, close } = await launch(['--autoplay-policy=no-user-gesture-required']); const page = new Page(c); await page.init(); await page.addInit(INIT(scenario));
    const net = [];
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*supabase.co*' }, { urlPattern: '*loom.com*' }, { urlPattern: '*evil.example*' }] });
    c.on((m, p) => {
      if (m !== 'Fetch.requestPaused') return;
      net.push(p.request.url);
      const u = p.request.url, f = (type, b64) => c.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: b64 }).catch(() => {});
      if (/\/object\/sign\/coach-media\/.*\.mp4\?/.test(u)) return f('video/mp4', MEDIA_BYTES.video.b64);
      if (/\/object\/sign\/coach-media\/.*\.m4a\?/.test(u)) return f('audio/mp4', MEDIA_BYTES.audio.b64);
      if (/^https:\/\/www\.loom\.com\/embed\//.test(u)) return f('text/html', Buffer.from('<!doctype html><title>loom</title><p>loom player</p>').toString('base64'));
      c.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    });
    const wait = (ms) => page.eval(`new Promise(function (r) { setTimeout(r, ${ms}); })`);
    const q = (sel) => page.eval(`(function () { var e = document.querySelector(${JSON.stringify(sel)}); return e ? e.innerText : null; })()`);
    const shot = async (name) => { if (!shots) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name), Buffer.from(r.data, 'base64')); };
    const calls = (ty) => page.eval(`__f.calls.filter(function (x) { return x.type === ${JSON.stringify(ty)}; })`);
    try {
      console.log('\ncoach feedback (' + KEY + ', ' + scenario + ')');
      await page.goto(`${base}/clients/${KEY}/index.html?t=apptest-dummy-token`); await wait(2600);
      const lists = await calls('clientMediaList');
      t(scenario + ': clientMediaList called once, with this client\'s own key + login only', lists.length === 1 && lists[0].storageKey === KEY && !!lists[0].token && !('client' in lists[0]), lists);
      t(scenario + ': feedback-client.js loaded by push-client.js', await page.eval(`!!window.LockedInFeedback && !!document.querySelector('script[src$="feedback-client.js"]')`));
      const home = await q('#lifb-home');
      if (scenario === 'new') {
        t('Home: "Omar\'s feedback on your check-in" card', /feedback on your check-in/.test(home || '') && /Omar/.test(home || ''), home);
        t('...with Video · date · week 6 · 1:14', /Video · \w{3},? \d{1,2} \w{3} · week 6 · 1:14/.test(home || ''), home);
        t('...a "New" dot', /New/.test(home || '') && (await page.eval(`!!document.querySelector('#lifb-home .lifb-new')`)));
        t('...and "Your coach has reviewed your check-in"', /Your coach has reviewed your check-in/.test(home || ''));
        t('the card sits on Home, right above the coach card', await page.eval(`(function(){ var c = document.getElementById('lifb-home'); return !!c && !!c.closest('#cv2-cv2home-page') && c.nextElementSibling && c.nextElementSibling.classList.contains('cv2-coachcard'); })()`));
        const v = await page.eval(`(function(){ var v = document.querySelector('#lifb-home video'); if (!v) return null; var s = v.querySelector('source'); return { pi: v.hasAttribute('playsinline'), wpi: v.hasAttribute('webkit-playsinline'), controls: v.hasAttribute('controls'), type: s && s.type, src: s && s.src }; })()`);
        t('player: <video controls playsinline> with an MP4 source (iPhone plays it in the page)', v && v.pi && v.wpi && v.controls && v.type === 'video/mp4' && /object\/sign\/coach-media/.test(v.src), v);
        await page.eval(`document.getElementById('lifb-home').scrollIntoView({ block: 'center' }); 1`);
        const meta = await page.eval(`new Promise(function (res) { var v = document.querySelector('#lifb-home video'); if (v.readyState >= 1) return res({ rs: v.readyState, d: v.duration, w: v.videoWidth }); v.addEventListener('loadedmetadata', function () { res({ rs: v.readyState, d: v.duration, w: v.videoWidth }); }); v.addEventListener('error', function () { res({ err: v.error && v.error.code }); }); setTimeout(function () { res({ timeout: v.readyState }); }, 5000); })`);
        t('the recorded MP4 really loads in the player (' + JSON.stringify(meta) + ')', meta && meta.rs >= 1 && meta.w === 320 && meta.d > 1, meta);
        await shot('1_home_feedback.png');
        t('nothing marked seen before it is played', (await calls('clientMediaSeen')).length === 0);
        const played = await page.eval(`(function () { var v = document.querySelector('#lifb-home video'); v.muted = true; return v.play().then(function () { return true; }, function (e) { return String(e); }); })()`);
        await wait(600);
        const seen = await calls('clientMediaSeen');
        t('pressing play marks it seen: one clientMediaSeen with its id and the client\'s own key', played === true && seen.length === 1 && seen[0].id === ID.v && seen[0].storageKey === KEY, { played, seen });
        t('...and the "New" dot goes', !(await page.eval(`!!document.querySelector('#lifb-home .lifb-new')`)));
        t('the video keeps playing (card not redrawn)', await page.eval(`(function(){ var v = document.querySelector('#lifb-home video'); return !!v && !v.paused; })()`));
        await page.eval(`document.querySelector('#lifb-home video').pause(); 1`);
        t('a link that is not a coach-media signed URL is never used', !(await page.eval(`document.documentElement.innerHTML.indexOf('evil.example') >= 0`)) && !net.some((u) => /evil\.example/.test(u)), net);
        await page.eval(`window.cv2Go('cv2coach'); 1`); await wait(900);
        const coach = await q('#lifb-coach');
        t('Coach tab: "Video feedback" with all 3 (video, voice note, Loom), newest first', /Video feedback/.test(coach || '') && (await page.eval(`document.querySelectorAll('#lifb-coach .lifb-item').length`)) === 3 &&
          /Video · [\s\S]*week 6[\s\S]*Voice note · [\s\S]*week 5 · 0:41[\s\S]*Video · [\s\S]*week 4/.test(coach || ''), coach);
        t('...placed right under "Latest feedback"', await page.eval(`(function(){ var c = document.getElementById('lifb-coach'), p = c && c.previousElementSibling; return !!p && /Latest feedback/.test(p.textContent); })()`));
        const au = await page.eval(`new Promise(function (res) { var a = document.querySelector('#lifb-coach audio'); if (!a) return res(null); a.preload = 'auto'; a.load(); a.addEventListener('loadedmetadata', function () { res({ d: a.duration, type: a.querySelector('source').type }); }); a.addEventListener('error', function () { res({ err: 1 }); }); setTimeout(function () { res({ timeout: a.readyState }); }, 5000); })`);
        t('voice note: an <audio> player that loads the recorded AAC voice note (' + JSON.stringify(au) + ')', au && au.type === 'audio/mp4' && au.d > 0.2, au);
        t('the played video has no "New" dot here; the unplayed Loom does', (await page.eval(`document.querySelectorAll('#lifb-coach .lifb-new').length`)) === 1 && (await page.eval(`!!document.querySelector('#lifb-coach .lifb-new[data-id="${ID.l}"]')`)));
        await page.eval(`document.querySelector('#lifb-coach .lifb-play').click(); 1`); await wait(800);
        const ifr = await page.eval(`(function(){ var f = document.querySelector('#lifb-coach .lifb-loom iframe'); return f ? f.src : null; })()`);
        t('Loom: tap Play -> the Loom player for that video', ifr === 'https://www.loom.com/embed/0123456789abcdef0123456789abcdef?autoplay=1', ifr);
        const seen2 = await calls('clientMediaSeen');
        t('...and the Loom is marked seen', seen2.length === 2 && seen2[1].id === ID.l && !(await page.eval(`!!document.querySelector('#lifb-coach .lifb-new')`)), seen2);
        await page.eval(`document.getElementById('lifb-coach').scrollIntoView({ block: 'start' }); 1`); await wait(200); await shot('2_coach_video_feedback.png');
        t('only supabase storage + loom embed requests left the page (all answered locally)', net.every((u) => /^https:\/\/abcdefgh\.supabase\.co\/storage\/v1\/object\/sign\/coach-media\//.test(u) || /^https:\/\/www\.loom\.com\/embed\//.test(u)), net);
      } else if (scenario === 'old') {
        t('old (20 days) + already played: no Home card', home === null, home);
        await page.eval(`window.cv2Go('cv2coach'); 1`); await wait(900);
        t('...but it is still in the Coach tab, without a "New" dot', (await page.eval(`document.querySelectorAll('#lifb-coach .lifb-item').length`)) === 1 && !(await page.eval(`!!document.querySelector('#lifb-coach .lifb-new')`)));
      } else {
        t('no media: no Home card', home === null);
        await page.eval(`window.cv2Go('cv2coach'); 1`); await wait(900);
        t('no media: no Coach card', !(await page.eval(`!!document.getElementById('lifb-coach')`)));
        t('no media: no media requests at all', net.length === 0, net);
      }
      const errs = page.errors.filter((x) => !/Failed to load resource|favicon|service ?worker|disabled in test|net::ERR/i.test(x));
      t(scenario + ': no script errors', errs.length === 0, errs);
    } finally { close(); }
  }
  srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
