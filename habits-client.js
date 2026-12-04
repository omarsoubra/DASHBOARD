/* ==========================================================================
   LOCKED IN · Today habits + day streak + weekly score (Omar 2026-11-27)
   --------------------------------------------------------------------------
   Loaded by push-client.js with the client's existing login. V2 pages only
   (it draws on #cv2-cv2home-page and nowhere else).
     Home  "Today": the coach's daily check-in, split into "After waking" and
           "Later today". Each question has its own kind of answer (2026-12-04):
           a box to tick, two worded answers ("Hit target" / "Not today"), a few
           choices ("6-7h"), or a number ("Today's steps"). What the app already
           knows is not asked (a weigh-in, steps from Apple Health, a logged
           workout). The arrows go back up to 6 days to fill in a missed day.
           "12 day streak" = days in a row with anything logged or answered.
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
  var LS = function (k) { return 'lhb_' + k + '_' + (o ? o.storageKey : ''); };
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
    if (document.getElementById('lhb-css')) return;
    var s = document.createElement('style'); s.id = 'lhb-css';
    s.textContent = [
      '#lhb-home{margin:14px 0 0;display:grid;gap:14px}',
      '.lhb-card{background:var(--c-surface,#fff);border:1px solid var(--c-line,#e7e2d9);border-radius:var(--c-r,18px);box-shadow:var(--c-shadow,0 8px 24px -14px rgba(22,24,28,.18));padding:16px 16px 12px;color:var(--c-text,#16181c);font-family:inherit}',
      '.lhb-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px}',
      '.lhb-head b{font-size:16px;font-weight:800;letter-spacing:-.01em}',
      '.lhb-head small{display:block;font-size:12.5px;color:var(--c-muted,#5d636b);font-weight:600;margin-top:1px}',
      '.lhb-streak{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border-radius:999px;background:var(--c-tint,#fff3ed);border:1px solid var(--c-edge,#fbd5c5);color:var(--c-ink,#b23d17);font-size:12.5px;font-weight:800;white-space:nowrap;font-variant-numeric:tabular-nums}',
      '.lhb-streak.zero{background:var(--c-surface2,#f5f3ef);border-color:var(--c-line,#e7e2d9);color:var(--c-muted,#5d636b);font-weight:700}',
      '.lhb-goal{margin:12px 0 4px;padding:12px 14px;border-radius:14px;background:var(--c-surface2,#f5f3ef);border:1px solid var(--c-line,#e7e2d9)}',
      '.lhb-goal-top{display:flex;align-items:baseline;justify-content:space-between;gap:10px}',
      '.lhb-goal-top b{font-size:17px;font-weight:800;color:var(--c-text,#16181b);font-variant-numeric:tabular-nums}',
      '.lhb-goal-top span{font-size:12.5px;color:var(--c-muted,#5d636b);text-align:right}',
      '.lhb-goal-bar{height:8px;border-radius:999px;background:var(--c-line,#e7e2d9);margin:10px 0 6px;overflow:hidden}',
      '.lhb-goal-bar i{display:block;height:100%;border-radius:999px;background:var(--c-accent,#e8552d);min-width:4px}',
      '.lhb-goal.done .lhb-goal-bar i{background:#2e9e5b}',
      '.lhb-goal-ends{display:flex;justify-content:space-between;font-size:12px;color:var(--c-muted,#5d636b);font-variant-numeric:tabular-nums}',
      '.lhb-goal-ends b{color:var(--c-text,#16181b);font-weight:700}',
      '.lhb-goal-wk{margin-top:8px;font-size:12.5px;font-weight:700;color:var(--c-ink,#b23d17)}',
      '.lhb-goal.solo{padding:10px 14px}.lhb-goal.solo .lhb-goal-wk{margin-top:0}',
      '.lhb-group{font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--c-muted,#5d636b);margin:12px 2px 4px}',
      '.lhb-row{display:flex;align-items:center;gap:12px;width:100%;min-height:46px;padding:8px 4px;border:0;border-top:1px solid var(--c-line,#e7e2d9);-webkit-appearance:none;appearance:none;background:none!important;border-radius:0!important;box-shadow:none!important;margin:0;font:inherit;color:inherit;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent}',
      '.lhb-group + .lhb-row{border-top:0}',
      '.lhb-row[disabled]{cursor:default}',
      '.lhb-box{flex:0 0 auto;width:26px;height:26px;border-radius:50%;border:2px solid var(--c-line2,#d9d2c7);display:grid;place-items:center;transition:background .15s,border-color .15s}',
      '.lhb-box svg{width:14px;height:14px;opacity:0;transition:opacity .15s}',
      '.lhb-row.on .lhb-box{background:var(--c-ok,#0f7a48);border-color:var(--c-ok,#0f7a48)}.lhb-row.on .lhb-box svg{opacity:1}',
      '.lhb-lbl{flex:1 1 auto;font-size:15px;font-weight:600;line-height:1.3}',
      '.lhb-row.on .lhb-lbl{color:var(--c-muted,#5d636b)}',
      '.lhb-auto{flex:0 0 auto;font-size:11.5px;font-weight:700;color:var(--c-ok,#0f7a48);background:var(--c-ok-tint,#edf6f1);border-radius:999px;padding:2px 8px}',
      '.lhb-foot{display:flex;justify-content:space-between;gap:8px;font-size:12.5px;color:var(--c-muted,#5d636b);font-weight:600;margin-top:8px}',
      '.lhb-foot .wait{color:var(--c-warn,#9a5b00)}',
      '.lhb-score{display:flex;gap:16px;align-items:center}',
      '.lhb-ring{position:relative;flex:0 0 auto;width:96px;height:96px}',
      '.lhb-ring svg{width:96px;height:96px;transform:rotate(-90deg)}',
      '.lhb-ring b{position:absolute;inset:0;display:grid;place-items:center;font-size:28px;font-weight:800;letter-spacing:-.03em;font-variant-numeric:tabular-nums}',
      '.lhb-ring b small{display:block;font-size:11px;font-weight:700;color:var(--c-muted,#5d636b);letter-spacing:0;margin-top:-4px;text-align:center}',
      '.lhb-sc-txt{min-width:0}',
      '.lhb-sc-txt b{display:block;font-size:16px;font-weight:800;letter-spacing:-.01em}',
      '.lhb-sc-txt span{display:block;font-size:12.5px;color:var(--c-muted,#5d636b);font-weight:600;margin-top:2px}',
      '.lhb-delta{display:inline-block;margin-top:6px;font-size:12.5px;font-weight:800;color:var(--c-dim,#8a8d93)}.lhb-delta.up{color:var(--c-ok,#0f7a48)}.lhb-delta.down{color:var(--c-err,#b3261e)}',
      '.lhb-parts{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px}',
      '.lhb-part{background:var(--c-surface2,#f5f3ef);border-radius:12px;padding:9px 11px;min-width:0}',
      '.lhb-part span{display:block;font-size:12px;color:var(--c-muted,#5d636b);font-weight:600}',
      '.lhb-part b{display:block;font-size:15px;font-weight:800;margin-top:1px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.lhb-bar{height:5px;border-radius:3px;background:var(--c-sunk,#ebe7e0);margin-top:6px;overflow:hidden}',
      '.lhb-bar i{display:block;height:100%;border-radius:3px;background:var(--c-accent,#e8542e)}',
      '.lhb-part.off b{color:var(--c-dim,#8a8d93);font-weight:700}',
      '.lhb-day{display:flex;align-items:center;gap:8px;min-width:0}.lhb-day > div{min-width:0}',
      '.lhb-pg{flex:0 0 auto;width:32px;height:32px;border-radius:50%;border:1px solid var(--c-line,#e7e2d9);background:var(--c-surface,#fff)!important;color:var(--c-text,#16181c);font:600 18px/1 inherit;padding:0;margin:0;-webkit-appearance:none;appearance:none;box-shadow:none!important;cursor:pointer}',
      '.lhb-pg[disabled]{opacity:.3;cursor:default}',
      '.lhb-back{margin:8px 0 0;padding:8px 10px;border-radius:10px;background:var(--c-surface2,#f5f3ef);font-size:12.5px;font-weight:600;color:var(--c-muted,#5d636b)}',
      '.lhb-q{padding:10px 4px 10px;border-top:1px solid var(--c-line,#e7e2d9)}.lhb-group + .lhb-q{border-top:0}',
      '.lhb-qh{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.lhb-q .lhb-lbl{font-size:15px;font-weight:600;line-height:1.3;color:var(--c-text,#16181c)}',
      '.lhb-opts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}',
      '.lhb-opt{flex:1 1 84px;min-width:0;min-height:40px;padding:8px 10px;border-radius:12px;border:1.5px solid var(--c-line2,#d9d2c7);background:var(--c-surface,#fff)!important;color:var(--c-text,#16181c)!important;font:600 14px/1.2 inherit;margin:0;-webkit-appearance:none;appearance:none;box-shadow:none!important;cursor:pointer;text-align:center;transition:background .15s,border-color .15s,color .15s}',
      '.lhb-opts[data-n="4"] .lhb-opt{flex:1 1 calc(25% - 6px);padding:8px 4px}.lhb-opts[data-n="3"] .lhb-opt{flex:1 1 calc(33% - 6px)}',
      '.lhb-opt.sel{background:var(--c-ok,#0f7a48)!important;border-color:var(--c-ok,#0f7a48);color:#fff!important}',
      '.lhb-opt.sel.bad{background:var(--c-warn,#9a5b00)!important;border-color:var(--c-warn,#9a5b00)}',
      '.lhb-opt[disabled]{cursor:default}',
      '.lhb-num{display:flex;align-items:center;gap:8px;margin-top:8px}',
      '.lhb-num input{flex:0 1 130px;min-width:0;height:40px;border-radius:12px;border:1.5px solid var(--c-line2,#d9d2c7);background:var(--c-surface,#fff);color:var(--c-text,#16181c);font:600 16px/1 inherit;padding:0 12px;-webkit-appearance:none;appearance:none;font-variant-numeric:tabular-nums}',
      '.lhb-num input:focus{outline:none;border-color:var(--c-ok,#0f7a48)}.lhb-num input.err{border-color:var(--c-err,#b3261e)}',
      '.lhb-unit{font-size:13px;font-weight:600;color:var(--c-muted,#5d636b)}',
      '.lhb-saved{margin-left:auto;font-size:11.5px;font-weight:700;color:var(--c-ok,#0f7a48);background:var(--c-ok-tint,#edf6f1);border-radius:999px;padding:2px 8px}.lhb-saved.bad{color:var(--c-warn,#9a5b00);background:var(--c-surface2,#f5f3ef)}',
      '.lhb-wk-r i.bad{border-color:var(--c-warn,#9a5b00);background:transparent}',
      '.lhb-wk{margin-top:12px;padding-top:10px;border-top:1px solid var(--c-line,#e7e2d9)}',
      '.lhb-wk-h,.lhb-wk-r{display:grid;grid-template-columns:minmax(0,1fr) repeat(7,24px);gap:4px;align-items:center}',
      '.lhb-wk-h{font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--c-muted,#5d636b);margin:0 2px 4px}',
      '.lhb-wk-h i{font-style:normal;text-align:center;letter-spacing:0;font-weight:700}',
      '.lhb-wk-h i.now{color:var(--c-text,#16181c)}',
      '.lhb-wk-r{min-height:30px;margin:0 2px}',
      '.lhb-wk-r span{font-size:13.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.lhb-wk-r i{justify-self:center;width:16px;height:16px;border-radius:50%;border:2px solid var(--c-line2,#d9d2c7);box-sizing:border-box}',
      '.lhb-wk-r i.on{background:var(--c-ok,#0f7a48);border-color:var(--c-ok,#0f7a48)}',
      '.lhb-wk-r i.soon{border-style:dashed;opacity:.45}',
    ].join('');
    document.head.appendChild(s);
  }

  // ── state: server reply + this device's not-yet-sent answers ─────────────────────────────────────────────────────────
  function queue() { var q = jget('q', []); return Array.isArray(q) ? q : []; }
  // what was answered on day d: { habitId: value }. A plain tick is 'yes'. Unsent answers on this device win.
  function ansMap(d) {
    var a = {}, srv = data && data.answers && data.answers[d];
    if (srv) Object.keys(srv).forEach(function (id) { a[id] = String(srv[id]); });
    else ((data && data.ticks && data.ticks[d]) || []).forEach(function (id) { a[id] = 'yes'; });       // an api from before typed answers
    queue().forEach(function (x) { if (x.date !== d) return; if (x.done) a[x.habitId] = x.value == null ? 'yes' : String(x.value); else delete a[x.habitId]; });
    return a;
  }
  // what the app already knows for day d without being told: { habitId: words } (weigh-in logged, steps from Apple Health, a workout)
  function knownMap(d) {
    var k = {}, srv = data && data.known && data.known[d];
    if (srv) Object.keys(srv).forEach(function (id) { k[id] = String(srv[id]); });
    else ((data && data.auto && data.auto[d]) || []).forEach(function (id) { k[id] = id === 'weigh' ? 'Logged' : 'Done'; });
    return k;
  }
  function autoSet(d) { var a = {}; ((data && data.auto && data.auto[d]) || []).forEach(function (id) { a[id] = true; }); return a; }
  // does this answer count as done? (same rule as the server's hbGood)
  function good(h, v) {
    var type = h.type || 'tick';
    if (v == null) return false;
    if (type === 'tick') return true;
    if (type === 'yesno') return v !== 'no';
    if (type === 'choice') { var o = (h.options || []).filter(function (x) { return x.v === v; })[0]; return !o || o.good !== false; }
    if (type === 'number') { var goal = h.goal || (h.id === 'steps' ? Number(data && data.stepTarget) || 0 : 0); return goal > 0 ? Number(v) >= goal : true; }
    return true;
  }
  function show(h, v) {
    var type = h.type || 'tick';
    if (type === 'yesno') return v === 'no' ? (h.no || 'No') : (h.yes || 'Yes');
    if (type === 'choice') { var o = (h.options || []).filter(function (x) { return x.v === v; })[0]; return o ? o.label : v; }
    if (type === 'number') { var n = Number(v); return isFinite(n) ? n.toLocaleString('en-AU') + (h.unit && h.unit !== 'steps' ? ' ' + h.unit : '') : v; }
    return 'Done';
  }
  function doneSet(d) {                       // { habitId: true } for answers that count, as the week dots and the count use
    var a = ansMap(d), on = {}, hs = (data && data.habits) || [];
    hs.forEach(function (h) { if (a[h.id] != null && good(h, a[h.id])) on[h.id] = true; });
    return on;
  }
  function addDays(d, n) { var t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  var viewDay = null;                         // the day the card is showing; null = today

  // ── Home card ───────────────────────────────────────────────────────────────────────────────────────────────────────
  var CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  function dayName(d, t) {
    if (d === t) return 'Today'; if (d === addDays(t, -1)) return 'Yesterday';
    try { return new Date(d + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'long' }); } catch (e) { return d; }
  }
  function questionRow(h, d, ans, known) {
    var type = h.type || 'tick', v = ans[h.id], k = known[h.id], ro = readOnly();
    if (type === 'tick') {
      var isAuto = k != null, isOn = isAuto || v != null;
      var b = el('button', { type: 'button', class: 'lhb-row' + (isOn ? ' on' : ''), 'data-habit': h.id, 'aria-pressed': isOn ? 'true' : 'false' });
      var box = el('span', { class: 'lhb-box' }); box.innerHTML = CHECK;          // fixed markup, no client text
      b.appendChild(box); b.appendChild(el('span', { class: 'lhb-lbl', text: h.label }));
      if (isAuto) b.appendChild(el('span', { class: 'lhb-auto', text: k }));
      if (isAuto || ro) b.setAttribute('disabled', '');
      else b.addEventListener('click', function () { toggle(d, h.id, v == null, null); });
      return b;
    }
    var answered = v != null || k != null;
    var q = el('div', { class: 'lhb-q' + (answered ? ' on' : '') + (v != null && !good(h, v) ? ' bad' : ''), 'data-habit': h.id, 'data-type': type, role: 'group', 'aria-label': h.label });
    q.appendChild(el('div', { class: 'lhb-qh' }, [el('span', { class: 'lhb-lbl', text: h.label }), k != null && v == null ? el('span', { class: 'lhb-auto', text: k }) : null]));
    if (k != null && v == null && type !== 'number') return q;                     // the app already knows: nothing to ask
    if (type === 'number') {
      if (k != null && v == null) return q;                                         // e.g. steps from Apple Health
      var wrap = el('div', { class: 'lhb-num' });
      var inp = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', maxlength: '9', 'aria-label': h.label, placeholder: h.unit === 'steps' ? 'e.g. 8500' : '0', 'data-num': h.id });
      if (v != null) inp.value = isFinite(Number(v)) ? String(Number(v)) : '';
      if (ro) inp.setAttribute('disabled', '');
      var save = function () {
        var raw = String(inp.value || '').replace(/[, ]/g, ''), n = Number(raw);
        if (raw === '') { if (v != null) toggle(d, h.id, false, null); return; }
        if (!isFinite(n) || n < 0 || n > 1e6) { inp.classList.add('err'); return; }
        var val = String(Math.round(n * 100) / 100);
        if (val !== v) toggle(d, h.id, true, val);
      };
      inp.addEventListener('change', save);
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
      inp.addEventListener('input', function () { inp.classList.remove('err'); });
      wrap.appendChild(inp);
      if (h.unit) wrap.appendChild(el('span', { class: 'lhb-unit', text: h.unit }));
      if (v != null) wrap.appendChild(el('span', { class: 'lhb-saved' + (good(h, v) ? '' : ' bad'), text: good(h, v) ? 'Saved' : 'Under target' }));
      q.appendChild(wrap);
      return q;
    }
    var opts = type === 'yesno' ? [{ v: 'yes', label: h.yes || 'Yes' }, { v: 'no', label: h.no || 'No', good: false }] : (h.options || []);
    var row = el('div', { class: 'lhb-opts', 'data-n': String(opts.length) });
    opts.forEach(function (o) {
      var sel = v === o.v;
      var ob = el('button', { type: 'button', class: 'lhb-opt' + (sel ? ' sel' + (o.good === false ? ' bad' : '') : ''), 'data-opt': o.v, 'aria-pressed': sel ? 'true' : 'false', text: o.label });
      if (ro) ob.setAttribute('disabled', '');
      else ob.addEventListener('click', function () { if (sel) toggle(d, h.id, false, null); else toggle(d, h.id, true, o.v); });   // tap the chosen one again to clear it
      row.appendChild(ob);
    });
    q.appendChild(row);
    return q;
  }
  // Goal set by the coach (kg to go, how far they have come, days left if there is a date) and weeks checked in a row.
  function goalBlock() {
    var g = data && data.goal, cs = Number(data && data.checkinStreak) || 0;
    if (!g && cs < 2) return null;
    var kg = function (n) { return (Math.round(Number(n) * 10) / 10) + ' kg'; };
    var stale = function (d) { return (Date.parse(today() + 'T12:00:00Z') - Date.parse(d + 'T12:00:00Z')) / 864e5 > 14; };   // a weight older than two weeks is not "now"
    var box = el('div', { class: 'lhb-goal' + (g && g.reached ? ' done' : '') + (g ? '' : ' solo'), id: 'lhb-goal' });
    if (g) {
      var left = g.daysLeft == null ? '' : g.daysLeft === 0 ? ' · due today' : ' · ' + g.daysLeft + ' day' + (g.daysLeft === 1 ? '' : 's') + ' left';
      box.appendChild(el('div', { class: 'lhb-goal-top' }, [
        el('b', { text: g.reached ? 'Goal reached' : kg(g.toGo) + ' to go' }),
        el('span', { text: 'Goal ' + kg(g.target) + left })]));
      var bar = el('div', { class: 'lhb-goal-bar', role: 'img', 'aria-label': g.pct + ' percent of the way to your goal' }), fill = el('i');
      fill.style.width = Math.max(0, Math.min(100, Number(g.pct) || 0)) + '%';
      bar.appendChild(fill); box.appendChild(bar);
      box.appendChild(el('div', { class: 'lhb-goal-ends' }, [
        el('span', { text: 'Start ' + kg(g.start) }),
        el('b', { text: !g.weighedOn ? 'Weigh in to see your progress' : stale(g.weighedOn) ? 'Last weigh-in ' + kg(g.current) + ' · weigh in to update' : 'Now ' + kg(g.current) }),
        el('span', { text: kg(g.target) })]));
    }
    if (cs >= 2) box.appendChild(el('div', { class: 'lhb-goal-wk', text: cs + ' weeks checked in a row' }));
    return box;
  }
  function todayCard() {
    var t = today(), back = Math.max(0, Math.min(6, Number(data && data.backDays) || 2)), first = addDays(t, -back);
    if (!viewDay || viewDay > t || viewDay < first) viewDay = t;
    var d = viewDay, habits = (data && data.habits) || [], ans = ansMap(d), known = knownMap(d);
    var c = el('div', { class: 'lhb-card', id: 'lhb-today', 'data-day': d });
    var anyToday = habits.some(function (h) { return ansMap(t)[h.id] != null || knownMap(t)[h.id] != null; });
    var streak = Number(data && data.streak) || 0;
    if (data && data.today === t && !data.activeToday && anyToday) streak += 1;   // the first answer of the day starts today's link
    var dateTxt = ''; try { dateTxt = new Date(d + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'short' }); } catch (e) {}
    var prev = el('button', { type: 'button', class: 'lhb-pg', 'data-day-step': '-1', 'aria-label': 'The day before', text: '‹' });
    var next = el('button', { type: 'button', class: 'lhb-pg', 'data-day-step': '1', 'aria-label': 'The day after', text: '›' });
    if (d <= first) prev.setAttribute('disabled', ''); else prev.addEventListener('click', function () { viewDay = addDays(d, -1); render(); });
    if (d >= t) next.setAttribute('disabled', ''); else next.addEventListener('click', function () { viewDay = addDays(d, 1); render(); });
    c.appendChild(el('div', { class: 'lhb-head' }, [
      el('div', { class: 'lhb-day' }, [back ? prev : null, el('div', {}, [el('b', { text: dayName(d, t) }), el('small', { text: dateTxt })]), back ? next : null]),
      el('span', { class: 'lhb-streak' + (streak ? '' : ' zero'), text: streak ? '🔥 ' + streak + ' day streak' : 'Log anything to start a streak' })]));
    var gb = goalBlock(); if (gb) c.appendChild(gb);
    if (d !== t) c.appendChild(el('div', { class: 'lhb-back', text: 'Filling in ' + dayName(d, t).toLowerCase() + '. Answers for a past day are marked as added later.' }));
    var groups = [['morning', 'After waking'], ['later', d === t ? 'Later today' : 'Through the day']];
    groups.forEach(function (g) {
      var list = habits.filter(function (h) { return h.when === g[0]; }); if (!list.length) return;
      c.appendChild(el('div', { class: 'lhb-group', text: g[1] }));
      list.forEach(function (h) { c.appendChild(questionRow(h, d, ans, known)); });
    });
    var n = habits.filter(function (h) { return ans[h.id] != null || known[h.id] != null; }).length;
    var waiting = queue().length;
    c.appendChild(el('div', { class: 'lhb-foot' }, [
      el('span', { text: n + ' of ' + habits.length + ' answered' + (n && n === habits.length ? ' · nice work' : '') }),
      waiting ? el('span', { class: 'wait', text: 'Saving when you’re back online' }) : null]));
    var wk = weekGrid(t); if (wk) c.appendChild(wk);
    return c;
  }
  // This week, Monday to Sunday: one row per question. Filled = done, ringed in amber = answered but not done ("Off plan"),
  // empty = not answered. The last few days follow the answers on screen, so a dot fills the moment they tap.
  function weekGrid(t) {
    var w = data && data.week, days = (w && w.days) || [], rows = (w && w.rows) || [], habits = (data && data.habits) || [];
    if (days.length !== 7 || !rows.length || !habits.length) return null;
    var box = el('div', { class: 'lhb-wk', id: 'lhb-week' });
    var head = el('div', { class: 'lhb-wk-h' }, [el('b', { text: 'This week' })]);
    days.forEach(function (x, i) { head.appendChild(el('i', { class: x === t ? 'now' : '', text: 'MTWTFSS'.charAt(i) })); });
    box.appendChild(head);
    var names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    var back = Math.max(0, Math.min(6, Number(data && data.backDays) || 2)), first = addDays(t, -back), live = {};
    days.forEach(function (x) { if (x <= t && x >= first) live[x] = { a: ansMap(x), k: knownMap(x), au: autoSet(x) }; });
    habits.forEach(function (h) {
      var r = rows.filter(function (x) { return x.id === h.id; })[0]; if (!r) return;
      var row = el('div', { class: 'lhb-wk-r', 'data-week-habit': h.id }, [el('span', { text: h.label })]);
      days.forEach(function (x, i) {
        var L = live[x], soon = x > t, done, bad = false;
        if (L) { var v = L.a[h.id]; done = (v != null && good(h, v)) || !!L.au[h.id]; bad = !done && v != null; }
        else done = (r.done || [])[i] === true;
        row.appendChild(el('i', { class: soon ? 'soon' : done ? 'on' : bad ? 'bad' : '', role: 'img', 'aria-label': names[i] + ': ' + (soon ? 'still to come' : done ? 'done' : bad ? 'answered, not done' : 'not answered') }));
      });
      box.appendChild(row);
    });
    return box.childNodes.length > 1 ? box : null;
  }
  function partTile(label, val, pct, off) {
    var t = el('div', { class: 'lhb-part' + (off ? ' off' : '') }, [el('span', { text: label }), el('b', { text: val })]);
    if (!off) { var bar = el('div', { class: 'lhb-bar' }), i = el('i'); i.style.width = Math.max(0, Math.min(100, pct)) + '%'; bar.appendChild(i); t.appendChild(bar); }
    return t;
  }
  var k1 = function (n) { return n >= 1000 ? (Math.round(n / 100) / 10).toLocaleString('en-AU') + 'k' : String(Math.round(n)); };
  function scoreCard() {
    if (!data || typeof data.score !== 'number') return null;
    var sc = Math.max(0, Math.min(100, Math.round(data.score))), p = data.parts || {};
    var c = el('div', { class: 'lhb-card', id: 'lhb-score' });
    var R = 40, C = 2 * Math.PI * R, ring = svg('svg', { viewBox: '0 0 96 96', 'aria-hidden': 'true' });
    ring.appendChild(svg('circle', { cx: 48, cy: 48, r: R, fill: 'none', stroke: 'var(--c-sunk,#ebe7e0)', 'stroke-width': 9 }));
    ring.appendChild(svg('circle', { cx: 48, cy: 48, r: R, fill: 'none', stroke: sc >= 70 ? 'var(--c-ok,#0f7a48)' : sc >= 40 ? 'var(--c-accent,#e8542e)' : 'var(--c-warn,#9a5b00)',
      'stroke-width': 9, 'stroke-linecap': 'round', 'stroke-dasharray': (C * sc / 100).toFixed(1) + ' ' + C.toFixed(1) }));
    var num = el('b', {}, [el('span', {}, [String(sc), el('small', { text: 'of 100' })])]);
    var d = Number(data.delta) || 0;
    var head = el('div', { class: 'lhb-score' }, [
      el('div', { class: 'lhb-ring', role: 'img', 'aria-label': 'Score ' + sc + ' out of 100' }, [ring, num]),
      el('div', { class: 'lhb-sc-txt' }, [el('b', { text: 'Your score' }), el('span', { text: 'Last 7 days: workouts, meals, habits and steps' }),
        el('span', { class: 'lhb-delta' + (d > 0 ? ' up' : d < 0 ? ' down' : ''), text: d ? (d > 0 ? '▲ ' : '▼ ') + Math.abs(d) + ' vs last week' : 'Same as last week' })])]);
    c.appendChild(head);
    var w = p.workouts || { done: 0, planned: 4, pct: 0 }, m = p.meals || { days: 0, pct: 0 };
    c.appendChild(el('div', { class: 'lhb-parts' }, [
      partTile('Workouts', w.done + ' of ' + w.planned, w.pct),
      partTile('Meals logged', m.days + ' of 7 days', m.pct),
      p.habits ? partTile('Habits', p.habits.pct + '% done', p.habits.pct) : partTile('Habits', 'Answer one to start', 0, true),
      p.steps ? partTile('Steps a day', k1(p.steps.avg) + ' / ' + k1(p.steps.target), p.steps.pct) : partTile('Steps', 'Connect Apple Health', 0, true)]));
    return c;
  }
  function render() {
    try {
      var home = document.getElementById('cv2-cv2home-page'); if (!home || !data) return;
      var box = document.getElementById('lhb-home');
      var fresh = el('div', { id: 'lhb-home' }, [(data.habits || []).length ? todayCard() : null, scoreCard()]);
      if (!fresh.firstChild) { if (box) box.remove(); return; }
      if (box) { box.replaceWith(fresh); return; }
      var after = document.getElementById('lip-weigh') || document.getElementById('liw-home'), anchor = home.querySelector('.cv2-seclabel');
      if (after && after.parentNode === home) home.insertBefore(fresh, after.nextSibling);
      else if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(fresh, anchor);
      else home.appendChild(fresh);
    } catch (e) {}
  }

  // ── ticks: optimistic, queued, retried ──────────────────────────────────────────────────────────────────────────────
  function toggle(d, id, done, value) {
    if (readOnly()) return;
    var q = queue().filter(function (x) { return !(x.date === d && x.habitId === id); });
    q.push({ date: d, habitId: id, done: done, value: done && value != null ? String(value) : null, at: Date.now() });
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
      data.ticks = data.ticks || {}; data.answers = data.answers || {};
      var h = ((data.habits || []).filter(function (y) { return y.id === x.habitId; })[0]) || { id: x.habitId }, val = x.value == null ? 'yes' : String(x.value);
      var cur = (data.ticks[x.date] || []).filter(function (id) { return id !== x.habitId; });
      var day = data.answers[x.date] || (data.answers[x.date] = {});
      if (x.done) { day[x.habitId] = val; if (good(h, val)) cur.push(x.habitId); } else delete day[x.habitId];
      data.ticks[x.date] = cur; jput('c', data);
    }
  }
  function flush() {
    if (flushing || readOnly()) return;
    var q = queue(); if (!q.length) return;
    flushing = true;
    var x = q[0];
    var body = { type: 'habitTick', date: x.date, habitId: x.habitId, done: x.done };
    if (x.done && x.value != null) body.value = x.value;
    post(body).then(function (j) {
      flushing = false;
      if (j && j.ok) { settle(x, true); retryMs = 0; }
      else if (j && /^(bad_date|unknown_habit|bad_habit|bad_value)$/.test(j.error || '')) settle(x, false);   // the server will never take it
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
      if (window.MutationObserver) new MutationObserver(function () { if (!document.getElementById('lhb-home')) render(); }).observe(home, { childList: true });
      document.addEventListener('visibilitychange', function () { if (!document.hidden) { flush(); if (Date.now() - lastLoad > 15 * 60e3) load(); } });
      window.addEventListener('online', function () { retryMs = 0; flush(); });
      flush(); load();
    } catch (e) {}
  }
  window.LockedInHabits = { boot: boot };
})();
