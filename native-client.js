/* ==========================================================================
   LOCKED IN · app feel (Omar 2026-12-30: "It needs to behave like a normal app. That's your baseline")
   --------------------------------------------------------------------------
   Loaded by push-client.js on V2 client pages. One shared layer, no page edits:
   - holding a finger down never selects text (boxes you type in still do)
   - every button reacts while it is pressed
   - pop-ups slide up, close with a swipe down, and never move the page behind them
   - the browser's own "omarsoubra.github.io says" pop-ups become in-app ones
   - each tab remembers where you were; tapping the open tab goes back to the top
   - Android: the back button closes the pop-up, then goes Home, then leaves
   Style / class prefix: lin. Saves nothing. Every entry point is guarded.
   ========================================================================== */
(function () {
  'use strict';
  if (window.LockedInNative) return;
  var ANDROID = /Android/i.test(navigator.userAgent || '');
  var CALM = false; try { CALM = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
  var EASE = 'cubic-bezier(.22,1,.36,1)';

  function css() {
    if (document.getElementById('lin-css')) return;
    var s = document.createElement('style'); s.id = 'lin-css';
    s.textContent = [
      'body.cv2{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}',
      'body.cv2 input,body.cv2 textarea,body.cv2 [contenteditable]{-webkit-user-select:text;user-select:text}',
      'body.cv2 button:not([disabled]):active,body.cv2 a:active,body.cv2 [role="button"]:active,body.cv2 summary:active{opacity:.6}',
      'body.cv2 .lis-later{min-height:44px}body.cv2 .lis-go{min-height:44px}',
      // the page's first-visit "Add to Home Screen" note sat on top of the tab bar and swallowed taps
      'body.cv2 > div[style*="position: fixed"][style*="bottom: 14px"]{bottom:calc(var(--c-nav-total,84px) + 12px)!important}',
      '.lin-bd{position:fixed;inset:0;z-index:2147483200;background:rgba(10,12,16,.45);display:flex;align-items:flex-end;justify-content:center;padding:0 12px calc(12px + env(safe-area-inset-bottom));touch-action:none}',
      '.lin-card{width:min(100%,440px);box-sizing:border-box;background:var(--c-surface,#fff);color:var(--c-text,#16181c);border-radius:22px;padding:20px 16px 16px;font-family:inherit}',
      '.lin-card h3{margin:0;font-size:18px;font-weight:800;line-height:1.3;letter-spacing:-.01em;text-align:center;overflow-wrap:anywhere}',
      '.lin-card p{margin:6px 0 0;font-size:14.5px;line-height:1.45;text-align:center;color:var(--c-muted,#5d636b);overflow-wrap:anywhere}',
      '.lin-b{display:block;width:100%;min-height:52px;margin:10px 0 0;border:0;border-radius:14px;font:inherit;font-size:16px;font-weight:800;background:var(--c-surface2,#f0ede7);color:var(--c-text,#16181c);cursor:pointer}',
      '.lin-b.go{margin-top:18px;background:var(--c-accent,#e8542e);color:#fff}.lin-b.stop{margin-top:18px;background:#c62f2f;color:#fff}',
    ].join('\n');
    document.head.appendChild(s);
    document.addEventListener('touchstart', function () {}, { passive: true });   // iOS only shows :active with a touch listener present
  }

  // ── in-app confirm / alert ───────────────────────────────────────────────────────────────
  // confirm() has to answer straight away, so: say no, ask in the app, and on yes press the same button again with the
  // answer ready. Only for questions known to ask first and change nothing before it; any other stays the browser's own.
  var ASK = [
    [/^No exercises have been logged/, 'Finish workout', 0],
    [/^Finish workout with/, 'Finish workout', 0],
    [/^Undo this workout completion/, 'Undo completion', 0],
    [/^Start this workout again/, 'Start again', 0],
    [/^Stop sharing Apple Health/, 'Stop sharing and delete', 1],
    [/^(Delete|Remove)\b/, 'Delete', 1],
  ];
  var pressed = null, answered = null;
  function node(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
  function dialog(msg, yes, danger, fn) {
    var old = document.querySelector('.lin-bd'); if (old) old.remove();
    var m = /^(.*?[.?!])\s+([\s\S]+)$/.exec(String(msg)), bd = node('div', 'lin-bd'), card = node('div', 'lin-card');
    card.setAttribute('role', 'alertdialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-label', String(msg));
    card.appendChild(node('h3', '', m ? m[1] : String(msg))); if (m) card.appendChild(node('p', '', m[2]));
    var shut = function () { slideOut(card, bd, function () { bd.remove(); }); };
    if (yes) {
      var y = node('button', 'lin-b ' + (danger ? 'stop' : 'go'), yes); y.type = 'button';
      y.addEventListener('click', function () { bd.remove(); fn(); }); card.appendChild(y);
    }
    var n = node('button', 'lin-b', yes ? 'Cancel' : 'OK'); n.type = 'button'; n.addEventListener('click', shut); card.appendChild(n);
    bd.addEventListener('click', function (e) { if (e.target === bd) shut(); });
    bd.appendChild(card); document.body.appendChild(bd);
  }
  function popups() {
    var isNative = function (f) { return /\[native code\]/.test(Function.prototype.toString.call(f)); };
    if (isNative(window.confirm)) {
      var real = window.confirm.bind(window);
      document.addEventListener('click', function (e) { var b = e.target; pressed = b; setTimeout(function () { if (pressed === b) pressed = null; }, 0); }, true);
      window.confirm = function (msg) {
        msg = String(msg == null ? '' : msg);
        if (answered === msg) { answered = null; return true; }
        var k = ASK.filter(function (a) { return a[0].test(msg); })[0], b = pressed;
        if (!k || !b || !b.click) return real(msg);
        dialog(msg, k[1], k[2], function () {
          if (!b.isConnected) return;
          answered = msg; try { b.click(); } finally { answered = null; }
        });
        return false;
      };
    }
    if (isNative(window.alert)) window.alert = function (msg) { dialog(String(msg == null ? '' : msg), null, 0); };
  }

  // ── pop-ups: slide in, swipe down to close, page behind stays still ─────────────────────────────
  // Our add-ons' sheets. All close when their backdrop is tapped; those without that have a close button in SHUT.
  var SHEETS = '.lif-bd,.lip-bd,.lsw-bd,.lci-bd,.lit-bd';
  var OVER = SHEETS + ',.lic-bd,.lin-bd,.lih-sheet,.lih-scrim,#lhb-flow,#lic-view,#cv2-sheet,#tv2-sheet,.tv2-subsheet,.modal-overlay';
  var SHUT = '.lif-done,.lif-x,.lip-x,.lsw-x,.lci-x,.lit-x';
  function slideIn(p) { if (!CALM && p && p.animate) p.animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], { duration: 300, easing: EASE }); }
  function slideOut(p, bd, done) {
    if (CALM || !p || !p.animate) return done();
    var from = getComputedStyle(p).transform, once = false, end = function () { if (!once) { once = true; done(); } };
    bd.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' });
    p.animate([{ transform: from === 'none' ? 'translateY(0)' : from }, { transform: 'translateY(110%)' }], { duration: 200, easing: 'ease-in', fill: 'forwards' }).onfinish = end;
    setTimeout(end, 320);
  }
  function scroller(n, top) {
    for (; n && n !== top.parentNode; n = n.parentElement) if (n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
    return null;
  }
  function closeSheet(bd, panel) {
    slideOut(panel, bd, function () {
      var b = panel.querySelector(SHUT); if (b) b.click(); else bd.click();
      setTimeout(function () {                                   // it chose to stay (e.g. still saving): put it back
        if (!bd.isConnected) return;
        [bd, panel].forEach(function (x) { x.getAnimations().forEach(function (a) { a.cancel(); }); }); panel.style.transform = '';
      }, 60);
    });
  }
  function hold(bd) {
    if (bd.__lin) return; bd.__lin = 1;
    var sheet = bd.matches(SHEETS), g = null;
    bd.addEventListener('touchstart', function (e) {
      var t = e.touches[0];
      g = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, t: Date.now(), sc: scroller(e.target, bd), mode: '', d: 0,
        box: !!(e.target.closest && e.target.closest('input[type="range"]')) } : null;
      if (g) g.at0 = !g.sc || g.sc.scrollTop <= 0;
    }, { passive: true });
    bd.addEventListener('touchmove', function (e) {
      if (!g || g.box) return;
      var t = e.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y, panel = bd.firstElementChild;
      if (!g.mode) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        if (Math.abs(dx) > Math.abs(dy)) g.mode = 'side';
        else if (sheet && dy > 0 && g.at0 && panel && panel.contains(e.target)) { g.mode = 'drag'; if (document.activeElement && panel.contains(document.activeElement)) document.activeElement.blur(); }
        else g.mode = g.sc ? 'scroll' : 'lock';
        if (g.mode === 'scroll') { g.sc.style.overscrollBehavior = 'contain'; if ((dy > 0 && g.at0) || (dy < 0 && g.sc.scrollTop + g.sc.clientHeight >= g.sc.scrollHeight - 1)) g.mode = 'lock'; }
      }
      if (g.mode === 'drag') { g.d = Math.max(0, dy); panel.style.transform = 'translateY(' + g.d + 'px)'; }
      if ((g.mode === 'drag' || g.mode === 'lock') && e.cancelable) e.preventDefault();
    }, { passive: false });
    var end = function () {
      if (!g) return; var q = g, panel = bd.firstElementChild; g = null;
      if (q.mode !== 'drag' || !panel) return;
      if (q.d > 120 || (q.d > 40 && q.d / Math.max(1, Date.now() - q.t) > .5)) return closeSheet(bd, panel);
      var from = panel.style.transform; panel.style.transform = '';
      if (!CALM && panel.animate) panel.animate([{ transform: from }, { transform: 'none' }], { duration: 220, easing: EASE });
    };
    bd.addEventListener('touchend', end); bd.addEventListener('touchcancel', end);
    if ((sheet && !bd.matches('.lsw-bd')) || bd.matches('.lin-bd')) slideIn(bd.firstElementChild);
  }
  function sheets() {
    var scan = function () { Array.prototype.forEach.call(document.querySelectorAll(OVER), hold); };
    scan();
    new MutationObserver(function (l) { if (l.some(function (m) { return m.addedNodes.length; })) scan(); }).observe(document.body, { childList: true });
  }

  // ── tabs remember where you were ─────────────────────────────────────────────────────────────
  function tabs() {
    var nav = document.getElementById('cv2-nav'); if (!nav) return;
    var at = {}, KEEP = 10 * 60e3;
    var cur = function () { var b = nav.querySelector('button[aria-current="page"]'); return b ? b.getAttribute('data-id') : null; };
    nav.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button'); if (!b) return;
      var from = cur(), to = b.getAttribute('data-id');
      if (from) at[from] = { y: window.scrollY, t: Date.now() };
      if (from === to) return;                                    // the page takes the open tab back to its top
      var s = at[to]; if (!s || !s.y || Date.now() - s.t > KEEP) return;
      setTimeout(function () { if (cur() === to) window.scrollTo({ top: s.y, behavior: 'instant' }); }, 0);
    }, true);
  }

  // ── Android back button ──────────────────────────────────────────────────────────────────────
  function openOver() {
    var l = Array.prototype.filter.call(document.querySelectorAll(OVER), function (n) { return n.isConnected && !n.hidden && getComputedStyle(n).display !== 'none' && n.getClientRects().length && !n.matches('.lih-scrim'); });
    return l[l.length - 1] || null;
  }
  function closeTop(n) {
    if (n.matches(SHEETS)) return closeSheet(n, n.firstElementChild);
    if (n.id === 'cv2-sheet') return window.cv2CloseSheet();
    if (n.id === 'tv2-sheet') return window.tv2CloseSheet();
    if (n.matches('.modal-overlay')) return n.classList.remove('open');
    var b = n.querySelector('[aria-label="Close"],.back,.tv2-subclose');
    if (n.matches('.lin-bd,.lic-bd') || !b) n.click(); else b.click();
  }
  function back() {
    if (!ANDROID) return;
    var armed = false, arm = function () { if (!armed) { armed = true; history.pushState({ lin: 1 }, ''); } };
    document.addEventListener('click', arm, true);
    window.addEventListener('popstate', function () {
      if (!armed) return; armed = false;
      try {
        var n = openOver(); if (n) { closeTop(n); return arm(); }
        var b = document.querySelector('#cv2-nav button[aria-current="page"]');
        if (b && b.getAttribute('data-id') !== 'cv2home') { window.cv2Go('cv2home'); arm(); }
      } catch (e) {}
    });
  }

  window.LockedInNative = { boot: function () {
    var tries = 0;
    (function go() {
      if (!document.body.classList.contains('cv2') || !document.getElementById('cv2-nav')) { if (++tries < 40) setTimeout(go, 150); return; }
      [css, popups, sheets, tabs, back].forEach(function (f) { try { f(); } catch (e) {} });
    })();
  } };
})();
