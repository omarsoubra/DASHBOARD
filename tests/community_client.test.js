// COMMUNITY (community-client.js via push-client.js, Omar 2026-11-27) on a REAL client page in headless Chrome against a
// fake backend. Nothing leaves the machine.
//   Home card -> full-screen view · first open asks "Show me in the community as Zain H.?" · Not now = read + like only
//   · Wins / Announcements filters · like · leaderboard (leader, prize line, 7/30/all, How points work, own points
//   private) · join later -> comment · own post deletable, others' not · back closes · no script errors
// usage: node tests/community_client.test.js [client_key] [--shots dir]
const http = require('http'), fs = require('fs'), path = require('path');
const { launch, Page } = require('./client_app/cdp');
const ROOT = path.resolve(__dirname, '..');
const KEY = process.argv.slice(2).find((a) => !a.startsWith('--') && !/\//.test(a)) || 'zain_hussein';
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const INIT = String.raw`
(function () {
  window.__c = { calls: [], bodies: [] };
  var hAgo = function (h) { return new Date(Date.now() - h * 3600e3).toISOString(); };
  var S = { optIn: null, liked: {}, comments: [] };
  try { if (localStorage.getItem('__joined') === '1') S.optIn = true; if (localStorage.getItem('__canPost') === '1') window.__canPost = true; } catch (e) {}
  var POSTS = [
    { id: 3, kind: 'win', author: { name: 'Sam L.', initials: 'SL', coach: false, me: false }, body: 'Hit 100 kg on squat today', createdAt: hAgo(2), likes: 4, liked: false, comments: [
      { id: 11, author: { name: 'Omar', initials: 'O', coach: true, me: false }, body: 'Proud of you Sam', createdAt: hAgo(1) }] },
    { id: 2, kind: 'announcement', author: { name: 'Omar', initials: 'O', coach: true, me: false }, body: 'New month starts Monday.\nLog every meal this week.', createdAt: hAgo(30), likes: 1, liked: false, comments: [], pinned: true, image: location.origin + '/brand/lockedin-icon-v1-192.png' },
    { id: 1, kind: 'win', author: { name: 'Omar', initials: 'O', coach: true, me: false }, body: 'Shout out to everyone who trained 4x', createdAt: hAgo(80), likes: 0, liked: false, comments: [] },
  ];
  function feed() {
    var joined = S.optIn === true;
    var posts = JSON.parse(JSON.stringify(POSTS)).map(function (p) {
      if (S.liked[p.id]) { p.liked = true; p.likes++; }
      S.comments.filter(function (c) { return c.postId === p.id; }).forEach(function (c) { p.comments.push({ id: c.id, author: { name: 'Zain H.', initials: 'ZH', coach: false, me: true }, body: c.body, createdAt: new Date().toISOString() }); });
      return p;
    });
    var board = [{ rank: 1, name: 'Sam L.', initials: 'SL', points: 64, me: false }, { rank: 2, name: 'Ali K.', initials: 'AK', points: 51, me: false }];
    if (joined) board.push({ rank: 3, name: 'Zain H.', initials: 'ZH', points: 33, me: true });
    return { ok: true, me: { asked: S.optIn !== null, optedIn: joined, hiddenByCoach: false, name: 'Zain H.', canComment: joined, canPost: joined && window.__canPost === true, points: { d7: 12, d30: 33, all: 140 } },
      settings: { clientsCanPost: false, prizeText: 'Top spot this month gets a shout out', coachName: 'Omar' }, posts: posts,
      leader: { name: 'Sam L.', initials: 'SL', points: 64, me: false },
      leaderboard: { d7: board.slice(0, 1), d30: board, all: board },
      pointsRules: [{ label: 'Workout done', points: 3, perDay: 2 }, { label: 'Meal logged', points: 1, perDay: 5 }, { label: 'Weigh-in', points: 1, perDay: 1 }, { label: 'Weekly check-in', points: 5, perDay: 1 }] };
  }
  var real = window.fetch.bind(window);
  window.fetch = function (u, o) {
    u = String((u && u.url) || u);
    if (u.indexOf(location.origin) === 0 || u.charAt(0) === '/' || !/^https?:/.test(u)) return real(u, o);
    var b = {}; try { b = JSON.parse((o && o.body) || '{}'); } catch (e) {}
    __c.calls.push(b.type); __c.bodies.push(b);
    var r = { ok: true };
    if (b.type === 'communityFeed') r = feed();
    else if (b.type === 'communityPost') { POSTS.unshift({ id: 50, kind: 'win', author: { name: 'Zain H.', initials: 'ZH', coach: false, me: true }, body: b.body, createdAt: new Date().toISOString(), likes: 0, liked: false, comments: [], image: b.image ? location.origin + '/brand/lockedin-icon-v1-180.png' : null }); r = { ok: true, id: 50, photo: b.image ? true : undefined }; }
    else if (b.type === 'communityJoin') { S.optIn = b.optIn; r = { ok: true, optedIn: b.optIn, name: 'Zain H.' }; }
    else if (b.type === 'communityReact') { S.liked[b.postId] = b.like !== false; var p = POSTS.filter(function (x) { return x.id === b.postId; })[0]; r = { ok: true, likes: p.likes + (S.liked[b.postId] ? 1 : 0), liked: S.liked[b.postId] }; }
    else if (b.type === 'communityComment') { if (S.optIn !== true) r = { ok: false, error: 'not_joined' }; else { S.comments.push({ id: 100 + S.comments.length, postId: b.postId, body: b.body }); r = { ok: true, id: 100 }; } }
    else if (b.type === 'communityDelete') { S.comments = S.comments.filter(function (c) { return c.id !== b.commentId; }); r = { ok: true, deleted: true }; }
    else if (b.type === 'clientWeekGet') r = { ok: false, error: 'not_in_test' };
    else if (b.type === 'healthSelfStatus') r = { ok: true, connected: false, days: [] };
    else if (b.type === 'habitsGet') r = { ok: true, today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), habits: [{ id: 'water', label: 'Drink water', when: 'morning' }], ticks: {}, auto: {}, streak: 0, score: 10, delta: 0, parts: {}, week: { days: [], rows: [] } };
    return new Promise(function (res) { setTimeout(function () { res(new Response(JSON.stringify(r), { status: 200, headers: { 'Content-Type': 'application/json' } })); }, 30); });
  };
  window.confirm = function () { return true; };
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
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? '  -- ' + JSON.stringify(d).slice(0, 400) : '')); } };
(async () => {
  const srv = await serve(); const base = `http://127.0.0.1:${srv.address().port}`;
  const { c, close } = await launch(); const page = new Page(c); await page.init(); await page.addInit(INIT);
  const wait = (ms) => page.eval(`new Promise(function (r) { setTimeout(r, ${ms}); })`);
  const q = (sel) => page.eval(`(function () { var e = document.querySelector(${JSON.stringify(sel)}); return e ? e.innerText : null; })()`);
  const click = (sel) => page.eval(`(function () { var e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
  const calls = (type) => page.eval(`__c.calls.filter(function (x) { return x === ${JSON.stringify(type)}; }).length`);
  const last = (type) => page.eval(`(function () { var b = __c.bodies.filter(function (x) { return x.type === ${JSON.stringify(type)}; }); return b[b.length - 1] || null; })()`);
  const shot = async (name) => { if (!shots) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name), Buffer.from(r.data, 'base64')); };
  try {
    console.log('community (' + KEY + ')');
    await page.goto(`${base}/clients/${KEY}/index.html?t=apptest-dummy-token`); await wait(2800);
    t('push-client loads community-client.js and reads the feed once with the client login', (await calls('communityFeed')) === 1 && (await last('communityFeed')).token === 'apptest-dummy-token' && (await last('communityFeed')).storageKey === KEY);
    // one way in from Home (2026-12-24): the "This month" tile when it is there, else the card with the new post count
    const home = await q('#cv2-cv2home-page #lic-home'), tile = await q('#lhb-rank');
    t('Home shows the "This month" tile or the Community card, not both', tile ? home === null : /Community/.test(home || '') && /3 new posts/.test(home || ''), { home, tile });
    t('the Community tab carries the new-post dot', await page.eval(`!!document.querySelector('#lic-tab .dot, #lic-tab .badge, #lic-tab i') || /dot|new/.test(document.getElementById('lic-tab').className)`), await page.eval(`document.getElementById('lic-tab').outerHTML.slice(-220)`));
    await page.eval(`(document.getElementById('lic-home') || document.getElementById('lhb-rank')).scrollIntoView({ block: 'center' }); 1`); await wait(150); await shot('1_home_card.png');

    await click(tile ? '#lhb-rank' : '#lic-home'); await wait(400);
    t('tapping it opens the full-screen Community view', await page.eval(`(function(){ var v = document.getElementById('lic-view'); return !!v && !v.hidden && getComputedStyle(v).position === 'fixed'; })()`));
    const ask = await q('#lic-ask');
    t('first open asks "Show me in the community as Zain H.?" with Yes / Not now', /Show me in the community as\s*Zain H\.\?/.test(ask || '') && /Not now/.test(ask || '') && /Yes/.test(ask || ''), ask);
    t('...and says weight, photos and plan are never shown', /Never your weight, photos or plan/.test(ask || ''));
    await shot('2_opt_in.png');
    t('nothing is sent before they answer', (await calls('communityJoin')) === 0);
    await click('#lic-ask-no'); await wait(400);
    t('Not now -> communityJoin optIn:false, sheet closes', (await last('communityJoin')).optIn === false && !(await page.eval(`!!document.getElementById('lic-ask')`)));
    const seenHome = await q('#lic-home');
    t('Home card gives way to the "This month" tile and the tab (or shows the leader), and never a stale count', !/new post/.test(seenHome || '') && (seenHome === null ? !!(await q('#lhb-rank')) : /This month's leader: Sam L\. · 64 points/.test(seenHome)), seenHome);
    const feed = await q('#lic-body');
    t('feed shows all three posts with names, tags and time', /Sam L\./.test(feed) && /Hit 100 kg on squat today/.test(feed) && /Announcement/.test(feed) && /New month starts Monday/.test(feed) && /Coach/.test(feed) && /2h ago/.test(feed), feed);
    t('the post text keeps its line break', /Monday\.\nLog every meal/.test(feed));
    await click('[data-f="win"]'); await wait(150);
    t('Wins filter shows only wins', (await page.eval(`document.querySelectorAll('#lic-body .lic-post').length`)) === 2 && !/New month/.test(await q('#lic-body')));
    await click('[data-f="announcement"]'); await wait(150);
    t('Announcements filter shows only announcements', (await page.eval(`document.querySelectorAll('#lic-body .lic-post').length`)) === 1 && /New month/.test(await q('#lic-body')));
    await click('[data-f="all"]'); await wait(150);
    await click('[data-like="3"]'); await wait(300);
    t('a Not-now client can like: count 4 -> 5, sent as communityReact', (await calls('communityReact')) === 1 && (await last('communityReact')).postId === 3 && /♥ 5/.test(await q('[data-like="3"]')), await q('[data-like="3"]'));
    await click('[data-cm="3"]'); await wait(200);
    const cms = await q('.lic-post[data-post="3"] .lic-cms');
    t('comments open: Omar\'s comment shows; no comment box, a Join prompt instead', /Proud of you Sam/.test(cms) && /Join the community to comment/.test(cms) && !(await page.eval(`!!document.querySelector('[data-cmin="3"]')`)), cms);
    await shot('3_feed.png');

    await click('#lic-view .lic-seg [data-v="board"]'); await wait(200);
    const lead = await q('#lic-leader');
    t('leaderboard: dark "This month\'s leader" card with Sam L., points and the coach\'s prize line', /This month's leader/.test(lead) && /Sam L\./.test(lead) && /64 points/.test(lead) && /Top spot this month gets a shout out/.test(lead) && (await page.eval(`getComputedStyle(document.getElementById('lic-leader')).backgroundColor`)) === 'rgb(27, 29, 33)', lead);
    let board = await q('#lic-board');
    t('30 days: rank, initials and points rows; Zain not on it (not joined)', /1\s*SL\s*Sam L\.\s*64/.test(board) && /2\s*AK\s*Ali K\.\s*51/.test(board) && !/Zain/.test(board), board);
    const you = await q('#lic-you');
    t('where you stand comes first: "Your points: 33", only you can see it, and one Join button', /Your points: 33/.test(you) && /Only you can see this until you join/.test(you) && /Join as Zain H\./.test(you) &&
      await page.eval(`(function () { var y = document.getElementById('lic-you'), b = document.getElementById('lic-board'); return y.getBoundingClientRect().top < b.getBoundingClientRect().top; })()`), you);
    t('the top three wear a medal colour on their rank', await page.eval(`(function () { var r = document.querySelector('#lic-board .lic-row.m1 .rk'); return !!r && getComputedStyle(r).backgroundColor !== 'rgba(0, 0, 0, 0)'; })()`));
    t('your points this month sit in the header', /33 pts this month/.test(await q('#lic-pts')));
    await click('#lic-view .lic-seg [data-v="d7"]'); await wait(150);
    t('7 days switch', /Your points: 12/.test(await q('#lic-you')) && !/Ali K\./.test(await q('#lic-board')));
    t('How points work is folded away until tapped', (await page.eval(`document.getElementById('lic-how').open`)) === false);
    await click('#lic-how summary'); await wait(150);
    const how = await q('#lic-how');
    t('How points work lists the four rules', /How points work/.test(how) && /Workout done\s*3 points each, up to 2 a day/.test(how) && /Meal logged\s*1 point each, up to 5 a day/.test(how) && /Weigh-in\s*1 point a day/.test(how) && /Weekly check-in\s*5 points/.test(how), how);
    t('no money and no weight figures on the board', !/\$|kg/.test((await q('#lic-body')).replace(/Top spot this month gets a shout out/, '')));
    await click('#lic-view .lic-seg [data-v="d30"]'); await wait(150);
    await shot('4_leaderboard.png');

    await click('#lic-me-toggle'); await wait(500);
    t('"Join as Zain H." -> communityJoin optIn:true, Zain now on the board as (you)', (await last('communityJoin')).optIn === true && /Zain H\. \(you\)\s*33/.test(await q('#lic-board')), await q('#lic-board'));
    t('...and the top card now says his place and who is just ahead', /3rd · 33 pts/.test(await q('#lic-you')) && /18 behind Ali K\./.test(await q('#lic-you')), await q('#lic-you'));
    await click('#lic-view .lic-seg [data-v="feed"]'); await wait(150);
    await click('[data-cm="2"]'); await wait(150);
    t('joined: comment box appears', await page.eval(`!!document.querySelector('[data-cmin="2"]')`));
    await page.eval(`(function(){ var i = document.querySelector('[data-cmin="2"]'); i.value = 'On it coach'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return 1; })()`); await wait(500);
    t('Enter sends communityComment with the text and the post id', (await last('communityComment')).body === 'On it coach' && (await last('communityComment')).postId === 2);
    t('comments stay open after sending', await page.eval(`!!document.querySelector('.lic-post[data-post="2"] .lic-cms')`));
    const mine = await q('.lic-post[data-post="2"] .lic-cms');
    t('own comment shows as "You" with Delete; others\' have none', /You/.test(mine) && /On it coach/.test(mine) && (await page.eval(`document.querySelectorAll('.lic-post[data-post="2"] .lic-cm .del').length`)) === 1 && (await page.eval(`document.querySelectorAll('.lic-post[data-post="3"] .del').length`)) === 0, mine);
    await shot('5_commented.png');
    await page.eval(`document.querySelector('.lic-post[data-post="2"] .lic-cm .del').click(); 1`); await wait(500);
    t('Delete sends communityDelete for that comment only', (await last('communityDelete')).commentId === 100 && !(await last('communityDelete')).postId);
    await click('#lic-view .back'); await wait(300);
    t('Back closes the view and the page scrolls again', await page.eval(`document.getElementById('lic-view').hidden && document.documentElement.style.overflow === ''`));
    const rank = await q('#lhb-rank');
    t('Home shows a "This month" tile with the client\'s points, and tapping it opens Community', /This month/.test(rank || '') && /\d+ pts/.test(rank || ''), rank);
    if (rank) { await click('#lhb-rank'); await wait(300); t('...the tile opens the Community view', await page.eval(`!document.getElementById('lic-view').hidden`)); await click('#lic-view .back'); await wait(200); }
    // the Community tab in the bottom bar
    const nav = await page.eval(`[].filter.call(document.querySelectorAll('#cv2-nav button'), function (b) { return b.getClientRects().length; }).map(function (b) { return b.textContent.trim(); })`);
    t('five tabs: Community is the last, Coach has moved to the profile menu', nav.join('|') === 'Home|Train|Nutrition|Progress|Community', nav);
    await page.eval(`cv2More(); 1`); await wait(300);
    t('...where it is the first row and opens the Coach page', await page.eval(`(function () { var r = document.querySelector('#cv2-sheet .cv2-row'); return r.innerText.indexOf('Coach') === 0; })()`));
    await page.eval(`document.querySelector('#cv2-sheet .cv2-row').click(); 1`); await wait(700);
    t('Coach page is showing', await page.eval(`(function () { var p = document.getElementById('cv2-cv2coach-page'); return !!p && p.getClientRects().length > 0; })()`));
    await page.eval(`cv2Go('cv2home'); 1`); await wait(400);
    t('all five labels fit on a phone (no clipped or wrapped label)', await page.eval(`[].every.call(document.querySelectorAll('#cv2-nav button span'), function (s) { return s.scrollWidth <= s.clientWidth + 1 && s.getBoundingClientRect().height < 18; })`),
      await page.eval(`[].map.call(document.querySelectorAll('#cv2-nav button span'), function (s) { return [s.textContent, s.scrollWidth, s.clientWidth]; })`));
    await click('#lic-tab'); await wait(400);
    t('tapping the tab opens Community, marks the tab, and the bar stays on screen below it', await page.eval(`(function(){ var v = document.getElementById('lic-view'), n = document.getElementById('cv2-nav'), b = document.getElementById('lic-tab');
      return !v.hidden && b.getAttribute('aria-current') === 'page' && document.querySelectorAll('#cv2-nav [aria-current="page"]').length === 1 && Math.abs(v.getBoundingClientRect().bottom - n.getBoundingClientRect().top) < 2; })()`));
    await shot('6_tab.png');
    await page.eval(`document.querySelector('#cv2-nav button[data-id="cv2home"], #cv2-nav button').click(); 1`); await wait(400);
    t('tapping another tab closes Community and that tab is the marked one', await page.eval(`(function(){ var c = document.querySelectorAll('#cv2-nav [aria-current="page"]'); return document.getElementById('lic-view').hidden && c.length === 1 && c[0].id !== 'lic-tab'; })()`));
    t('reading never sent a write the client did not tap', (await calls('communityPost')) === 0);
    // COMMUNITY EXTRAS (2026-12-09): photos, a pinned post, and the client's own win with a photo
    await click('#lic-tab'); await wait(500);
    t('the pinned post is marked "Pinned"', /Pinned/.test(await q('.lic-post[data-post="2"] .lic-pin')) && await page.eval(`document.querySelector('.lic-post[data-post="2"]').classList.contains('pinned')`));
    t('a post with a photo shows it, sized to the card', await page.eval(`(function () { var im = document.querySelector('.lic-post[data-post="2"] .lic-img'); if (!im) return false; var r = im.getBoundingClientRect(), c = im.parentNode.getBoundingClientRect(); return im.naturalWidth > 0 && r.width > 100 && r.right <= c.right + 1; })()`));
    t('posts without a photo have none', (await page.eval(`document.querySelectorAll('.lic-post .lic-img').length`)) === 1);
    await page.eval(`document.querySelector('.lic-post[data-post="2"] .lic-img').click(); 1`); await wait(150);
    t('tapping the photo opens it full screen; tapping again closes it', await page.eval(`!!document.querySelector('.lic-zoom img')`) && await page.eval(`(function () { document.querySelector('.lic-zoom').click(); return !document.querySelector('.lic-zoom'); })()`));
    await shot('7_photo_pinned.png');
    t('no "Share a win" box while clients cannot post', !(await page.eval(`!!document.getElementById('lic-win-go')`)));
    await page.eval(`localStorage.setItem('__joined', '1'); localStorage.setItem('__canPost', '1'); location.reload(); 1`); await wait(3000);
    await click('#lic-tab'); await wait(500);
    const hasBox = await page.eval(`!!document.getElementById('lic-win-go') && !!document.getElementById('lic-win-photo')`);
    t('with posting on, a joined client gets "Share a win" with Add photo and Post', hasBox);
    if (hasBox) {
      await page.eval(`(async function () { var cv = document.createElement('canvas'); cv.width = 2400; cv.height = 1800; var g = cv.getContext('2d'); g.fillStyle = '#e8542e'; g.fillRect(0, 0, 2400, 1800);
        var blob = await new Promise(function (r) { cv.toBlob(r, 'image/png'); }); var dt = new DataTransfer(); dt.items.add(new File([blob], 'pb.png', { type: 'image/png' }));
        var f = document.getElementById('lic-win-file'); f.files = dt.files; f.dispatchEvent(new Event('change', { bubbles: true })); })()`); await wait(600);
      t('choosing a photo shows a preview with a remove button', await page.eval(`!!document.querySelector('#lic-win-prev img') && !!document.querySelector('#lic-win-prev .lic-prev-x')`));
      await shot('8_compose_photo.png');
      await page.eval(`document.getElementById('lic-win-go').click(); 1`); await wait(500);
      const pb = await last('communityPost');
      const dim = await page.eval(`(async function () { var b = ${'__c'}.bodies.filter(function (x) { return x.type === 'communityPost'; }).pop(); var im = new Image(); im.src = b.image; await new Promise(function (r) { im.onload = r; im.onerror = r; }); return [im.naturalWidth, im.naturalHeight, b.image.length]; })()`);
      t('Post sends a photo-only win: a JPEG shrunk to 1280 px wide, well under the size limit', pb && pb.body === '' && /^data:image\/jpeg;base64,/.test(pb.image) && dim[0] === 1280 && dim[1] === 960 && dim[2] < 1500000, dim);
      t('...and it shows in the feed as the client\'s own post with its photo', await page.eval(`!!document.querySelector('.lic-post[data-post="50"] .lic-img')`) && /You/.test(await q('.lic-post[data-post="50"]')));
      t('...the box is cleared for the next one', await page.eval(`!document.querySelector('#lic-win-prev img') && document.getElementById('lic-win-in').value === ''`));
    }
    const errs = page.errors.filter((x) => !/Failed to load resource|favicon|service ?worker|disabled in test|net::ERR/i.test(x));
    t('no script errors', errs.length === 0, errs);
  } finally { close(); }
  srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
