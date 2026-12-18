// DEVICE KEY RENEWAL (Omar 2026-12-18) — a client login key renews itself whenever it is used.
//
// Ibrahim, Jason and Jayden were locked out on day 60 after logging in ("Link replaced"), although they used the
// app daily. Runs the REAL verifyClientToken against an in-memory table. No network, random keys.
//
//   node tests/device_key_renewal.test.js
const ts = require('typescript');
const fs = require('fs');
const crypto = require('crypto');
const SRC = fs.readFileSync(process.env.SRC_FILE || 'supabase/functions/api/index.ts', 'utf8');
function grab(startRe, endMarker) {
  const i = SRC.search(startRe); if (i < 0) throw new Error('locate ' + startRe);
  const j = SRC.indexOf(endMarker, i); if (j < 0) throw new Error('terminate ' + startRe);
  return SRC.slice(i, j + endMarker.length);
}
const js = ts.transpileModule([
  grab(/const DEVICE_TTL_MS/, ';'),
  grab(/async function verifyClientToken/, '\n}'),
  grab(/async function sha256\(/, '\n}'),
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const DB = { client_sessions: [], client_device_tokens: [] };
function table(name) {
  const f = []; let patch = null;
  const rows = () => DB[name].filter((r) => f.every(([c, v]) => r[c] === v));
  const api = {
    select() { return api; }, eq(c, v) { f.push([c, v]); return api; },
    update(p) { patch = p; return api; },
    single: async () => { const d = rows()[0] ?? null; return { data: d, error: d ? null : { message: 'no rows' } }; },
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    then(res) { if (patch) rows().forEach((r) => Object.assign(r, patch)); return res({ data: null, error: null }); },
  };
  return api;
}
const M = {};
new Function('admin', 'exports', js + '\nObject.assign(exports,{verifyClientToken,DEVICE_TTL_MS});')({ from: table }, M);

let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '   ' + JSON.stringify(d).slice(0, 200) : '')); } };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const DAY = 24 * 3600_000;
const iso = (ms) => new Date(ms).toISOString();

(async () => {
  DB.client_sessions.push({ storage_key: 'sam', token_hash: sha('link' + 's'), salt: 's', access_status: 'active' });
  const key = (id, expiresInDays, extra = {}) => {
    const tok = crypto.randomBytes(16).toString('hex');
    DB.client_device_tokens.push({ id, storage_key: 'sam', token_hash: sha(tok), expires_at: iso(Date.now() + expiresInDays * DAY), revoked_at: null, last_used_at: null, ...extra });
    return tok;
  };
  const row = (id) => DB.client_device_tokens.find((r) => r.id === id);
  const daysLeft = (id) => (Date.parse(row(id).expires_at) - Date.now()) / DAY;

  t('the 60-day lifetime is what the test expects', M.DEVICE_TTL_MS === 60 * DAY, M.DEVICE_TTL_MS);

  const a = key('a', 2);
  let r = await M.verifyClientToken(a, 'sam');
  t('a key with 2 days left still works', r.ok === true, r);
  t('and using it pushes the expiry out to 60 days', daysLeft('a') > 59.9 && daysLeft('a') <= 60, daysLeft('a'));
  t('and stamps last used', !!row('a').last_used_at);

  const b = key('b', 59.9);
  const before = row('b').expires_at;
  r = await M.verifyClientToken(b, 'sam');
  t('a key renewed today is not rewritten on every request', r.ok === true && row('b').expires_at === before, row('b'));

  const c = key('c', -1);
  r = await M.verifyClientToken(c, 'sam');
  t('a key unused for the whole 60 days is still refused', r.ok === false && r.reason === 'bad_token', r);
  t('and a refused key is not renewed', daysLeft('c') < 0, daysLeft('c'));

  const d = key('d', 30, { revoked_at: iso(Date.now() - DAY) });
  r = await M.verifyClientToken(d, 'sam');
  t('a revoked key is refused and not renewed', r.ok === false && daysLeft('d') < 31, r);

  DB.client_sessions[0].access_status = 'revoked';
  const e = key('e', 2);
  r = await M.verifyClientToken(e, 'sam');
  t('revoked access still blocks a live key, with no renewal', r.ok === false && r.reason === 'access_revoked' && daysLeft('e') < 3, r);
  DB.client_sessions[0].access_status = 'active';

  r = await M.verifyClientToken('link', 'sam');
  t('the original link key is unaffected', r.ok === true, r);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
