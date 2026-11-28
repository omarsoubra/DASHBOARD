// COACH MEDIA (video / voice note / Loom feedback, Omar 2026-11-27): the REAL handler source of index.ts, with the REAL
// client token check (salted sha256 against client_sessions) and the REAL entitlement gate, against an in-memory
// Supabase stand-in (tables + a private storage bucket). No network, no real credentials: tokens are random per run.
//   coach-only types refuse a client token · client A can never list, see or mark B's media (body.client / body.storageKey
//   / another id) · paths only under the named client's folder · Loom links only · signed URLs carry the short TTL and
//   storage paths never leave the server · deleted media disappears for the client and the file is removed
//
//   node tests/coach_media.test.js                                   → checks the working tree
//   SRC_FILE=/path/to/index.ts node tests/coach_media.test.js        → checks another revision
const ts = require('typescript');
const fs = require('fs');
const crypto = require('crypto');
const SRC = fs.readFileSync(process.env.SRC_FILE || 'supabase/functions/api/index.ts', 'utf8');

function grab(startRe, endMarker) {
  const i = SRC.search(startRe); if (i < 0) throw new Error('locate ' + startRe);
  const j = SRC.indexOf(endMarker, i); if (j < 0) throw new Error('terminate ' + startRe);
  return SRC.slice(i, j + endMarker.length);
}
const snippet = [
  grab(/const ALL_CAPABILITIES/, '];'),
  grab(/const PRODUCT_CAPABILITIES/, '\n};'),
  grab(/const LEGACY_PRODUCT_CODE/, ';'),
  grab(/const DENIED_TIER/, ';'),
  grab(/type EntMode/, ';'),
  grab(/let _entModeCache/, ';'),
  grab(/async function entitlementSystemMode/, '\n}'),
  grab(/function capabilitiesForProducts/, '\n}'),
  grab(/function entitlementRowIsActive/, '\n}'),
  grab(/const DENIED_RESOLVED/, '\n});'),
  grab(/async function resolveEntitlements/, '\n}'),
  grab(/async function requireCapability/, '\n}'),
  grab(/function capabilityDenied/, '\n}'),
  grab(/async function verifyClientToken/, '\n}'),
  grab(/async function sha256\(/, '\n}'),
  grab(/const UUID_RE/, ';'),
  grab(/\/\/ ── COACH MEDIA: video/, '// ── end COACH MEDIA ──'),
].join('\n').replace(/^type Resolved[\s\S]*?\n};\n/m, '');
const js = ts.transpileModule(snippet, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

// ── in-memory Supabase stand-in ────────────────────────────────────────────
const DB = { clients: [], client_sessions: [], client_entitlements: [], client_device_tokens: [], coach_media: [] };
const match = (row, f) => f.every(([op, c, v]) => op === 'eq' ? row[c] === v : op === 'is' ? (row[c] ?? null) === v : true);
function table(name) {
  if (!DB[name]) DB[name] = [];
  const q = { f: [], upd: null, ins: null, lim: null, ord: null };
  q.select = () => q; q.limit = (n) => { q.lim = n; return q; }; q.order = (c, o) => { q.ord = [c, o && o.ascending === false ? -1 : 1]; return q; };
  q.eq = (c, v) => { q.f.push(['eq', c, v]); return q; };
  q.is = (c, v) => { q.f.push(['is', c, v]); return q; };
  q.update = (p) => { q.upd = p; return q; };
  q.insert = (row) => { q.ins = row; return q; };
  const run = () => {
    if (q.ins) {
      const r = Object.assign({ id: crypto.randomUUID(), created_at: new Date().toISOString(), seen_at: null, deleted_at: null, storage_path: null, url: null }, q.ins);
      DB[name].push(r); return [Object.assign({}, r)];
    }
    let rows = DB[name].filter((r) => match(r, q.f));
    if (q.upd) { rows.forEach((r) => Object.assign(r, q.upd)); }
    if (q.ord) rows = rows.slice().sort((a, b) => (a[q.ord[0]] < b[q.ord[0]] ? -1 : 1) * q.ord[1]);
    if (q.lim) rows = rows.slice(0, q.lim);
    return rows.map((r) => Object.assign({}, r));
  };
  q.single = async () => { const d = run()[0] ?? null; return { data: d, error: d ? null : { message: 'no rows' } }; };
  q.maybeSingle = async () => ({ data: run()[0] ?? null, error: null });
  q.then = (res) => res({ data: run(), error: null });
  return q;
}
// Private bucket: objects only by path; signed URLs carry their own expiry, and the fake storage refuses expired ones.
const BUCKET = { objects: {}, signCalls: [], uploadUrls: [], removed: [] };
let clockMs = 0;                                                    // storage-side clock offset for the expiry check
const storage = {
  from: (b) => ({
    createSignedUploadUrl: async (p) => { BUCKET.uploadUrls.push({ b, p }); return { data: { signedUrl: 'https://x.supabase.co/storage/v1/object/upload/sign/' + b + '/' + p + '?token=up', path: p, token: 'up' }, error: null }; },
    createSignedUrls: async (paths, ttl) => { BUCKET.signCalls.push({ b, paths, ttl }); return { data: paths.map((p) => ({ path: p, signedUrl: 'https://x.supabase.co/storage/v1/object/sign/' + b + '/' + p + '?exp=' + (Date.now() + ttl * 1000), error: null })), error: null }; },
    list: async (dir, o) => ({ data: Object.keys(BUCKET.objects).filter((k) => k.startsWith(dir + '/') && k.slice(dir.length + 1) === o.search).map((k) => ({ name: k.slice(dir.length + 1), metadata: { size: BUCKET.objects[k] } })), error: null }),
    remove: async (paths) => { paths.forEach((p) => { delete BUCKET.objects[p]; BUCKET.removed.push(p); }); return { data: [], error: null }; },
  }),
};
function fetchSigned(url) {                                         // what Supabase storage would answer for a signed URL
  const m = /\/object\/sign\/coach-media\/([^?]+)\?exp=(\d+)$/.exec(url || '');
  if (!m) return 400;
  if (Date.now() + clockMs > Number(m[2])) return 403;             // expired
  return BUCKET.objects[m[1]] ? 200 : 404;
}
const admin = { from: table, storage };
const json = (o) => ({ __body: o });
const ok = (e = {}) => json({ ok: true, ...e });
const err = (r, e = {}) => json({ ok: false, error: r, ...e });
const logEfError = () => {};
const COACH_TOKEN = crypto.randomBytes(16).toString('hex');
const verifyCoachToken = (tok) => !!tok && tok === COACH_TOKEN;
const M = {};
new Function('admin', 'ok', 'err', 'json', 'logEfError', 'verifyCoachToken', 'exports',
  js + '\nObject.assign(exports,{coachMediaUploadUrl,coachMediaCreate,coachMediaList,coachMediaDelete,clientMediaList,clientMediaSeen,MEDIA_URL_TTL_SEC,MEDIA_MAX_BYTES});'
)(admin, ok, err, json, logEfError, verifyCoachToken, M);
const B = (r) => r.__body;

let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '   ' + JSON.stringify(d).slice(0, 300) : '')); } };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const TOK = {};
function seed(key, id, status, legacy = true) {
  TOK[key] = crypto.randomBytes(32).toString('hex');
  const salt = 'salt_' + crypto.randomBytes(4).toString('hex');
  DB.clients.push({ id, storage_key: key, entitlement_legacy: legacy });
  DB.client_sessions.push({ storage_key: key, client_id: id, token_hash: sha(TOK[key] + salt), salt, access_status: status, clients: { storage_key: key } });
}
seed('alice_a', 'c_a', 'active');
seed('bob_bb', 'c_b', 'active');
seed('rev_rr', 'c_r', 'revoked');
seed('self_g', 'c_g', 'active', false);
DB.client_entitlements.push({ client_id: 'c_g', product_code: 'locked_in_self_guided_12w', status: 'active', starts_at: null, ends_at: null });
DB.client_entitlements.push({ client_id: 'c_a', product_code: 'locked_in_1to1', status: 'active', starts_at: null, ends_at: null });
DB.client_entitlements.push({ client_id: 'c_b', product_code: 'locked_in_1to1', status: 'active', starts_at: null, ends_at: null });

const C = (extra) => Object.assign({ coachToken: COACH_TOKEN }, extra);
async function sendVideo(client, mime = 'video/mp4', bytes = 1234567, extra = {}) {
  const u = B(await M.coachMediaUploadUrl(C({ client, kind: mime.startsWith('audio') ? 'audio' : 'video', mime, bytes })));
  if (!u.ok) return u;
  BUCKET.objects[u.path] = bytes;                                  // the browser PUT to the signed upload URL
  return B(await M.coachMediaCreate(C(Object.assign({ client, kind: mime.startsWith('audio') ? 'audio' : 'video', path: u.path, mime, durationSec: 42, week: 6, checkinTs: '2026-11-20T08:00:00.000Z' }, extra))));
}

(async () => {
  console.log('\n[M1] COACH-ONLY types refuse anything but the coach token');
  for (const fn of ['coachMediaUploadUrl', 'coachMediaCreate', 'coachMediaList', 'coachMediaDelete']) {
    t(fn + ': no token -> unauthorized', B(await M[fn]({ client: 'alice_a' })).error === 'unauthorized');
    t(fn + ': a client token (as coachToken) -> unauthorized', B(await M[fn]({ coachToken: TOK.alice_a, client: 'alice_a', token: TOK.alice_a, storageKey: 'alice_a' })).error === 'unauthorized');
  }

  console.log('\n[M2] UPLOAD URL + CREATE');
  const up = B(await M.coachMediaUploadUrl(C({ client: 'alice_a', kind: 'video', mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', bytes: 5e6 })));
  t('upload URL for a fresh path under the client\'s folder', up.ok && /^alice_a\/[0-9a-f-]{36}\.mp4$/.test(up.path) && /\/upload\/sign\/coach-media\//.test(up.uploadUrl), up);
  t('codec parameters are ignored (video/mp4;codecs=... accepted)', up.ok);
  t('unknown client refused', B(await M.coachMediaUploadUrl(C({ client: 'nobody_x', kind: 'video', mime: 'video/mp4', bytes: 10 }))).error === 'unknown_client');
  t('bad key refused', B(await M.coachMediaUploadUrl(C({ client: '../bob_bb', kind: 'video', mime: 'video/mp4', bytes: 10 }))).error === 'bad_client');
  t('not a video/audio type refused (text/html)', B(await M.coachMediaUploadUrl(C({ client: 'alice_a', kind: 'video', mime: 'text/html', bytes: 10 }))).error === 'bad_type');
  t('kind and type must agree (audio/mp4 as video)', B(await M.coachMediaUploadUrl(C({ client: 'alice_a', kind: 'video', mime: 'audio/mp4', bytes: 10 }))).error === 'bad_type');
  t('over 50 MB refused before upload', B(await M.coachMediaUploadUrl(C({ client: 'alice_a', kind: 'video', mime: 'video/mp4', bytes: M.MEDIA_MAX_BYTES + 1 }))).error === 'too_big');
  t('create before the file is uploaded -> not_uploaded', B(await M.coachMediaCreate(C({ client: 'alice_a', kind: 'video', path: up.path, mime: 'video/mp4' }))).error === 'not_uploaded');
  BUCKET.objects[up.path] = 5e6;
  t('create with a path in ANOTHER client\'s folder refused', B(await M.coachMediaCreate(C({ client: 'bob_bb', kind: 'video', path: up.path, mime: 'video/mp4' }))).error === 'bad_path');
  t('create with a traversal path refused', B(await M.coachMediaCreate(C({ client: 'alice_a', kind: 'video', path: 'alice_a/../bob_bb/x.mp4', mime: 'video/mp4' }))).error === 'bad_path');
  t('create with a mismatched type refused (.mp4 as audio/webm)', B(await M.coachMediaCreate(C({ client: 'alice_a', kind: 'audio', path: up.path, mime: 'audio/webm' }))).error === 'bad_type');
  t('over 5 minutes refused', B(await M.coachMediaCreate(C({ client: 'alice_a', kind: 'video', path: up.path, mime: 'video/mp4', durationSec: 900 }))).error === 'too_long');
  const cr = B(await M.coachMediaCreate(C({ client: 'alice_a', kind: 'video', path: up.path, mime: 'video/mp4', durationSec: 74.4, week: '6', checkinTs: '2026-11-20T08:00:00.000Z' })));
  t('create: row saved, week + duration + check-in kept', cr.ok && cr.media.kind === 'video' && cr.media.durationSec === 74 && cr.media.week === 6 && cr.media.checkinTs === '2026-11-20T08:00:00.000Z', cr);
  t('create: the same file cannot be saved twice', B(await M.coachMediaCreate(C({ client: 'alice_a', kind: 'video', path: up.path, mime: 'video/mp4' }))).error === 'already_saved');
  t('create: response has a signed URL, never the storage path', /\/object\/sign\/coach-media\//.test(cr.media.url) && !JSON.stringify(cr).includes('"storage_path"') && !('path' in cr.media));
  const loom = B(await M.coachMediaCreate(C({ client: 'alice_a', kind: 'loom', url: 'https://www.loom.com/share/0123456789abcdef0123456789abcdef' })));
  t('Loom link saved', loom.ok && loom.media.kind === 'loom' && loom.media.url === 'https://www.loom.com/share/0123456789abcdef0123456789abcdef', loom);
  for (const bad of ['https://evil.example/share/0123456789abcdef0123456789abcdef', 'javascript:alert(1)', 'http://www.loom.com/share/0123456789abcdef0123456789abcdef', 'https://www.loom.com/share/0123456789abcdef0123456789abcdef"><script>'])
    t('not a Loom share link refused: ' + bad.slice(0, 40), B(await M.coachMediaCreate(C({ client: 'alice_a', kind: 'loom', url: bad }))).error === 'bad_loom_url');
  const voice = await sendVideo('alice_a', 'audio/mp4', 300000);
  t('voice note (audio/mp4 -> .m4a) saved', voice.ok && voice.media.kind === 'audio', voice);
  const bobVid = await sendVideo('bob_bb');
  t('a video for Bob saved', bobVid.ok, bobVid);

  console.log('\n[M3] CLIENT ISOLATION — A lists, sees and marks only A\'s media');
  const la = B(await M.clientMediaList({ token: TOK.alice_a, storageKey: 'alice_a' }));
  t('Alice lists her 3 (video, Loom, voice note), newest first', la.ok && la.media.length === 3 && la.media[0].kind === 'audio', la);
  t('none of Bob\'s media in Alice\'s list', !la.media.some((m) => m.id === bobVid.media.id) && !JSON.stringify(la).includes('bob_bb'));
  const lb = B(await M.clientMediaList({ token: TOK.bob_bb, storageKey: 'bob_bb' }));
  t('Bob lists only his 1', lb.ok && lb.media.length === 1 && lb.media[0].id === bobVid.media.id, lb);
  const viaClient = B(await M.clientMediaList({ token: TOK.alice_a, storageKey: 'alice_a', client: 'bob_bb' }));
  t('Alice naming client:bob_bb still gets only her own', viaClient.ok && viaClient.media.every((m) => la.media.some((x) => x.id === m.id)));
  t('Alice\'s token with storageKey:bob_bb -> bad_token', B(await M.clientMediaList({ token: TOK.alice_a, storageKey: 'bob_bb' })).error === 'bad_token');
  t('no token -> refused', B(await M.clientMediaList({ storageKey: 'alice_a' })).error === 'missing_credentials');
  t('coach token alone is not a client login', B(await M.clientMediaList({ coachToken: COACH_TOKEN, storageKey: 'bob_bb' })).ok !== true);
  t('revoked client refused', B(await M.clientMediaList({ token: TOK.rev_rr, storageKey: 'rev_rr' })).error === 'access_revoked');
  t('self-guided client (no coach review) -> forbidden_tier', B(await M.clientMediaList({ token: TOK.self_g, storageKey: 'self_g' })).error === 'forbidden_tier');
  t('client list never includes storage paths or byte sizes', !JSON.stringify(la).includes('storage_path') && la.media.every((m) => !('bytes' in m)));
  const seenX = B(await M.clientMediaSeen({ token: TOK.alice_a, storageKey: 'alice_a', id: bobVid.media.id }));
  t('Alice marking Bob\'s video seen changes nothing', seenX.ok && seenX.updated === 0 && DB.coach_media.find((r) => r.id === bobVid.media.id).seen_at === null, seenX);
  t('Alice\'s token marking as Bob -> bad_token', B(await M.clientMediaSeen({ token: TOK.alice_a, storageKey: 'bob_bb', id: bobVid.media.id })).error === 'bad_token');
  const seenA = B(await M.clientMediaSeen({ token: TOK.alice_a, storageKey: 'alice_a', id: cr.media.id }));
  t('Alice marks her own video seen', seenA.ok && seenA.updated === 1 && !!DB.coach_media.find((r) => r.id === cr.media.id).seen_at);
  const firstSeen = DB.coach_media.find((r) => r.id === cr.media.id).seen_at;
  await new Promise((r) => setTimeout(r, 5));
  t('seen_at keeps the FIRST play', B(await M.clientMediaSeen({ token: TOK.alice_a, storageKey: 'alice_a', id: cr.media.id })).updated === 0 && DB.coach_media.find((r) => r.id === cr.media.id).seen_at === firstSeen);
  t('bad id refused', B(await M.clientMediaSeen({ token: TOK.alice_a, storageKey: 'alice_a', id: "x' or 1=1" })).error === 'bad_id');
  t('coach sees "seen" on the list', B(await M.coachMediaList(C({ client: 'alice_a' }))).media.find((m) => m.id === cr.media.id).seenAt === firstSeen);

  console.log('\n[M4] SIGNED URL EXPIRY');
  t('the bucket is signed with the short TTL (1 hour)', M.MEDIA_URL_TTL_SEC === 3600 && BUCKET.signCalls.length > 0 && BUCKET.signCalls.every((c) => c.b === 'coach-media' && c.ttl === M.MEDIA_URL_TTL_SEC), BUCKET.signCalls.map((c) => c.ttl));
  const vid = la.media.find((m) => m.kind === 'video');
  const expMs = Date.parse(vid.urlExpiresAt);
  t('client gets urlExpiresAt ~1 hour ahead + signedUrlTtlSec', la.signedUrlTtlSec === 3600 && Math.abs(expMs - (Date.now() + 3600e3)) < 60e3, vid.urlExpiresAt);
  t('the signed URL plays now', fetchSigned(vid.url) === 200);
  clockMs = 61 * 60e3;
  t('...and is refused 61 minutes later', fetchSigned(vid.url) === 403);
  const la2 = B(await M.clientMediaList({ token: TOK.alice_a, storageKey: 'alice_a' }));
  clockMs = 0;
  t('re-listing hands out a fresh URL that plays', fetchSigned(la2.media.find((m) => m.kind === 'video').url) === 200);
  t('Loom links are not signed and have no expiry', la.media.find((m) => m.kind === 'loom').urlExpiresAt === null);

  console.log('\n[M5] DELETE');
  t('delete needs a uuid', B(await M.coachMediaDelete(C({ id: 'nope' }))).error === 'bad_id');
  const del = B(await M.coachMediaDelete(C({ id: cr.media.id })));
  t('coach deletes Alice\'s video', del.ok);
  t('the file is removed from the bucket', !BUCKET.objects[up.path] && BUCKET.removed.includes(up.path));
  t('Alice no longer lists it', !B(await M.clientMediaList({ token: TOK.alice_a, storageKey: 'alice_a' })).media.some((m) => m.id === cr.media.id));
  t('the coach list drops it too', !B(await M.coachMediaList(C({ client: 'alice_a' }))).media.some((m) => m.id === cr.media.id));
  t('a deleted video cannot be marked seen', B(await M.clientMediaSeen({ token: TOK.alice_a, storageKey: 'alice_a', id: cr.media.id })).updated === 0);
  t('the row stays as a record (deleted_at set)', !!DB.coach_media.find((r) => r.id === cr.media.id).deleted_at);

  console.log('\n[M6] WIRING');
  for (const ty of ['coachMediaUploadUrl', 'coachMediaCreate', 'coachMediaList', 'coachMediaDelete', 'clientMediaList', 'clientMediaSeen'])
    t('router: ' + ty, new RegExp("case '" + ty + "':\\s*return " + ty + '\\(body\\)').test(SRC));
  const mig = fs.readFileSync('supabase/migrations/20261127120000_coach_media.sql', 'utf8');
  t('migration: coach_media with RLS on, no policies', /create table if not exists public\.coach_media/.test(mig) && /enable row level security/.test(mig) && !/create policy/i.test(mig));
  t('migration: coach-media bucket is PRIVATE with a 50 MB cap', /'coach-media', 'coach-media', false, 52428800/.test(mig));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
