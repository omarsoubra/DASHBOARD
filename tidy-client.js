/* LOCKED IN — client app tidy-ups (2026-11-20), loaded by push-client.js on V2 client pages.
   Small fixes over the page's own V2 screens. It never changes what is saved or sent.
     1. Nutrition: ingredients show as a list, not one "+"-joined paragraph.
     2. Progress: cards with nothing in them yet are hidden (consistency, strength, body measurements, empty history).
     3. Home: today's workout comes first; the plan-update card and the setup card sit under it.
     4. Weigh-in: the empty Body weight card points to the one place weight is logged (Home).
     5. Notifications: opened from the profile menu in a sheet, no longer parked at the bottom of Progress.
     6. The floating green INSTALL APP button is hidden; "Install the app" is a row in the profile menu.
     7. Dead-end lines removed ("another phone", "in-app messaging isn't available yet").
     8. A new block starts clean: meal ticks from before its start are moved aside (kept, not sent); past the last
        program week each calendar week starts clean; a workout left unfinished in an old block is closed, not reopened.
   Everything is re-applied after the page re-draws a screen, and every step is safe to run twice. */
(function () {
  'use strict';
  if (window.LockedInTidy) return;
  var on = false, queued = false, pushHome = null;

  var COACH_IMG = (function () { try { return new URL('brand/coach-omar-v1.jpg', document.currentScript.src).href; } catch (e) { return '../../brand/coach-omar-v1.jpg'; } })();
  function css() {
    if (document.getElementById('lit-css')) return;
    var s = document.createElement('style'); s.id = 'lit-css';
    s.textContent = [
      'body.cv2 .lit-hide.lit-hide.lit-hide,body.cv2 #section-tracker .lit-hide.lit-hide{display:none!important}',
      'body.cv2 .cv2-ing ul.lit-ing{list-style:none;margin:4px 0 0;padding:0}',
      'body.cv2 .cv2-ing ul.lit-ing li{position:relative;padding:7px 0 7px 16px;font-size:14px;line-height:1.4;color:var(--c-text,#16181c);border-bottom:1px solid var(--c-line,#e7e2d9);overflow-wrap:anywhere}',
      'body.cv2 .cv2-ing ul.lit-ing li:last-child{border-bottom:0}',
      'body.cv2 .cv2-ing ul.lit-ing li::before{content:"";position:absolute;left:2px;top:14px;width:6px;height:6px;border-radius:50%;background:var(--c-accent,#e8542e)}',
      '.lit-bd{position:fixed;inset:0;z-index:9000;background:rgba(22,24,28,.45);display:flex;align-items:flex-end;justify-content:center}',
      '.lit-sh{width:100%;max-width:560px;max-height:86vh;overflow:auto;background:var(--c-bg,#f5f3ef);border-radius:22px 22px 0 0;padding:10px 16px calc(18px + env(safe-area-inset-bottom,0px));box-shadow:0 -10px 40px rgba(0,0,0,.18)}',
      '.lit-grip{width:38px;height:4px;border-radius:2px;background:var(--c-line,#d9d4ca);margin:0 auto 12px}',
      '.lit-top{display:flex;align-items:center;justify-content:space-between;margin:0 2px 10px}.lit-top b{font-size:19px;font-weight:800;letter-spacing:-.02em;color:var(--c-text,#16181c)}',
      '.lit-x{font:inherit;font-size:14px;font-weight:800;border:0;background:var(--c-surface,#fff);color:var(--c-text,#16181c);border-radius:12px;padding:9px 14px;cursor:pointer}',
      '.lit-sh #li-push-settings{margin-top:0!important}',
      // one look for every pop-up: the app's own text colour and white boxes (the page's base style tints them blue)
      'body.cv2 :is(.lif-sh,.lsw-sh,.lip-sh,.lci-sh,.lis-sh,.lit-sh,.lic-sheet) :is(h2,h3,h4){color:var(--c-text,#16181c)!important}',
      'body.cv2 :is(.lif-sh,.lsw-sh,.lip-sh,.lci-sh,.lic-sheet) :is(input:not([type=range]):not([type=checkbox]),textarea,select),body.cv2 .cv2-in,body.cv2 section select,body.cv2 [id^="section-"] select,body.cv2 #lip-weigh .lip-in{background:var(--c-surface,#fff)!important;border-color:var(--c-line2,#d9d2c7)!important;color:var(--c-text,#16181c)!important}',
      '.lif-ico,.lic-ico,.lip-ico{width:18px;height:18px;flex:0 0 auto;vertical-align:-4px;margin-right:6px}.lic-home .ic .lic-ico,.lip-eo .ic .lip-ico{width:22px;height:22px;margin:0;vertical-align:middle}.lic-home .ic{color:#fff}',
      // weekly check-in due / overdue: a proper banner, the button on its own line
      'body.cv2 .cv2-checkin:has(.cv2-btn.primary){flex-wrap:wrap;padding:14px!important;border-radius:16px!important;gap:12px}',
      'body.cv2 .cv2-checkin:has(.cv2-btn.primary) .tx{flex:1 1 60%}body.cv2 .cv2-checkin .cv2-btn.primary{flex:1 1 100%;min-height:46px;font-size:15px!important}',
      'body.cv2 .cv2-checkin.overdue{border:1px solid var(--c-warn-edge,#f0ddb4)!important}',
      // the two buttons on the workout card stay on one line each
      'body.cv2 .cv2-hero .cv2-btn{white-space:nowrap}@media (max-width:400px){body.cv2 .cv2-hero .cv2-btn.onhero{font-size:14.5px!important;padding-left:8px!important;padding-right:8px!important}}',
      // the coach's photo wherever his initial was (only once the picture has loaded)
      'body.lit-coach :is(.cv2-coachrow .cv2-av,.cv2-coachhero .cv2-av,.cv2-wc .why .cv2-av,.liw-from .av,.lifb-head .av,.lic-av.coach){background:#16181c url(' + COACH_IMG + ') center/cover no-repeat!important;color:transparent!important}',
      '.lit-newer{position:fixed;left:16px;right:16px;bottom:calc(var(--c-nav-total,84px) + 12px);z-index:8900;font:inherit;font-size:14px;font-weight:700;background:#16181c!important;color:#fff!important;border:0;border-radius:14px;padding:14px;box-shadow:0 12px 30px -10px rgba(0,0,0,.45);cursor:pointer}',
      // plan-updated card: long values wrap instead of running off the card (2026-12-24)
      'body.cv2 .cv2-wc .rows .v{white-space:normal;flex:0 1 auto;min-width:0;flex-wrap:wrap;justify-content:flex-end}',
      'body.cv2 .cv2-wc .rows .v b{min-width:0;overflow-wrap:anywhere;line-height:1.35}',
      'body.cv2 .cv2-wc .rows .k{flex:0 0 auto;max-width:42%}body.cv2 .cv2-wc .rows .k svg{flex:0 0 17px}',
    ].join('\n');
    (document.head || document.documentElement).appendChild(s);
  }
  // The coach's photo: LOCKED IN pages coached by Omar only. Until it loads (or if it can't) the initial stays.
  function coachPhoto() {
    try {
      var n = (typeof CLIENT_CONFIG !== 'undefined' && CLIENT_CONFIG.coach && CLIENT_CONFIG.coach.name) || 'Omar';
      if (!/^omar\b/i.test(n)) return;
      var i = new Image(); i.onload = function () { document.body.classList.add('lit-coach'); }; i.src = COACH_IMG;
    } catch (e) {}
  }
  // "Train" in the bar above "Training" on the page: the bar's title waits until the page's own has scrolled away
  function titles() {
    var top = document.getElementById('cv2-top'), t = document.getElementById('cv2-title'); if (!top || !t) return;
    if (t.textContent === 'Train' && !top.classList.contains('lt')) { top.classList.add('lt'); top.classList.toggle('past', window.scrollY > 56); }
    var b = t.querySelector('button.cv2-link'), n = b && b.lastChild;
    if (n && n.nodeType === 3 && n.nodeValue !== 'Back') { b.setAttribute('aria-label', 'Back from ' + n.nodeValue); n.nodeValue = 'Back'; }
  }
  // 9 ── a newer page (2026-12-25): sw.js opens the saved copy at once and leaves a note when the server has a newer one.
  // Nothing touched yet: switch to it straight away. Already in use: a small bar, so nothing half-typed is lost.
  function newerPage() {
    try {
      if (!('caches' in window) || window.__COACH_VIEW || /[?&]coach=1(&|$)/.test(location.search)) return;
      var note = location.origin + location.pathname.replace(/index\.html$/, '') + '?li_newer', used = false, over = false;
      ['pointerdown', 'touchstart', 'keydown'].forEach(function (e) { window.addEventListener(e, function () { used = true; }, { capture: true, passive: true }); });
      var last = 0; try { last = Number(sessionStorage.getItem('lit_swapped')) || 0; } catch (e) {}
      var go = function () { try { sessionStorage.setItem('lit_swapped', String(Date.now())); } catch (e) {} location.reload(); };
      var look = function () {
        if (over) return;
        caches.match(note).then(function (r) {
          if (!r || over) return; over = true;
          if (!used && Date.now() - last > 60e3) return go();
          var b = document.createElement('button'); b.type = 'button'; b.id = 'lit-newer'; b.className = 'lit-newer'; b.textContent = 'Your app was just updated. Tap to refresh';
          b.addEventListener('click', go); document.body.appendChild(b);
        }).catch(function () {});
      };
      [300, 1200, 2500, 5000, 10000, 20000, 40000].forEach(function (ms) { setTimeout(look, ms); });
    } catch (e) {}
  }
  function hide(n) { if (n && !n.classList.contains('lit-hide')) n.classList.add('lit-hide'); }
  function show(n) { if (n && n.classList.contains('lit-hide')) n.classList.remove('lit-hide'); }

  // 1 ── ingredients as a list ──────────────────────────────────────────────────────────────────────────────────────
  function ingredients() {
    var all = document.querySelectorAll('details.cv2-ing');
    for (var i = 0; i < all.length; i++) {
      var d = all[i], p = null;
      for (var k = 0; k < d.children.length; k++) if (d.children[k].tagName === 'P') { p = d.children[k]; break; }
      if (!p || p.getAttribute('data-lit')) continue;
      p.setAttribute('data-lit', '1');
      var parts = (p.textContent || '').split(/\s+\+\s+/).map(function (x) { return x.trim(); }).filter(Boolean);
      if (parts.length < 2) continue;
      var ul = document.createElement('ul'); ul.className = 'lit-ing';
      parts.forEach(function (x) { var li = document.createElement('li'); li.textContent = x; ul.appendChild(li); });
      p.parentNode.insertBefore(ul, p.nextSibling); hide(p);
    }
  }

  // 2 + 4 ── Progress: nothing-yet cards, and where weight is logged ─────────────────────────────────────────────────
  function progress() {
    var top = document.getElementById('cv2-progress-top');
    if (top) {
      var cards = top.querySelectorAll('.cv2-card');
      for (var i = 0; i < cards.length; i++) {
        var c = cards[i], e = c.querySelector('.cv2-empty'); if (!e) continue;
        var title = (c.textContent || '');
        if (/^\s*Body weight/.test(title)) {   // keep it: tells a new client where their weight goes
          var sp = e.querySelector('span'), want = 'No weigh-ins yet. Log your morning weight on Home and your trend shows here.';
          if (sp && /weekly check-in below/.test(sp.textContent) ) sp.textContent = want;
          continue;
        }
        if (c.children.length <= 2) hide(c);
      }
    }
    var hist = document.querySelector('#section-tracker .checkin-history');
    if (hist) { if (/No check-ins yet/.test(hist.textContent || '') && !hist.querySelector('.checkin-item,.cv2-ck')) hide(hist); else show(hist); }
    var box = document.getElementById('li-push-settings');
    if (box && !box.closest('.lit-sh')) hide(box);
  }

  // 3 ── Home: workout first ─────────────────────────────────────────────────────────────────────────────────────────
  function home() {
    var h = document.getElementById('cv2-cv2home-page'); if (!h) return;
    var hero = h.querySelector('.cv2-hero'); if (!hero || hero.parentNode !== h) return;
    var wc = document.getElementById('cv2-wc') || document.getElementById('cv2-wc-slot');
    var setup = document.getElementById('lis-setup'), after = hero, day = document.getElementById('lhb-home');
    if (day && day.parentNode === h) after = day;            // today's check-in comes first (habits-client.js puts it under the workout)
    if (wc && wc.parentNode === h) { if (after.nextElementSibling !== wc) h.insertBefore(wc, after.nextSibling); after = wc; }
    if (setup && setup.parentNode === h && after.nextElementSibling !== setup) h.insertBefore(setup, after.nextSibling);
  }

  // 5 + 6 ── profile menu: Notifications in a sheet, Install the app ─────────────────────────────────────────────────
  function installEvent() { try { return (typeof _deferredInstall !== 'undefined' && _deferredInstall && _deferredInstall.prompt) ? _deferredInstall : null; } catch (e) { return null; } }
  function closeNotifications() {
    var bd = document.querySelector('.lit-bd'); if (!bd) return;
    var box = document.getElementById('li-push-settings');
    try { if (box && pushHome && pushHome.parent) pushHome.parent.insertBefore(box, pushHome.next && pushHome.next.parentNode === pushHome.parent ? pushHome.next : null); } catch (e) {}
    bd.remove(); run();
  }
  function notifications() {
    try { if (typeof window.cv2CloseSheet === 'function') window.cv2CloseSheet(); } catch (e) {}
    var box = document.getElementById('li-push-settings'); if (!box || document.querySelector('.lit-bd')) return;
    pushHome = { parent: box.parentNode, next: box.nextSibling };
    var bd = document.createElement('div'); bd.className = 'lit-bd'; bd.setAttribute('role', 'dialog'); bd.setAttribute('aria-modal', 'true'); bd.setAttribute('aria-label', 'Notifications');
    var sh = document.createElement('div'); sh.className = 'lit-sh';
    var grip = document.createElement('div'); grip.className = 'lit-grip';
    var top = document.createElement('div'); top.className = 'lit-top';
    var b = document.createElement('b'); b.textContent = 'Notifications';
    var x = document.createElement('button'); x.type = 'button'; x.className = 'lit-x'; x.textContent = 'Done'; x.addEventListener('click', closeNotifications);
    top.appendChild(b); top.appendChild(x); sh.appendChild(grip); sh.appendChild(top); sh.appendChild(box); bd.appendChild(sh);
    bd.addEventListener('click', function (e) { if (e.target === bd) closeNotifications(); });
    document.body.appendChild(bd); show(box);
    try { var head = box.querySelector('.lip-head[aria-expanded="false"]'); if (head) head.click(); } catch (e) {}
  }
  function install() {
    try { if (typeof window.cv2CloseSheet === 'function') window.cv2CloseSheet(); } catch (e) {}
    var ev = installEvent(); if (!ev) return;
    try { ev.prompt(); if (ev.userChoice && ev.userChoice.then) ev.userChoice.then(function () { try { _deferredInstall = null; } catch (e) {} run(); }, function () {}); } catch (e) {}
  }
  function menu() {
    var rows = document.querySelectorAll('#cv2-sheet .cv2-row');
    if (!rows.length) return;
    // five tabs: with Community in the bar, Coach lives here (and on the Home coach card)
    var ct = document.querySelector('#cv2-nav button[data-id="cv2coach"]');
    if (ct && ct.classList.contains('lic-moved') && document.querySelector('#cv2-sheet #cv2-sheet-h') && !document.querySelector('#cv2-sheet [data-lit="coach"]')) {
      var cr = rows[0].cloneNode(true), ic = cr.querySelector('.ic'), sv = ct.querySelector('svg');
      cr.setAttribute('data-lit', 'coach'); cr.setAttribute('onclick', "cv2Then(function(){cv2Go('cv2coach')})");
      cr.querySelector('.tx b').textContent = 'Coach'; var cs = cr.querySelector('.tx small'); if (cs) cs.textContent = 'Feedback, check-ins and your current phase';
      if (ic && sv) { ic.innerHTML = ''; ic.appendChild(sv.cloneNode(true)); }
      rows[0].parentNode.insertBefore(cr, rows[0]);
    }
    var bell = null, hasInstall = false;
    for (var i = 0; i < rows.length; i++) {
      var oc = rows[i].getAttribute('onclick') || '';
      if (oc.indexOf('li-push-settings') >= 0) bell = rows[i];
      if (oc.indexOf('checkin-history') >= 0) { var hh = document.querySelector('#section-tracker .checkin-history'); if (hh && /No check-ins yet/.test(hh.textContent || '')) hide(rows[i]); }   // nothing to show yet
      if (rows[i].getAttribute('data-lit') === 'install') hasInstall = true;
    }
    if (bell) bell.setAttribute('onclick', 'LockedInTidy.notifications()');
    var last = rows[rows.length - 1];
    if (!hasInstall && installEvent() && last && /cv2More|classic|cv2Then|cv2Go/.test(last.getAttribute('onclick') || '') && document.querySelector('#cv2-sheet #cv2-sheet-h')) {
      var r = last.cloneNode(true); r.setAttribute('data-lit', 'install'); r.setAttribute('onclick', 'LockedInTidy.install()');
      var t = r.querySelector('.tx b'), sm = r.querySelector('.tx small');
      if (t) t.textContent = 'Install the app'; if (sm) sm.textContent = 'Opens from your Home Screen';
      last.parentNode.insertBefore(r, last);
    }
  }
  function floaters() {
    var kids = document.body.children;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i]; if (k.id || k.className) continue;
      if (k.tagName === 'BUTTON' && /INSTALL APP/.test(k.textContent || '')) hide(k);
    }
  }

  // 7 ── dead-end lines ──────────────────────────────────────────────────────────────────────────────────────────────
  function copy() {
    var ps = document.querySelectorAll('p.cv2-p, p.hint');
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i], tx = p.textContent || '';
      if (/tick on another phone/.test(tx)) { hide(p); continue; }
      if (/messaging isn.t available yet/.test(tx) && !p.children.length) {
        p.textContent = tx.replace(/\s*[—-]\s*in-app messaging isn.t available yet\./i, '.').replace(/\s*In-app messaging isn.t available yet\./, '');
      }
    }
  }

  function run() {
    queued = false;
    [ingredients, progress, home, menu, floaters, copy, titles].forEach(function (f) { try { f(); } catch (e) {} });
  }
  function queue() { if (queued) return; queued = true; setTimeout(run, 40); }

  // 8 ── a new block starts clean (2026-12-09, Salman G: "why's everything already logged") ─────────────────────────
  // Meal ticks are kept on the phone by week + day + meal. A client who renews keeps the same page, so week 2 of the new
  // block showed week 2 of the old block as already eaten. Any tick made before this block's start date belongs to the
  // old block: it is moved aside (kept under <key>_meal_log_prev, never deleted) and the screen is redrawn. Nothing is
  // sent anywhere, and what the coach already received is untouched. Before the start date nothing is moved.
  function oldBlockTicks(key) {
    var moved = 0;
    try {
      var cfg = (typeof CLIENT_CONFIG !== 'undefined' && CLIENT_CONFIG && CLIENT_CONFIG.client) || {};
      var k = String(key || cfg.storageKey || ''); if (!k) return 0;
      // where this block starts: the date written into the page, else the day this phone first opened the page
      // (that is what a page with no start date counts its weeks from)
      var start = String(cfg.startDate || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) { try { start = String(localStorage.getItem(k + '_start') || ''); } catch (e) { start = ''; } }
      var hasStart = /^\d{4}-\d{2}-\d{2}$/.test(start), startMs = hasStart ? Date.parse(start + 'T00:00:00Z') : NaN;
      var cut = hasStart ? startMs - 14 * 3600e3 : NaN;               // 9 or 10 pm the night before, Sydney time
      var began = hasStart && Date.now() >= cut;
      // past the last week of the program the page stays on that last week, so each new calendar week must start clean
      var total = Number(cfg.durationWeeks) || 12, over = began && Math.floor((Date.now() - startMs) / (7 * 864e5)) + 1 > total;
      var mon = new Date(); mon.setHours(0, 0, 0, 0); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7)); var monMs = mon.getTime();

      // meal ticks
      var logs = JSON.parse(localStorage.getItem(k + '_meal_log') || '{}') || {}, old = {}, n = 0;
      Object.keys(logs).forEach(function (id) {
        var e = logs[id], t = e && Date.parse(e.ts); if (!isFinite(t)) return;
        var stale = (began && t < cut) || (over && Number(e.week) >= total && t < monMs);
        if (stale) { old[id + '@' + e.ts] = e; delete logs[id]; n++; }
      });
      if (n) {
        var prev = {}; try { prev = JSON.parse(localStorage.getItem(k + '_meal_log_prev') || '{}') || {}; } catch (e) { prev = {}; }
        Object.keys(old).forEach(function (id) { prev[id] = old[id]; });
        localStorage.setItem(k + '_meal_log_prev', JSON.stringify(prev));
        localStorage.setItem(k + '_meal_log', JSON.stringify(logs));
        moved += n;
        try { if (typeof renderNutritionDay === 'function') renderNutritionDay(); } catch (e) {}
      }

      // a workout left unfinished in the old block (or more than two weeks ago) must not reopen as today's session:
      // it is closed as abandoned, which keeps it in the history exactly as it was logged
      var led = JSON.parse(localStorage.getItem(k + '_workout_sessions') || '{}') || {}, closed = 0, old14 = Date.now() - 14 * 864e5;
      Object.keys(led).forEach(function (dk) {
        (Array.isArray(led[dk]) ? led[dk] : []).forEach(function (ss) {
          if (!ss || ss.status !== 'open') return;
          var t = Date.parse(ss.startedAt); if (!isFinite(t)) return;
          if ((began && t < cut) || t < old14) { ss.status = 'abandoned'; ss.closedBy = 'new_block'; closed++; }
        });
      });
      if (closed) {
        localStorage.setItem(k + '_workout_sessions', JSON.stringify(led));
        moved += closed;
        try { if (typeof window.tv2Refresh === 'function') window.tv2Refresh(); } catch (e) {}
      }
    } catch (e) {}
    return moved;
  }

  function boot(opts) {
    try {
      if (on) return;
      oldBlockTicks(opts && opts.storageKey);                 // every page, both designs
      if (!document.body.classList.contains('cv2')) return;   // V2 screens only
      on = true; css(); coachPhoto(); newerPage(); run();
      if (window.MutationObserver) new MutationObserver(queue).observe(document.body, { childList: true, subtree: true });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeNotifications(); });
    } catch (e) {}
  }

  window.LockedInTidy = { boot: boot, notifications: notifications, install: install, _run: run, _oldBlockTicks: oldBlockTicks };
})();
