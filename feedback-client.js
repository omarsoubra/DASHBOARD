/* ==========================================================================
   LOCKED IN · Coach video / voice feedback (Omar 2026-11-27)
   --------------------------------------------------------------------------
   Loaded by push-client.js with the client's existing login. One read
   (clientMediaList) per open; it returns ONLY this client's media, with
   signed links that expire after an hour (re-read when they get old).
     Home   "Omar's feedback on your check-in": the newest video, voice note or
            Loom from Omar, with a "New" dot until it is played.
            "Your coach has reviewed your check-in".
     Coach  "Video feedback": every one he has sent, newest first.
   Playing one tells the server it was seen (clientMediaSeen, own rows only).
   iPhone: <video playsinline>, so it plays inside the app, not full screen.
   Rules: V2 pages only; textContent only; links checked before use; every
   entry point guarded so a failure here can never break the page.
   ========================================================================== */
(function () {
  'use strict';
  if (window.LockedInFeedback) return;
  var o = null, data = null, lastLoad = 0, reloads = 0;
  var MAX_AGE = 45 * 60 * 1000;                      // signed links live 60 min; re-read well before
  var HOME_DAYS = 14;                                // Home shows the newest one for 2 weeks (or until played, if older)
  var SIGNED_RE = /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/sign\/coach-media\/[a-z0-9_]+\/[0-9a-f-]{36}\.(mp4|mov|webm|m4a|aac|mp3|ogg)\?token=[A-Za-z0-9._-]+$/;
  var LOOM_RE = /^https:\/\/(www\.)?loom\.com\/(share|embed)\/([0-9a-f]{20,40})(\?[^\s"'<>]*)?$/i;
  var LS = function (k) { return 'lifb_' + k + '_' + (o ? o.storageKey : ''); };
  var seenLocal = function (id) { try { return (localStorage.getItem(LS('seen')) || '').indexOf(id) >= 0; } catch (e) { return false; } };
  var putSeenLocal = function (id) { try { var v = localStorage.getItem(LS('seen')) || ''; if (v.indexOf(id) < 0) localStorage.setItem(LS('seen'), (v + ',' + id).slice(-2000)); } catch (e) {} };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') n.textContent = attrs[k]; else if (k === 'on') Object.keys(attrs.on).forEach(function (e) { n.addEventListener(e, attrs.on[e]); }); else n.setAttribute(k, attrs[k]); });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function css() {
    if (document.getElementById('lifb-css')) return;
    var s = document.createElement('style'); s.id = 'lifb-css';
    s.textContent = [
      '.lifb-card{background:var(--c-surface,#fff);border:1px solid var(--c-line,#e7e2d9);border-radius:var(--c-r,18px);box-shadow:var(--c-shadow,0 8px 24px -14px rgba(22,24,28,.18));padding:16px 16px 14px;margin:14px 0 0;color:var(--c-text,#16181c);font-family:inherit}',
      '.lifb-head{display:flex;align-items:center;gap:10px;margin-bottom:12px}',
      '.lifb-head .av{flex:0 0 auto;width:34px;height:34px;border-radius:50%;background:var(--c-accent,#e8542e);color:#fff;font-weight:800;font-size:13px;display:grid;place-items:center}',
      '.lifb-head b{display:block;font-size:15.5px;font-weight:800;letter-spacing:-.01em}',
      '.lifb-head small{display:block;font-size:12.5px;color:var(--c-muted,#5d636b);font-weight:600;margin-top:1px}',
      '.lifb-new{margin-left:auto;flex:0 0 auto;display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:800;color:var(--c-accent,#e8542e)}',
      '.lifb-new::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--c-accent,#e8542e)}',
      '.lifb-media video{display:block;width:100%;max-height:420px;border-radius:12px;background:#16181c}',
      '.lifb-media audio{display:block;width:100%}',
      '.lifb-loom{position:relative;padding-top:56.25%;border-radius:12px;overflow:hidden;background:#16181c}',
      '.lifb-loom iframe{position:absolute;inset:0;width:100%;height:100%;border:0}',
      '.lifb-play{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:120px;border:0;border-radius:12px;background:#16181c;color:#fff;font:inherit;font-size:15px;font-weight:700;cursor:pointer}',
      '.lifb-ok{margin:10px 0 0;display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:var(--c-ok,#0f7a48)}',
      '.lifb-ok::before{content:"✓";display:grid;place-items:center;width:18px;height:18px;border-radius:50%;background:var(--c-ok-tint,#edf6f1);font-size:11px}',
      '.lifb-err{margin:8px 0 0;font-size:12.5px;color:var(--c-muted,#5d636b)}',
      '.lifb-item{padding:12px 0;border-top:1px solid var(--c-line,#e7e2d9)}.lifb-item:first-of-type{border-top:0;padding-top:0}',
      '.lifb-item .lifb-meta{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;margin-bottom:8px}',
      '.lifb-item .lifb-meta span{color:var(--c-muted,#5d636b);font-weight:600}',
    ].join('');
    document.head.appendChild(s);
  }
  var first = function () { return String((window.CLIENT_CONFIG && CLIENT_CONFIG.coach && CLIENT_CONFIG.coach.name) || 'Omar').split(' ')[0]; };
  var KIND = { video: 'Video', audio: 'Voice note', loom: 'Video' };
  function when(iso) { try { return new Date(iso).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' }); } catch (e) { return ''; } }
  var mmss = function (s) { s = Math.round(s || 0); return Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2); };
  var isNew = function (m) { return !m.seenAt && !seenLocal(m.id); };
  var usable = function (m) { return m && (m.kind === 'loom' ? LOOM_RE.test(m.url || '') : SIGNED_RE.test(m.url || '')); };
  function metaLine(m) { return [KIND[m.kind] || 'Video', when(m.createdAt), m.week != null ? 'week ' + m.week : '', m.durationSec ? mmss(m.durationSec) : ''].filter(Boolean).join(' · '); }

  function markSeen(m) {
    if (!m || !isNew(m)) return;
    putSeenLocal(m.id); m.seenAt = new Date().toISOString();
    [].forEach.call(document.querySelectorAll('.lifb-new[data-id="' + m.id + '"]'), function (n) { n.remove(); });
    var tok = null; try { tok = o.getToken(); } catch (e) {}
    if (!tok) return;
    fetch(o.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ type: 'clientMediaSeen', storageKey: o.storageKey, token: tok, id: m.id }) }).catch(function () {});
  }
  // The player: <video playsinline> / <audio>, or a Loom embed behind a tap.
  function player(m, preload) {
    var box = el('div', { class: 'lifb-media' });
    if (m.kind === 'loom') {
      var id = LOOM_RE.exec(m.url)[3];
      box.appendChild(el('button', { type: 'button', class: 'lifb-play', on: { click: function () {
        markSeen(m);
        var wrap = el('div', { class: 'lifb-loom' }, [el('iframe', { src: 'https://www.loom.com/embed/' + id + '?autoplay=1', allow: 'autoplay; fullscreen', allowfullscreen: '', title: 'Video from ' + first() })]);
        box.replaceChild(wrap, box.firstChild);
      } } }, ['▶  Play ' + first() + '’s video']));
      return box;
    }
    var v = el(m.kind === 'audio' ? 'audio' : 'video', { controls: '', preload: preload || 'metadata', playsinline: '', 'webkit-playsinline': '' });
    if (m.mime) v.appendChild(el('source', { src: m.url, type: m.mime === 'video/quicktime' ? 'video/mp4' : m.mime }));
    else v.setAttribute('src', m.url);
    v.addEventListener('play', function () { markSeen(m); });
    var failed = function () {
      // An expired link: read the list again once; otherwise say so plainly.
      if (Date.now() - lastLoad > 5 * 60e3 && reloads < 2) { reloads++; load(); return; }
      if (!box.querySelector('.lifb-err')) box.appendChild(el('p', { class: 'lifb-err', text: 'This ' + (m.kind === 'audio' ? 'voice note' : 'video') + ' won’t play on this phone. Ask ' + first() + ' to resend it.' }));
    };
    v.addEventListener('error', failed);
    var srcEl = v.querySelector('source'); if (srcEl) srcEl.addEventListener('error', failed);
    box.appendChild(v);
    return box;
  }

  // ── Home: the newest one ───────────────────────────────────────────────────────────────────────────────────────
  function homeCard() {
    var list = ((data && data.media) || []).filter(usable);
    var m = list[0];
    if (!m) return null;
    var age = Date.now() - Date.parse(m.createdAt);
    if (!(age < HOME_DAYS * 864e5 || isNew(m))) return null;
    return el('div', { class: 'lifb-card', id: 'lifb-home' }, [
      el('div', { class: 'lifb-head' }, [
        el('span', { class: 'av', text: first().charAt(0) }),
        el('span', {}, [el('b', { text: first() + '’s feedback on your check-in' }), el('small', { text: metaLine(m) })]),
        isNew(m) ? el('span', { class: 'lifb-new', 'data-id': m.id, text: 'New' }) : null]),
      player(m, 'metadata'),
      el('p', { class: 'lifb-ok', text: 'Your coach has reviewed your check-in' })]);
  }
  function renderHome() {
    var home = document.getElementById('cv2-cv2home-page'); if (!home) return;
    var m = ((data && data.media) || []).filter(usable)[0], want = m ? m.id + '|' + m.url : '';
    var old = document.getElementById('lifb-home');
    if (old && want && old.getAttribute('data-for') === want && home.contains(old)) return;   // keep a playing video playing
    if (old) old.remove();
    var card = homeCard(); if (!card) return;
    card.setAttribute('data-for', want);
    var coach = home.querySelector('.cv2-coachcard');
    if (coach && coach.parentNode) coach.parentNode.insertBefore(card, coach);
    else home.appendChild(card);
  }

  // ── Coach tab: every one, newest first ─────────────────────────────────────────────────────────────────────────
  function renderCoach() {
    var page = document.getElementById('cv2-cv2coach-page'); if (!page || !data) return;
    var list = (data.media || []).filter(usable);
    var old = document.getElementById('lifb-coach');
    if (old && old.getAttribute('data-for') === list.map(function (m) { return m.id; }).join(',') + '|' + lastLoad) return;
    if (old) old.remove();
    if (!list.length) return;
    var card = el('div', { class: 'lifb-card', id: 'lifb-coach', 'data-for': list.map(function (m) { return m.id; }).join(',') + '|' + lastLoad }, [
      el('div', { class: 'lifb-head' }, [el('span', { class: 'av', text: first().charAt(0) }), el('span', {}, [el('b', { text: 'Video feedback' }), el('small', { text: 'From ' + first() + ' on your check-ins' })])])]);
    list.forEach(function (m) {
      card.appendChild(el('div', { class: 'lifb-item' }, [
        el('div', { class: 'lifb-meta' }, [metaLine(m), isNew(m) ? el('span', { class: 'lifb-new', 'data-id': m.id, text: 'New' }) : null]),
        player(m, 'none')]));
    });
    var latest = [].slice.call(page.querySelectorAll('.cv2-card')).filter(function (c) { return /Latest feedback/.test(c.textContent); })[0];
    if (latest && latest.parentNode) latest.parentNode.insertBefore(card, latest.nextSibling); else page.appendChild(card);
  }
  function render() { try { renderHome(); } catch (e) {} try { renderCoach(); } catch (e) {} }

  function load() {
    var tok = null; try { tok = o.getToken(); } catch (e) {}
    if (!tok) return;
    lastLoad = Date.now();
    fetch(o.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ type: 'clientMediaList', storageKey: o.storageKey, token: tok }) })
      .then(function (r) { return r.json(); }).then(function (j) { if (j && j.ok && Array.isArray(j.media)) { data = j; render(); } }).catch(function () {});
  }
  function boot(opts) {
    try {
      if (o || !opts || !opts.storageKey || typeof opts.getToken !== 'function' || !/^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/api$/.test(opts.apiUrl || '')) return;
      if (!document.getElementById('cv2-cv2home-page')) return;                    // V2 pages only
      o = opts; css();
      ['cv2-cv2home-page', 'cv2-cv2coach-page'].forEach(function (id) {
        var n = document.getElementById(id);
        if (n && window.MutationObserver) new MutationObserver(function () {
          if (id === 'cv2-cv2home-page' && !document.getElementById('lifb-home')) renderHome();
          if (id === 'cv2-cv2coach-page' && !document.getElementById('lifb-coach')) renderCoach();
        }).observe(n, { childList: true });
      });
      document.addEventListener('visibilitychange', function () { if (!document.hidden && Date.now() - lastLoad > MAX_AGE) { reloads = 0; load(); } });
      load();
    } catch (e) {}
  }
  window.LockedInFeedback = { boot: boot };
})();
