/* ==========================================================================
   LOCKED IN · Today habits + day streak + weekly score (Omar 2026-11-27)
   --------------------------------------------------------------------------
   Loaded by push-client.js with the client's existing login. V2 pages only
   (it draws on #cv2-cv2home-page and nowhere else).
     Home  "Today": the coach's daily habits split into "After waking" and
           "Later today". Tap to tick / untick. A weigh-in or reaching the step
           target ticks those by itself. "12 day streak" = days in a row with
           anything logged (weigh-in, meal, workout, habit).
           "Your week": a score out of 100 in a ring from 4 parts (workouts,
           meals logged, habits, steps) and the change vs last week.
   Reads habitsGet once per open (and after ticks settle); writes habitTick.
   Offline-friendly: a tick shows at once, is queued in localStorage and sent
   again (backoff, on "online", on open) until the server has it. The last
   good reply is cached so the card still draws with no signal.
   Rules: textContent only; every entry point guarded; read-only in the
   coach's "View plan" (window.__COACH_VIEW).
   ========================================================================== */
(function () {
  'use strict';
  if (window.LockedInHabits) return;
  var o = null, data = null, lastLoad = 0, flushing = false, retryMs = 0, retryT = null, reloadT = null;
  var LS = function (k) { return 'lih_' + k + '_' + (o ? o.storageKey : ''); };
  function jget(k, d) { try { var v = JSON.parse(localStorage.getItem(LS(k)) || 'null'); return v == null ? d : v; } catch (e) { return d; } }
  function jput(k, v) { try { localStorage.setItem(LS(k), JSON.stringify(v)); } catch (e) {} }
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') n.textContent = attrs[k]; else if (k === 'on') Object.keys(attrs.on).forEach(function (e) { n.addEventListener(e, attrs.on[e]); }); else n.setAttribute(k, attrs[k]); });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  var SVG = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs) { var n = document.createElementNS(SVG, tag); Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); }); return n; }
  function today() {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
    catch (e) { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  }
  var readOnly = function () { return window.__COACH_VIEW === true; };

  function css() {
    if (document.getElementById('lih-css')) return;
    var s = document.createElement('style'); s.id = 'lih-css';
    s.textContent = [
      '#lih-home{margin:14px 0 0;display:grid;gap:14px}',
      '.lih-card{background:var(--c-surface,#fff);border:1px solid var(--c-line,#e7e2d9);border-radius:var(--c-r,18px);box-shadow:var(--c-shadow,0 8px 24px -14px rgba(22,24,28,.18));padding:16px 16px 12px;color:var(--c-text,#16181c);font-family:inherit}',
      '.lih-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px}',
      '.lih-head b{font-size:16px;font-weight:800;letter-spacing:-.01em}',
      '.lih-head small{display:block;font-size:12.5px;color:var(--c-muted,#5d636b);font-weight:600;margin-top:1px}',
      '.lih-streak{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border-radius:999px;background:var(--c-tint,#fff3ed);border:1px solid var(--c-edge,#fbd5c5);color:var(--c-ink,#b23d17);font-size:12.5px;font-weight:800;white-space:nowrap;font-variant-numeric:tabular-nums}',
      '.lih-streak.zero{background:var(--c-surface2,#f5f3ef);border-color:var(--c-line,#e7e2d9);color:var(--c-muted,#5d636b);font-weight:700}',
      '.lih-group{font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--c-muted,#5d636b);margin:12px 2px 4px}',
      '.lih-row{display:flex;align-items:center;gap:12px;width:100%;min-height:46px;padding:8px 4px;border:0;border-top:1px solid var(--c-line,#e7e2d9);-webkit-appearance:none;appearance:none;background:none!important;border-radius:0!important;box-shadow:none!important;margin:0;font:inherit;color:inherit;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent}',
      '.lih-group + .lih-row{border-top:0}',
      '.lih-row[disabled]{cursor:default}',
      '.lih-box{flex:0 0 auto;width:26px;height:26px;border-radius:50%;border:2px solid var(--c-line2,#d9d2c7);display:grid;place-items:center;transition:background .15s,border-color .15s}',
      '.lih-box svg{width:14px;height:14px;opacity:0;transition:opacity .15s}',
      '.lih-row.on .lih-box{background:var(--c-ok,#0f7a48);border-color:var(--c-ok,#0f7a48)}.lih-row.on .lih-box svg{opacity:1}',
      '.lih-lbl{flex:1 1 auto;font-size:15px;font-weight:600;line-height:1.3}',
      '.lih-row.on .lih-lbl{color:var(--c-muted,#5d636b)}',
      '.lih-auto{flex:0 0 auto;font-size:11.5px;font-weight:700;color:var(--c-ok,#0f7a48);background:var(--c-ok-tint,#edf6f1);border-radius:999px;padding:2px 8px}',
      '.lih-foot{display:flex;justify-content:space-between;gap:8px;font-size:12.5px;color:var(--c-muted,#5d636b);font-weight:600;margin-top:8px}',
      '.lih-foot .wait{color:var(--c-warn,#9a5b00)}',
      '.lih-score{display:flex;gap:16px;align-items:center}',
      '.lih-ring{position:relative;flex:0 0 auto;width:96px;height:96px}',
      '.lih-ring svg{width:96px;height:96px;transform:rotate(-90deg)}',
      '.lih-ring b{position:absolute;inset:0;display:grid;place-items:center;font-size:28px;font-weight:800;letter-spacing:-.03em;font-variant-numeric:tabular-nums}',
      '.lih-ring b small{display:block;font-size:11px;font-weight:700;color:var(--c-muted,#5d636b);letter-spacing:0;margin-top:-4px;text-align:center}',
      '.lih-sc-txt{min-width:0}',
      '.lih-sc-txt b{display:block;font-size:16px;font-weight:800;letter-spacing:-.01em}',
      '.lih-sc-txt span{display:block;font-size:12.5px;color:var(--c-muted,#5d636b);font-weight:600;margin-top:2px}',
      '.lih-delta{display:inline-block;margin-top:6px;font-size:12.5px;font-weight:800;color:var(--c-dim,#8a8d93)}.lih-delta.up{color:var(--c-ok,#0f7a48)}.lih-delta.down{color:var(--c-err,#b3261e)}',
      '.lih-parts{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px}',
      '.lih-part{background:var(--c-surface2,#f5f3ef);border-radius:12px;padding:9px 11px;min-width:0}',
      '.lih-part span{display:block;font-size:12px;color:var(--c-muted,#5d636b);font-weight:600}',
      '.lih-part b{display:block;font-size:15px;font-weight:800;margin-top:1px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.lih-bar{height:5px;border-radius:3px;background:var(--c-sunk,#ebe7e0);margin-top:6px;overflow:hidden}',
      '.lih-bar i{display:block;height:100%;border-radius:3px;background:var(--c-accent,#e8542e)}',
      '.lih-part.off b{color:var(--c-dim,#8a8d93);font-weight:700}',
      '.lih-wk{margin-top:12px;padding-top:10px;border-top:1px solid var(--c-line,#e7e2d9)}',
      '.lih-wk-h,.lih-wk-r{display:grid;grid-template-columns:minmax(0,1fr) repeat(7,24px);gap:4px;align-items:center}',
      '.lih-wk-h{font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--c-muted,#5d636b);margin:0 2px 4px}',
      '.lih-wk-h i{font-style:normal;text-align:center;letter-spacing:0;font-weight:700}',
      '.lih-wk-h i.now{color:var(--c-text,#16181c)}',
      '.lih-wk-r{min-height:30px;margin:0 2px}',
      '.lih-wk-r span{font-size:13.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.lih-wk-r i{justify-self:center;width:16px;height:16px;border-radius:50%;border:2px solid var(--c-line2,#d9d2c7);box-sizing:border-box}',
      '.lih-wk-r i.on{background:var(--c-ok,#0f7a48);border-color:var(--c-ok,#0f7a48)}',
      '.lih-wk-r i.soon{border-style:dashed;opacity:.45}',
    ].join('');
    document.head.appendChild(s);
  }

  // ── state: server reply + this device's not-yet-sent ticks ──────────────────────────────────────────────────────────
  function queue() { var q = jget('q', []); return Array.isArray(q) ? q : []; }
  function doneSet(d) {
    var on = {};
    ((data && data.ticks && data.ticks[d]) || []).forEach(function (id) { on[id] = true; });
    queue().forEach(function (x) { if (x.date === d) on[x.habitId] = !!x.done; });
    return on;
  }
  function autoSet(d) { var a = {}; ((data && data.auto && data.auto[d]) || []).forEach(function (id) { a[id] = true; }); return a; }

  // ── Home card ───────────────────────────────────────────────────────────────────────────────────────────────────────
  var CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  function todayCard() {
    var d = today(), habits = (data && data.habits) || [], on = doneSet(d), auto = autoSet(d);
    var c = el('div', { class: 'lih-card', id: 'lih-today' });
    var anyToday = habits.some(function (h) { return on[h.id] || auto[h.id]; });
    var streak = Number(data && data.streak) || 0;
    if (data && data.today === d && !data.activeToday && anyToday) streak += 1;   // the first tick of the day starts today's link
    var dateTxt = ''; try { dateTxt = new Date(d + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'short' }); } catch (e) {}
    c.appendChild(el('div', { class: 'lih-head' }, [
      el('div', {}, [el('b', { text: 'Today' }), el('small', { text: dateTxt })]),
      el('span', { class: 'lih-streak' + (streak ? '' : ' zero'), text: streak ? '🔥 ' + streak + ' day streak' : 'Log anything to start a streak' })]));
    var groups = [['morning', 'After waking'], ['later', 'Later today']];
    groups.forEach(function (g) {
      var list = habits.filter(function (h) { return h.when === g[0]; }); if (!list.length) return;
      c.appendChild(el('div', { class: 'lih-group', text: g[1] }));
      list.forEach(function (h) {
        var isAuto = !!auto[h.id], isOn = isAuto || !!on[h.id];
        var b = el('button', { type: 'button', class: 'lih-row' + (isOn ? ' on' : ''), 'data-habit': h.id, 'aria-pressed': isOn ? 'true' : 'false' });
        var box = el('span', { class: 'lih-box' }); box.innerHTML = CHECK;          // fixed markup, no client text
        b.appendChild(box); b.appendChild(el('span', { class: 'lih-lbl', text: h.label }));
        if (isAuto) b.appendChild(el('span', { class: 'lih-auto', text: h.id === 'weigh' ? 'Logged' : 'Done' }));
        if (isAuto || readOnly()) b.setAttribute('disabled', '');
        else b.addEventListener('click', function () { toggle(d, h.id, !on[h.id]); });
        c.appendChild(b);
      });
    });
    var n = habits.filter(function (h) { return on[h.id] || auto[h.id]; }).length;
    var waiting = queue().length;
    c.appendChild(el('div', { class: 'lih-foot' }, [
      el('span', { text: n + ' of ' + habits.length + ' done' + (n && n === habits.length ? ' · nice work' : '') }),
      waiting ? el('span', { class: 'wait', text: 'Saving when you’re back online' }) : null]));
    var wk = weekGrid(d, on, auto); if (wk) c.appendChild(wk);
    return c;
  }
  // This week, Monday to Sunday: one row per habit, a filled dot for each day it was done (Omar 2026-12-02).
  // Today's column follows the ticks on screen, so it fills in the moment they tap.
  function weekGrid(d, on, auto) {
    var w = data && data.week, days = (w && w.days) || [], rows = (w && w.rows) || [], habits = (data && data.habits) || [];
    if (days.length !== 7 || !rows.length || !habits.length) return null;
    var box = el('div', { class: 'lih-wk', id: 'lih-week' });
    var head = el('div', { class: 'lih-wk-h' }, [el('b', { text: 'This week' })]);
    days.forEach(function (x, i) { head.appendChild(el('i', { class: x === d ? 'now' : '', text: 'MTWTFSS'.charAt(i) })); });
    box.appendChild(head);
    var names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    habits.forEach(function (h) {
      var r = rows.filter(function (x) { return x.id === h.id; })[0]; if (!r) return;
      var row = el('div', { class: 'lih-wk-r', 'data-week-habit': h.id }, [el('span', { text: h.label })]);
      days.forEach(function (x, i) {
        var done = x === d ? !!(on[h.id] || auto[h.id]) : (r.done || [])[i] === true, soon = x > d;
        row.appendChild(el('i', { class: soon ? 'soon' : done ? 'on' : '', role: 'img', 'aria-label': names[i] + ': ' + (soon ? 'still to come' : done ? 'done' : 'not done') }));
      });
      box.appendChild(row);
    });
    return box.childNodes.length > 1 ? box : null;
  }
  function partTile(label, val, pct, off) {
    var t = el('div', { class: 'lih-part' + (off ? ' off' : '') }, [el('span', { text: label }), el('b', { text: val })]);
    if (!off) { var bar = el('div', { class: 'lih-bar' }), i = el('i'); i.style.width = Math.max(0, Math.min(100, pct)) + '%'; bar.appendChild(i); t.appendChild(bar); }
    return t;
  }
  var k1 = function (n) { return n >= 1000 ? (Math.round(n / 100) / 10).toLocaleString('en-AU') + 'k' : String(Math.round(n)); };
  function scoreCard() {
    if (!data || typeof data.score !== 'number') return null;
    var sc = Math.max(0, Math.min(100, Math.round(data.score))), p = data.parts || {};
    var c = el('div', { class: 'lih-card', id: 'lih-score' });
    var R = 40, C = 2 * Math.PI * R, ring = svg('svg', { viewBox: '0 0 96 96', 'aria-hidden': 'true' });
    ring.appendChild(svg('circle', { cx: 48, cy: 48, r: R, fill: 'none', stroke: 'var(--c-sunk,#ebe7e0)', 'stroke-width': 9 }));
    ring.appendChild(svg('circle', { cx: 48, cy: 48, r: R, fill: 'none', stroke: sc >= 70 ? 'var(--c-ok,#0f7a48)' : sc >= 40 ? 'var(--c-accent,#e8542e)' : 'var(--c-warn,#9a5b00)',
      'stroke-width': 9, 'stroke-linecap': 'round', 'stroke-dasharray': (C * sc / 100).toFixed(1) + ' ' + C.toFixed(1) }));
    var num = el('b', {}, [el('span', {}, [String(sc), el('small', { text: 'of 100' })])]);
    var d = Number(data.delta) || 0;
    var head = el('div', { class: 'lih-score' }, [
      el('div', { class: 'lih-ring', role: 'img', 'aria-label': 'Score ' + sc + ' out of 100' }, [ring, num]),
      el('div', { class: 'lih-sc-txt' }, [el('b', { text: 'Your score' }), el('span', { text: 'Last 7 days: workouts, meals, habits and steps' }),
        el('span', { class: 'lih-delta' + (d > 0 ? ' up' : d < 0 ? ' down' : ''), text: d ? (d > 0 ? '▲ ' : '▼ ') + Math.abs(d) + ' vs last week' : 'Same as last week' })])]);
    c.appendChild(head);
    var w = p.workouts || { done: 0, planned: 4, pct: 0 }, m = p.meals || { days: 0, pct: 0 };
    c.appendChild(el('div', { class: 'lih-parts' }, [
      partTile('Workouts', w.done + ' of ' + w.planned, w.pct),
      partTile('Meals logged', m.days + ' of 7 days', m.pct),
      p.habits ? partTile('Habits', p.habits.pct + '% done', p.habits.pct) : partTile('Habits', 'Tick one to start', 0, true),
      p.steps ? partTile('Steps a day', k1(p.steps.avg) + ' / ' + k1(p.steps.target), p.steps.pct) : partTile('Steps', 'Connect Apple Health', 0, true)]));
    return c;
  }
  function render() {
    try {
      var home = document.getElementById('cv2-cv2home-page'); if (!home || !data) return;
      var box = document.getElementById('lih-home');
      var fresh = el('div', { id: 'lih-home' }, [(data.habits || []).length ? todayCard() : null, scoreCard()]);
      if (!fresh.firstChild) { if (box) box.remove(); return; }
      if (box) { box.replaceWith(fresh); return; }
      var after = document.getElementById('lip-weigh') || document.getElementById('liw-home'), anchor = home.querySelector('.cv2-seclabel');
      if (after && after.parentNode === home) home.insertBefore(fresh, after.nextSibling);
      else if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(fresh, anchor);
      else home.appendChild(fresh);
    } catch (e) {}
  }

  // ── ticks: optimistic, queued, retried ──────────────────────────────────────────────────────────────────────────────
  function toggle(d, id, done) {
    if (readOnly()) return;
    var q = queue().filter(function (x) { return !(x.date === d && x.habitId === id); });
    q.push({ date: d, habitId: id, done: done, at: Date.now() });
    jput('q', q); render();
    try { if (navigator.vibrate && done) navigator.vibrate(8); } catch (e) {}
    retryMs = 0; flush();
  }
  function post(body) {
    var tok = null; try { tok = o.getToken(); } catch (e) {}
    if (!tok) return Promise.reject(new Error('no_token'));
    body.storageKey = o.storageKey; body.token = tok;
    return fetch(o.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }
  function settle(x, ok) {                      // drop the sent entry (unless a newer tap replaced it) and record it locally
    jput('q', queue().filter(function (y) { return !(y.date === x.date && y.habitId === x.habitId && y.at === x.at); }));
    if (ok && data) {
      data.ticks = data.ticks || {};
      var cur = (data.ticks[x.date] || []).filter(function (id) { return id !== x.habitId; });
      if (x.done) cur.push(x.habitId);
      data.ticks[x.date] = cur; jput('c', data);
    }
  }
  function flush() {
    if (flushing || readOnly()) return;
    var q = queue(); if (!q.length) return;
    flushing = true;
    var x = q[0];
    post({ type: 'habitTick', date: x.date, habitId: x.habitId, done: x.done }).then(function (j) {
      flushing = false;
      if (j && j.ok) { settle(x, true); retryMs = 0; }
      else if (j && /^(bad_date|unknown_habit|bad_habit)$/.test(j.error || '')) settle(x, false);   // the server will never take it
      else return backoff();                                                                        // auth / server trouble: try later
      if (queue().length) flush(); else { render(); scheduleReload(); }
    }, function () { flushing = false; backoff(); });
  }
  function backoff() {
    render();
    retryMs = Math.min(60000, retryMs ? retryMs * 2 : 5000);
    clearTimeout(retryT); retryT = setTimeout(flush, retryMs);
  }
  function scheduleReload() { clearTimeout(reloadT); reloadT = setTimeout(load, 1500); }   // score + streak after ticks settle

  function load() {
    var tok = null; try { tok = o.getToken(); } catch (e) {}
    if (!tok) return;
    lastLoad = Date.now();
    post({ type: 'habitsGet' }).then(function (j) { if (j && j.ok) { data = j; jput('c', j); render(); } }).catch(function () {});
  }
  function boot(opts) {
    try {
      if (o || !opts || !opts.storageKey || typeof opts.getToken !== 'function' || !/^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/api$/.test(opts.apiUrl || '')) return;
      if (!document.getElementById('cv2-cv2home-page')) return;                 // V2 pages only
      o = opts; css();
      var cached = jget('c', null); if (cached && cached.ok) { data = cached; render(); }
      var home = document.getElementById('cv2-cv2home-page');
      if (window.MutationObserver) new MutationObserver(function () { if (!document.getElementById('lih-home')) render(); }).observe(home, { childList: true });
      document.addEventListener('visibilitychange', function () { if (!document.hidden) { flush(); if (Date.now() - lastLoad > 15 * 60e3) load(); } });
      window.addEventListener('online', function () { retryMs = 0; flush(); });
      flush(); load();
    } catch (e) {}
  }
  window.LockedInHabits = { boot: boot };
})();
