/* ==========================================================================
   LOCKED IN · Community (Omar 2026-11-27, CoachVault parity)
   --------------------------------------------------------------------------
   Loaded by push-client.js on V2 client pages, with the client's existing login.
     Home       a "Community" card (shows once there is something in it).
     Full view  Feed (All / Announcements / Wins, likes, comments, "Share a win"
                when the coach allows it) and Leaderboard (7 days / 30 days /
                All time, "This month's leader", How points work).
   Privacy: on first open the client is asked "Show me in the community as
   <First L.>?" (Yes / Not now). Until they say yes they can read and like, and
   nobody else sees them. The server decides who is shown; this file only draws
   what it is sent (names, initials, points; never weight, photos or plan data).
   Rules: textContent only; every entry point guarded; nothing here changes the plan.
   ========================================================================== */
(function () {
  'use strict';
  if (window.LockedInCommunity) return;
  var o = null, data = null, lastLoad = 0, loading = false;
  var UI = { tab: 'feed', filter: 'all', win: 'd30', open: {}, asked: false, busy: false, draft: '', photo: null };
  var LS = function (k) { return 'lic_' + k + '_' + (o ? o.storageKey : ''); };
  var get = function (k) { try { return localStorage.getItem(LS(k)); } catch (e) { return null; } };
  var put = function (k, v) { try { localStorage.setItem(LS(k), v); } catch (e) {} };
  // line icons in the app's own style (2026-12-25): fixed paths, no client text
  function ico(d) {
    var NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true'], ['class', 'lic-ico']].forEach(function (a) { s.setAttribute(a[0], a[1]); });
    p.setAttribute('d', d); s.appendChild(p); return s;
  }
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'on') Object.keys(attrs.on).forEach(function (e) { n.addEventListener(e, attrs.on[e]); });
      else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function css() {
    if (document.getElementById('lic-css')) return;
    var s = document.createElement('style'); s.id = 'lic-css';
    s.textContent = [
      // Home entry card
      '.lic-home{display:flex;align-items:center;gap:12px;width:100%;text-align:left;font:inherit;color:var(--c-text,#16181c);background:var(--c-surface,#fff);border:1px solid var(--c-line,#e7e2d9);border-radius:var(--c-r,18px);box-shadow:var(--c-shadow,0 8px 24px -14px rgba(22,24,28,.18));padding:14px 16px;margin:14px 0 0;cursor:pointer}',
      '.lic-home .ic{flex:0 0 auto;width:40px;height:40px;border-radius:12px;background:#1b1d21;color:#fff;display:grid;place-items:center;font-size:19px}',
      '.lic-home b{display:block;font-size:16px;font-weight:800;letter-spacing:-.01em}.lic-home small{display:block;font-size:13px;color:var(--c-muted,#5d636b);margin-top:2px;line-height:1.35}',
      '.lic-home .dot{display:inline-block;min-width:18px;height:18px;padding:0 5px;border-radius:99px;background:var(--c-accent,#e8542e);color:#fff;font-size:11px;font-weight:800;line-height:18px;text-align:center;margin-left:6px;vertical-align:2px}',
      '.lic-home i{margin-left:auto;font-style:normal;font-size:22px;color:var(--c-dim,#8a8d93)}',
      // full view
      /* the Community tab in the bottom bar (2026-12-05): six tabs, and the view stops above the bar so it stays in reach */
      'body.cv2 #cv2-nav.lic-six{grid-template-columns:repeat(6,1fr)}',
      '#cv2-nav.lic-six button{font-size:10px;letter-spacing:-.01em;min-width:0}',
      '#cv2-nav.lic-six button span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '#lic-view{position:fixed;inset:0;z-index:2147482400;background:var(--c-bg,#faf9f6);color:var(--c-text,#16181c);overflow-y:auto;-webkit-overflow-scrolling:touch;font-family:inherit}',
      '#lic-view .top{position:sticky;top:0;z-index:2;background:var(--c-bg,#faf9f6);padding:calc(env(safe-area-inset-top,0px) + 10px) 16px 8px;border-bottom:1px solid var(--c-line,#e7e2d9)}',
      '#lic-view .bar{display:flex;align-items:center;gap:8px;max-width:640px;margin:0 auto}',
      '#lic-view .back{border:0;background:none;font:inherit;font-size:17px;font-weight:800;color:var(--c-text,#16181c);padding:6px 4px;cursor:pointer;display:flex;align-items:center;gap:4px}',
      '#lic-view .back span{font-size:26px;line-height:1;margin-top:-3px}',
      '#lic-view .body{max-width:640px;margin:0 auto;padding:12px 16px calc(env(safe-area-inset-bottom,0px) + 40px)}',
      '.lic-seg{display:flex;gap:4px;background:var(--c-sunk,#ebe7e0);border-radius:12px;padding:3px;margin:10px auto 0;max-width:640px}',
      '.lic-seg button{flex:1;border:0;background:none;font:inherit;font-size:14px;font-weight:700;color:var(--c-muted,#5d636b);padding:8px 6px;border-radius:10px;cursor:pointer}',
      '.lic-seg button[aria-pressed="true"]{background:var(--c-surface,#fff);color:var(--c-text,#16181c);box-shadow:0 1px 3px rgba(22,24,28,.12)}',
      '.lic-chips{display:flex;gap:6px;margin:4px 0 12px;overflow-x:auto}',
      '.lic-chips button{border:1px solid var(--c-line2,#d9d2c7);background:var(--c-surface,#fff);font:inherit;font-size:13px;font-weight:700;color:var(--c-text,#16181c);padding:7px 13px;border-radius:99px;cursor:pointer;white-space:nowrap}',
      '.lic-chips button[aria-pressed="true"]{background:var(--c-text,#16181c);border-color:var(--c-text,#16181c);color:#fff}',
      '.lic-card{background:var(--c-surface,#fff);border:1px solid var(--c-line,#e7e2d9);border-radius:var(--c-r,18px);box-shadow:var(--c-shadow,0 8px 24px -14px rgba(22,24,28,.18));padding:14px 16px;margin:0 0 12px}',
      '.lic-who{display:flex;align-items:center;gap:10px;margin-bottom:8px}',
      '.lic-av{flex:0 0 auto;width:36px;height:36px;border-radius:50%;background:var(--c-text,#16181c);color:#fff;font-weight:800;font-size:13px;display:grid;place-items:center;letter-spacing:.02em}',
      '.lic-av.coach{background:var(--c-accent,#e8542e)}.lic-av.sm{width:28px;height:28px;font-size:11px}',
      '.lic-who b{font-size:14.5px;font-weight:800}.lic-who small{display:block;font-size:12px;color:var(--c-muted,#5d636b);margin-top:1px}',
      '.lic-tag{display:inline-block;font-size:11px;font-weight:800;padding:2px 8px;border-radius:99px;margin-left:6px;vertical-align:1px;background:var(--c-surface2,#f5f3ef);color:var(--c-muted,#5d636b)}',
      '.lic-tag.ann{background:var(--c-tint,#fff3ed);color:var(--c-ink,#b23d17)}.lic-tag.win{background:var(--c-ok-tint,#edf6f1);color:var(--c-ok,#0f7a48)}',
      '.lic-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:15px;line-height:1.5;color:var(--c-text,#16181c)}',
      '.lic-acts{display:flex;gap:6px;margin-top:10px;align-items:center}',
      '.lic-acts button{border:1px solid var(--c-line,#e7e2d9);background:var(--c-surface,#fff);font:inherit;font-size:13.5px;font-weight:700;color:var(--c-text,#16181c);padding:6px 12px;border-radius:99px;cursor:pointer}',
      '.lic-acts button.on{background:var(--c-tint,#fff3ed);border-color:var(--c-edge,#fbd5c5);color:var(--c-accent,#e8542e)}',
      '.lic-acts .del{margin-left:auto;border:0;background:none;color:var(--c-dim,#8a8d93);font-size:12.5px;padding:6px 4px}',
      '.lic-cms{margin-top:10px;border-top:1px solid var(--c-line,#e7e2d9);padding-top:8px}',
      '.lic-cm{display:flex;gap:8px;padding:6px 0}.lic-cm div{min-width:0;flex:1}.lic-cm b{font-size:13px;font-weight:800}.lic-cm p{margin:1px 0 0;font-size:14px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--c-text,#16181c)}',
      '.lic-cm small{font-size:11.5px;color:var(--c-dim,#8a8d93);margin-left:6px;font-weight:600}.lic-cm .del{border:0;background:none;font:inherit;font-size:12px;color:var(--c-dim,#8a8d93);cursor:pointer;padding:0 0 0 6px}',
      '.lic-write{display:flex;gap:6px;margin-top:8px}',
      // photos + pin (2026-12-09)
      '.lic-write-row{display:flex;justify-content:space-between;gap:8px;margin-top:8px}.lic-btn.ghost{background:var(--c-surface2,#f5f3ef)!important;color:var(--c-text,#16181c)!important}',
      '.lic-prev{position:relative;margin-top:8px}.lic-prev:empty{display:none}.lic-prev img{display:block;max-width:100%;max-height:220px;border-radius:12px}',
      '.lic-prev-x{position:absolute;top:6px;left:6px;width:32px;height:32px;border-radius:50%;border:0;background:rgba(22,24,28,.75)!important;color:#fff!important;font-family:inherit;font-weight:700;font-size:18px;line-height:1;cursor:pointer;padding:0;margin:0}',
      '#lic-win-in{display:block;width:100%;box-sizing:border-box}','.lic-img{display:block;width:100%;height:auto;max-height:520px;object-fit:contain;border-radius:12px;margin-top:10px;background:var(--c-surface2,#f5f3ef);cursor:zoom-in}',
      '.lic-pin{font-size:12px;font-weight:800;color:var(--c-ink,#b23d17);margin-bottom:8px}.lic-post.pinned{border-color:var(--c-edge,#fbd5c5)}',
      '.lic-zoom{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.9);display:flex;align-items:center;justify-content:center;cursor:zoom-out}.lic-zoom img{max-width:100%;max-height:100%}',
      '.lic-in{flex:1;min-width:0;border:1px solid var(--c-line2,#d9d2c7);border-radius:12px;padding:9px 12px;font:inherit;font-size:16px;background:var(--c-surface,#fff);color:var(--c-text,#16181c);resize:vertical}',
      '.lic-btn{border:0;border-radius:12px;padding:9px 14px;font:inherit;font-size:14px;font-weight:800;background:var(--c-text,#16181c);color:#fff;cursor:pointer}',
      '.lic-btn.ghost{background:var(--c-surface2,#f5f3ef);color:var(--c-text,#16181c)}.lic-btn:disabled{opacity:.5}',
      '.lic-note{font-size:13px;color:var(--c-muted,#5d636b);line-height:1.45;margin:6px 0 0}',
      '.lic-empty{text-align:center;color:var(--c-muted,#5d636b);font-size:14px;padding:28px 10px}',
      // leaderboard
      '.lic-hero{background:#1b1d21;color:#fff;border-radius:22px;padding:18px;margin:0 0 12px;box-shadow:0 14px 34px -18px rgba(22,24,28,.55);display:flex;gap:14px;align-items:center}',
      '.lic-hero .lic-av{width:52px;height:52px;font-size:18px;background:var(--c-accent,#e8542e)}',
      '.lic-hero small{display:block;font-size:12.5px;font-weight:700;color:rgba(255,255,255,.6)}.lic-hero b{display:block;font-size:21px;font-weight:800;letter-spacing:-.01em;margin-top:2px}',
      '.lic-hero .sub{display:block;font-size:13.5px;color:rgba(255,255,255,.78);margin-top:2px}.lic-hero em{display:block;font-style:normal;font-size:13px;color:#ffd2c2;margin-top:6px;font-weight:600}',
      '.lic-row{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid var(--c-line,#e7e2d9)}.lic-row:last-child{border-bottom:0}',
      '.lic-row .rk{width:26px;text-align:center;font-weight:800;font-size:15px;color:var(--c-muted,#5d636b);font-variant-numeric:tabular-nums}',
      '.lic-row .nm{flex:1;min-width:0;font-weight:700;font-size:15px}.lic-row .pt{font-weight:800;font-size:15px;font-variant-numeric:tabular-nums}.lic-row .pt small{font-size:11.5px;color:var(--c-muted,#5d636b);font-weight:700;margin-left:3px}',
      '.lic-row.m1 .rk,.lic-row.m2 .rk,.lic-row.m3 .rk{width:26px;height:26px;line-height:26px;border-radius:50%;font-size:13px;color:#fff}.lic-row.m1 .rk{background:#c9951c}.lic-row.m2 .rk{background:#8d949c}.lic-row.m3 .rk{background:#b06a3b}',
      '.lic-pill{margin-left:auto;font-size:12.5px;font-weight:800;color:var(--c-ink,#b23d17);background:var(--c-tint,#fff3ed);border:1px solid var(--c-edge,#fbd5c5);border-radius:999px;padding:5px 10px;white-space:nowrap;font-variant-numeric:tabular-nums}',
      '.lic-you{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:12px 0 0;padding:14px 16px;border-radius:18px;background:var(--c-surface,#fff);border:1px solid var(--c-line,#e7e2d9)}.lic-you.on{background:var(--c-tint,#fff3ed);border-color:var(--c-edge,#fbd5c5)}',
      '.lic-you > div{min-width:0}.lic-you small{display:block;font-size:12px;font-weight:700;color:var(--c-muted,#5d636b)}.lic-you b{display:block;font-size:20px;font-weight:800;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.lic-you span{display:block;font-size:13px;font-weight:600;color:var(--c-muted,#5d636b);margin-top:1px}',
      '.lic-you .lic-btn{flex:0 0 auto;background:var(--c-accent,#e8542e)!important;color:#fff!important;min-height:44px;border-radius:14px}',
      '.lic-how summary{display:flex;align-items:center;justify-content:space-between;cursor:pointer;list-style:none;min-height:32px;-webkit-tap-highlight-color:transparent}.lic-how summary::-webkit-details-marker{display:none}.lic-how summary b{font-size:15px;font-weight:800}.lic-how summary i{font-style:normal;font-size:18px;color:var(--c-muted,#5d636b);transition:transform .15s}.lic-how[open] summary i{transform:rotate(90deg)}.lic-how[open] ul{margin-top:8px}',
      '.lic-row.me{background:var(--c-tint,#fff3ed);margin:0 -10px;padding:9px 10px;border-radius:12px}',
      '.lic-how h3,#lic-view .lic-how h3{margin:0 0 6px;font-size:15px!important;font-weight:800;color:var(--c-text,#16181c)}.lic-how ul{margin:0;padding:0;list-style:none}.lic-how li{display:flex;justify-content:space-between;font-size:14px;padding:5px 0;border-bottom:1px solid var(--c-line,#e7e2d9)}.lic-how li:last-child{border-bottom:0}.lic-how li span{color:var(--c-muted,#5d636b)}',
      // opt-in sheet
      '.lic-bd{position:fixed;inset:0;z-index:2147482600;background:rgba(10,12,16,.45);display:flex;align-items:flex-end;justify-content:center}',
      '.lic-sheet{background:var(--c-surface,#fff);color:var(--c-text,#16181c);width:100%;max-width:520px;border-radius:22px 22px 0 0;padding:20px 18px calc(env(safe-area-inset-bottom,0px) + 18px);box-shadow:0 -10px 40px -10px rgba(0,0,0,.35)}',
      '.lic-sheet h3{margin:0 0 6px;font-size:19px!important;font-weight:800;letter-spacing:-.01em;color:var(--c-text,#16181c)}.lic-sheet p{margin:0 0 10px;font-size:14.5px;line-height:1.5;color:var(--c-muted,#5d636b)}.lic-sheet p b{color:var(--c-text,#16181c)}',
      '.lic-sheet .row{display:flex;gap:8px;margin-top:14px}.lic-sheet .row .lic-btn{flex:1;padding:13px;font-size:15px}',
      '.lic-toast{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 24px);transform:translateX(-50%);z-index:2147482700;background:#16181c;color:#fff;font-size:14px;font-weight:600;padding:11px 16px;border-radius:999px;box-shadow:0 12px 30px -10px rgba(0,0,0,.5);max-width:88vw;text-align:center}',
    ].join('');
    document.head.appendChild(s);
  }

  // ── helpers ──
  function ago(isoStr) {
    var t = Date.parse(isoStr); if (!isFinite(t)) return '';
    var m = Math.max(0, Math.floor((Date.now() - t) / 60000));
    if (m < 1) return 'just now'; if (m < 60) return m + 'm ago'; if (m < 1440) return Math.floor(m / 60) + 'h ago';
    if (m < 7 * 1440) return Math.floor(m / 1440) + 'd ago';
    try { return new Date(t).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }); } catch (e) { return ''; }
  }
  function toast(msg) {
    var old = document.querySelector('.lic-toast'); if (old) old.remove();
    var n = el('div', { class: 'lic-toast', role: 'status', text: msg }); document.body.appendChild(n);
    setTimeout(function () { if (n.parentNode) n.remove(); }, 2600);
  }
  var readOnly = function () { return window.__COACH_VIEW === true; };
  // coach's "View plan": the dashboard that opened this page hands over this client's feed (see habits-client.js)
  function fromCoach() {
    return new Promise(function (res) {
      (function wait(n) {
        var p = null;
        try { p = window.opener && window.opener.LockedInPreview && window.opener.LockedInPreview(o.storageKey); } catch (e) {}
        if (p && p.community && p.community.ok) return res(p.community);
        if (n >= 40 || (p && p.failed)) return res(null);
        setTimeout(function () { wait(n + 1); }, 500);
      })(0);
    });
  }
  function api(type, extra) {
    var tok = null; try { tok = o.getToken(); } catch (e) {}
    if (!tok) return Promise.reject(new Error('no_login'));
    if (readOnly()) return type === 'communityFeed' ? fromCoach() : Promise.resolve({ ok: false, error: 'read_only' });
    var b = { type: type, storageKey: o.storageKey, token: tok };
    Object.keys(extra || {}).forEach(function (k) { b[k] = extra[k]; });
    return fetch(o.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(b) })
      .then(function (r) { return r.json(); });
  }
  var WHY = { bad_image: 'That photo didn\'t work. Try another one.', read_only: 'Read only. This is the coach view.', not_joined: 'Join the community first.', posting_off: 'Posting is switched off right now.', too_long: 'That\'s a bit long. Make it shorter.',
              empty: 'Write something first.', slow_down: 'That\'s plenty for today. Try again tomorrow.', not_found: 'That post is gone.', not_yours: 'You can only delete your own.' };
  function fail(j) { toast((j && WHY[j.error]) || 'Couldn\'t do that. Check your connection and try again.'); }
  function avatar(a, sm) { return el('span', { class: 'lic-av' + (a.coach ? ' coach' : '') + (sm ? ' sm' : ''), 'aria-hidden': 'true', text: a.initials || '?' }); }
  function whoName(a) { return a.me ? 'You' : a.name; }
  function newCount() {
    var seen = Number(get('seen') || 0);
    return ((data && data.posts) || []).filter(function (p) { return !p.author.me && Date.parse(p.createdAt) > seen; }).length;
  }

  // ── Home entry ──
  function homeCard() {
    if (!data) return null;
    var hasAny = (data.posts || []).length || (data.leaderboard && data.leaderboard.d30 && data.leaderboard.d30.length);
    if (!hasAny) return null;
    if (document.getElementById('lic-tab') && document.getElementById('lhb-rank')) return null;   // the tab (with its dot) and the "This month" tile already lead there
    var n = newCount(), sub;
    if (n) sub = n + ' new post' + (n > 1 ? 's' : '');
    else if (data.leader) sub = 'This month\'s leader: ' + (data.leader.me ? 'You' : data.leader.name) + ' · ' + data.leader.points + ' points';
    else sub = 'Wins, news and the leaderboard';
    return el('button', { type: 'button', class: 'lic-home', id: 'lic-home', on: { click: openView } }, [
      el('span', { class: 'ic', 'aria-hidden': 'true' }, [ico('M8 4h8v5a4 4 0 0 1-8 0V4zM8 6H5a3 3 0 0 0 3.2 4M16 6h3a3 3 0 0 1-3.2 4M12 13v4M8.5 20h7')]),
      el('span', {}, [el('b', {}, ['Community', n ? el('span', { class: 'dot', text: String(n) }) : null]), el('small', { text: sub })]),
      el('i', { 'aria-hidden': 'true', text: '›' })]);
  }
  function renderHome() {
    try {
      var home = document.getElementById('cv2-cv2home-page'); if (!home) return;
      tabDot();
      var old = document.getElementById('lic-home'), card = homeCard();
      if (!card) { if (old) old.remove(); return; }
      if (old) { old.replaceWith(card); return; }
      var anchor = home.querySelector('.cv2-seclabel');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(card, anchor); else home.appendChild(card);
    } catch (e) {}
  }

  // ── full view ──
  function openView() {
    try {
      var v = document.getElementById('lic-view');
      if (!v) {
        v = el('div', { id: 'lic-view', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Community' });
        document.body.appendChild(v);
      }
      v.hidden = false; document.documentElement.style.overflow = 'hidden';
      tabOn(v);
      drawView();
      if (data && data.me && !data.me.asked && !UI.asked) askJoin();
      if (Date.now() - lastLoad > 60e3) load();
      if (data) { put('seen', String(Date.now())); renderHome(); }
    } catch (e) {}
  }
  function closeView() {
    var v = document.getElementById('lic-view'); if (v) { v.hidden = true; v.innerHTML = ''; }
    document.documentElement.style.overflow = '';
    var s = document.querySelector('.lic-bd'); if (s) s.remove();
    tabOff();
    renderHome();
  }
  // ── the Community tab in the app's bottom bar. Always there (even before the first post), so anyone can open it and join. ──
  var SVGNS = 'http://www.w3.org/2000/svg', prevTab = null;
  function navTab() {
    try {
      var nav = document.getElementById('cv2-nav'); if (!nav || document.getElementById('lic-tab')) return;
      var ic = document.createElementNS(SVGNS, 'svg');
      [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']].forEach(function (a) { ic.setAttribute(a[0], a[1]); });
      var pa = document.createElementNS(SVGNS, 'path');
      pa.setAttribute('d', 'M8 4h8v5a4 4 0 0 1-8 0V4zM8 6H5a3 3 0 0 0 3.2 4M16 6h3a3 3 0 0 1-3.2 4M12 13v4M8.5 20h7M10 17h4');
      ic.appendChild(pa);
      var b = el('button', { type: 'button', id: 'lic-tab', 'data-id': 'lic-community', on: { click: function () { var v = document.getElementById('lic-view'); if (!v || v.hidden) openView(); } } }, [ic, el('span', { text: 'Community' })]);
      var coach = nav.querySelector('button[data-id="cv2coach"]');
      if (coach) nav.insertBefore(b, coach); else nav.appendChild(b);
      nav.classList.add('lic-six');
      // any other tab closes the community view; the app then marks that tab itself
      nav.addEventListener('click', function (e) { var t = e.target.closest && e.target.closest('button'); if (t && t !== b) { prevTab = null; var v = document.getElementById('lic-view'); if (v && !v.hidden) closeView(); } }, true);
      tabDot();
    } catch (e) {}
  }
  function tabOn(v) {
    var nav = document.getElementById('cv2-nav'), b = document.getElementById('lic-tab'); if (!nav || !b) return;
    v.style.bottom = nav.offsetHeight + 'px';
    var cur = nav.querySelector('button[aria-current="page"]'); if (cur && cur !== b) { prevTab = cur; cur.removeAttribute('aria-current'); }
    b.setAttribute('aria-current', 'page');
  }
  function tabOff() {
    var b = document.getElementById('lic-tab'); if (!b) return;
    b.removeAttribute('aria-current');
    if (prevTab && prevTab.isConnected) prevTab.setAttribute('aria-current', 'page');
    prevTab = null; tabDot();
  }
  function tabDot() {
    var b = document.getElementById('lic-tab'); if (!b) return;
    var n = 0; try { n = data ? newCount() : 0; } catch (e) {}
    var dot = b.querySelector('.badge');
    if (n && !dot) b.appendChild(el('i', { class: 'badge' }));
    if (!n && dot) dot.remove();
    b.setAttribute('aria-label', 'Community' + (n ? ', ' + n + ' new' : ''));
  }
  function seg(items, cur, on) {
    return el('div', { class: 'lic-seg', role: 'tablist' }, items.map(function (it) {
      return el('button', { type: 'button', role: 'tab', 'aria-pressed': String(cur === it[0]), 'data-v': it[0], on: { click: function () { on(it[0]); } }, text: it[1] });
    }));
  }
  function drawView() {
    var v = document.getElementById('lic-view'); if (!v || v.hidden) return;
    var keepY = v.scrollTop; v.innerHTML = '';
    v.appendChild(el('div', { class: 'top' }, [
      el('div', { class: 'bar' }, [el('button', { type: 'button', class: 'back', 'aria-label': 'Back', on: { click: closeView } }, [el('span', { 'aria-hidden': 'true', text: '‹' }), 'Community']),
        data && data.me && data.me.points ? el('span', { class: 'lic-pill', id: 'lic-pts', text: (Number(data.me.points.d30) || 0) + ' pts this month' }) : null]),
      seg([['feed', 'Feed'], ['board', 'Leaderboard']], UI.tab, function (t) { UI.tab = t; drawView(); v.scrollTop = 0; })]));
    var body = el('div', { class: 'body', id: 'lic-body' });
    v.appendChild(body);
    if (!data) { body.appendChild(el('div', { class: 'lic-empty', text: loading ? 'Loading…' : 'Couldn\'t load the community. Check your connection.' })); return; }
    if (UI.tab === 'feed') drawFeed(body); else { drawBoard(body); if (data.me.optedIn || data.me.hiddenByCoach) body.appendChild(meCard()); }
    v.scrollTop = keepY;
  }
  function drawFeed(body) {
    var chips = el('div', { class: 'lic-chips' }, [['all', 'All'], ['announcement', 'Announcements'], ['win', 'Wins']].map(function (c) {
      return el('button', { type: 'button', 'aria-pressed': String(UI.filter === c[0]), 'data-f': c[0], on: { click: function () { UI.filter = c[0]; drawView(); } }, text: c[1] });
    }));
    body.appendChild(chips);
    if (data.me.canPost) body.appendChild(composer());
    var posts = (data.posts || []).filter(function (p) { return UI.filter === 'all' || p.kind === UI.filter; });
    if (!posts.length) body.appendChild(el('div', { class: 'lic-empty', text: UI.filter === 'win' ? 'No wins yet. They\'ll show here.' : UI.filter === 'announcement' ? 'No announcements yet.' : 'Nothing here yet. News from Omar and wins from the team will show here. The Leaderboard tab shows how points work.' }));
    posts.forEach(function (p) { body.appendChild(postCard(p)); });
  }
  // a phone photo is several MB: shrink to 1280 px on the long side and re-save as JPEG before it is sent
  function shrink(file) {
    return new Promise(function (res, rej) {
      if (!file || !/^image\//.test(file.type || '')) return rej(new Error('not_image'));
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        try {
          var k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight)), w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
          var cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(url); res(cv.toDataURL('image/jpeg', 0.82));
        } catch (e) { URL.revokeObjectURL(url); rej(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('bad_image')); };
      img.src = url;
    });
  }
  function composer() {
    var ta = el('textarea', { class: 'lic-in', id: 'lic-win-in', rows: '2', maxlength: '1000', placeholder: 'Share a win: a PB, a week you nailed, anything you\'re proud of', 'aria-label': 'Share a win' });
    ta.value = UI.draft || ''; ta.addEventListener('input', function () { UI.draft = ta.value; });
    var file = el('input', { type: 'file', accept: 'image/*', id: 'lic-win-file', hidden: '' });
    var prev = el('div', { class: 'lic-prev', id: 'lic-win-prev' });
    var drawPrev = function () {
      prev.textContent = '';
      if (!UI.photo) return;
      var im = el('img', { alt: 'Your photo' }); im.src = UI.photo;
      prev.appendChild(im);
      prev.appendChild(el('button', { type: 'button', class: 'lic-prev-x', 'aria-label': 'Remove photo', text: '×', on: { click: function () { UI.photo = null; file.value = ''; drawPrev(); } } }));
    };
    file.addEventListener('change', function () {
      var f = file.files && file.files[0]; if (!f) return;
      shrink(f).then(function (d) { UI.photo = d; drawPrev(); }, function () { toast('That file isn\'t a photo I can use.'); file.value = ''; });
    });
    var pick = el('button', { type: 'button', class: 'lic-btn ghost', id: 'lic-win-photo', text: 'Add photo', on: { click: function () { file.click(); } } });
    var btn = el('button', { type: 'button', class: 'lic-btn', id: 'lic-win-go', text: 'Post', on: { click: function () {
      var txt = ta.value.trim(); if ((!txt && !UI.photo) || UI.busy) return;
      UI.busy = true; btn.disabled = true; btn.textContent = 'Posting…';
      var b = { body: txt }; if (UI.photo) b.image = UI.photo;
      api('communityPost', b).then(function (j) {
        UI.busy = false; btn.disabled = false; btn.textContent = 'Post';
        if (!j || !j.ok) return fail(j);
        UI.draft = ''; UI.photo = null; toast(j.photo === false ? 'Posted, but the photo didn\'t upload' : 'Posted'); UI.filter = 'all'; load();
      }, function () { UI.busy = false; btn.disabled = false; btn.textContent = 'Post'; fail(); });
    } } });
    drawPrev();
    return el('div', { class: 'lic-card' }, [el('div', { class: 'lic-who' }, [el('b', { text: 'Share a win' })]), ta, prev, file, el('div', { class: 'lic-write-row' }, [pick, btn])]);
  }
  // the photo link is short-lived: a photo that no longer loads (an old cached feed) is dropped, never shown broken
  function postImg(p) {
    if (!p.image || !/^https?:\/\//.test(p.image)) return null;
    var im = el('img', { class: 'lic-img', alt: 'Photo from ' + (p.author.me ? 'you' : p.author.name), loading: 'lazy' });
    im.addEventListener('error', function () { if (im.parentNode) im.parentNode.removeChild(im); });
    im.addEventListener('click', function () { zoom(p.image); });
    im.src = p.image;
    return im;
  }
  function zoom(src) {
    var bd = el('div', { class: 'lic-zoom', role: 'dialog', 'aria-label': 'Photo', on: { click: function () { bd.remove(); } } }, [el('img', { alt: '' })]);
    bd.firstChild.src = src; document.body.appendChild(bd);
  }
  function postCard(p) {
    var open = !!UI.open[p.id];
    var tag = p.kind === 'announcement' ? el('span', { class: 'lic-tag ann', text: 'Announcement' }) : el('span', { class: 'lic-tag win', text: 'Win' });
    var like = el('button', { type: 'button', class: p.liked ? 'on' : '', 'aria-pressed': String(!!p.liked), 'data-like': String(p.id), 'aria-label': p.liked ? 'Unlike' : 'Like',
      text: (p.liked ? '♥ ' : '♡ ') + (p.likes || 0), on: { click: function () { react(p); } } });
    var cmBtn = el('button', { type: 'button', 'data-cm': String(p.id), 'aria-expanded': String(open), 'aria-label': (p.comments || []).length + ' comments',
      on: { click: function () { UI.open[p.id] = !UI.open[p.id]; drawView(); } } }, [ico('M5 5h14v10h-8l-4 4v-4H5z'), String((p.comments || []).length)]);
    var acts = el('div', { class: 'lic-acts' }, [like, cmBtn, p.author.me ? el('button', { type: 'button', class: 'del', text: 'Delete', on: { click: function () { remove({ postId: p.id }, 'Delete your post?'); } } }) : null]);
    var card = el('div', { class: 'lic-card lic-post', 'data-post': String(p.id) }, [
      el('div', { class: 'lic-who' }, [avatar(p.author), el('div', {}, [el('b', {}, [whoName(p.author), p.author.coach ? el('span', { class: 'lic-tag', text: 'Coach' }) : null, tag]), el('small', { text: ago(p.createdAt) })])]),
      p.body ? el('p', { class: 'lic-text', text: p.body }) : null, postImg(p), acts]);
    if (p.pinned) { card.classList.add('pinned'); card.insertBefore(el('div', { class: 'lic-pin' }, [ico('M9 4h6l-1 6 3 3H7l3-3zM12 13v7'), 'Pinned']), card.firstChild); }
    if (open) card.appendChild(comments(p));
    return card;
  }
  function comments(p) {
    var box = el('div', { class: 'lic-cms' });
    (p.comments || []).forEach(function (c) {
      box.appendChild(el('div', { class: 'lic-cm' }, [avatar(c.author, true), el('div', {}, [
        el('b', {}, [whoName(c.author), el('small', { text: ago(c.createdAt) }),
          c.author.me ? el('button', { type: 'button', class: 'del', text: 'Delete', on: { click: function () { remove({ commentId: c.id }, 'Delete your comment?'); } } }) : null]),
        el('p', { text: c.body })])]));
    });
    if (data.me.canComment) {
      var ta = el('input', { class: 'lic-in', type: 'text', maxlength: '500', placeholder: 'Write a comment', 'aria-label': 'Write a comment', 'data-cmin': String(p.id) });
      var send = function () {
        var txt = ta.value.trim(); if (!txt || UI.busy) return;
        UI.busy = true;
        api('communityComment', { postId: p.id, body: txt }).then(function (j) { UI.busy = false; if (!j || !j.ok) return fail(j); ta.value = ''; load(); }, function () { UI.busy = false; fail(); });
      };
      ta.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); send(); } });
      box.appendChild(el('div', { class: 'lic-write' }, [ta, el('button', { type: 'button', class: 'lic-btn', text: 'Send', on: { click: send } })]));
    } else if (!data.me.hiddenByCoach) {
      box.appendChild(el('p', { class: 'lic-note' }, ['Join the community to comment. ', el('button', { type: 'button', class: 'lic-btn ghost', text: 'Join', on: { click: askJoin } })]));
    }
    return box;
  }
  function react(p) {
    var want = !p.liked;
    p.liked = want; p.likes = Math.max(0, (p.likes || 0) + (want ? 1 : -1)); drawView();   // show it straight away
    api('communityReact', { postId: p.id, like: want }).then(function (j) {
      if (j && j.ok) { p.likes = j.likes; p.liked = j.liked; drawView(); return; }
      p.liked = !want; p.likes = Math.max(0, p.likes + (want ? -1 : 1)); drawView(); fail(j);
    }, function () { p.liked = !want; p.likes = Math.max(0, p.likes + (want ? -1 : 1)); drawView(); fail(); });
  }
  function remove(ids, q) {
    if (!window.confirm(q)) return;
    api('communityDelete', ids).then(function (j) { if (!j || !j.ok) return fail(j); toast('Deleted'); load(); }, function () { fail(); });
  }
  function drawBoard(body) {
    var L = data.leader;
    if (L) {
      body.appendChild(el('div', { class: 'lic-hero', id: 'lic-leader' }, [el('span', { class: 'lic-av', 'aria-hidden': 'true', text: L.initials }), el('div', {}, [
        el('small', { text: 'This month\'s leader' }), el('b', { text: L.me ? 'You, ' + L.name : L.name }), el('span', { class: 'sub', text: L.points + ' points in the last 30 days' }),
        data.settings && data.settings.prizeText ? el('em', { text: data.settings.prizeText }) : null])]));
    }
    body.appendChild(seg([['d7', '7 days'], ['d30', '30 days'], ['all', 'All time']], UI.win, function (w) { UI.win = w; drawView(); }));
    var rows = (data.leaderboard && data.leaderboard[UI.win]) || [];
    // where you stand, first: your points, your place and who is just ahead; or one button to join
    var me = data.me, pts = (me.points || {})[UI.win] || 0, mineRow = rows.filter(function (r) { return r.me; })[0] || null, ahead = null;
    if (mineRow) rows.forEach(function (r) { if (!r.me && r.points > mineRow.points && (!ahead || r.points < ahead.points)) ahead = r; });
    var ord = function (n) { var v = n % 100, s = ['th', 'st', 'nd', 'rd']; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
    var joined = me.optedIn && !me.hiddenByCoach;
    var you = el('div', { class: 'lic-you' + (mineRow ? ' on' : ''), id: 'lic-you' }, [
      el('div', {}, [el('small', { text: mineRow ? 'You' : 'Not on the board yet' }),
        el('b', { text: mineRow ? ord(mineRow.rank) + ' · ' + mineRow.points + ' pts' : 'Your points: ' + pts }),
        el('span', { text: mineRow ? (ahead ? (ahead.points - mineRow.points) + ' behind ' + ahead.name : mineRow.rank === 1 ? 'Top of the board' : 'Level with the leader')
          : me.hiddenByCoach ? 'Your coach has your name switched off for now.' : joined ? 'Log something to get on the board.' : 'Only you can see this until you join.' })]),
      !me.optedIn && !me.hiddenByCoach ? el('button', { type: 'button', class: 'lic-btn', id: 'lic-me-toggle', text: 'Join as ' + me.name, on: { click: function () { join(true); } } }) : null]);
    body.appendChild(you);
    var card = el('div', { class: 'lic-card', id: 'lic-board', style: 'margin-top:12px' });
    if (!rows.length) card.appendChild(el('div', { class: 'lic-empty', text: 'No one on the board yet. Log your workouts, meals and weigh-ins to get on it.' }));
    rows.forEach(function (r) {
      card.appendChild(el('div', { class: 'lic-row' + (r.me ? ' me' : '') + (r.rank <= 3 ? ' m' + r.rank : '') }, [el('span', { class: 'rk', text: String(r.rank) }), avatar(r, true),
        el('span', { class: 'nm', text: r.me ? r.name + ' (you)' : r.name }), el('span', { class: 'pt' }, [String(r.points), el('small', { text: 'pts' })])]));
    });
    body.appendChild(card);
    var how = el('details', { class: 'lic-card lic-how', id: 'lic-how' }, [el('summary', {}, [el('b', { text: 'How points work' }), el('i', { 'aria-hidden': 'true', text: '›' })]), el('ul', {}, (data.pointsRules || []).map(function (r) {
      return el('li', {}, [el('b', { text: r.label }), el('span', { text: r.points + ' point' + (r.points > 1 ? 's' : '') + (r.perDay > 1 ? ' each, up to ' + r.perDay + ' a day' : r.label === 'Weekly check-in' ? '' : ' a day') })]);
    })), el('p', { class: 'lic-note', text: 'It\'s about showing up and logging, not about your weight. The board only shows people who chose to join.' })]);
    body.appendChild(how);
  }
  function meCard() {
    var me = data.me, c = el('div', { class: 'lic-card', id: 'lic-me' });
    if (me.hiddenByCoach) { c.appendChild(el('p', { class: 'lic-note', text: 'Your coach has your name switched off in the community for now. You can still read and like posts.' })); return c; }
    c.appendChild(el('div', { class: 'lic-who' }, [el('div', {}, [el('b', { text: 'Your name in the community' }),
      el('small', { text: me.optedIn ? 'Shown as ' + me.name + '. Others see your posts, comments and points.' : 'Not shown. Others can\'t see you, your likes or your points.' })])]));
    c.appendChild(el('button', { type: 'button', class: 'lic-btn ghost', id: 'lic-me-toggle', text: me.optedIn ? 'Stop showing me' : 'Show me as ' + me.name, on: { click: function () { join(!me.optedIn); } } }));
    return c;
  }
  function askJoin() {
    if (!data || document.querySelector('.lic-bd') || data.me.hiddenByCoach) return;
    UI.asked = true;
    var bd = el('div', { class: 'lic-bd', id: 'lic-ask' });
    var close = function () { bd.remove(); };
    bd.appendChild(el('div', { class: 'lic-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'lic-ask-h' }, [
      el('h3', { id: 'lic-ask-h', text: 'Join the community?' }),
      el('p', {}, ['Show me in the community as ', el('b', { text: data.me.name }), '?']),
      el('p', { text: 'Other clients will see that name, your initials, your posts and comments, and your points. Never your weight, photos or plan.' }),
      el('p', { text: 'Say Not now and you can still read and like posts. You can change this any time.' }),
      el('div', { class: 'row' }, [
        el('button', { type: 'button', class: 'lic-btn ghost', id: 'lic-ask-no', text: 'Not now', on: { click: function () { close(); join(false); } } }),
        el('button', { type: 'button', class: 'lic-btn', id: 'lic-ask-yes', text: 'Yes', on: { click: function () { close(); join(true); } } })])]));
    bd.addEventListener('click', function (e) { if (e.target === bd) close(); });
    document.body.appendChild(bd);
  }
  function join(yes) {
    api('communityJoin', { optIn: yes }).then(function (j) {
      if (!j || !j.ok) return fail(j);
      toast(yes ? 'You\'re in as ' + j.name : 'Okay. You\'re not shown.'); load();
    }, function () { fail(); });
  }

  function load() {
    if (loading) return;
    var tok = null; try { tok = o.getToken(); } catch (e) {}
    if (!tok) return;
    loading = true; lastLoad = Date.now();
    api('communityFeed', {}).then(function (j) {
      loading = false;
      if (j && j.ok) {
        data = j; renderHome(); drawView();
        try { if (window.LockedInHabits && window.LockedInHabits.refresh) window.LockedInHabits.refresh(); } catch (e) {}
        var v = document.getElementById('lic-view');
        if (v && !v.hidden) { put('seen', String(Date.now())); if (!j.me.asked && !UI.asked && !readOnly()) askJoin(); }
      } else drawView();
    }, function () { loading = false; drawView(); });
  }
  function boot(opts) {
    try {
      if (o || !opts || !opts.storageKey || typeof opts.getToken !== 'function' || !/^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/api$/.test(opts.apiUrl || '')) return;
      if (!document.body.classList.contains('cv2')) return;   // V2 screens only
      o = opts; css(); navTab();
      var home = document.getElementById('cv2-cv2home-page');
      if (home && window.MutationObserver) new MutationObserver(function () { if (!document.getElementById('lic-home')) renderHome(); }).observe(home, { childList: true });
      document.addEventListener('visibilitychange', function () { if (!document.hidden && Date.now() - lastLoad > 30 * 60e3) load(); });
      document.addEventListener('keydown', function (e) { var v = document.getElementById('lic-view'); if (e.key === 'Escape' && v && !v.hidden) { var s = document.querySelector('.lic-bd'); if (s) s.remove(); else closeView(); } });
      load();
    } catch (e) {}
  }
  // for the Home card (habits-client.js): this month's points, and rank + who is just ahead once they have joined
  function summary() {
    if (!data || !data.me || !data.me.points) return null;
    var rows = (data.leaderboard && data.leaderboard.d30) || [], mine = rows.filter(function (r) { return r.me; })[0] || null, ahead = null;
    if (mine) rows.forEach(function (r) { if (!r.me && r.points > mine.points && (!ahead || r.points < ahead.points)) ahead = r; });
    return { joined: !!data.me.optedIn, points: Number(data.me.points.d30) || 0, rank: mine ? mine.rank : null,
      ahead: ahead ? { name: ahead.name, gap: ahead.points - mine.points } : null };
  }
  window.LockedInCommunity = { boot: boot, open: openView, summary: summary };
})();
