// COACH MEDIA recorder (coach_dashboard.html <script id="coach-media-js">, Omar 2026-11-27) in headless Chrome with a
// synthetic camera + microphone (canvas + tone; Chrome's real MediaRecorder and encoders). The real script block is lifted out of coach_dashboard.html and mounted on a bare
// local page with a fake coachFetch; the signed upload URL points at this test's own local server, so the real upload
// (XHR PUT + progress) happens, but nothing leaves the machine. Never opens the real dashboard or the real backend.
//   record video -> live preview + timer -> Stop -> preview -> Re-record -> Send: upload URL asked with the right
//   type/size, file PUT with progress to 100 %, then saved with path / length / check-in / week · the file is a real MP4
//   with H.264 video + AAC audio (what iPhone Safari plays) · voice note = AAC in MP4 · Loom link checked · upload a
//   file (MP4 ok, a text file refused) · list shows Played / Not played yet · Delete asks first, then deletes ·
//   closing the review mid-recording turns the camera off
// usage: node tests/coach_media_ui.test.js
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..');
const DASH = fs.readFileSync(path.join(ROOT, 'coach_dashboard.html'), 'utf8');
const m = /<script id="coach-media-js">([\s\S]*?)<\/script>/.exec(DASH);
if (!m) throw new Error('coach-media-js block not found in coach_dashboard.html');
const CM_JS = m[1];
const UPLOADS = [];
const PAGE = (port) => `<!doctype html><meta charset="utf-8"><title>coach media harness</title>
<style>:root{--v2-ws:#f4f5f7;--v2-line:#e3e5ea;--v2-line2:#eef0f3;--v2-ink:#15161c;--v2-muted:#7a7e8c;--v2-red:#d0423b;--v2-amber:#b7790f;--v2-accent-ink:#00845b}
body{font-family:Inter,system-ui,sans-serif;width:380px;padding:12px}.v2-btn{border:1px solid #ccc;background:#fff;border-radius:6px;padding:4px 8px;font-size:12px}.v2-btn.primary{background:#15161c;color:#fff}.v2-chip{font-size:11px;padding:2px 6px;border-radius:9px;background:#eee}</style>
<div id="side"></div>
<script>
  window.__cm = { calls: [], streams: [] };
  // Headless Chrome on macOS never answers getUserMedia (even with its fake-device flags), so the camera and mic are a
  // synthetic stream: a moving canvas + a tone. Everything after that (MediaRecorder, encoders, upload) is real.
  function fakeStream(c) {
    var tracks = [];
    if (c && c.video) { var cv = document.createElement('canvas'); cv.width = 640; cv.height = 360; var g = cv.getContext('2d'), n = 0;
      var iv = setInterval(function () { n++; g.fillStyle = c.color || __cm.camColor || 'hsl(' + (n * 9) + ',60%,45%)'; g.fillRect(0, 0, 640, 360); g.fillStyle = 'rgba(255,255,255,' + (n % 2 ? .02 : .04) + ')'; g.fillRect(0, 0, 4, 4); }, 40);
      var vt = cv.captureStream(25).getVideoTracks()[0]; vt.addEventListener('ended', function () { clearInterval(iv); }); tracks.push(vt); }
    if (c && c.audio) { var ac = new AudioContext(), osc = ac.createOscillator(), dst = ac.createMediaStreamDestination(); osc.connect(dst); osc.start(); tracks.push(dst.stream.getAudioTracks()[0]); }
    var s = new MediaStream(tracks); __cm.streams.push(s); return new Promise(function (res) { setTimeout(function () { res(s); }, __cm.delay || 0); });
  }
  navigator.mediaDevices.getUserMedia = fakeStream;
  navigator.mediaDevices.getDisplayMedia = function (c) { __cm.display = c; return fakeStream({ video: true, color: '#0000ff' }); };
  // a recorder that never writes anything (what Chrome's MP4 encoder does on a very large screen): __cm.dead = how many
  (function () { var Real = window.MediaRecorder; function Fake(stream, opts) { var r = new Real(stream, opts); if (__cm.dead > 0 && !/webm/.test((opts && opts.mimeType) || '')) { __cm.dead--; __cm.deadMade = (__cm.deadMade || 0) + 1; r.start = function () {}; } return r; }
    Fake.isTypeSupported = function (t) { return Real.isTypeSupported(t); }; Fake.prototype = Real.prototype; window.MediaRecorder = Fake; })();
  window.COACH = { clients: [{ storageKey: 'priya_n', displayName: 'Priya Nair' }] };
  var media = [{ id: '0f0f0f0f-0000-4000-8000-000000000001', kind: 'video', durationSec: 95, week: 5, createdAt: '2026-11-20T09:00:00Z', seenAt: '2026-11-20T18:00:00Z', url: '/none.mp4' }];
  window.coachFetch = function (type, body) {
    __cm.calls.push(Object.assign({ type: type }, body));
    var r = { ok: true };
    if (type === 'coachMediaList') r = { ok: true, media: media.slice() };
    if (type === 'coachMediaUploadUrl') r = { ok: true, path: 'priya_n/' + (crypto.randomUUID()) + (body.kind === 'audio' ? '.m4a' : '.mp4'), uploadUrl: 'http://127.0.0.1:${port}/upload?token=x' };
    if (type === 'coachMediaCreate') { var it = { id: crypto.randomUUID(), kind: body.kind, durationSec: body.durationSec, week: body.week, createdAt: new Date().toISOString(), seenAt: null, url: body.url || '/none' }; media.unshift(it); r = { ok: true, media: it }; }
    if (type === 'coachMediaDelete') { media = media.filter(function (x) { return x.id !== body.id; }); }
    return new Promise(function (res) { setTimeout(function () { res(r); }, 20); });
  };
  window.confirm = function (q) { __cm.confirm = q; return __cm.confirmAnswer; };
</script>
<script>${CM_JS}</script>
<script>window.mount = function () { var s = document.getElementById('side'); s.innerHTML = ''; s.appendChild(CoachMedia.section('priya_n', '2026-11-26T08:00:00.000Z', '6')); };</script>`;
function serve() {
  let port;
  const srv = http.createServer((req, res) => {
    if (req.method === 'PUT' && req.url.startsWith('/upload')) {
      const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => { UPLOADS.push({ type: req.headers['content-type'], upsert: req.headers['x-upsert'], body: Buffer.concat(parts) }); res.writeHead(200, { 'Access-Control-Allow-Origin': '*' }); res.end('{}'); });
      return;
    }
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PUT', 'Access-Control-Allow-Headers': 'content-type,x-upsert' }); return res.end(); }
    if (req.url.startsWith('/harness')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(PAGE(port)); }
    res.writeHead(404); res.end();
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => { port = srv.address().port; r(srv); }));
}
let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -- ' + JSON.stringify(d).slice(0, 400) : '')); } };
(async () => {
  const srv = await serve(); const base = `http://127.0.0.1:${srv.address().port}`;
  const { c, close } = await launch(['--autoplay-policy=no-user-gesture-required']);
  const page = new Page(c); await page.init();
  const ev = (x) => page.eval(x), wait = (ms) => ev(`new Promise(function (r) { setTimeout(r, ${ms}); })`);
  const txt = (sel) => ev(`(function(){ var e = document.querySelector(${JSON.stringify(sel)}); return e ? e.innerText : null; })()`);
  const click = (sel) => ev(`(function(){ var e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
  const calls = (ty) => ev(`__cm.calls.filter(function (x) { return x.type === ${JSON.stringify(ty)}; })`);
  const setFile = async (file) => {
    const doc = await c.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await c.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '[data-cm-file]' });
    await c.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-ui-'));
  try {
    await page.goto(base + '/harness'); await ev(`mount(); 1`); await wait(300);
    console.log('coach media recorder');
    const sec = await txt('.sec-media');
    t('section: "Video or voice reply · lands in Priya\'s app" with the five ways to send', /Video or voice reply/.test(sec) && /lands in Priya's app/.test(sec) && ['Record video', 'Record screen + face', 'Record voice note', 'Upload video', 'Paste Loom link'].every((x) => sec.includes(x)), sec);
    t('loads what Priya already has (coachMediaList for her)', (await calls('coachMediaList')).length === 1 && (await calls('coachMediaList'))[0].client === 'priya_n');
    t('list: "Sent to Priya" with the old video, week 5, 1:35, Played', /Sent to Priya[\s\S]*Video[\s\S]*week 5 · 1:35[\s\S]*Played/i.test(await txt('.cm-list')), await txt('.cm-list'));
    const picked = await ev(`({ v: CoachMedia.pickType('video'), a: CoachMedia.pickType('audio') })`);
    t('Chrome records MP4: H.264 + AAC video, AAC voice notes', picked.v === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' && picked.a === 'audio/mp4;codecs=mp4a.40.2', picked);

    // ── record a video, re-record, send ──
    await click('[data-cm="video"]'); await wait(2300);
    t('recording: live camera preview + running timer out of 5:00', (await ev(`(function(){ var v = document.querySelector('.cm-live'); return !!v && !!v.srcObject && v.srcObject.getVideoTracks().length === 1; })()`)) && /0:0[2-3] \/ 5:00/.test(await txt('.cm-time')), await txt('.cm-time'));
    t('no WebM warning (MP4 is being recorded)', !/WebM/.test(await txt('.sec-media')));
    await click('[data-cm-stop]'); await wait(700);
    t('Stop: preview player + "Recorded 0:02" + Send / Re-record / Cancel', (await ev(`!!document.querySelector('.cm-prev') && document.querySelector('.cm-prev').tagName === 'VIDEO'`)) && /Recorded 0:0[2-3]/.test(await txt('.cm-bar')) && /Send to Priya/.test(await txt('.cm-bar')) && /Re-record/.test(await txt('.cm-bar')), await txt('.cm-bar'));
    t('camera off once stopped', await ev(`__cm.streams.every(function (s) { return s.getTracks().every(function (t) { return t.readyState === 'ended'; }); })`));
    const nStreams = await ev(`__cm.streams.length`);
    await click('[data-cm-again]'); await wait(1300);
    t('Re-record starts a new recording (new camera stream, timer running)', (await ev(`__cm.streams.length`)) === nStreams + 1 && !!(await ev(`!!document.querySelector('.cm-live') && !!document.querySelector('[data-cm-stop]')`)) && /0:0[1-2] \/ 5:00/.test(await txt('.cm-time') || ''), await txt('.cm-time'));
    await click('[data-cm-stop]'); await wait(700);
    t('...and gives a new preview', /Recorded 0:0[1-2]/.test(await txt('.cm-bar') || '') && (await ev(`!!document.querySelector('.cm-prev')`)), await txt('.cm-bar'));
    await click('[data-cm-send]'); await wait(1500);
    const uu = await calls('coachMediaUploadUrl');
    t('Send: asks for an upload URL for Priya, video/mp4, real size', uu.length === 1 && uu[0].client === 'priya_n' && uu[0].kind === 'video' && uu[0].mime === 'video/mp4' && uu[0].bytes > 1000, uu);
    t('the file is PUT to the signed upload URL as video/mp4 (no overwrite)', UPLOADS.length === 1 && UPLOADS[0].type === 'video/mp4' && UPLOADS[0].upsert === 'false' && UPLOADS[0].body.length === uu[0].bytes, UPLOADS.map((u) => [u.type, u.body.length]));
    const vb = UPLOADS[0].body;
    t('it is a real MP4 with H.264 video and AAC audio (plays on iPhone Safari)', vb.slice(4, 8).toString() === 'ftyp' && vb.includes('avc1') && vb.includes('mp4a') && !vb.includes('Opus'), vb.slice(0, 12).toString('hex'));
    t('upload progress shown, ends at 100%', /100%/.test((await txt('.sec-media')) || '') || (await ev(`!!document.querySelector('.cm-work') && /Sent\\./.test(document.querySelector('.cm-work').innerText)`)));
    const cr = await calls('coachMediaCreate');
    t('saved with the uploaded path, length, check-in and week', cr.length === 1 && /^priya_n\/[0-9a-f-]{36}\.mp4$/.test(cr[0].path) && cr[0].durationSec >= 1 && cr[0].durationSec <= 2 && cr[0].checkinTs === '2026-11-26T08:00:00.000Z' && cr[0].week === '6' && cr[0].mime === 'video/mp4', cr);
    t('"Sent. Priya will see it on the Home screen of the app."', /Sent\. Priya will see it on the Home screen/.test(await txt('.cm-work')), await txt('.cm-work'));
    t('the list refreshes: new video on top, Not played yet', /Sent to Priya[\s\S]*Video[\s\S]*Not played yet[\s\S]*Video[\s\S]*Played/i.test(await txt('.cm-list')), await txt('.cm-list'));

    // ── voice note ──
    await click('[data-cm="audio"]'); await wait(1500); await click('[data-cm-stop]'); await wait(600);
    t('voice note: audio preview', await ev(`!!document.querySelector('.cm-prev') && document.querySelector('.cm-prev').tagName === 'AUDIO'`));
    await click('[data-cm-send]'); await wait(1200);
    const ab = UPLOADS[1] && UPLOADS[1].body;
    t('voice note uploaded as audio/mp4 with AAC inside (not Opus)', UPLOADS.length === 2 && UPLOADS[1].type === 'audio/mp4' && ab.slice(4, 8).toString() === 'ftyp' && ab.includes('mp4a') && !ab.includes('Opus'), UPLOADS[1] && UPLOADS[1].type);
    t('...and saved as kind audio', (await calls('coachMediaCreate'))[1].kind === 'audio');

    // ── Loom ──
    await click('[data-cm="loom"]');
    await ev(`document.querySelector('[data-cm-loom-in]').value = 'https://evil.example/share/abc'; 1`); await click('[data-cm-loom-send]'); await wait(100);
    t('Loom: a non-Loom link is refused with a plain message', /doesn't look like a Loom share link/.test(await txt('.cm-work')) && (await calls('coachMediaCreate')).length === 2);
    await ev(`document.querySelector('[data-cm-loom-in]').value = 'https://www.loom.com/share/0123456789abcdef0123456789abcdef'; 1`); await click('[data-cm-loom-send]'); await wait(300);
    const lc = (await calls('coachMediaCreate'))[2];
    t('Loom: a share link is saved (kind loom, with the check-in)', lc && lc.kind === 'loom' && lc.url === 'https://www.loom.com/share/0123456789abcdef0123456789abcdef' && lc.checkinTs === '2026-11-26T08:00:00.000Z', lc);

    // ── upload a file ──
    const bad = path.join(tmp, 'notes.txt'); fs.writeFileSync(bad, 'hello');
    await setFile(bad); await wait(300);
    t('Upload: a text file is refused', /isn't a video or audio file/.test(await txt('.cm-work')), await txt('.cm-work'));
    const good = path.join(tmp, 'feedback.mp4'); fs.writeFileSync(good, vb);
    await setFile(good); await wait(800);
    t('Upload: an MP4 shows a preview with its name and Send', /feedback\.mp4/.test(await txt('.cm-bar') || '') && /Send to Priya/.test(await txt('.cm-bar') || '') && /Pick another/.test(await txt('.cm-bar') || ''), await txt('.cm-bar'));
    await click('[data-cm-send]'); await wait(1000);
    t('...and uploads it as video/mp4', UPLOADS.length === 3 && UPLOADS[2].type === 'video/mp4' && UPLOADS[2].body.equals(vb));

    // ── delete ──
    const n0 = await ev(`document.querySelectorAll('.cm-item').length`);
    await ev(`__cm.confirmAnswer = false; 1`); await click('.cm-item [data-cm-del]'); await wait(200);
    t('Delete asks first ("...removed for good"); No keeps it', /won't see it any more, and the file is removed for good/.test(await ev(`__cm.confirm || ''`)) && (await calls('coachMediaDelete')).length === 0 && (await ev(`document.querySelectorAll('.cm-item').length`)) === n0);
    await ev(`__cm.confirmAnswer = true; 1`); await click('.cm-item [data-cm-del]'); await wait(300);
    const del = await calls('coachMediaDelete');
    t('Yes: coachMediaDelete with that id, and it leaves the list', del.length === 1 && /^[0-9a-f-]{36}$/.test(del[0].id) && (await ev(`document.querySelectorAll('.cm-item').length`)) === n0 - 1, del);

    // ── closing the review mid-recording ──
    await click('[data-cm="video"]'); await wait(1200);
    t('recording again (camera on)', await ev(`__cm.streams[__cm.streams.length - 1].getVideoTracks()[0].readyState === 'live'`));
    await ev(`document.getElementById('side').innerHTML = ''; 1`); await wait(600);
    t('review closed mid-recording: the camera and mic are turned off', await ev(`__cm.streams.every(function (s) { return s.getTracks().every(function (t) { return t.readyState === 'ended'; }); })`));
    t('nothing extra was uploaded or saved', UPLOADS.length === 3 && (await calls('coachMediaCreate')).length === 4);
    // ── 2026-12-03 "it stays on 0:00": slow camera, big recorder, scaled-down screen, a recorder that writes nothing ──
    await ev(`mount(); __cm.delay = 1500; 1`); await click('[data-cm="video"]'); await wait(400);
    t('camera not live yet: "Starting…" (no 0:00 timer), Stop disabled, large centred recorder', /Starting/.test(await txt('.cm-time')) && !/0:00/.test(await txt('.cm-time')) && (await ev(`document.querySelector('[data-cm-stop]').disabled && document.querySelector('.cm-panel').classList.contains('is-big') && getComputedStyle(document.querySelector('.cm-panel')).position === 'fixed'`)), await txt('.cm-bar'));
    await wait(2600);
    t('camera live: the timer runs and Stop works', /0:0[1-2] \/ 5:00/.test(await txt('.cm-time')) && (await ev(`!document.querySelector('[data-cm-stop]').disabled && document.querySelector('.cm-time').classList.contains('is-rec')`)), await txt('.cm-time'));
    await click('[data-cm-stop]'); await wait(700);
    t('the preview keeps the large recorder', await ev(`!!document.querySelector('.cm-panel.is-big .cm-prev')`));
    await click('[data-cm-cancel]'); await ev(`__cm.delay = 0; 1`);
    await click('[data-cm="screen"]'); await wait(1500);
    const disp = await ev(`JSON.stringify(__cm.display)`);
    t('screen: asked for 720p at 15 fps at most, small panel, says it is recording the screen', /"width":\{"max":1280\}/.test(disp) && /"height":\{"max":720\}/.test(disp) && /"frameRate":\{"max":15\}/.test(disp) && (await ev(`!document.querySelector('.cm-panel').classList.contains('is-big')`)) && /Recording your screen/.test(await txt('.cm-work')), disp);
    // screen + face bubble: what is recorded is one 1280x720 picture, blue "screen" with the red "camera" as a round bubble bottom left
    const px = `(function(){ var v = document.querySelector('.cm-live'); if (!v || !v.videoWidth) return null; var c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; var g = c.getContext('2d'); g.drawImage(v, 0, 0); var at = function (x, y) { var d = g.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; }; return { w: v.videoWidth, h: v.videoHeight, bubble: at(124, 596), screen: at(900, 300), corner: at(30, 510), face: __cm.streams.length }; })()`;
    await click('[data-cm-cancel]'); await ev(`__cm.camColor = '#ff0000'; __cm.n0 = __cm.streams.length; 1`);
    await click('[data-cm="screen"]'); await wait(2500);
    const shot1 = await ev(px), red = (p) => p && p[0] > 180 && p[2] < 80, blue = (p) => p && p[2] > 180 && p[0] < 80;
    t('screen + face: one 1280x720 picture, the screen with the camera as a bubble bottom left', shot1 && shot1.w === 1280 && shot1.h === 720 && red(shot1.bubble) && blue(shot1.screen) && blue(shot1.corner), shot1);
    t('...asked for the screen, then camera + mic together; it says the face is in the corner', (await ev(`__cm.streams.length - __cm.n0`)) === 2 && /with your face in the corner/.test(await txt('.cm-work')), await txt('.cm-work'));
    await click('[data-cm-stop]'); await wait(800);
    t('...Stop gives a preview and turns the screen share, camera and mic off', (await ev(`!!document.querySelector('.cm-prev')`)) && (await ev(`__cm.streams.slice(__cm.n0).every(function (s) { return s.getTracks().every(function (t) { return t.readyState === 'ended'; }); })`)));
    await click('[data-cm-cancel]');
    await ev(`__cm.realGUM = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = function (c) { return c && c.video ? Promise.reject(new DOMException('no camera', 'NotFoundError')) : __cm.realGUM(c); }; 1`);
    await click('[data-cm="screen"]'); await wait(2000);
    t('no camera: the screen is still recorded with the mic, and it says there is no face bubble', /0:0[1-2] \/ 5:00/.test(await txt('.cm-time')) && /no face bubble/.test(await txt('.cm-work')) && (await ev(`document.querySelector('.cm-live').srcObject.getAudioTracks().length`)) === 1, await txt('.cm-work'));
    await click('[data-cm-cancel]'); await ev(`navigator.mediaDevices.getUserMedia = __cm.realGUM; __cm.camColor = null; 1`);
    await ev(`__cm.dead = 1; __cm.deadMade = 0; 1`); await click('[data-cm="video"]'); await wait(5600);
    t('a recorder that writes nothing is restarted once in WebM, and the timer restarts with it', (await ev(`__cm.deadMade`)) === 1 && /0:0[1-2] \/ 5:00/.test(await txt('.cm-time')) && /WebM/.test(await txt('.cm-work')), await txt('.cm-work'));
    await click('[data-cm-stop]'); await wait(800);
    t('...and that second recording has a real preview', await ev(`new Promise(function (res) { var v = document.querySelector('.cm-prev'); if (!v) return res(false); var ok = function () { res(v.videoWidth > 0); }; if (v.readyState >= 1) ok(); else { v.addEventListener('loadedmetadata', ok); setTimeout(function () { res(false); }, 3000); } })`));
    await click('[data-cm-cancel]');
    t('nothing from these checks was uploaded or saved', UPLOADS.length === 3 && (await calls('coachMediaCreate')).length === 4);
    const errs = page.errors.filter((x) => !/Failed to load resource|favicon|none\.mp4/i.test(x));
    t('no script errors', errs.length === 0, errs);
  } finally { close(); srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
