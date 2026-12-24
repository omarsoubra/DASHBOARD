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
      '.lhb-top{display:flex;align-items:center;gap:14px}',
      '.lhb-tring{position:relative;flex:0 0 auto;width:84px;height:84px}.lhb-tring svg{width:84px;height:84px;transform:rotate(-90deg)}',
      '.lhb-tring b{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:26px;font-weight:800;letter-spacing:-.03em;line-height:1;font-variant-numeric:tabular-nums}',
      '.lhb-tring b small{font-size:11px;font-weight:700;color:var(--c-muted,#5d636b);letter-spacing:0;margin-top:3px}',
      '.lhb-top-t{flex:1 1 auto;min-width:0;display:grid;gap:3px}',
      '.lhb-top-h{display:flex;align-items:center;justify-content:space-between;gap:8px}.lhb-top-h b{font-size:19px;font-weight:800;letter-spacing:-.02em}',
      '.lhb-top-s{font-size:13.5px;font-weight:600;color:var(--c-muted,#5d636b);line-height:1.35}',
      '.lhb-top-w{font-size:12.5px;font-weight:700;color:var(--c-ink,#b23d17)}.lhb-top-w.wait{color:var(--c-warn,#9a5b00)}',
      '.lhb-go{display:block;width:100%;min-height:50px;margin:14px 0 0;padding:12px 14px;border:0;border-radius:14px;background:var(--c-accent,#e8542e)!important;color:#fff!important;font-family:inherit!important;font-weight:800!important;font-size:16px!important;line-height:1.2!important;letter-spacing:-.01em;-webkit-appearance:none;appearance:none;box-shadow:none!important;cursor:pointer;-webkit-tap-highlight-color:transparent}',
      '.lhb-go:active{transform:scale(.985)}',
      '.lhb-go.done{background:var(--c-surface2,#f5f3ef)!important;color:var(--c-text,#16181c)!important;font-weight:700;min-height:44px}',
      '.lhb-tiles{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}.lhb-tiles[data-n="1"]{grid-template-columns:1fr}',
      // survey card (2026-12-09)
      '#lhb-survey .lhb-sv-q{font-size:17px;font-weight:800;letter-spacing:-.01em;margin:2px 0 4px}#lhb-survey .lhb-sv-s{font-size:13px;font-weight:600;color:var(--c-muted,#5d636b);margin:0 0 12px;line-height:1.35}',
      '.lhb-sv-row{display:grid;gap:6px}.lhb-sv-row[data-n="5"]{grid-template-columns:repeat(5,1fr)}.lhb-sv-row[data-n="11"]{grid-template-columns:repeat(6,1fr)}',
      '.lhb-sv-b{min-height:46px;border-radius:12px;border:1.5px solid var(--c-line2,#d9d2c7);background:var(--c-surface,#fff)!important;color:var(--c-text,#16181c)!important;font-family:inherit;font-weight:800;font-size:16px;line-height:1;margin:0;padding:0;-webkit-appearance:none;appearance:none;cursor:pointer;font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent}',
      '.lhb-sv-b:disabled{opacity:.55;cursor:default}.lhb-sv-ends{display:flex;justify-content:space-between;font-size:11.5px;font-weight:600;color:var(--c-muted,#5d636b);margin-top:6px}',
      '#lhb-survey textarea{display:block;width:100%;box-sizing:border-box;min-height:84px;border-radius:12px;border:1.5px solid var(--c-line2,#d9d2c7);background:var(--c-surface,#fff);color:var(--c-text,#16181c);font-family:inherit;font-weight:500;font-size:16px;line-height:1.4;padding:10px 12px;margin:0 0 10px;resize:vertical}',
      '.lhb-sv-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:12px}',
      '.lhb-sv-link{background:none!important;border:0;padding:6px 0;margin:0;font:600 13px inherit;color:var(--c-muted,#5d636b)!important;text-decoration:underline;cursor:pointer;-webkit-appearance:none;appearance:none}',
      '.lhb-sv-send{min-height:44px;padding:0 20px;border-radius:12px;border:0;background:var(--c-text,#16181c)!important;color:var(--c-surface,#fff)!important;font:800 15px inherit;margin:0;cursor:pointer;-webkit-appearance:none;appearance:none}.lhb-sv-send:disabled{opacity:.6}',
      '.lhb-sv-err{font-size:13px;font-weight:600;color:#b3261e;margin:8px 0 0}',
      '.lhb-tile{display:block;min-width:0;text-align:left;padding:12px 13px;border-radius:14px;background:var(--c-surface2,#f5f3ef)!important;border:0;margin:0;font:inherit;color:var(--c-text,#16181c)!important;-webkit-appearance:none;appearance:none;box-shadow:none!important}',
      'button.lhb-tile{cursor:pointer;-webkit-tap-highlight-color:transparent}',
      '.lhb-tile span{display:block;font-size:12px;font-weight:600;color:var(--c-muted,#5d636b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.lhb-tile b{display:block;font-size:18px;font-weight:800;letter-spacing:-.02em;margin-top:2px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.lhb-tile small{display:block;font-size:12px;font-weight:600;color:var(--c-muted,#5d636b);margin-top:6px;line-height:1.3}',
      '.lhb-goal-bar{height:6px;border-radius:999px;background:var(--c-line,#e7e2d9);margin:8px 0 0;overflow:hidden}',
      '.lhb-goal-bar i{display:block;height:100%;border-radius:999px;background:var(--c-accent,#e8552d);min-width:4px}',
      '.lhb-goal.done .lhb-goal-bar i{background:#2e9e5b}',
      '.lhb-more{margin-top:12px;border-top:1px solid var(--c-line,#e7e2d9)}',
      '.lhb-more summary{display:flex;align-items:center;gap:8px;min-height:44px;cursor:pointer;list-style:none;-webkit-tap-highlight-color:transparent}.lhb-more summary::-webkit-details-marker{display:none}',
      '.lhb-more summary b{font-size:14px;font-weight:800}.lhb-more summary span{margin-left:auto;font-size:13px;font-weight:700;color:var(--c-muted,#5d636b);font-variant-numeric:tabular-nums}',
      '.lhb-more summary i{font-style:normal;font-size:18px;color:var(--c-dim,#8a8d93);transition:transform .15s}.lhb-more[open] summary i{transform:rotate(90deg)}',
      '.lhb-more .lhb-card{border:0;box-shadow:none;padding:4px 0 6px;background:none}',
      '.lhb-more.in-week{margin-top:14px}.lhb-more.in-week summary{min-height:40px;padding-top:4px}',
      '.lhb-more .lhb-wk{border-top:0;margin-top:6px;padding-top:0}',
      /* the check-in flow */
      '#lhb-flow{position:fixed;inset:0;z-index:2147482300;background:var(--c-bg,#f4f1ea);color:var(--c-text,#16181c);display:flex;flex-direction:column;padding:calc(env(safe-area-inset-top,0px) + 12px) 18px calc(env(safe-area-inset-bottom,0px) + 14px);font-family:inherit;overflow-y:auto;-webkit-overflow-scrolling:touch}',
      '.lhb-f-top{display:flex;align-items:center;gap:12px}',
      '.lhb-f-x{flex:0 0 auto;width:40px;height:40px;border-radius:50%!important;border:0;background:var(--c-surface,#fff)!important;color:var(--c-text,#16181c)!important;font-family:inherit;font-weight:400;font-size:26px;line-height:1;padding:0;margin:0;-webkit-appearance:none;appearance:none;box-shadow:none!important;cursor:pointer}',
      '.lhb-segs{flex:1 1 auto;display:flex;gap:4px}.lhb-segs i{flex:1 1 0;height:5px;border-radius:999px;background:var(--c-line2,#d9d2c7)}.lhb-segs i.on{background:var(--c-accent,#e8542e)}.lhb-segs i.cur{background:var(--c-text,#16181c)}',
      '.lhb-f-n{flex:0 0 auto;font-size:13px;font-weight:700;color:var(--c-muted,#5d636b);font-variant-numeric:tabular-nums}',
      '.lhb-f-day{display:flex;align-items:center;justify-content:center;gap:12px;margin-top:14px;text-align:center}.lhb-f-day b{display:block;font-size:14px;font-weight:800}.lhb-f-day small{display:block;font-size:12px;font-weight:600;color:var(--c-muted,#5d636b)}',
      '.lhb-f-body{flex:1 1 auto;display:flex;flex-direction:column;justify-content:center;gap:18px;padding:18px 0;max-width:520px;width:100%;margin:0 auto}',
      '.lhb-f-q{font-size:27px;font-weight:800;letter-spacing:-.025em;line-height:1.2}',
      '#lhb-flow .lhb-q{padding:0;border:0}#lhb-flow .lhb-qh .lhb-lbl{display:none}',
      '#lhb-flow .lhb-opts{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:0}#lhb-flow .lhb-opts[data-n="3"]{grid-template-columns:1fr}',
      '#lhb-flow .lhb-opt{min-height:72px;border-radius:18px;font-size:17px;font-weight:700;padding:12px;flex:none}#lhb-flow .lhb-opts[data-n="3"] .lhb-opt{min-height:60px}',
      '#lhb-flow .lhb-row{min-height:72px;border:1.5px solid var(--c-line2,#d9d2c7);border-radius:18px!important;background:var(--c-surface,#fff)!important;padding:12px 16px}#lhb-flow .lhb-row .lhb-lbl{font-size:17px;font-weight:700}',
      '#lhb-flow .lhb-row.on{border-color:var(--c-ok,#0f7a48)}',
      '#lhb-flow .lhb-num input{flex:1 1 auto;height:64px!important;border-radius:18px!important;font-size:26px!important;font-weight:800!important;padding:0 18px!important;background:var(--c-surface,#fff)!important}#lhb-flow .lhb-unit{font-size:16px}',
      '#lhb-flow .lhb-auto{font-size:14px;padding:6px 12px}',
      '.lhb-f-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;max-width:520px;width:100%;margin:0 auto}.lhb-f-foot .lhb-go{margin:0;flex:1 1 auto}',
      '.lhb-f-link{flex:0 0 auto;white-space:nowrap;min-height:44px;padding:8px 6px;border:0;background:none!important;color:var(--c-muted,#5d636b)!important;font-family:inherit;font-weight:700;font-size:15px;line-height:1;-webkit-appearance:none;appearance:none;box-shadow:none!important;cursor:pointer}',
      '.lhb-f-end{display:grid;justify-items:center;gap:8px;text-align:center}.lhb-f-end b{font-size:28px;font-weight:800;letter-spacing:-.025em}.lhb-f-end span{font-size:16px;font-weight:700;color:var(--c-ink,#b23d17)}.lhb-f-end small{font-size:13px;font-weight:600;color:var(--c-muted,#5d636b)}',
      '.lhb-f-tick{width:84px;height:84px;border-radius:50%;background:var(--c-ok,#0f7a48);display:grid;place-items:center;margin-bottom:8px;animation:lhbpop .35s cubic-bezier(.2,1.4,.4,1)}.lhb-f-tick svg{width:42px;height:42px}',
      '@keyframes lhbpop{from{transform:scale(.4);opacity:0}to{transform:scale(1);opacity:1}}@media (prefers-reduced-motion:reduce){.lhb-f-tick{animation:none}}',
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
      '.lhb-pg{flex:0 0 auto;width:32px;height:32px;border-radius:50%;border:1px solid var(--c-line,#e7e2d9);background:var(--c-surface,#fff)!important;color:var(--c-text,#16181c);font-family:inherit;font-weight:600;font-size:18px;line-height:1;padding:0;margin:0;-webkit-appearance:none;appearance:none;box-shadow:none!important;cursor:pointer}',
      '.lhb-pg[disabled]{opacity:.3;cursor:default}',
      '.lhb-back{margin:8px 0 0;padding:8px 10px;border-radius:10px;background:var(--c-surface2,#f5f3ef);font-size:12.5px;font-weight:600;color:var(--c-muted,#5d636b)}',
      '.lhb-q{padding:10px 4px 10px;border-top:1px solid var(--c-line,#e7e2d9)}.lhb-group + .lhb-q{border-top:0}',
      '.lhb-qh{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.lhb-q .lhb-lbl{font-size:15px;font-weight:600;line-height:1.3;color:var(--c-text,#16181c)}',
      '.lhb-opts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}',
      '.lhb-opt{flex:1 1 84px;min-width:0;min-height:40px;padding:8px 10px;border-radius:12px;border:1.5px solid var(--c-line2,#d9d2c7);background:var(--c-surface,#fff)!important;color:var(--c-text,#16181c)!important;font-family:inherit;font-weight:600;font-size:14px;line-height:1.2;margin:0;-webkit-appearance:none;appearance:none;box-shadow:none!important;cursor:pointer;text-align:center;transition:background .15s,border-color .15s,color .15s}',
      '.lhb-opts[data-n="4"] .lhb-opt{flex:1 1 calc(25% - 6px);padding:8px 4px}.lhb-opts[data-n="3"] .lhb-opt{flex:1 1 calc(33% - 6px)}',
      '.lhb-opt.sel{background:var(--c-ok,#0f7a48)!important;border-color:var(--c-ok,#0f7a48);color:#fff!important}',
      '.lhb-opt.sel.bad{background:var(--c-warn,#9a5b00)!important;border-color:var(--c-warn,#9a5b00)}',
      '.lhb-opt[disabled]{cursor:default}',
      '.lhb-num{display:flex;align-items:center;gap:8px;margin-top:8px}',
      '.lhb-num input{flex:0 1 130px;min-width:0;height:40px;border-radius:12px;border:1.5px solid var(--c-line2,#d9d2c7);background:var(--c-surface,#fff);color:var(--c-text,#16181c);font-family:inherit;font-weight:600;font-size:16px;line-height:1;padding:0 12px;-webkit-appearance:none;appearance:none;font-variant-numeric:tabular-nums}',
      '.lhb-num input:focus{outline:none;border-color:var(--c-ok,#0f7a48)}.lhb-num input.err{border-color:var(--c-err,#b3261e)}',
      '.lhb-kg-m{font-size:13.5px;font-weight:600;color:var(--c-muted,#5d636b);margin:12px 2px 0;line-height:1.4}.lhb-kg-m.warn{color:var(--c-warn,#9a5b00)}',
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
    if (d === today() && k.weigh == null) { var w = weighedToday(); if (w != null) k.weigh = w + ' kg'; }   // logged on this phone a moment ago
    return k;
  }
  // today's weight, if this phone or the server already has it (plus-client.js keeps the weigh-ins)
  function weighedToday() {
    try {
      var l = window.LockedInPlus && window.LockedInPlus.lastWeigh && window.LockedInPlus.lastWeigh(), n = new Date();
      return l && l.d === n.getFullYear() + '-' + ('0' + (n.getMonth() + 1)).slice(-2) + '-' + ('0' + n.getDate()).slice(-2) ? l.kg : null;
    } catch (e) { return null; }
  }
  function kgBox(h, d) { return h && h.id === 'weigh' && (h.type || 'tick') === 'tick' && d === today() && !readOnly() && !!(window.LockedInPlus && window.LockedInPlus.logWeigh); }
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
  // "Weigh in" for today is the weight itself, saved exactly like the weigh-in card. Yesterday and earlier stay a tick.
  var WB = { val: '', msg: '' };
  function weighBox(h) {
    var q = el('div', { class: 'lhb-q', 'data-habit': h.id, 'data-type': 'kg', role: 'group', 'aria-label': h.label });
    var inp = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', maxlength: '6', 'aria-label': 'Today\'s weight in kg', placeholder: '0.0', 'data-num': h.id, enterkeyhint: 'done' });
    inp.value = WB.val;
    var msg = el('p', { class: 'lhb-kg-m' + (WB.msg ? ' warn' : ''), text: WB.msg || 'Morning, after the toilet, before food or water.' });
    var save = function () {
      if (String(inp.value).trim() === '') return false;
      var r = window.LockedInPlus.logWeigh(inp.value);
      if (r && r.ok) { WB = { val: '', msg: '' }; render(); if (FLOW.open && FLOW.ids[FLOW.i] === h.id) flowStep(1); return true; }
      WB = { val: inp.value, msg: (r && r.warn) || 'Couldn\'t save that. Try again.' };
      msg.textContent = WB.msg.replace('Tap Log again', 'Tap Save again'); msg.classList.add('warn'); inp.classList.add('err'); return true;
    };
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    inp.addEventListener('input', function () { WB.val = inp.value; WB.msg = ''; inp.classList.remove('err'); });
    q._save = save;
    q.appendChild(el('div', { class: 'lhb-num' }, [inp, el('span', { class: 'lhb-unit', text: 'kg' })])); q.appendChild(msg);
    return q;
  }
  function questionRow(h, d, ans, known) {
    var type = h.type || 'tick', v = ans[h.id], k = known[h.id], ro = readOnly();
    if (kgBox(h, d) && k == null) return weighBox(h);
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
  // ── Home (2026-12-05 redesign, Omar: "not a chore"): one card that says where today stands and one button. The questions
  // live in a full-screen flow, one per screen. The week grid and the score sit behind "This week".
  function dayState(d) {
    var habits = (data && data.habits) || [], ans = ansMap(d), known = knownMap(d);
    var done = habits.filter(function (h) { return ans[h.id] != null || known[h.id] != null; }).length;
    var ask = habits.filter(function (h) { return known[h.id] == null || ans[h.id] != null; });        // what the app cannot fill in by itself
    return { habits: habits, ans: ans, known: known, done: done, total: habits.length, ask: ask, left: ask.filter(function (h) { return ans[h.id] == null; }).length };
  }
  function ringEl(n, total, size) {
    var R = size / 2 - 7, C = 2 * Math.PI * R, f = total ? Math.max(0, Math.min(1, n / total)) : 0, all = total > 0 && n >= total;
    var ring = svg('svg', { viewBox: '0 0 ' + size + ' ' + size, 'aria-hidden': 'true' });
    ring.appendChild(svg('circle', { cx: size / 2, cy: size / 2, r: R, fill: 'none', stroke: 'var(--c-sunk,#ebe7e0)', 'stroke-width': 8 }));
    if (f > 0) ring.appendChild(svg('circle', { cx: size / 2, cy: size / 2, r: R, fill: 'none', stroke: all ? 'var(--c-ok,#0f7a48)' : 'var(--c-accent,#e8542e)', 'stroke-width': 8,
      'stroke-linecap': 'round', 'stroke-dasharray': (C * f).toFixed(1) + ' ' + C.toFixed(1) }));
    return el('div', { class: 'lhb-tring', role: 'img', 'aria-label': n + ' of ' + total + ' done today' }, [ring, el('b', {}, [String(n), el('small', { text: 'of ' + total })])]);
  }
  function ordinal(n) { var v = n % 100, s = ['th', 'st', 'nd', 'rd']; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
  function tiles() {
    var g = data && data.goal, out = [];
    var kg = function (n) { return (Math.round(Number(n) * 10) / 10) + ' kg'; };
    var stale = function (d) { return (Date.parse(today() + 'T12:00:00Z') - Date.parse(d + 'T12:00:00Z')) / 864e5 > 14; };   // a weight older than two weeks is not "now"
    if (g) {
      var left = g.daysLeft == null ? '' : g.daysLeft === 0 ? ' · due today' : ' · ' + g.daysLeft + ' day' + (g.daysLeft === 1 ? '' : 's') + ' left';
      var bar = el('div', { class: 'lhb-goal-bar', role: 'img', 'aria-label': g.pct + ' percent of the way to your goal' }), fill = el('i');
      fill.style.width = Math.max(0, Math.min(100, Number(g.pct) || 0)) + '%'; bar.appendChild(fill);
      out.push(el('div', { class: 'lhb-tile lhb-goal' + (g.reached ? ' done' : ''), id: 'lhb-goal' }, [
        el('span', { text: 'Goal ' + kg(g.target) + left }),
        el('b', { text: g.reached ? 'Goal reached' : kg(g.toGo) + ' to go' }), bar,
        el('small', { text: !g.weighedOn ? 'Weigh in to see your progress' : stale(g.weighedOn) ? 'Last weigh-in ' + kg(g.current) + ' · weigh in to update' : 'Start ' + kg(g.start) + ' · now ' + kg(g.current) })]));
    }
    var c = null; try { c = window.LockedInCommunity && window.LockedInCommunity.summary ? window.LockedInCommunity.summary() : null; } catch (e) {}
    if (c) {
      var t = el('button', { type: 'button', class: 'lhb-tile lhb-rank', id: 'lhb-rank', on: { click: function () { try { window.LockedInCommunity.open(); } catch (e) {} } } }, [
        el('span', { text: 'This month' }),
        el('b', { text: (c.joined && c.rank ? ordinal(c.rank) + ' · ' : '') + c.points + ' pts' }),
        el('small', { text: !c.joined ? 'Join the leaderboard ›' : c.ahead ? c.ahead.gap + ' behind ' + c.ahead.name + ' ›' : c.rank === 1 ? 'Top of the board ›' : 'See the leaderboard ›' })]);
      out.push(t);
    }
    return out.length ? el('div', { class: 'lhb-tiles', 'data-n': String(out.length) }, out) : null;
  }
  function todayCard() {
    var t = today(), st = dayState(t), cs = Number(data && data.checkinStreak) || 0;
    var c = el('div', { class: 'lhb-card', id: 'lhb-today', 'data-day': t });
    var streak = Number(data && data.streak) || 0;
    if (data && data.today === t && !data.activeToday && st.done) streak += 1;   // the first answer of the day starts today's link
    var allDone = st.total > 0 && st.done >= st.total, waiting = queue().length;
    var sub = allDone ? 'All done. Nice work.' : st.done + ' of ' + st.total + ' done' + (st.left ? ' · ' + st.left + ' quick question' + (st.left === 1 ? '' : 's') + ' left' : '');
    c.appendChild(el('div', { class: 'lhb-top' }, [
      ringEl(st.done, st.total, 84),
      el('div', { class: 'lhb-top-t' }, [
        el('div', { class: 'lhb-top-h' }, [el('b', { text: 'Today' }),
          el('span', { class: 'lhb-streak' + (streak ? '' : ' zero'), text: streak ? '🔥 ' + streak + ' day streak' : 'No streak yet' })]),
        el('span', { class: 'lhb-top-s', id: 'lhb-count', text: sub }),
        cs >= 2 ? el('span', { class: 'lhb-top-w', text: cs + ' weeks checked in a row' }) : null,
        waiting ? el('span', { class: 'lhb-top-w wait', text: 'Saving when you’re back online' }) : null])]));
    var ro = readOnly();
    var go = el('button', { type: 'button', class: 'lhb-go' + (allDone ? ' done' : ''), id: 'lhb-go',
      text: ro ? 'See today’s answers' : allDone ? 'Change an answer' : st.done > st.total - st.left || st.left < st.ask.length ? 'Finish check-in · ' + st.left + ' left' : 'Start daily check-in · 20 seconds' });
    go.addEventListener('click', function () { openFlow(t); });
    c.appendChild(go);
    var tl = tiles(); if (tl) c.appendChild(tl);
    // looking back: the week grid and the 7-day score, closed until asked for
    var wk = weekGrid(t), sc = scoreCard();
    if (wk || sc) {
      var d = Number(data.delta) || 0;
      var det = el('details', { class: 'lhb-more', id: 'lhb-more' }, [el('summary', {}, [el('b', { text: 'This week' }),
        typeof data.score === 'number' ? el('span', { text: 'Score ' + Math.round(data.score) + (d ? (d > 0 ? ' ▲ ' : ' ▼ ') + Math.abs(d) : '') }) : null, el('i', { 'aria-hidden': 'true', text: '›' })])]);
      det.querySelector('summary b').textContent = 'Score and daily answers';
      if (MORE_OPEN) det.setAttribute('open', '');
      det.addEventListener('toggle', function () { MORE_OPEN = det.open; });
      if (sc) det.appendChild(sc);
      if (wk) det.appendChild(wk);
      c._more = det;                                       // renderHome puts it in the page's own "This week" card when there is one
    }
    return c;
  }
  var MORE_OPEN = false;

  // ── the daily check-in: one question per screen, tap and it moves on ──
  var FLOW = { open: false, day: null, ids: [], i: 0, end: false, t: 0 };
  function openFlow(d) {
    var st = dayState(d), ids = st.ask.map(function (h) { return h.id; });
    if (!ids.length) ids = st.habits.map(function (h) { return h.id; });
    var first = 0; for (var k = 0; k < ids.length; k++) { if (st.ans[ids[k]] == null) { first = k; break; } }
    FLOW = { open: true, day: d, ids: ids, i: first, end: false, t: 0 };
    document.documentElement.style.overflow = 'hidden';
    drawFlow();
  }
  function closeFlow() {
    clearTimeout(FLOW.t); FLOW.open = false;
    var v = document.getElementById('lhb-flow'); if (v) v.remove();
    document.documentElement.style.overflow = '';
    render();
  }
  function flowStep(n) {
    clearTimeout(FLOW.t);
    var i = FLOW.i + n;
    if (i < 0) return;
    if (i >= FLOW.ids.length) { FLOW.end = true; } else { FLOW.i = i; FLOW.end = false; }
    drawFlow();
  }
  function drawFlow() {
    if (!FLOW.open) return;
    var t = today(), d = FLOW.day, st = dayState(d), back = Math.max(0, Math.min(6, Number(data && data.backDays) || 2)), first = addDays(t, -back), ro = readOnly();
    var v = document.getElementById('lhb-flow');
    if (!v) { v = el('div', { id: 'lhb-flow', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Daily check-in' }); document.body.appendChild(v); }
    // never redraw over a number someone is typing (a background refresh would wipe the box)
    var key = d + '|' + (FLOW.end ? 'end' : FLOW.ids[FLOW.i]);
    if (v.getAttribute('data-key') === key) {
      var box0 = v.querySelector('input[data-num]');
      if (box0) { var sv = st.ans[FLOW.ids[FLOW.i]], typed = String(box0.value || '').replace(/[, ]/g, ''); if (document.activeElement === box0 || (typed !== '' && typed !== (sv == null ? '' : String(Number(sv))))) return; }
    }
    v.innerHTML = ''; v.setAttribute('data-day', d); v.setAttribute('data-key', key);
    var segs = el('div', { class: 'lhb-segs', 'aria-hidden': 'true' }, FLOW.ids.map(function (id, k) { return el('i', { class: st.ans[id] != null || st.known[id] != null ? 'on' : (k === FLOW.i && !FLOW.end ? 'cur' : '') }); }));
    v.appendChild(el('div', { class: 'lhb-f-top' }, [
      el('button', { type: 'button', class: 'lhb-f-x', id: 'lhb-flow-close', 'aria-label': 'Close', text: '×', on: { click: closeFlow } }), segs,
      el('span', { class: 'lhb-f-n', text: FLOW.end ? 'Done' : (FLOW.i + 1) + ' of ' + FLOW.ids.length })]));
    // which day: today, or one of the last few (answers for a past day are marked as added later)
    var prev = el('button', { type: 'button', class: 'lhb-pg', 'data-day-step': '-1', 'aria-label': 'The day before', text: '‹' });
    var next = el('button', { type: 'button', class: 'lhb-pg', 'data-day-step': '1', 'aria-label': 'The day after', text: '›' });
    if (d <= first) prev.setAttribute('disabled', ''); else prev.addEventListener('click', function () { openFlow(addDays(d, -1)); });
    if (d >= t) next.setAttribute('disabled', ''); else next.addEventListener('click', function () { openFlow(addDays(d, 1)); });
    var dateTxt = ''; try { dateTxt = new Date(d + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'short' }); } catch (e) {}
    v.appendChild(el('div', { class: 'lhb-f-day' }, [back ? prev : null, el('div', {}, [el('b', { text: dayName(d, t) }), el('small', { text: d === t ? dateTxt : dateTxt + ' · marked as added later' })]), back ? next : null]));
    var body = el('div', { class: 'lhb-f-body' });
    v.appendChild(body);
    if (FLOW.end) {
      var mine = FLOW.ids.filter(function (id) { return st.ans[id] != null || st.known[id] != null; }).length, pts = Math.min(5, Object.keys(st.ans).length);
      var streak = Number(data && data.streak) || 0; if (data && data.today === t && !data.activeToday && st.done) streak += 1;
      var tick = el('div', { class: 'lhb-f-tick' }); tick.innerHTML = CHECK;                // fixed markup
      body.appendChild(el('div', { class: 'lhb-f-end', id: 'lhb-flow-end' }, [tick,
        el('b', { text: mine >= FLOW.ids.length ? 'Done for ' + dayName(d, t).toLowerCase() : mine + ' of ' + FLOW.ids.length + ' answered' }),
        el('span', { text: (pts ? '+' + pts + ' point' + (pts === 1 ? '' : 's') : 'No points yet') + (streak ? ' · ' + streak + ' day streak' : '') }),
        mine < FLOW.ids.length ? el('small', { text: 'You can finish the rest any time today.' }) : null]));
      v.appendChild(el('div', { class: 'lhb-f-foot' }, [
        el('button', { type: 'button', class: 'lhb-f-link', text: '‹ Back', on: { click: function () { FLOW.end = false; drawFlow(); } } }),
        el('button', { type: 'button', class: 'lhb-go', id: 'lhb-flow-done', text: 'Close', on: { click: closeFlow } })]));
      return;
    }
    var h = st.habits.filter(function (x) { return x.id === FLOW.ids[FLOW.i]; })[0];
    if (!h) { FLOW.end = true; return drawFlow(); }
    body.appendChild(el('div', { class: 'lhb-f-q', text: kgBox(h, d) ? 'What do you weigh today?' : h.label }));
    var row = questionRow(h, d, st.ans, st.known);
    body.appendChild(row);
    if (row._save) body.appendChild(el('button', { type: 'button', class: 'lhb-go', id: 'lhb-flow-save', text: 'Save', on: { click: function () { if (!row._save()) flowStep(1); } } }));
    if ((h.type || 'tick') === 'number' && !ro) body.appendChild(el('button', { type: 'button', class: 'lhb-go', id: 'lhb-flow-save', text: 'Save', on: { click: function () {
      var inp = body.querySelector('input'); if (inp) { inp.dispatchEvent(new Event('change')); if (!inp.classList.contains('err') && String(inp.value || '').trim() === '') flowStep(1); } } } }));
    v.appendChild(el('div', { class: 'lhb-f-foot' }, [
      FLOW.i > 0 ? el('button', { type: 'button', class: 'lhb-f-link', 'data-flow': 'back', text: '‹ Back', on: { click: function () { flowStep(-1); } } }) : el('span'),
      el('button', { type: 'button', class: 'lhb-f-link', 'data-flow': 'skip', text: st.ans[h.id] != null || st.known[h.id] != null || ro ? 'Next ›' : 'Skip ›', on: { click: function () { flowStep(1); } } })]));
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
    renderHome();
    try { if (FLOW.open) drawFlow(); } catch (e2) {}
  }
  // ── SURVEY (2026-12-09): every 4 weeks, two taps and an optional line. Only the coach sees the answers. ─────────────
  var SV = { step: 0, sat: null, rec: null, note: '', busy: false, err: false, done: false };
  function svShow() {
    if (!data || !data.survey || !data.survey.due) return SV.done;
    if (SV.done) return true;
    return !(Number(jget('svz', 0)) > Date.now());
  }
  function svSend() {
    if (readOnly() || SV.busy) return;
    SV.busy = true; SV.err = false; renderHome();
    post({ type: 'surveyAnswer', sat: SV.sat, rec: SV.rec, note: SV.note }).then(function (j) {
      SV.busy = false;
      if (j && j.ok) { SV.done = true; if (data) { data.survey = null; jput('c', data); } setTimeout(function () { SV.done = false; renderHome(); }, 4000); }
      else SV.err = true;
      renderHome();
    }).catch(function () { SV.busy = false; SV.err = true; renderHome(); });
  }
  function surveyCard() {
    if (!svShow()) return null;
    var ro = readOnly(), card = el('div', { class: 'lhb-card', id: 'lhb-survey' });
    if (SV.done) { card.appendChild(el('div', { class: 'lhb-sv-q', text: 'Thanks. I read every one.' })); return card; }
    var row = function (from, to, pick) {
      var r = el('div', { class: 'lhb-sv-row', 'data-n': String(to - from + 1) });
      for (var i = from; i <= to; i++) (function (n) {
        var b = el('button', { type: 'button', class: 'lhb-sv-b', 'data-sv': String(n), text: String(n), on: { click: function () { if (!ro) { pick(n); renderHome(); } } } });
        if (ro) b.disabled = true; r.appendChild(b);
      })(i);
      return r;
    };
    var ends = function (a, b) { return el('div', { class: 'lhb-sv-ends' }, [el('span', { text: a }), el('span', { text: b })]); };
    if (SV.step === 0) {
      card.appendChild(el('div', { class: 'lhb-sv-q', text: 'Quick one. How\'s coaching going for you?' }));
      card.appendChild(el('p', { class: 'lhb-sv-s', text: 'Two taps. Only your coach sees it.' }));
      card.appendChild(row(1, 5, function (n) { SV.sat = n; SV.step = 1; }));
      card.appendChild(ends('Not good', 'Loving it'));
      var later = el('button', { type: 'button', class: 'lhb-sv-link', id: 'lhb-sv-later', text: 'Not now', on: { click: function () { if (ro) return; jput('svz', Date.now() + 3 * 864e5); renderHome(); } } });
      card.appendChild(el('div', { class: 'lhb-sv-foot' }, [later]));
    } else if (SV.step === 1) {
      card.appendChild(el('div', { class: 'lhb-sv-q', text: 'Would you recommend it to a mate?' }));
      card.appendChild(el('p', { class: 'lhb-sv-s', text: '0 is no chance, 10 is already have.' }));
      card.appendChild(row(0, 10, function (n) { SV.rec = n; SV.step = 2; }));
    } else {
      card.appendChild(el('div', { class: 'lhb-sv-q', text: SV.sat <= 3 ? 'What should I change?' : 'Anything I could do better?' }));
      card.appendChild(el('p', { class: 'lhb-sv-s', text: 'Optional. Leave it blank and hit Send if not.' }));
      var ta = el('textarea', { id: 'lhb-sv-note', maxlength: '500', 'aria-label': 'Your feedback' }); ta.value = SV.note;
      ta.addEventListener('input', function () { SV.note = ta.value; });
      card.appendChild(ta);
      var send = el('button', { type: 'button', class: 'lhb-sv-send', id: 'lhb-sv-send', text: SV.busy ? 'Sending…' : 'Send', on: { click: svSend } });
      if (SV.busy || ro) send.disabled = true;
      card.appendChild(el('div', { class: 'lhb-sv-foot' }, [el('span'), send]));
      if (SV.err) card.appendChild(el('p', { class: 'lhb-sv-err', text: 'Couldn\'t send. Check your connection and try again.' }));
    }
    return card;
  }

  // HOME POLISH (2026-12-09): the rest of Home (greeting, nutrition, weigh-in, week) is drawn by the page itself. This
  // only restyles it from here, so no client page is rebuilt: the date over the greeting, calmer week tiles, a shorter
  // weigh-in card once set-up is done, tighter spacing.
  function polish(home) {
    try {
      if (!document.getElementById('lhb-polish')) {
        var st = document.createElement('style'); st.id = 'lhb-polish';
        st.textContent = [
          '#lhb-date{font-size:12.5px;font-weight:700;color:var(--c-muted,#5d636b);margin-bottom:3px}',
          'body.cv2 #cv2-cv2home-page .cv2-hello h1{font-size:28px!important;letter-spacing:-.03em!important;line-height:1.15!important}',
          'body.cv2 #cv2-cv2home-page .cv2-stat{background:var(--c-surface2,#f5f3ef)!important;padding:12px 13px}',
          'body.cv2 #cv2-cv2home-page .cv2-stat b{font-size:24px}',
          'body.cv2 #cv2-cv2home-page .cv2-big b{font-size:34px}',
          'body.cv2 #cv2-cv2home-page .cv2-mtiles{margin-top:12px}',
          'body.cv2 #cv2-cv2home-page.lhb-setup-done #lip-weigh .lip-line.m{display:none}',
          'body.cv2 #cv2-cv2home-page .cv2-seclabel{margin-top:10px}',
        ].join('');
        document.head.appendChild(st);
      }
      home.classList.toggle('lhb-setup-done', !document.getElementById('lis-setup'));
      var tx = home.querySelector('.cv2-hello .tx');
      if (tx && !document.getElementById('lhb-date')) {
        var d = '';
        try { d = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Sydney', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()); } catch (e) {}
        if (d) tx.insertBefore(el('div', { id: 'lhb-date', text: d }), tx.firstChild);
      }
    } catch (e) {}
  }
  // Today's check-in sits right under the next session (2026-12-24), above the plan-updated and set-up cards,
  // Nutrition and the weigh-in (tidy-client.js keeps those two behind it). The page and the other add-ons draw at their own pace, so this is re-checked.
  function place(home, box) {
    try {
      var after = home.querySelector('.cv2-hero') || document.getElementById('lip-weigh') || document.getElementById('liw-home');
      if (after && after.parentNode === home) { if (box.previousElementSibling !== after) home.insertBefore(box, after.nextSibling); return; }
      if (box.parentNode === home) return;
      var anchor = home.querySelector('.cv2-seclabel');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(box, anchor); else home.appendChild(box);
    } catch (e) {}
  }
  function renderHome() {
    try {
      var home = document.getElementById('cv2-cv2home-page'); if (!home || !data) return;
      polish(home);
      var box = document.getElementById('lhb-home');
      var card = (data.habits || []).length ? todayCard() : scoreCard();
      // a typed note keeps its focus: no redraw of the survey card while the box is in use
      if (document.activeElement && document.activeElement.id === 'lhb-sv-note' && SV.step === 2 && !SV.busy && !SV.err && document.getElementById('lhb-home')) return;
      var fresh = el('div', { id: 'lhb-home' }, [surveyCard(), card]);
      if (!fresh.firstChild) { if (box) box.remove(); return; }
      // one "This week" on Home: the score and the daily-answer dots open from the bottom of the page's own week card
      var oldMore = document.getElementById('lhb-more'); if (oldMore) oldMore.remove();
      if (card && card._more) {
        var wkCard = null;
        [].forEach.call(home.querySelectorAll('.cv2-seclabel'), function (l) { var h = l.querySelector('h2'); if (!wkCard && h && /^this week$/i.test(h.textContent.trim()) && l.nextElementSibling && /cv2-card/.test(l.nextElementSibling.className)) wkCard = l.nextElementSibling; });
        if (wkCard) { card._more.classList.add('in-week'); wkCard.appendChild(card._more); } else card.appendChild(card._more);
      }
      if (box) box.replaceWith(fresh);
      place(home, fresh);
      var cm = document.getElementById('lic-home'); if (cm && document.getElementById('lhb-rank') && document.getElementById('lic-tab')) cm.remove();   // the tile and the tab cover it
      if (!box && window.LockedInPlus && window.LockedInPlus.redrawWeigh) window.LockedInPlus.redrawWeigh();   // the weigh-in card hands its box over
    } catch (e) {}
  }

  // ── ticks: optimistic, queued, retried ──────────────────────────────────────────────────────────────────────────────
  function toggle(d, id, done, value) {
    if (readOnly()) return;
    var q = queue().filter(function (x) { return !(x.date === d && x.habitId === id); });
    q.push({ date: d, habitId: id, done: done, value: done && value != null ? String(value) : null, at: Date.now() });
    jput('q', q); render();
    try { if (navigator.vibrate && done) navigator.vibrate(8); } catch (e) {}
    // in the check-in flow an answer moves on by itself, after a beat so the tap is seen
    if (FLOW.open && done && !FLOW.end && FLOW.ids[FLOW.i] === id) { clearTimeout(FLOW.t); FLOW.t = setTimeout(function () { if (FLOW.open && FLOW.ids[FLOW.i] === id) flowStep(1); }, 420); }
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

  // coach's "View plan": nothing reaches the client API from that page, so the dashboard that opened it hands over
  // what this client's Home is drawn from (same origin; LockedInPreview in coach_dashboard.html). Waits up to 20 s.
  function fromCoach(tries) {
    var p = null;
    try { p = window.opener && window.opener.LockedInPreview && window.opener.LockedInPreview(o.storageKey); } catch (e) {}
    if (p && p.habits && p.habits.ok) { data = p.habits; render(); return; }
    if (tries < 40 && !(p && p.failed)) setTimeout(function () { fromCoach(tries + 1); }, 500);
  }
  function load() {
    var tok = null; try { tok = o.getToken(); } catch (e) {}
    if (!tok) return;
    lastLoad = Date.now();
    if (readOnly()) return fromCoach(0);
    post({ type: 'habitsGet' }).then(function (j) { if (j && j.ok) { data = j; jput('c', j); render(); } }).catch(function () {});
  }
  function boot(opts) {
    try {
      if (o || !opts || !opts.storageKey || typeof opts.getToken !== 'function' || !/^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/api$/.test(opts.apiUrl || '')) return;
      if (!document.getElementById('cv2-cv2home-page')) return;                 // V2 pages only
      o = opts; css();
      var cached = jget('c', null); if (cached && cached.ok) { data = cached; render(); }
      var home = document.getElementById('cv2-cv2home-page');
      if (window.MutationObserver) new MutationObserver(function () { var bx = document.getElementById('lhb-home'); if (!bx || (data && !document.getElementById('lhb-more') && typeof data.score === 'number')) render(); else { polish(home); place(home, bx); } }).observe(home, { childList: true });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && FLOW.open) closeFlow(); });
      document.addEventListener('visibilitychange', function () { if (!document.hidden) { flush(); if (Date.now() - lastLoad > 15 * 60e3) load(); } });
      window.addEventListener('online', function () { retryMs = 0; flush(); });
      flush(); load();
    } catch (e) {}
  }
  window.LockedInHabits = { boot: boot,
    asksWeigh: function () { return !!data && !!document.getElementById('lhb-go') && ((data && data.habits) || []).some(function (h) { return kgBox(h, today()); }); },
    openWeigh: function () { openFlow(today()); var i = FLOW.ids.indexOf('weigh'); if (i >= 0) { FLOW.i = i; FLOW.end = false; drawFlow(); var b = document.querySelector('#lhb-flow input'); if (b) try { b.focus(); } catch (e) {} } }, refresh: function () { try { render(); } catch (e) {} } };
})();
