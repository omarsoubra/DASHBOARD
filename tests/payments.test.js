// NEWIE PAYMENTS V1 (Omar 2026-11-27) — the real handler source against an in-memory database.
//   newieHook: refused without the right secret key (nothing stored) · every event stored raw · email found in several
//   payload shapes (nested customer, flat, Stripe-like data.object, Firestore timestamps, form-encoded) · provider's own
//   email never wins · status from the event name, else the payload · amounts (dollars, cents, "$99.00") · dates
//   matched by email (coach map > roster > account > linked intake; ambiguous never guessed) · client_payments summary
//   coachPayments / coachPaymentLink: coach token only (a client token is refused) · link moves the email's events and
//   rebuilds the summary · bad email / client refused
const ts = require('typescript');
const fs = require('fs');
const SRC = fs.readFileSync(process.env.SRC_FILE || 'supabase/functions/api/index.ts', 'utf8');
const a = SRC.indexOf('const NEWIE_EMAIL_RE'), b = SRC.indexOf('// ── NEWIE PAYMENTS V1 END ──');
if (a < 0 || b < 0) throw new Error('locate newie block');
const js = ts.transpileModule(SRC.slice(a, b), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

// ── in-memory Supabase stand-in ──
const DB = {};
const reset = () => {
  Object.assign(DB, {
    newie_events: [], client_payments: [], newie_email_map: [], checkin_drafts: [],
    clients: [
      { id: 'c1', storage_key: 'ali_khan', profile_id: 'p1' }, { id: 'c2', storage_key: 'sam_lee', profile_id: 'p2' },
      { id: 'c3', storage_key: 'ravi_p', profile_id: null }, { id: 'c4', storage_key: 'zara_m', profile_id: null },
      { id: 'c5', storage_key: 'kwame_o', profile_id: null }, { id: 'c6', storage_key: 'twin_a', profile_id: null }, { id: 'c7', storage_key: 'twin_b', profile_id: null },
    ],
    profiles: [{ id: 'p1', email: 'other@example.com' }, { id: 'p2', email: 'Sam@X.com' }],
    intakes: [{ email: 'ravi@x.com', linked_client_id: 'c3' }, { email: 'lead@x.com', linked_client_id: null }],
    roster_snapshots: [{ snapshot_ts: '2026-11-26T00:00:00Z', roster_json: [
      { storageKey: 'ali_khan', email: 'ali@example.com' }, { storageKey: 'zara_m', email: 'zara@x.com' },
      { storageKey: 'twin_a', email: 'shared@x.com' }, { storageKey: 'twin_b', email: 'shared@x.com' }] }],
  });
};
let nextId = 1;
const clone = (o) => JSON.parse(JSON.stringify(o));
function table(name) {
  const q = { f: [], op: 'select', ord: null, lim: null };
  const rows = () => {
    let r = DB[name].filter((x) => q.f.every(([k, c, v]) => k === 'eq' ? x[c] === v : k === 'is' ? (x[c] ?? null) === v : k === 'in' ? v.includes(x[c]) : true));
    if (q.ord) r = r.slice().sort((p, s) => (p[q.ord.c] > s[q.ord.c] ? 1 : p[q.ord.c] < s[q.ord.c] ? -1 : 0) * (q.ord.asc ? 1 : -1));
    if (q.lim) r = r.slice(0, q.lim);
    return r;
  };
  q.select = () => q;
  q.eq = (c, v) => { q.f.push(['eq', c, v]); return q; };
  q.is = (c, v) => { q.f.push(['is', c, v]); return q; };
  q.in = (c, v) => { q.f.push(['in', c, v]); return q; };
  q.order = (c, o) => { q.ord = { c, asc: !(o && o.ascending === false) }; return q; };
  q.limit = (n) => { q.lim = n; return q; };
  q.maybeSingle = async () => ({ data: rows()[0] ? clone(rows()[0]) : null, error: null });
  q.single = async () => { const r = rows()[0]; return { data: r ? clone(r) : null, error: r ? null : { message: 'no rows' } }; };
  q.insert = (row) => {
    const r = Object.assign({ id: nextId++ }, clone(row)); DB[name].push(r);
    const ins = { select: () => ({ single: async () => ({ data: { id: r.id }, error: null }) }), then: (res) => res({ data: null, error: null }) };
    return ins;
  };
  q.upsert = async (row, opt) => {
    const k = (opt && opt.onConflict) || 'id', ex = DB[name].find((x) => x[k] === row[k]);
    if (ex) Object.assign(ex, clone(row)); else DB[name].push(clone(row));
    return { data: null, error: null };
  };
  q.update = (p) => { q.op = 'update'; q.upd = p; return q; };
  q.delete = () => { q.op = 'delete'; return q; };
  q.then = (res) => {
    if (q.op === 'update') { rows().forEach((r) => Object.assign(r, clone(q.upd))); return res({ data: null, error: null }); }
    if (q.op === 'delete') { const kill = new Set(rows()); DB[name] = DB[name].filter((r) => !kill.has(r)); return res({ data: null, error: null }); }
    return res({ data: clone(rows()), error: null });
  };
  return q;
}
const admin = { from: table };
const json = (o, status = 200) => ({ __body: o, status });
const ok = (e = {}) => json({ ok: true, ...e });
const err = (r, e = {}) => json({ ok: false, error: r, ...e });
const COACH = 'coach-token-hash-0000';
const CLIENT_TOKEN = 'client-device-token-for-ali_khan';
const verifyCoachToken = (t) => !!t && t === COACH;
const logs = [];
const logEfError = (...x) => logs.push(x);
const ENV = { NEWIE_HOOK_KEY: 'k3y-0123456789abcdef-SECRET', NEWIE_IGNORE_EMAILS: 'omar@lockedin.test' };
const Deno = { env: { get: (k) => ENV[k] } };
const M = {};
new Function('admin', 'ok', 'err', 'json', 'verifyCoachToken', 'logEfError', 'Deno', 'COACH_SETTINGS_KEY', 'exports',
  js + '\nObject.assign(exports, { newieHook, coachPayments, coachPaymentLink, newieExtract, newieStatusFromEvent, newieDate, clearHash: function () { newieHashCache = null; } });')(admin, ok, err, json, verifyCoachToken, logEfError, Deno, '_coach', M);

let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -- ' + JSON.stringify(d).slice(0, 400) : '')); } };
const B = (r) => r.__body;
const HOOK = 'https://x.supabase.co/functions/v1/api?type=newieHook';
const post = (body, q = '&k=' + encodeURIComponent(ENV.NEWIE_HOOK_KEY)) => {
  const u = new URL(HOOK + q);
  return M.newieHook({ text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) }, u);
};
const pay = (k) => DB.client_payments.find((r) => r.client_key === k);

(async () => {
  reset();
  console.log('payments (Newie)');

  // ── auth ──
  t('no key -> 401, nothing stored', (await post({ email: 'ali@example.com' }, '')).status === 401 && DB.newie_events.length === 0);
  t('wrong key -> 401, nothing stored', (await post({ email: 'ali@example.com' }, '&k=nope')).status === 401 && DB.newie_events.length === 0);
  t('key one char short -> 401', (await post({ email: 'ali@example.com' }, '&k=' + ENV.NEWIE_HOOK_KEY.slice(0, -1))).status === 401);
  const saved = ENV.NEWIE_HOOK_KEY; ENV.NEWIE_HOOK_KEY = '';
  t('secret unset on the server -> every call refused (even an empty k)', (await post({}, '&k=')).status === 401 && DB.newie_events.length === 0);
  ENV.NEWIE_HOOK_KEY = 'short'; t('secret too short -> refused', (await post({}, '&k=short')).status === 401);
  // the connect workflow's key: only its SHA-256 is stored (reserved coach row), no function secret needed
  const WF_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718', sha = (x) => require('crypto').createHash('sha256').update(x).digest('hex');
  ENV.NEWIE_HOOK_KEY = '';
  t('no secret and no stored hash: the workflow key is refused, and hookReady is false', (await post({}, '&k=' + WF_KEY)).status === 401 && B(await M.coachPayments({ coachToken: COACH })).hookReady === false);
  DB.checkin_drafts.push({ client_key: '_coach', checkin_ts: 'secret:newie_hook', action: 'settings', draft: sha(WF_KEY) }); M.clearHash();
  const viaHash = await post({ email: 'nobody@nowhere.test' }, '&k=' + WF_KEY);
  t('stored hash: the matching key is accepted with no function secret', viaHash.status === 200 && DB.newie_events.length === 1, viaHash);
  t('...a different key of the same length is refused', (await post({}, '&k=' + WF_KEY.slice(0, -1) + '1')).status === 401 && DB.newie_events.length === 1);
  t('...the hash itself is not a key', (await post({}, '&k=' + sha(WF_KEY))).status === 401);
  t('...and hookReady is true', B(await M.coachPayments({ coachToken: COACH })).hookReady === true);
  DB.checkin_drafts[0].draft = 'not-a-hash'; M.clearHash();
  t('a stored value that is not a SHA-256 is ignored', (await post({}, '&k=' + WF_KEY)).status === 401);
  reset(); M.clearHash(); ENV.NEWIE_HOOK_KEY = saved;
  const big = await post({ pad: 'x'.repeat(300 * 1024) });
  t('oversized body -> 413, nothing stored', big.status === 413 && DB.newie_events.length === 0);

  // ── 1. nested customer.email (Zapier style), provider's own email present ──
  let r = B(await post({
    event: 'paid_payment', provider: { name: 'Omar', email: 'omar@lockedin.test' }, business: { email: 'billing@lockedin.test' },
    payment: { id: 'pay_1', amount: 150, currency: 'aud', status: 'paid', paidAt: '2026-11-20T09:00:00Z', nextPaymentDate: '2026-12-04',
      product: { name: '1:1 Coaching' }, subscriptionID: 'sub_ali', customer: { name: 'Ali Khan', email: 'Ali@Example.com' } },
  }));
  t('nested customer.email: stored + matched', r.ok && r.matched && DB.newie_events.length === 1, r);
  const e1 = DB.newie_events[0];
  t('raw payload kept as is', e1.raw.payment.customer.email === 'Ali@Example.com' && e1.event === 'paid_payment');
  t('matched by the roster email (case-insensitive), provider email ignored', e1.client_key === 'ali_khan' && e1.matched_by === 'roster' && e1.email === 'ali@example.com', e1);
  let s = pay('ali_khan');
  t('summary: paying, paid date, $150, next due, product, subscription', s && s.status === 'paying' && s.last_paid_at === '2026-11-20T09:00:00.000Z' && s.last_amount === 150 &&
    s.next_due_at === '2026-12-04T00:00:00.000Z' && s.product === '1:1 Coaching' && s.subscription_id === 'sub_ali' && s.currency === 'AUD' && s.raw_last_event_id === e1.id, s);

  // ── 2. flat email, overdue, "$99.00" ──
  r = B(await post({ type: 'overdue_payment', email: 'sam@x.com', amount: '$99.00', due_date: '2026-11-25' }));
  s = pay('sam_lee');
  t('flat email: matched by the account email (profiles)', r.matched && DB.newie_events[1].matched_by === 'account', DB.newie_events[1]);
  t('overdue_payment -> overdue; amount not counted as paid', s.status === 'overdue' && s.last_paid_at === null && s.last_amount === null && s.next_due_at === '2026-11-25T00:00:00.000Z', s);
  t('the event row keeps the amount it saw', DB.newie_events[1].amount === 99);

  // ── 3. Stripe-like data.object ──
  r = B(await post({ id: 'evt_1', type: 'invoice.payment_failed', data: { object: { object: 'invoice', customer_email: 'ravi@x.com', amount_due: 15000,
    subscription: 'sub_123', status: 'open', lines: { data: [{ price: { nickname: '12 week coaching' } }] }, next_payment_attempt: 1767225600 } } }));
  s = pay('ravi_p');
  t('Stripe-like: matched by linked intake email', r.matched && DB.newie_events[2].matched_by === 'intake', DB.newie_events[2]);
  t('Stripe-like: failed, subscription id, product, next attempt date', s.status === 'failed' && s.subscription_id === 'sub_123' && s.product === '12 week coaching' && s.next_due_at === new Date(1767225600000).toISOString(), s);
  t('Stripe-like: cents -> dollars on the event', DB.newie_events[2].amount === 150, DB.newie_events[2].amount);

  // ── 4. Firestore timestamps + event from the hook URL ──
  r = B(await post({ subscription: { id: 'abc', status: 'active', endDate: { _seconds: 1767225600, _nanoseconds: 0 }, client: { email: 'zara@x.com', firstName: 'Zara', lastName: 'M' } } },
    '&k=' + encodeURIComponent(ENV.NEWIE_HOOK_KEY) + '&e=paused_subscription'));
  s = pay('zara_m');
  t('hook-URL event name wins over the payload status', s.status === 'paused' && DB.newie_events[3].event === 'paused_subscription', s);
  t('Firestore {_seconds} -> ends date; subscription.id', s.ends_at === new Date(1767225600000).toISOString() && s.subscription_id === 'abc', s);
  t('first + last name pulled for the event', DB.newie_events[3].name === 'Zara M');

  // ── 5. payment comes in after overdue -> paying again ──
  await post({ event: 'paid_payment', customer: { email: 'sam@x.com' }, amount_cents: 9900, paid_at: 1764300000 });
  s = pay('sam_lee');
  t('later paid event clears overdue, keeps the old next due date', s.status === 'paying' && s.last_amount === 99 && s.last_paid_at === new Date(1764300000000).toISOString() && s.next_due_at === '2026-11-25T00:00:00.000Z', s);

  // ── 6. ended ──
  await post({ event: 'ended_subscription', customer: { email: 'ali@example.com' } });
  s = pay('ali_khan');
  t('ended_subscription -> ended, end date = when it came in, last paid kept', s.status === 'ended' && !!s.ends_at && s.last_amount === 150, s);

  // ── 7. form-encoded body, voided keeps status ──
  const before = pay('sam_lee').status;
  r = B(await post('event=voided_payment&customer_email=sam%40x.com&amount=10'));
  t('form-encoded body parsed and matched', r.ok && r.matched && DB.newie_events.at(-1).raw.customer_email === 'sam@x.com');
  t('voided payment leaves the status alone', pay('sam_lee').status === before && pay('sam_lee').last_amount === 99);

  // ── 8. ambiguous + unmatched ──
  r = B(await post({ event: 'paid_payment', customer: { email: 'shared@x.com' } }));
  t('email on two roster clients is never guessed', !r.matched && DB.newie_events.at(-1).client_key === null && !pay('twin_a') && !pay('twin_b'));
  r = B(await post({ event: 'started_subscription', subscriber: { email: 'Kwame.O@Gmail.com', name: 'Kwame Osei' }, plan: { name: 'Online 16 wk' }, amount: 200 }));
  t('unknown email kept, not matched', !r.matched && DB.newie_events.at(-1).email === 'kwame.o@gmail.com');
  r = B(await post({ event: 'paid_payment', note: 'no email here' }));
  t('event with no email stored, unmatched', r.ok && !r.matched && DB.newie_events.at(-1).email === null);
  t('a lead (intake not linked to a client) is not a match', !B(await post({ event: 'paid_payment', email: 'lead@x.com' })).matched);
  t('non-JSON text body still stored', B(await post('hello world')).ok && DB.newie_events.at(-1).raw._text === 'hello world');

  // ── coach API ──
  t('coachPayments: no token -> unauthorized', B(await M.coachPayments({})).error === 'unauthorized');
  t('coachPayments: a client token is refused', B(await M.coachPayments({ coachToken: CLIENT_TOKEN, token: CLIENT_TOKEN, storageKey: 'ali_khan' })).error === 'unauthorized');
  t('coachPaymentLink: a client token is refused (nothing written)', B(await M.coachPaymentLink({ token: CLIENT_TOKEN, storageKey: 'ali_khan', email: 'kwame.o@gmail.com', client: 'ali_khan' })).error === 'unauthorized' && DB.newie_email_map.length === 0);
  let P = B(await M.coachPayments({ coachToken: COACH }));
  t('coachPayments: summaries for matched clients', P.ok && P.payments.length === 4 && P.hookReady === true, P);
  const kw = P.unmatched.find((u) => u.email === 'kwame.o@gmail.com');
  t('coachPayments: unmatched grouped by email with name + amount', kw && kw.events === 1 && kw.name === 'Kwame Osei' && kw.amount === 200 && P.unmatched.some((u) => u.email === 'shared@x.com') && P.unmatched.some((u) => u.email === null), P.unmatched);
  t('coachPayments never returns the raw payload', !JSON.stringify(P).includes('no email here'));
  t('link: bad email refused', B(await M.coachPaymentLink({ coachToken: COACH, email: 'not-an-email', client: 'kwame_o' })).error === 'bad_email');
  t('link: malformed client refused', B(await M.coachPaymentLink({ coachToken: COACH, email: 'kwame.o@gmail.com', client: "x'; drop" })).error === 'bad_client');
  t('link: unknown client refused', B(await M.coachPaymentLink({ coachToken: COACH, email: 'kwame.o@gmail.com', client: 'nobody' })).error === 'unknown_client' && DB.newie_email_map.length === 0);
  r = B(await M.coachPaymentLink({ coachToken: COACH, email: ' Kwame.O@Gmail.com ', client: 'kwame_o' }));
  s = pay('kwame_o');
  t('link: map stored, events moved, summary built', r.ok && r.events === 1 && DB.newie_email_map[0].email === 'kwame.o@gmail.com' && s && s.status === 'paying' && s.product === 'Online 16 wk', { r, s });
  t('link: event now carries the client + matched_by coach', DB.newie_events.find((e) => e.email === 'kwame.o@gmail.com').client_key === 'kwame_o' && DB.newie_events.find((e) => e.email === 'kwame.o@gmail.com').matched_by === 'coach');
  r = B(await post({ event: 'paid_payment', customer: { email: 'kwame.o@gmail.com' }, amount: 200 }));
  t('after linking, new events match through the coach map', r.matched && DB.newie_events.at(-1).matched_by === 'map' && pay('kwame_o').last_amount === 200);
  t('link to a different client moves them and clears the old summary', B(await M.coachPaymentLink({ coachToken: COACH, email: 'kwame.o@gmail.com', client: 'twin_a' })).ok && !pay('kwame_o') && pay('twin_a').last_amount === 200);
  P = B(await M.coachPayments({ coachToken: COACH }));
  t('linked email no longer listed as unmatched', !P.unmatched.some((u) => u.email === 'kwame.o@gmail.com'));

  // ── unit bits ──
  t('event names: unpaid is overdue, unpause is paying, renewal is paid', M.newieStatusFromEvent('invoice.unpaid').status === 'overdue' && M.newieStatusFromEvent('unpaused_subscription').status === 'paying' && M.newieStatusFromEvent('renewed_subscription').paid === true);
  t('event names: uncollectible -> failed, skipped -> no change', M.newieStatusFromEvent('uncollectible_payment').status === 'failed' && M.newieStatusFromEvent('skipped_payment').status === null);
  t('dates: ms, seconds, ISO, junk', M.newieDate(1767225600000) === M.newieDate(1767225600) && M.newieDate('2026-12-01') === '2026-12-01T00:00:00.000Z' && M.newieDate('abc') === null && M.newieDate(42) === null);

  // ── wiring ──
  t('dispatch routes coachPayments + coachPaymentLink', SRC.includes("case 'coachPayments':        return coachPayments(body);") && SRC.includes("case 'coachPaymentLink':     return coachPaymentLink(body);"));
  const hookAt = SRC.indexOf("=== 'newieHook'"), bodyAt = SRC.indexOf('try { body = await req.json(); }');
  t('the hook is routed by URL before the JSON body is read (Newie sends no type field)', hookAt > 0 && hookAt < bodyAt);
  t('the hook is documented in the ungated list', SRC.includes('//   newieHook       Newie payments'));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
