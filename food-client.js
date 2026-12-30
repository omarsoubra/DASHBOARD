/* ==========================================================================
   LOCKED IN · Log food (Omar 2026-11-19: "our next project")
   --------------------------------------------------------------------------
   Loaded by push-client.js on V2 client pages. Adds "Log food" to the
   Nutrition screen: search everyday foods (FSANZ AUSNUT 2023), the plan's
   own products and the eating-out chains, scan a barcode (Open Food Facts),
   or type the numbers off a label. Logged food is extra to the plan meals
   and is added to the day's totals on Nutrition and Home.

   - No page (shell) edits. Totals are added to the page's own figures after
     each page render; every patch is idempotent.
   - Saves on the phone first, then through the page's own cloudWrite('meal').
   - On for every V2 page since 2026-11-19 (pilot on Omar's page first). OFF lists the keys that stay without it.
   - The barcode lookup sends the barcode number only. Nothing about the client.
   - Every entry point is try/catch guarded so the page never breaks.
   v2 (Omar 2026-12-30: "didn't even pop up... expand the inventory... cleaner... too fidgety"):
   - everyday names with a normal portion ("Banana, 1 medium banana, 121 kcal"), AU supermarket products,
     search that takes typos, plurals, "2 eggs" / "200g rice" and nicknames, one-tap + with Undo, the sheet
     stays open for a whole meal, and it fits above the keyboard.
   ========================================================================== */
(function () {
  'use strict';
  if (window.LockedInFood) return;
  var OFF = { isaac_alameddine: 1 };   // rolled out to every V2 page 2026-11-19 (Omar: "Build 2 first then 1"); keys here stay without it
  var o = null, BASE = '';
  var DATA = null, dataP = null, CHAINS = null, chainsP = null, INDEX = null;
  var KJ = 4.184, KEEP_DAYS = 90;

  // ── helpers ────────────────────────────────────────────────────────────────────────────────
  // line icons in the app's own style (2026-12-25): fixed paths, no client text
  function ico(d) {
    var NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true'], ['class', 'lif-ico']].forEach(function (a) { s.setAttribute(a[0], a[1]); });
    p.setAttribute('d', d); s.appendChild(p); return s;
  }
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'on') Object.keys(attrs.on).forEach(function (e) { n.addEventListener(e, attrs.on[e]); });
      else if (attrs[k] != null && attrs[k] !== false) n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  var LS = function (k) { return 'lif_' + k + '_' + (o ? o.storageKey : ''); };
  function lsGet(k, d) { try { var v = localStorage.getItem(LS(k)); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function lsPut(k, v) { try { localStorage.setItem(LS(k), JSON.stringify(v)); return true; } catch (e) { return false; } }
  function num(v) { var n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; }
  function r1(x) { return Math.round((Number(x) || 0) * 10) / 10; }
  function int(x) { return Math.round(Number(x) || 0).toLocaleString('en-AU'); }
  function unInt(s) { var n = parseFloat(String(s || '').replace(/[^\d.\-]/g, '')); return isFinite(n) ? n : 0; }
  function localDay(t) { var d = new Date(t); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function today() { return localDay(Date.now()); }
  function toast(msg, act, fn) {
    var old = document.querySelector('.lif-toast'); if (old) old.remove();
    var t = el('div', { class: 'lif-toast' + (act ? ' act' : ''), role: 'status' }, [el('span', { text: msg }), act ? el('button', { type: 'button', text: act, on: { click: function () { t.remove(); fn(); } } }) : null]);
    document.body.appendChild(t);
    setTimeout(function () { try { t.remove(); } catch (e) {} }, act ? 5000 : 2800);
  }
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = function () { res(); }; s.onerror = function () { rej(new Error('load_failed')); };
      document.head.appendChild(s);
    });
  }

  function css() {
    if (document.getElementById('lif-css')) return;
    var s = document.createElement('style'); s.id = 'lif-css';
    s.textContent = [
      '.lif-toast{touch-action:none;position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom) + 92px);transform:translateX(-50%);z-index:2147483100;background:#16181c;color:#fff;font-family:inherit;font-weight:600;font-size:14px;line-height:1.3;font-family:inherit;padding:11px 16px;border-radius:999px;box-shadow:0 12px 30px -10px rgba(0,0,0,.5);max-width:88vw;text-align:center}',
      '#lif-box{margin:12px 0 0}',
      '.lif-add{display:flex;align-items:center;gap:12px;width:100%;text-align:left;font:inherit;margin:0;padding:13px 14px;border-radius:var(--c-r,16px);border:0;background:var(--c-text,#16181c);color:#fff;cursor:pointer}',
      '.lif-add .ic{flex:0 0 auto;width:30px;height:30px;border-radius:50%;background:rgba(255,255,255,.16);display:grid;place-items:center;font-size:19px;font-weight:700;line-height:1}',
      '.lif-add b{display:block;font-size:15px;font-weight:800}.lif-add small{display:block;font-size:12.5px;opacity:.72;margin-top:1px}',
      '.lif-list{margin:10px 0 0;background:var(--c-surface,#fff);border:1px solid var(--c-line,#e7e2d9);border-radius:var(--c-r,16px);overflow:hidden}',
      '.lif-list h4{margin:0;padding:11px 14px 4px;font-size:12px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--c-muted,#5d636b);display:flex;justify-content:space-between}',
      '.lif-row{display:flex;align-items:center;gap:10px;padding:10px 6px 10px 14px;border-top:1px solid var(--c-line,#e7e2d9)}.lif-list h4 + .lif-row{border-top:0}',
      '.lif-row .tx{flex:1 1 auto;min-width:0}.lif-row b{display:block;font-size:14.5px;font-weight:700;color:var(--c-text,#16181c);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lif-row small{display:block;font-size:12.5px;color:var(--c-muted,#5d636b);margin-top:1px}',
      '.lif-row .kc{flex:0 0 auto;text-align:right;font-weight:800;font-size:14.5px;font-variant-numeric:tabular-nums;color:var(--c-text,#16181c)}.lif-row .kc small{font-weight:600}',
      '.lif-rm{flex:0 0 auto;font:inherit;font-size:20px;line-height:1;width:36px;height:36px;border:0;background:none;color:var(--c-muted,#5d636b);cursor:pointer;border-radius:50%}',
      '.lif-warnchip{display:inline-block;font-size:11px;font-weight:800;padding:1px 7px;border-radius:999px;background:var(--c-warn-tint,#fff4e0);color:var(--c-warn,#9a5b00);margin-left:6px;vertical-align:1px}',
      '.lif-bd{position:fixed;inset:0;background:rgba(10,12,16,.45);z-index:2147482000;display:flex;align-items:flex-end;justify-content:center}',
      '.lif-sh{background:var(--c-bg,#faf8f4);color:var(--c-text,#16181c);width:min(100%,560px);height:calc(100% - max(12px, env(safe-area-inset-top)));overflow:auto;overscroll-behavior:contain;border-radius:22px 22px 0 0;padding:16px 16px calc(20px + env(safe-area-inset-bottom));font-family:inherit;-webkit-overflow-scrolling:touch;box-sizing:border-box}',
      '.lif-sh h3{margin:0;font-size:19px;font-weight:800;letter-spacing:-.02em}.lif-sh .sub{margin:4px 0 12px;font-size:13px;color:var(--c-muted,#5d636b)}',
      '.lif-x{float:right;font:inherit;font-size:24px;line-height:1;background:none;border:0;color:var(--c-muted,#5d636b);cursor:pointer;padding:2px 6px;margin:-2px -4px 0 0}',
      '.lif-search{display:flex;gap:8px;margin:0 0 10px}',
      '.lif-sh.home{display:flex;flex-direction:column;overflow:hidden;padding-bottom:0}',
      '.lif-sh.home .lif-search{margin:12px 0 4px}',
      '#lif-res{flex:1 1 auto;min-height:0;overflow:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;margin:0 -16px;padding:0 16px calc(20px + env(safe-area-inset-bottom))}',
      '.lif-hd{display:flex;align-items:center;justify-content:space-between;gap:10px}',
      '.lif-done{flex:0 0 auto;font:inherit;font-weight:800;font-size:15px;min-height:44px;padding:0 4px 0 14px;border:0;background:none;color:var(--c-accent,#e8542e);cursor:pointer}',
      '.lif-left{margin:0;font-size:13.5px;color:var(--c-muted,#5d636b)}.lif-left b{color:var(--c-text,#16181c);font-weight:800}',
      '.lif-scanb{flex:0 0 auto;width:50px;min-height:48px;border-radius:12px;border:1px solid var(--c-line2,#d9d3c8);background:var(--c-surface,#fff);color:var(--c-text,#16181c);display:grid;place-items:center;cursor:pointer;padding:0}',
      '.lif-bd button,.lif-add,.lif-rm,.lif-toast button{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}.lif-plus:active i{transform:scale(.88)}.lif-f .pk:active{opacity:.55}',
      '.lif-scanb .lif-ico{width:24px;height:24px}',
      '.lif-f{display:flex;align-items:center;border-bottom:1px solid var(--c-line,#e7e2d9)}',
      '.lif-f .pk{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:10px;text-align:left;font:inherit;color:inherit;background:none;border:0;margin:0;padding:12px 4px 12px 0;min-height:60px;cursor:pointer}',
      '.lif-f .tx{flex:1 1 auto;min-width:0}.lif-f b{display:block;font-size:15.5px;font-weight:700;line-height:1.25}.lif-f small{display:block;font-size:13px;color:var(--c-muted,#5d636b);margin-top:2px}',
      '.lif-f .k{flex:0 0 auto;text-align:right;font-weight:800;font-size:15px;font-variant-numeric:tabular-nums}.lif-f .k small{display:inline;font-size:12px;font-weight:600;margin:0}',
      '.lif-plus{flex:0 0 auto;width:52px;height:60px;border:0;background:none;padding:0;display:grid;place-items:center;cursor:pointer;margin-right:-8px}',
      '.lif-plus i{width:34px;height:34px;border-radius:50%;background:var(--c-text,#16181c);color:#fff;display:grid;place-items:center;font-style:normal;font-size:20px;font-weight:700;line-height:1}',
      '.lif-plus.ok i{background:#1f8a57}',
      '.lif-more{display:block;width:100%;font:inherit;font-weight:700;font-size:14.5px;min-height:48px;background:none;border:0;color:var(--c-accent,#e8542e);cursor:pointer}',
      '.lif-toast.act{display:flex;align-items:center;gap:14px;padding:6px 8px 6px 18px;width:max-content}',
      '.lif-toast button{font:inherit;font-weight:800;min-height:40px;padding:0 12px;border:0;background:none;color:#ffb59f;cursor:pointer}',
      '.lif-in{flex:1 1 auto;width:100%!important;min-width:0;margin:0;box-sizing:border-box;font:inherit;font-size:16px;font-weight:600;padding:12px;border-radius:12px;border:1px solid var(--c-line2,#d9d3c8);background:var(--c-surface,#fff);color:var(--c-text,#16181c);box-shadow:none}',
      '.lif-btn{flex:0 0 auto;width:auto!important;margin:0;font:inherit;font-weight:800;font-size:14.5px;padding:12px 16px;border-radius:12px;border:0;background:var(--c-accent,#e8542e);color:#fff;cursor:pointer;white-space:nowrap}',
      '.lif-btn.wide{display:block;width:100%!important;padding:14px 16px;font-size:16px;margin-top:14px}',
      '.lif-btn.ghost{background:var(--c-surface,#fff);color:var(--c-text,#16181c);border:1px solid var(--c-line2,#d9d3c8)}',
      '.lif-btn[disabled]{opacity:.5}',
      '.lif-two{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:0 0 14px}',
      '.lif-two .lif-btn{width:100%!important;padding:12px 8px;font-size:14px}',
      '.lif-lab{margin:14px 2px 8px;font-size:12px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--c-muted,#5d636b)}',
      '.lif-empty{padding:18px 6px;font-size:14px;color:var(--c-muted,#5d636b);text-align:center;line-height:1.5}',
      '.lif-back{font:inherit;font-size:13.5px;font-weight:700;background:none;border:0;color:var(--c-accent,#e8542e);cursor:pointer;padding:0;margin:0 0 10px}',
      '.lif-chips{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 0}',
      '.lif-chip{font:inherit;font-size:13px;font-weight:700;padding:7px 12px;border-radius:999px;border:1px solid var(--c-line,#e7e2d9);background:var(--c-surface,#fff);color:var(--c-muted,#5d636b);cursor:pointer}',
      '.lif-chip.on{background:var(--c-text,#16181c);color:#fff;border-color:var(--c-text,#16181c)}',
      '.lif-amt{display:flex;gap:8px;align-items:center;margin-top:12px}.lif-amt .lif-in{font-size:20px;font-weight:800;max-width:130px;text-align:center}.lif-amt span{font-size:14px;font-weight:700;color:var(--c-muted,#5d636b)}',
      '.lif-step{font:inherit;font-size:22px;font-weight:700;width:46px;height:46px;border-radius:12px;border:1px solid var(--c-line2,#d9d3c8);background:var(--c-surface,#fff);color:var(--c-text,#16181c);cursor:pointer}',
      '.lif-tot{display:grid;grid-template-columns:1.3fr 1fr 1fr 1fr;gap:6px;margin-top:14px}',
      '.lif-tot div{background:var(--c-surface,#fff);border:1px solid var(--c-line,#e7e2d9);border-radius:12px;padding:9px 8px;text-align:center}',
      '.lif-tot b{display:block;font-size:19px;font-weight:800;font-variant-numeric:tabular-nums}.lif-tot span{display:block;font-size:11.5px;font-weight:700;color:var(--c-muted,#5d636b);margin-top:1px}',
      '.lif-note{font-size:12.5px;line-height:1.45;color:var(--c-muted,#5d636b);margin:10px 2px 0}',
      '.lif-flag{margin:12px 0 0;padding:10px 12px;border-radius:12px;background:var(--c-warn-tint,#fff4e0);color:var(--c-warn,#9a5b00);font-size:13.5px;font-weight:700}',
      '.lif-form label{display:block;font-size:12.5px;font-weight:700;color:var(--c-muted,#5d636b);margin:10px 2px 4px}',
      '.lif-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}',
      '.lif-cam{position:relative;border-radius:16px;overflow:hidden;background:#000;aspect-ratio:4/3;margin:0 0 12px}',
      '.lif-cam video{width:100%;height:100%;object-fit:cover;display:block}',
      '.lif-cam:after{content:"";position:absolute;left:8%;right:8%;top:30%;bottom:30%;border:3px solid rgba(255,255,255,.92);border-radius:14px;box-shadow:0 0 0 2000px rgba(0,0,0,.34);transition:border-color .12s}',
      '.lif-cam.hit:after{border-color:#35d07f;box-shadow:0 0 0 2000px rgba(0,0,0,.34),0 0 22px rgba(53,208,127,.9)}',
      '.lif-cam .ok{position:absolute;left:0;right:0;bottom:10px;z-index:2;text-align:center;color:#fff;font-size:15px;font-weight:800;text-shadow:0 1px 6px rgba(0,0,0,.7)}',
      '.lif-torch{position:absolute;top:10px;right:10px;z-index:2;font:inherit;font-size:13px;font-weight:800;padding:8px 12px;border-radius:999px;border:0;background:rgba(0,0,0,.55);color:#fff;cursor:pointer}',
      '.lif-torch.on{background:#fff;color:#16181c}',
      '.lif-cam .msg{position:absolute;inset:0;display:grid;place-items:center;color:#fff;font-size:14px;text-align:center;padding:20px}',
    ].join('\n');
    document.head.appendChild(s);
  }

  // ── stores ───────────────────────────────────────────────────────────────────────────────
  function logAll() { return lsGet('log', {}) || {}; }
  function logFor(day) { return (logAll()[day] || []).slice(); }
  function logSave(all) {
    var cut = localDay(Date.now() - KEEP_DAYS * 864e5);
    Object.keys(all).forEach(function (d) { if (d < cut || !all[d] || !all[d].length) delete all[d]; });
    return lsPut('log', all);
  }
  function myFoods() { return lsGet('my', []) || []; }
  function recents() { return lsGet('recent', []) || []; }
  function pushRecent(food, amt, ui) {
    var r = recents().filter(function (x) { return x.f.n !== food.n; });
    r.unshift({ f: slim(food), a: amt, u: ui });
    lsPut('recent', r.slice(0, 20));
  }
  function slim(f) { return { n: f.n, b: f.b, k: f.k, p: f.p, c: f.c, f: f.f, fl: f.fl || 0, ms: f.ms || [], u: f.u || '', src: f.src, code: f.code || '', d: f.d || 0 }; }
  function saveMy(food) {
    var m = myFoods().filter(function (x) { return x.n.toLowerCase() !== food.n.toLowerCase() && !(food.code && x.code === food.code); });
    var s = slim(food); s.src = 'my'; m.unshift(s);
    lsPut('my', m.slice(0, 200));
    return s;
  }

  // ── data (loaded when the sheet first opens) ─────────────────────────────────────────────────
  var SRC_LABEL = { my: 'My food', plan: 'From your plan', common: '', db: '', chain: 'Eating out', off: '' };
  var PORK = /\b(pork|bacon|ham|salami|pepperoni|prosciutto|chorizo|pancetta|lard)\b/i;
  // people's words -> the words in the list
  var SYN = { maccas: 'mcdonalds', macca: 'mcdonalds', mcdonald: 'mcdonalds', gyg: 'guzman', hjs: 'hungry jacks', yogurt: 'yoghurt', yoghurts: 'yoghurt', yog: 'yoghurt', choc: 'chocolate', brekkie: 'breakfast', veggie: 'vegetable', veg: 'vegetable', veggies: 'vegetable', chook: 'chicken', snag: 'sausage', snags: 'sausage', bbq: 'barbecue', oj: 'orange juice', donuts: 'doughnut' };
  var STOP = { a: 1, an: 1, the: 1, of: 1, with: 1, and: 1, some: 1, my: 1, in: 1, on: 1, plus: 1 };
  function clean(s) { return String(s).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9%]+/g, ' ').trim(); }
  function stem(w) {
    if (w.length < 4 || /ss$/.test(w)) return w;
    if (/ies$/.test(w) && w.length > 4) return w.slice(0, -3) + 'y';
    if (/(oes|ches|shes|xes)$/.test(w)) return w.slice(0, -2);
    return w.replace(/s$/, '');
  }
  function words(s) { return clean(s).split(' ').filter(Boolean).map(stem); }
  function prep(f, extra) { f._w = words(f.n); f._x = extra ? words(extra) : []; f._c = clean(f.n).replace(/ /g, ''); return f; }
  /* letters out by one or two (a missed, doubled, wrong or swapped letter) */
  function near(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return false;
    var p2 = null, p = [], i, j; for (j = 0; j <= b.length; j++) p[j] = j;
    for (i = 1; i <= a.length; i++) {
      var c = [i], best = i;
      for (j = 1; j <= b.length; j++) {
        c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (p2 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) c[j] = Math.min(c[j], p2[j - 2] + 1);
        if (c[j] < best) best = c[j];
      }
      if (best > max) return false;
      p2 = p; p = c;
    }
    return p[b.length] <= max;
  }
  function loadData() {
    if (DATA) return Promise.resolve(DATA);
    if (dataP) return dataP;
    dataP = (window.LockedInFoodData ? Promise.resolve() : loadScript(BASE + 'food-data.js')).then(function () {
      var d = window.LockedInFoodData; if (!d || !d.g) throw new Error('no_data');
      var out = [];
      (d.p || []).forEach(function (x) { out.push({ n: x[0], b: x[1], k: x[2], p: x[3], c: x[4], f: x[5], fl: x[6], u: x[7] || '', ms: [], src: 'plan' }); });
      var named = {};
      (d.c || []).forEach(function (x) {                     // everyday names: the numbers are the official entry's own
        var g = d.g[x[2]]; if (!g) return; named[x[2]] = 1;
        var ms = [[x[4], x[5]]].concat((g[6] || []).filter(function (m) { return Math.abs(m[1] - x[5]) > 1; }));
        out.push(prep({ n: x[0], b: 'g', k: g[1], p: g[2], c: g[3], f: g[4], fl: g[5], ms: ms, d: x[3], src: 'common' }, x[1]));
      });
      (d.o || []).forEach(function (x) { out.push({ n: x[0], b: x[1], k: x[2], p: x[3], c: x[4], f: x[5], fl: x[6], ms: x[7] ? [['serve', x[7]]] : [], src: 'off', code: x[8] || '' }); });
      d.g.forEach(function (x, i) { if (!named[i]) out.push({ n: x[0], b: 'g', k: x[1], p: x[2], c: x[3], f: x[4], fl: x[5], ms: x[6] || [], src: 'db' }); });
      out.forEach(function (f) { if (!f._w) prep(f); });
      INDEX = out; DATA = d; return d;
    }).catch(function (e) { dataP = null; throw e; });
    return dataP;
  }
  function loadChains() {
    if (CHAINS) return Promise.resolve(CHAINS);
    if (chainsP) return chainsP;
    chainsP = (window.LockedInEatOutData ? Promise.resolve() : loadScript(BASE + 'eatout-data.js')).then(function () {
      var d = window.LockedInEatOutData, out = [];
      ((d && d.chains) || []).forEach(function (ch) { (ch.g || []).forEach(function (g) { (g.i || []).forEach(function (it) {
        var f = { n: ch.name + ': ' + it[0], b: 'u', k: it[1], p: it[2], c: it[3], f: it[4], fl: 0, u: 'serve', ms: [], src: 'chain' };
        out.push(prep(f));
      }); }); });
      CHAINS = out; return out;
    }).catch(function () { chainsP = null; CHAINS = []; return CHAINS; });
    return chainsP;
  }
  var RANK = { my: 0, common: 0.4, plan: 1.6, off: 2, chain: 2.2, db: 2.6 };
  /* "2 eggs" -> 2 of them · "200g rice" -> 200 g · "banana" -> null */
  function readQty(q) {
    var m = /^\s*(\d+(?:[.,]\d+)?)\s*(g|gm|gms|grams?|ml)\s+(?:of\s+)?(\S.*)$/i.exec(q);
    if (m) return { g: num(m[1]), rest: m[3] };
    m = /^\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:x\s+)?([a-z].*)$/i.exec(q);
    if (m && num(m[1]) > 0) return { n: num(m[1]), rest: m[2] };
    m = /^\s*(half)\s+(?:an?\s+)?(\S.*)$/i.exec(q);
    if (m) return { n: 0.5, rest: m[2] };
    return null;
  }
  function tokScore(t, f, fuzzy, last) {
    var best = 99, i, w, max = t.length >= 7 ? 2 : 1;
    for (i = 0; i < f._w.length; i++) {
      w = f._w[i];
      if (w === t) best = Math.min(best, i === 0 || f.src === 'common' ? 0 : 0.5 + Math.min(i, 6) * 0.12);
      else if (w.length > t.length && w.indexOf(t) === 0) best = Math.min(best, (last ? 1 : 1.8) + (i === 0 ? 0 : 0.8));
      else if (fuzzy && t.length >= 4 && best > 3 && (near(t, w, max) || (w.length > t.length && near(t, w.slice(0, t.length), 1)))) best = Math.min(best, 3 + (i === 0 ? 0 : 0.8));
    }
    for (i = 0; i < f._x.length; i++) {
      w = f._x[i];
      if (w === t) best = Math.min(best, 0.6);
      else if (w.length > t.length && w.indexOf(t) === 0) best = Math.min(best, 1.6);
      else if (fuzzy && t.length >= 4 && best > 3.4 && near(t, w, max)) best = 3.4;
    }
    return best;
  }
  function scan(pools, toks, comp, fuzzy, need) {
    var hits = [];
    pools.forEach(function (pool) {
      for (var i = 0; i < pool.length; i++) {
        var f = pool[i], s = 0, got = 0;
        for (var j = 0; j < toks.length; j++) {
          var v = tokScore(toks[j], f, fuzzy, j === toks.length - 1);
          if (v < 99) { got++; s += v; } else if (toks.length - (j + 1) + got < need) break; else s += 4;
        }
        if (got < need) {                                      // "weetbix", "peanutbutter": the same letters, spaced differently
          if (comp.length < 5 || f._c.indexOf(comp) < 0) continue;
          s = 1.5;
        }
        if (f._w.join('') === toks.join('')) s -= 1;                              // exactly what was typed
        hits.push({ f: f, s: s + RANK[f.src] + (f.src === 'common' ? i * 0.0005 : Math.min(f._w.length, 14) * 0.07) });
      }
    });
    hits.sort(function (a, b) { return a.s - b.s; });
    return hits;
  }
  function find(q) {
    var toks = []; clean(q).split(' ').forEach(function (w) { if (w && !STOP[w]) (SYN[w] || w).split(' ').forEach(function (x) { toks.push(stem(x)); }); });
    if (!toks.length) return { hits: [], close: false };
    var comp = clean(q).replace(/ /g, '');
    var pools = [myFoods().map(function (f) { f.src = 'my'; return f._w ? f : prep(f); }), INDEX || [], CHAINS || []];
    var h = scan(pools, toks, comp, false, toks.length), close = false;
    if (!h.length) h = scan(pools, toks, comp, true, toks.length);                              // typos
    if (!h.length && toks.length > 1) { close = true; h = scan(pools, toks, comp, true, Math.ceil(toks.length / 2)); }   // part of it
    return { hits: h, close: close };
  }
  function searchAll(q) {
    var r = find(q), qty = null;
    var rq = readQty(q);
    if (rq) { var r2 = find(rq.rest); if (r2.hits.length && (!r.hits.length || r.close || rq.g || r2.hits[0].s < r.hits[0].s)) { r = r2; qty = rq; } }
    var seen = {}, out = [];
    r.hits.forEach(function (h) { var k = h.f._c + '|' + h.f.k; if (!seen[k]) { seen[k] = 1; out.push(h.f); } });
    return { list: out, close: r.close, qty: qty };
  }
  function search(q, limit) { return searchAll(q).list.slice(0, limit || 40); }

  // ── amounts ──────────────────────────────────────────────────────────────────────────────
  /* units: [label, grams-or-ml per one, isBase]. A 'u' food has one unit (the serve). */
  function unitsOf(f) {
    if (f.b === 'u') return [[f.u || 'serve', null]];
    if (f.b === 'm') return [['ml', 1]].concat((f.ms || []).map(function (m) { return [String(m[0]).replace(/^1 /, ''), m[1]]; }), [['cup', 250]]);
    var u = [['g', 1]];
    (f.ms || []).forEach(function (m) { if (m && m[1] > 0) u.push([String(m[0]).replace(/^1 /, ''), m[1]]); });
    return u;
  }
  function many(label, a) {
    if (a <= 1 || /[(,]|\bor\b|\d/.test(label)) return label;
    return /[^aeiou]y$/.test(label) ? label.slice(0, -1) + 'ies' : /(s|x|ch|sh)$/.test(label) ? label : label + 's';
  }
  function amtText(f, a, unit) {
    if (unit[1] === 1) return r1(a) + ' ' + (f.b === 'm' ? 'ml' : 'g');
    var n = a === 0.5 ? '½' : a === 1.5 ? '1½' : String(r1(a));
    return n + ' ' + (/^\d/.test(unit[0]) ? '× ' : '') + many(unit[0], a);
  }
  /* the portion a food starts on: what people normally have (never one chip or one grape) */
  function start(f, qty) {
    var u = unitsOf(f), ui = 0, amt;
    if (f.b !== 'u') for (var i = 1; i < u.length; i++) if (f.src === 'common' || f.src === 'my' || (!/^(tablespoon|teaspoon)$/.test(u[i][0]) && (f.src !== 'db' || u[i][1] >= 20))) { if (f.b === 'm' && u[i][0] === 'cup' && u.length > 2 && i > 1) break; ui = i; break; }
    amt = f.d || (u[ui][1] === 1 ? 100 : 1);
    if (qty && qty.g && f.b !== 'u') { ui = 0; amt = qty.g; }
    else if (qty && qty.n && u[ui][1] !== 1) amt = qty.n;
    return { a: amt, u: ui };
  }
  function calc(f, amt, unit) {
    var a = num(amt); if (!(a > 0)) return null;
    var x = f.b === 'u' ? a : a * unit[1] / 100;
    if (!(x > 0) || x > 400) return null;
    var label = amtText(f, a, unit) + (f.b === 'u' || unit[1] === 1 ? '' : ' (' + Math.round(a * unit[1]) + ' ' + (f.b === 'm' ? 'ml' : 'g') + ')');
    return { k: Math.round(f.k * x), p: r1(f.p * x), c: r1(f.c * x), f: r1(f.f * x), label: label };
  }
  function perLine(f) {
    var base = f.b === 'u' ? 'per ' + (f.u || 'serve') : f.b === 'm' ? 'per 100 ml' : 'per 100 g';
    return int(f.k) + ' kcal · P ' + r1(f.p) + ' g · ' + base;
  }

  // ── the viewed day (read from the page) ──────────────────────────────────────────────────────
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /* The page's week bar counts weeks from the client's start date, so its printed dates can sit a week off the real
     calendar (and stop moving once the program is over). The week that holds the "today" button IS this real week, so
     days are placed from today; other weeks are placed the same number of weeks away as the bar says. */
  var curStart = null;   // the date the bar prints for the week that holds today
  function navStart(box) {
    var nav = box.querySelector('.cv2-weeknav b'), m = nav && /·\s*(\d{1,2})\s+([A-Za-z]{3})/.exec(nav.textContent || '');
    var mo = m ? MON.indexOf(m[2]) : -1; if (mo < 0) return null;
    var now = new Date(), best = null;
    [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1].forEach(function (y) {
      var d = new Date(y, mo, +m[1], 12); if (best === null || Math.abs(d - now) < Math.abs(best - now)) best = d;
    });
    return best;
  }
  function viewedDay() {
    try {
      var box = document.getElementById('cv2-nutri'); if (!box) return today();
      var on = box.querySelector('.cv2-day.on'); if (!on) return today();
      if (on.classList.contains('today')) { curStart = navStart(box) || curStart; return today(); }
      var days = Array.prototype.slice.call(box.querySelectorAll('.cv2-day')), idx = days.indexOf(on); if (idx < 0) return null;
      var ti = (new Date().getDay() + 6) % 7, ns = navStart(box), weeks = 0;
      if (box.querySelector('.cv2-day.today')) { if (ns) curStart = ns; }
      else { if (!ns || !curStart) return null; weeks = Math.round((ns - curStart) / (7 * 864e5)); if (!weeks) return null; }
      var d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + weeks * 7 + (idx - ti));
      return localDay(d.getTime());
    } catch (e) { return null; }
  }
  function dayLabel(day) {
    if (day === today()) return 'today';
    try { return new Date(day + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'short' }); } catch (e) { return day; }
  }
  function sumOf(list) { var t = { k: 0, p: 0, c: 0, f: 0 }; list.forEach(function (e) { t.k += +e.k || 0; t.p += +e.p || 0; t.c += +e.c || 0; t.f += +e.f || 0; }); return t; }

  // ── totals patch (page figures + logged food) ────────────────────────────────────────────────
  var LAST = null;   // {a, t, pa, pt} for the viewed day after the last patch
  function patchCard(card, x) {
    if (!card) return null;
    var out = {};
    var big = card.querySelector('.cv2-big');
    if (big) {
      var b = big.querySelector('b'), sp = big.querySelector('span');
      if (b && sp) {
        if (!big.hasAttribute('data-lif-t')) {
          var txt = sp.textContent || '', m = /([\d,.]+)\s+of\s+([\d,.]+)/.exec(txt);
          big.setAttribute('data-lif-a', m ? unInt(m[1]) : 0);
          big.setAttribute('data-lif-t', m ? unInt(m[2]) : unInt(b.textContent));
          big.setAttribute('data-lif-h', big.outerHTML.length);   // not used for logic; marks a page-fresh node
          big.setAttribute('data-lif-b', b.textContent); big.setAttribute('data-lif-s', txt); big.setAttribute('data-lif-o', big.classList.contains('over') ? '1' : '');
        }
        var a0 = +big.getAttribute('data-lif-a'), t = +big.getAttribute('data-lif-t'), sig = String(x.k);
        if (big.getAttribute('data-lif-sig') !== sig) {
          big.setAttribute('data-lif-sig', sig);
          if (x.n && t > 0) {
            var a = a0 + x.k, left = t - a;
            b.textContent = int(Math.abs(left));
            sp.textContent = (left >= 0 ? 'kcal left · ' : 'kcal over · ') + int(a) + ' of ' + int(t) + ' logged';
            big.classList.toggle('over', left < 0);
          } else {
            b.textContent = big.getAttribute('data-lif-b'); sp.textContent = big.getAttribute('data-lif-s');
            big.classList.toggle('over', !!big.getAttribute('data-lif-o'));
          }
        }
        out.a = a0 + (x.n ? x.k : 0); out.t = t;
      }
    }
    Array.prototype.forEach.call(card.querySelectorAll('.cv2-mtile'), function (tile) {
      var bar = tile.querySelector('i[role="progressbar"]'), b = tile.querySelector('b'), lab = tile.querySelector('span');
      if (!bar || !b || !lab || !b.firstChild) return;
      var key = /protein/i.test(lab.textContent) ? 'p' : /carb/i.test(lab.textContent) ? 'c' : /fat/i.test(lab.textContent) ? 'f' : null;
      if (!key) return;
      if (!tile.hasAttribute('data-lif-a')) {
        tile.setAttribute('data-lif-a', bar.getAttribute('aria-valuenow') || '0');
        tile.setAttribute('data-lif-b', b.firstChild.nodeValue || '');
      }
      var a0 = +tile.getAttribute('data-lif-a'), t = +bar.getAttribute('aria-valuemax') || 0, sig = String(x[key]) + '|' + x.n;
      if (key === 'p') { out.pa = a0 + (x.n ? x.p : 0); out.pt = t; }
      if (tile.getAttribute('data-lif-sig') === sig) return;
      tile.setAttribute('data-lif-sig', sig);
      var a = a0 + (x.n ? x[key] : 0), u = bar.querySelector('u');
      b.firstChild.nodeValue = x.n ? int(a) : tile.getAttribute('data-lif-b');
      bar.setAttribute('aria-valuenow', Math.round(a));
      if (u && t > 0) u.style.width = Math.min(100, Math.round(a / t * 100)) + '%';
    });
    return out;
  }
  function patchNutrition() {
    var box = document.getElementById('cv2-nutri'); if (!box) return;
    var day = viewedDay(), list = day ? logFor(day) : [], x = sumOf(list); x.n = list.length;
    var card = box.querySelector('.cv2-card');
    var r = patchCard(card && card.querySelector('.cv2-mtiles') ? card : null, x);
    if (r && day === today()) LAST = r;
    renderBox(box, card, day, list);
  }
  function patchHome() {
    var home = document.getElementById('cv2-cv2home-page'); if (!home) return;
    var tiles = home.querySelector('.cv2-mtiles.two'); if (!tiles) return;
    var list = logFor(today()), x = sumOf(list); x.n = list.length;
    var r = patchCard(tiles.closest('.cv2-card'), x); if (r) LAST = r;
  }
  function patchAll() { try { patchNutrition(); } catch (e) {} try { patchHome(); } catch (e) {} }

  function renderBox(box, card, day, list) {
    var sig = (day || '') + '|' + list.map(function (e) { return e.id + (e.s ? 1 : 0); }).join(',');
    var old = document.getElementById('lif-box');
    if (old && old.getAttribute('data-sig') === sig && box.contains(old)) return;
    if (old) old.remove();
    var kids = [el('button', { type: 'button', class: 'lif-add', id: 'lif-add', on: { click: function () { openSheet(); } } }, [
      el('span', { class: 'ic', text: '+' }),
      el('span', {}, [el('b', { text: 'Log food' }), el('small', { text: 'Search or scan. One tap to add' })]),
    ])];
    if (list.length) {
      var x = sumOf(list);
      kids.push(el('div', { class: 'lif-list' }, [el('h4', {}, [el('span', { text: 'Other food' }), el('span', { text: int(x.k) + ' kcal · P ' + int(x.p) + ' g' })])].concat(list.map(function (e) {
        return el('div', { class: 'lif-row' }, [
          el('span', { class: 'tx' }, [el('b', { text: e.n }), el('small', {}, [e.a + ' · P ' + int(e.p) + ' g', e.s ? null : el('span', { class: 'lif-warnchip', title: 'Saved on this phone. It sends when you\'re connected.', text: 'Not synced yet' })])]),
          el('span', { class: 'kc', text: int(e.k) }, [el('small', { text: ' kcal' })]),
          el('button', { type: 'button', class: 'lif-rm', 'aria-label': 'Remove ' + e.n, text: '×', on: { click: function () { removeEntry(day, e.id); } } }),
        ]);
      }))));
    }
    var node = el('div', { id: 'lif-box', 'data-sig': sig }, kids);
    if (card && card.parentNode === box) box.insertBefore(node, card.nextSibling); else box.appendChild(node);
  }

  // ── log / remove / sync ──────────────────────────────────────────────────────────────────
  function addEntry(day, food, amt, unit, ui) {
    var v = calc(food, amt, unit); if (!v) return false;
    var now = new Date(), ts;
    if (day === today()) ts = now;
    else { ts = new Date(day + 'T12:00:00'); ts.setMinutes(now.getMinutes(), now.getSeconds(), now.getMilliseconds()); }
    var all = logAll();
    v.id = 'f' + now.getTime().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
    (all[day] = all[day] || []).push({ id: v.id, ts: ts.toISOString(), n: String(food.n).slice(0, 90), a: v.label, k: v.k, p: v.p, c: v.c, f: v.f, s: false });
    if (!logSave(all)) { toast('Couldn\'t save on this phone. Storage is full.'); return false; }
    pushRecent(food, amt, ui);
    patchAll(); sync();
    return v;
  }
  // A removed food that already reached the coach (or is on its way there) is taken back on the server too.
  // The removal waits in its own queue until the server confirms it.
  function removeEntry(day, id) {
    var all = logAll(), gone = (all[day] || []).filter(function (e) { return e.id === id; })[0];
    all[day] = (all[day] || []).filter(function (e) { return e.id !== id; });
    logSave(all);
    if (gone && (gone.s || inflight[gone.id])) {
      var q = lsGet('del', []) || [];
      q.push({ id: gone.id, n: gone.n, ts: gone.ts });
      lsPut('del', q.slice(-100));
    }
    patchAll(); toast('Removed'); sync();
  }
  var inflight = {}, delflight = {};
  function syncRemovals() {
    (lsGet('del', []) || []).forEach(function (d) {
      if (!d || !d.id || delflight[d.id] || inflight[d.id]) return;      // never ahead of its own save
      delflight[d.id] = 1;
      Promise.resolve(window.cloudWrite('mealRemove', { mealName: 'Extra: ' + d.n, timestamp: d.ts }))
        .then(function (r) {
          delete delflight[d.id];
          if (!r || !r.ok) return;
          lsPut('del', (lsGet('del', []) || []).filter(function (x) { return x.id !== d.id; }));
        }, function () { delete delflight[d.id]; });
    });
  }
  function sync() {
    try {
      if (typeof window.cloudWrite !== 'function') return;
      syncRemovals();
      var all = logAll();
      Object.keys(all).forEach(function (day) { all[day].forEach(function (e) {
        if (e.s || inflight[e.id]) return;
        inflight[e.id] = 1;
        Promise.resolve(window.cloudWrite('meal', { mealName: 'Extra: ' + e.n, swapDesc: e.a, calActual: e.k, pActual: e.p, cActual: e.c, fActual: e.f, timestamp: e.ts, status: 'ate', mealIdx: -1 }))
          .then(function (r) {
            delete inflight[e.id];
            if (!r || !r.ok) { syncRemovals(); return; }
            var cur = logAll(), hit = false;
            (cur[day] || []).forEach(function (x) { if (x.id === e.id) { x.s = true; hit = true; } });
            if (hit) { logSave(cur); patchAll(); }
            syncRemovals();                                              // removed while it was being saved
          }, function () { delete inflight[e.id]; syncRemovals(); });
      }); });
    } catch (e) {}
  }

  // ── sheet ────────────────────────────────────────────────────────────────────────────────
  var S = null, stream = null, scanTimer = null;
  function stopCam() {
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    if (stream) { try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} stream = null; }
  }
  function closeSheet() { stopCam(); unfit(); var b = document.getElementById('lif-bd'); if (b) b.remove(); document.removeEventListener('keydown', escKey); S = null; }
  function escKey(e) { if (e.key === 'Escape') closeSheet(); }
  // keep the sheet inside what the keyboard leaves visible, so results are never behind it
  function fit() {
    var b = document.getElementById('lif-bd'), v = window.visualViewport; if (!b || !v) return;
    if (v.scale > 1.02) return;     // zoomed, not a keyboard: leave the sheet alone
    var top = Math.round(v.offsetTop) + 'px', h = Math.round(v.height) + 'px';
    if (b.style.top !== top) b.style.top = top;
    if (b.style.height !== h) { b.style.bottom = 'auto'; b.style.height = h; }
  }
  function unfit() { var v = window.visualViewport; if (v) { v.removeEventListener('resize', fit); v.removeEventListener('scroll', fit); } }
  function openSheet() {
    try {
      var day = viewedDay();
      if (!day) { toast('Go back to this week to log food.'); return; }
      if (day > today()) { toast('You can log food once that day comes.'); return; }
      closeSheet();
      S = { day: day, view: 'home', q: '', food: null };
      var sh = el('div', { class: 'lif-sh', id: 'lif-sh', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Log food' });
      var bd = el('div', { class: 'lif-bd', id: 'lif-bd', on: { click: function (e) { if (e.target === bd) closeSheet(); } } }, [sh]);
      // only the food list scrolls: a drag anywhere else must not move the page behind the sheet
      bd.addEventListener('touchmove', function (e) {
        var n = e.target && e.target.closest && e.target.closest('#lif-res, .lif-sh:not(.home)');
        if ((!n || n.scrollHeight <= n.clientHeight) && e.cancelable) e.preventDefault();
      }, { passive: false });
      document.body.appendChild(bd);
      document.addEventListener('keydown', escKey);
      draw(); fit();
      if (window.visualViewport) { window.visualViewport.addEventListener('resize', fit); window.visualViewport.addEventListener('scroll', fit); }
      loadData().then(function () { if (S && S.view === 'home') drawResults(); }, function () { if (S) { S.err = true; if (S.view === 'home') drawResults(); } });
      loadChains().then(function () { if (S && S.view === 'home' && S.q && !S.more) drawResults(); });
    } catch (e) {}
  }
  function head(sh, title, sub, back) {
    sh.textContent = ''; sh.classList.remove('home');
    sh.appendChild(el('button', { type: 'button', class: 'lif-x', 'aria-label': 'Close', text: '×', on: { click: closeSheet } }));
    if (back) sh.appendChild(el('button', { type: 'button', class: 'lif-back', text: '‹ Back', on: { click: function () { stopCam(); S.view = 'home'; draw(); } } }));
    sh.appendChild(el('h3', { text: title }));
    sh.appendChild(el('p', { class: 'sub', text: sub }));
  }
  function draw() {
    var sh = document.getElementById('lif-sh'); if (!sh || !S) return;
    if (S.view === 'detail') return drawDetail(sh);
    if (S.view === 'scan') return drawScan(sh);
    if (S.view === 'label') return drawLabel(sh);
    sh.textContent = ''; sh.classList.add('home');
    sh.appendChild(el('div', { class: 'lif-hd' }, [el('h3', { text: S.day === today() ? 'Log food' : 'Log food · ' + dayLabel(S.day) }), el('button', { type: 'button', class: 'lif-done', id: 'lif-done', text: 'Done', on: { click: closeSheet } })]));
    sh.appendChild(el('p', { class: 'lif-left', id: 'lif-left' })); leftLine();
    var inp = el('input', { class: 'lif-in', id: 'lif-q', type: 'search', enterkeyhint: 'search', placeholder: 'Try banana, 2 eggs, big mac', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-label': 'Search food' });
    inp.value = S.q;
    var t = null;
    inp.addEventListener('input', function () { S.q = inp.value; S.more = false; clearTimeout(t); t = setTimeout(drawResults, 90); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') inp.blur(); });
    sh.appendChild(el('div', { class: 'lif-search' }, [inp,
      el('button', { type: 'button', class: 'lif-scanb', id: 'lif-scan', 'aria-label': 'Scan a barcode', on: { click: function () { S.view = 'scan'; draw(); } } }, [ico('M4 7V5h3M17 5h3v2M20 17v2h-3M7 19H4v-2M8 8.5v7M11 8.5v7M13.5 8.5v7M16 8.5v7')]),
    ]));
    var res = el('div', { id: 'lif-res' });
    res.addEventListener('touchmove', function () { if (document.activeElement === inp) inp.blur(); }, { passive: true });   // scrolling puts the keyboard away
    sh.appendChild(res);
    drawResults();
  }
  function leftLine() {
    var n = document.getElementById('lif-left'); if (!n || !S) return;
    n.textContent = '';
    if (!LAST || !(LAST.t > 0) || S.day !== today()) { n.textContent = 'On top of your plan meals'; return; }
    var left = LAST.t - LAST.a;
    n.appendChild(el('b', { text: int(Math.abs(left)) + ' kcal ' + (left >= 0 ? 'left' : 'over') })); n.appendChild(document.createTextNode(' today'));
  }
  /* one food: tap the name to change the amount, tap + to add the portion shown */
  function row(f, amt, ui) {
    var u = unitsOf(f); if (!u[ui]) { ui = 0; }
    var v = calc(f, amt, u[ui]), busy = false;
    var sub = [v ? amtText(f, num(amt), u[ui]) : '', v ? r1(v.p) + ' g protein' : '', SRC_LABEL[f.src] || ''].filter(Boolean).join(' · ');
    var plus = el('button', { type: 'button', class: 'lif-plus', 'aria-label': 'Add ' + f.n, on: { click: function () {
      if (busy) return;
      var r = addEntry(S.day, f, amt, u[ui], ui); if (!r) return;
      busy = true; plus.classList.add('ok'); plus.firstChild.textContent = '✓';
      setTimeout(function () { busy = false; plus.classList.remove('ok'); plus.firstChild.textContent = '+'; }, 800);
      added(f, r);
    } } }, [el('i', { text: '+' })]);
    return el('div', { class: 'lif-f' }, [
      el('button', { type: 'button', class: 'pk lif-opt', 'aria-label': f.n + ', change amount', on: { click: function () { pick(f, amt, ui); } } }, [
        el('span', { class: 'tx' }, [el('b', {}, [f.n, (f.fl & 1) ? el('span', { class: 'lif-warnchip', text: 'Pork' }) : null]), el('small', { text: sub })]),
        el('span', { class: 'k' }, [v ? int(v.k) : '–', el('small', { text: ' kcal' })]),
      ]), v ? plus : null]);
  }
  function added(f, r) {
    var day = S.day; leftLine();
    toast(f.n.length > 26 ? 'Added · ' + int(r.k) + ' kcal' : f.n + ' added · ' + int(r.k) + ' kcal', 'Undo', function () { removeEntry(day, r.id); leftLine(); });
  }
  function pick(f, amt, ui) { S.view = 'detail'; S.food = f; S.amt = amt; S.ui = ui; draw(); }
  var QUICK = ['Banana', 'Apple', 'Egg, boiled', 'Greek yoghurt', 'Almonds', 'Avocado', 'Wholemeal bread', 'White rice, cooked', 'Chicken breast, cooked', 'Flat white', 'Protein bar', 'Whey protein powder'];
  function newLink(text) { return el('button', { type: 'button', class: 'lif-more', id: 'lif-new', text: text, on: { click: function () { S.view = 'label'; S.form = { code: '' }; draw(); } } }); }
  function drawResults() {
    var box = document.getElementById('lif-res'); if (!box || !S) return;
    box.textContent = ''; if (!S.more) box.scrollTop = 0;
    var q = (S.q || '').trim();
    if (q.length >= 2) {
      if (!INDEX && !S.err) { box.appendChild(el('p', { class: 'lif-empty', text: 'Loading foods…' })); return; }
      var r = searchAll(q), list = r.list;
      if (!list.length) {
        box.appendChild(el('p', { class: 'lif-empty', text: S.err ? 'Couldn\'t load the food list. Check your connection and try again.' : 'Nothing found for "' + q + '".' }));
        box.appendChild(newLink('Add it from the label')); return;
      }
      if (r.close) box.appendChild(el('p', { class: 'lif-lab', text: 'Closest matches' }));
      var max = S.more ? 60 : 12;
      list.slice(0, max).forEach(function (f) { var s = start(f, r.qty); box.appendChild(row(f, s.a, s.u)); });
      if (list.length > max && !S.more) box.appendChild(el('button', { type: 'button', class: 'lif-more', id: 'lif-all', text: 'Show more', on: { click: function () { S.more = true; drawResults(); } } }));
      else box.appendChild(newLink('Not here? Add it from the label'));
      if (DATA && DATA.credit) box.appendChild(el('p', { class: 'lif-note', text: DATA.credit }));
      return;
    }
    var rec = recents(), my = myFoods(), have = {};
    if (rec.length) {
      box.appendChild(el('p', { class: 'lif-lab', text: 'Recent' }));
      rec.slice(0, 10).forEach(function (r) { have[r.f.n] = 1; box.appendChild(row(r.f, r.a, r.u || 0)); });
    }
    my = my.filter(function (f) { return !have[f.n]; });
    if (my.length) {
      box.appendChild(el('p', { class: 'lif-lab', text: 'My foods' }));
      my.slice(0, 30).forEach(function (f) { f.src = 'my'; var s = start(f); box.appendChild(row(f, s.a, s.u)); });
    }
    if (INDEX && rec.length < 8) {
      var by = {}; INDEX.forEach(function (f) { if (f.src === 'common') by[f.n] = f; });
      var qk = QUICK.map(function (n) { return by[n]; }).filter(function (f) { return f && !have[f.n]; });
      if (qk.length) { box.appendChild(el('p', { class: 'lif-lab', text: 'Common foods' })); qk.forEach(function (f) { var s = start(f); box.appendChild(row(f, s.a, s.u)); }); }
    } else if (!INDEX && !S.err && !rec.length) box.appendChild(el('p', { class: 'lif-empty', text: 'Loading foods…' }));
    box.appendChild(newLink('Add a food from its label'));
  }

  function drawDetail(sh) {
    var f = S.food, units = unitsOf(f);
    var st = start(f), ui = (S.ui != null && units[S.ui]) ? S.ui : st.u;
    var amt = S.amt != null ? S.amt : st.a;
    head(sh, f.n, (SRC_LABEL[f.src] ? SRC_LABEL[f.src] + ' · ' : '') + perLine(f), true);
    if (f.fl & 1) sh.appendChild(el('p', { class: 'lif-flag', text: 'This usually has pork in it. Check before you eat it.' }));
    var inp = el('input', { class: 'lif-in', id: 'lif-amt', type: 'text', inputmode: 'decimal', 'aria-label': 'Amount' });
    inp.value = String(amt);
    var unitTxt = el('span', { id: 'lif-unit' });
    var tot = el('div', { class: 'lif-tot', id: 'lif-tot' });
    var addBtn = el('button', { type: 'button', class: 'lif-btn wide', id: 'lif-go', text: 'Add to ' + dayLabel(S.day) });
    var step = function () { return units[ui][1] === 1 ? (f.b === 'm' ? 50 : 10) : (f.d > 1 && ui === 1 ? 1 : 0.5); };
    var upd = function () {
      S.amt = inp.value; S.ui = ui;
      unitTxt.textContent = units[ui][1] === 1 ? units[ui][0] : (/^\d/.test(units[ui][0]) ? '× ' : '') + many(units[ui][0], num(inp.value) || 0);
      var v = calc(f, inp.value, units[ui]);
      tot.textContent = '';
      [['kcal', v ? int(v.k) : '–'], ['Protein', v ? r1(v.p) + ' g' : '–'], ['Carbs', v ? r1(v.c) + ' g' : '–'], ['Fat', v ? r1(v.f) + ' g' : '–']]
        .forEach(function (x) { tot.appendChild(el('div', {}, [el('b', { text: x[1] }), el('span', { text: x[0] })])); });
      addBtn.disabled = !v; addBtn.textContent = 'Add' + (v ? ' · ' + int(v.k) + ' kcal' : '');
    };
    inp.addEventListener('input', upd);
    var bump = function (dir) { var a = num(inp.value) || 0, s = step(), n = Math.max(s, Math.round((a + dir * s) / s) * s); inp.value = String(r1(n)); upd(); };
    sh.appendChild(el('div', { class: 'lif-amt' }, [
      el('button', { type: 'button', class: 'lif-step', 'aria-label': 'Less', text: '−', on: { click: function () { bump(-1); } } }),
      inp,
      el('button', { type: 'button', class: 'lif-step', 'aria-label': 'More', text: '+', on: { click: function () { bump(1); } } }),
      unitTxt,
    ]));
    if (units.length > 1) {
      var chips = el('div', { class: 'lif-chips', role: 'group', 'aria-label': 'Unit' });
      units.forEach(function (u, i) {
        chips.appendChild(el('button', { type: 'button', class: 'lif-chip' + (i === ui ? ' on' : ''), text: u[1] === 1 ? (f.b === 'm' ? 'millilitres' : 'grams') : u[0] + ' · ' + Math.round(u[1]) + (f.b === 'm' ? ' ml' : ' g'), on: { click: function () {
          var was = units[ui][1], a = num(inp.value) || 0;
          ui = i;
          if (was !== 1 && u[1] === 1) inp.value = String(Math.round(a * was));        // 2 medium bananas -> 255 g
          else if (was === 1 && u[1] !== 1) inp.value = '1';
          Array.prototype.forEach.call(chips.children, function (c, j) { c.classList.toggle('on', j === i); });
          upd();
        } } }));
      });
      sh.appendChild(chips);
    }
    sh.appendChild(tot);
    addBtn.addEventListener('click', function () {
      var v = addEntry(S.day, f, inp.value, units[ui], ui);
      if (!v) return;
      S.view = 'home'; S.q = ''; S.more = false; draw(); added(f, v);     // back to the list, ready for the next one
    });
    sh.appendChild(addBtn);
    if (f.src === 'off') {
      sh.appendChild(el('p', { class: 'lif-note', text: 'From Open Food Facts, a public product list. Check it against the label on the pack.' }));
      sh.appendChild(el('button', { type: 'button', class: 'lif-back', text: 'Numbers don\'t match the label? Fix them', on: { click: function () { S.view = 'label'; S.form = { code: f.code || '', name: f.n, per: 'g', k: f.k, p: f.p, c: f.c, f: f.f, kcal: true }; draw(); } } }));
    } else if (f.src === 'db' || f.src === 'common') {
      sh.appendChild(el('p', { class: 'lif-note', text: 'Average figures for this food in Australia. A packet with a label is more exact: scan it or type the label.' }));
    }
    upd();
  }

  // ── label form ───────────────────────────────────────────────────────────────────────────
  function drawLabel(sh) {
    var F = S.form || (S.form = {});
    head(sh, 'Type a label', 'Copy the numbers from the nutrition panel on the pack. It saves to My foods.', true);
    var form = el('div', { class: 'lif-form' });
    var field = function (id, label, val, attrs) {
      var i = el('input', Object.assign({ class: 'lif-in', id: id, type: 'text', autocomplete: 'off' }, attrs || {})); if (val != null) i.value = String(val);
      return [el('label', { for: id, text: label }), i];
    };
    var per = F.per || 'g', kcal = !!F.kcal;
    var add = function (nodes, into) { nodes.forEach(function (n) { (into || form).appendChild(n); }); };
    add(field('lif-f-name', 'Name', F.name || '', { placeholder: 'e.g. Chobani Fit vanilla' }));
    var perChips = el('div', { class: 'lif-chips' }), enChips = el('div', { class: 'lif-chips' });
    var chip = function (box, label, on, fn) { var c = el('button', { type: 'button', class: 'lif-chip' + (on ? ' on' : ''), text: label, on: { click: fn } }); box.appendChild(c); return c; };
    var keep = function () { ['name', 'e', 'p', 'c', 'f', 'serve'].forEach(function (k) { var n = document.getElementById('lif-f-' + k); if (n) F['_' + k] = n.value; }); };
    chip(perChips, 'Numbers are per 100 g', per === 'g', function () { keep(); F.per = 'g'; drawLabel(sh); });
    chip(perChips, 'Per serve', per === 'u', function () { keep(); F.per = 'u'; drawLabel(sh); });
    form.appendChild(el('label', { text: 'Which column are you copying?' })); form.appendChild(perChips);
    chip(enChips, 'Energy in kJ', !kcal, function () { keep(); F.kcal = false; drawLabel(sh); });
    chip(enChips, 'Energy in Cal (kcal)', kcal, function () { keep(); F.kcal = true; drawLabel(sh); });
    form.appendChild(el('label', { text: 'Energy unit on the label' })); form.appendChild(enChips);
    var g = el('div', { class: 'lif-grid' });
    var cell = function (nodes) { var d = el('div'); add(nodes, d); g.appendChild(d); };
    cell(field('lif-f-e', kcal ? 'Energy (Cal)' : 'Energy (kJ)', F._e != null ? F._e : (F.k != null && kcal ? F.k : ''), { inputmode: 'decimal' }));
    cell(field('lif-f-p', 'Protein (g)', F._p != null ? F._p : (F.p != null ? F.p : ''), { inputmode: 'decimal' }));
    cell(field('lif-f-c', 'Carbohydrate (g)', F._c != null ? F._c : (F.c != null ? F.c : ''), { inputmode: 'decimal' }));
    cell(field('lif-f-f', 'Fat, total (g)', F._f != null ? F._f : (F.f != null ? F.f : ''), { inputmode: 'decimal' }));
    form.appendChild(g);
    add(field('lif-f-serve', per === 'u' ? 'Serve size (optional), e.g. 1 tub 160 g' : 'Serve size in grams (optional)', F._serve || '', per === 'u' ? {} : { inputmode: 'decimal' }));
    if (F._name != null) form.querySelector('#lif-f-name').value = F._name;
    var msg = el('p', { class: 'lif-note', id: 'lif-f-msg', role: 'alert' });
    var save = el('button', { type: 'button', class: 'lif-btn wide', id: 'lif-f-save', text: 'Save and use', on: { click: function () {
      keep();
      var name = String(F._name || '').trim(), e = num(F._e), p = num(F._p), c = num(F._c), f = num(F._f);
      if (name.length < 2) { msg.textContent = 'Give it a name so you can find it next time.'; return; }
      if (e == null || e < 0 || p == null || c == null || f == null || p < 0 || c < 0 || f < 0) { msg.textContent = 'Fill in energy, protein, carbohydrate and fat. Use 0 if the label says 0.'; return; }
      var k = F.kcal ? e : e / KJ;
      var est = p * 4 + c * 4 + f * 9;
      if (per === 'g' && (k > 905 || p + c + f > 101)) { msg.textContent = 'Those numbers are too high for 100 g. Check which column you copied.'; return; }
      if (k > 0 && est > 0 && (est > k * 1.6 + 20 || est < k * 0.5 - 20) && !F._sure) { F._sure = true; msg.textContent = 'Energy doesn\'t match the protein, carbs and fat (they add up to about ' + int(est) + ' Cal). Check kJ vs Cal, then tap Save again if the label really says this.'; return; }
      var food = { n: name.slice(0, 80), b: per, k: Math.round(k), p: r1(p), c: r1(c), f: r1(f), fl: PORK.test(name) ? 1 : 0, ms: [], u: '', code: F.code || '' };
      if (per === 'u') food.u = String(F._serve || '').trim().slice(0, 30) || 'serve';
      else { var sg = num(F._serve); if (sg > 0 && sg < 2000) food.ms = [['1 serve', r1(sg)]]; }
      var saved = saveMy(food);
      S.form = null; pick(saved);
    } } });
    sh.appendChild(form); sh.appendChild(msg); sh.appendChild(save);
    if (F.code) sh.appendChild(el('p', { class: 'lif-note', text: 'Barcode ' + F.code + ' is saved with it, so next time a scan finds it straight away.' }));
  }

  // ── barcode ──────────────────────────────────────────────────────────────────────────────
  var zxP = null;
  function loadZX() {
    if (zxP) return zxP;
    zxP = (window.ZXingWASM ? Promise.resolve() : loadScript(BASE + 'vendor/zxing/reader.js')).then(function () {
      var wasm = new URL(BASE + 'vendor/zxing/zxing_reader.wasm', location.href).href;
      return window.ZXingWASM.prepareZXingModule({ overrides: { locateFile: function (p) { return /\.wasm$/.test(p) ? wasm : p; } }, fireImmediately: true });
    }).catch(function (e) { zxP = null; throw e; });
    return zxP;
  }
  function validCode(c) { return /^\d{8}$|^\d{12,14}$/.test(c); }
  function decode(source) {   // source: ImageData | Blob
    return loadZX().then(function () { return window.ZXingWASM.readBarcodes(source, { formats: ['EANUPC'], tryHarder: true, maxNumberOfSymbols: 1 }); })
      .then(function (r) { var t = r && r[0] && String(r[0].text || '').replace(/\D/g, ''); return validCode(t) ? t : null; });
  }
  /* The strip of the camera picture the scanner reads: the middle band, where the frame is drawn. Small = fast. */
  function band(vw, vh) {
    var sw = Math.round(vw * 0.9), sh = Math.round(vh * 0.46);
    var k = Math.min(1, 1000 / sw);
    return { sx: Math.round((vw - sw) / 2), sy: Math.round((vh - sh) / 2), sw: sw, sh: sh, w: Math.round(sw * k), h: Math.round(sh * k) };
  }
  function drawScan(sh) {
    head(sh, 'Scan barcode', 'Line the barcode up inside the frame. Hold it steady, about a hand away.', true);
    var video = el('video', { playsinline: '', muted: '', autoplay: '' }); video.muted = true;
    var msg = el('div', { class: 'msg', text: 'Starting the camera…' });
    var cam = el('div', { class: 'lif-cam' }, [video, msg]);
    sh.appendChild(cam);
    var typed = el('input', { class: 'lif-in', id: 'lif-code', type: 'text', inputmode: 'numeric', placeholder: 'Or type the barcode number', 'aria-label': 'Barcode number' });
    var file = el('input', { type: 'file', accept: 'image/*', capture: 'environment', id: 'lif-file', style: 'display:none' });
    var status = el('p', { class: 'lif-note', id: 'lif-scan-msg', role: 'status' });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0]; if (!f) return;
      status.textContent = 'Reading the photo…';
      decode(f).then(function (code) { if (code) found(code); else status.textContent = 'Couldn\'t read a barcode in that photo. Try again closer, or type the number under the bars.'; },
        function () { status.textContent = 'The scanner didn\'t load. Type the number under the bars instead.'; });
    });
    sh.appendChild(el('div', { class: 'lif-search' }, [typed, el('button', { type: 'button', class: 'lif-btn', id: 'lif-code-go', text: 'Look up', on: { click: function () {
      var c = typed.value.replace(/\D/g, ''); if (!validCode(c)) { status.textContent = 'A barcode has 8, 12 or 13 digits.'; return; } found(c);
    } } })]));
    sh.appendChild(el('button', { type: 'button', class: 'lif-btn ghost', text: 'Take a photo of the barcode instead', on: { click: function () { file.click(); } } }));
    sh.appendChild(file); sh.appendChild(status);

    var done = false;
    function found(code, live) {
      if (done) return; done = true;
      if (!live) { stopCam(); return lookup(code); }
      // got it: freeze the picture, green frame, buzz where the phone allows it, then look it up
      if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
      try { video.pause(); } catch (e) {}
      cam.classList.add('hit'); cam.appendChild(el('div', { class: 'ok', text: '✓ Got it' }));
      try { if (navigator.vibrate) navigator.vibrate(60); } catch (e) {}
      setTimeout(function () { stopCam(); if (S && S.view === 'scan') lookup(code); }, 380);
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { msg.textContent = 'The camera isn\'t available here. Take a photo or type the number.'; return; }
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }).then(function (st) {
      if (!S || S.view !== 'scan' || done) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
      stream = st; video.srcObject = st; msg.remove();
      var p = video.play(); if (p && p.catch) p.catch(function () {});
      var det = null;
      try { if ('BarcodeDetector' in window) det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] }); } catch (e) { det = null; }
      if (!det) loadZX().catch(function () { status.textContent = 'The scanner didn\'t load. Type the number under the bars instead.'; });
      // torch, on phones whose camera lets a web page switch it
      try {
        var track = st.getVideoTracks()[0], caps = track && track.getCapabilities ? track.getCapabilities() : null;
        if (caps && caps.torch) {
          var lit = false, tb = el('button', { type: 'button', class: 'lif-torch', id: 'lif-torch', 'aria-pressed': 'false', text: 'Torch', on: { click: function () {
            lit = !lit;
            track.applyConstraints({ advanced: [{ torch: lit }] }).then(function () { tb.classList.toggle('on', lit); tb.setAttribute('aria-pressed', String(lit)); }, function () { lit = false; tb.remove(); });
          } } });
          cam.appendChild(tb);
        }
        if (caps && caps.focusMode && caps.focusMode.indexOf('continuous') >= 0) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(function () {});
      } catch (e) {}
      var canvas = document.createElement('canvas'), busy = false, n = 0, t0 = Date.now(), hinted = false;
      (function tick() {
        if (done || !stream) return;
        scanTimer = setTimeout(tick, det ? 150 : 120);
        if (!hinted && Date.now() - t0 > 8000) { hinted = true; status.textContent = 'Not picking it up? Move closer, tilt away from glare, or type the number under the bars.'; }
        if (busy || video.readyState < 2 || !video.videoWidth) return;
        busy = true;
        var job;
        if (det) job = det.detect(video).then(function (r) { var t = r && r[0] && String(r[0].rawValue || ''); return validCode(t) ? t : null; });
        else {
          // the middle band most of the time (fast); every 6th look, the whole picture (a barcode held sideways or off-centre)
          var vw = video.videoWidth, vh = video.videoHeight, b = band(vw, vh);
          if (++n % 6 === 0) { var k = Math.min(1, 960 / vw); b = { sx: 0, sy: 0, sw: vw, sh: vh, w: Math.round(vw * k), h: Math.round(vh * k) }; }
          canvas.width = b.w; canvas.height = b.h;
          var cx = canvas.getContext('2d', { willReadFrequently: true }); cx.drawImage(video, b.sx, b.sy, b.sw, b.sh, 0, 0, b.w, b.h);
          job = decode(cx.getImageData(0, 0, b.w, b.h));
        }
        job.then(function (code) { busy = false; if (code) found(code, true); }, function () { busy = false; });
      })();
    }, function () { msg.textContent = 'Camera is blocked. Allow it in your phone settings, or take a photo or type the number.'; });
  }
  function fromOFF(code, j) {
    var p = j && j.product, n = p && p.nutriments; if (!p || !n) return null;
    var k = num(n['energy-kcal_100g']); if (k == null && num(n['energy-kj_100g']) != null) k = num(n['energy-kj_100g']) / KJ; if (k == null && num(n.energy_100g) != null) k = num(n.energy_100g) / KJ;
    var pr = num(n.proteins_100g), c = num(n.carbohydrates_100g), f = num(n.fat_100g);
    if (k == null || pr == null || c == null || f == null || k < 0 || k > 905 || pr + c + f > 101) return null;
    var name = [String(p.brands || '').split(',')[0].trim(), String(p.product_name || '').trim()].filter(Boolean).join(' ').slice(0, 80);
    if (name.length < 2) return null;
    var food = { n: name, b: 'g', k: Math.round(k), p: r1(pr), c: r1(c), f: r1(f), fl: PORK.test(name + ' ' + (p.ingredients_text || '')) ? 1 : 0, ms: [], u: '', src: 'off', code: code };
    var sq = num(p.serving_quantity); if (sq > 0 && sq < 2000) food.ms = [['1 serve', r1(sq)]];
    return food;
  }
  function lookup(code) {
    var mine = myFoods().filter(function (f) { return f.code === code; })[0];
    if (mine) { mine.src = 'my'; return pick(mine); }
    var known = (INDEX || []).filter(function (f) { return f.code && f.code.replace(/^0+/, '') === code.replace(/^0+/, ''); })[0];
    if (known) return pick(known);
    var sh = document.getElementById('lif-sh'); if (!sh || !S) return;
    S.view = 'wait'; head(sh, 'Looking it up…', 'Barcode ' + code, true);
    var miss = function (why) {
      if (!S) return;
      S.view = 'label'; S.form = { code: code }; draw();
      var m = document.getElementById('lif-f-msg'); if (m) m.textContent = why;
    };
    var ctl = null, timer = null;
    try { ctl = new AbortController(); timer = setTimeout(function () { try { ctl.abort(); } catch (e) {} }, 9000); } catch (e) {}
    fetch('https://world.openfoodfacts.org/api/v2/product/' + encodeURIComponent(code) + '.json?fields=product_name,brands,nutriments,serving_quantity,ingredients_text',
      { signal: ctl ? ctl.signal : undefined, credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (timer) clearTimeout(timer);
        if (!S || S.view !== 'wait') return;
        var food = fromOFF(code, j);
        if (food) pick(food); else miss('That product isn\'t in the list yet. Type the numbers from the pack once and it\'s saved for next time.');
      }, function () { if (timer) clearTimeout(timer); if (S && S.view === 'wait') miss('Couldn\'t look that barcode up right now. Type the numbers from the pack instead.'); });
  }

  // ── boot ─────────────────────────────────────────────────────────────────────────────────
  function boot(opts) {
    try {
      if (o || !opts || !opts.storageKey || OFF[opts.storageKey]) return;
      if (!document.body.classList.contains('cv2')) return;   // V2 screens only
      o = opts; BASE = String(opts.base || '../../'); css();
      var watch = function (id, fn, deep) { var n = document.getElementById(id); if (n && window.MutationObserver) new MutationObserver(fn).observe(n, { childList: true, subtree: !!deep }); };
      watch('section-nutrition', function () { try { patchNutrition(); } catch (e) {} }, true);
      watch('cv2-cv2home-page', function () { try { patchHome(); } catch (e) {} }, true);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) { patchAll(); sync(); } });
      window.addEventListener('online', sync);
      patchAll(); sync();
    } catch (e) {}
  }
  window.LockedInFood = { boot: boot, open: openSheet, _t: { search: search, searchAll: searchAll, start: start, calc: calc, unitsOf: unitsOf, fromOFF: fromOFF, validCode: validCode, viewedDay: viewedDay, decode: decode, band: band, loadData: loadData, loadChains: loadChains } };
})();
