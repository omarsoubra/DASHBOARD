// ============================================================================
// StrengthByO / LOCKED IN — Supabase Edge Function
// Mirrors every Apps Script v5-secure endpoint 1:1 so the coach dashboard +
// client shells can point here with a single URL swap. Same request shape
// (POST body { type: '...', ...args }), same response shape.
//
// Deploy:
//   supabase functions deploy api --project-ref YOUR_PROJECT_REF
// Local dev:
//   supabase functions serve api
// ============================================================================
import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

// ── env ────────────────────────────────────────────────────────────────────
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY     = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const COACH_PASSWORD_HASH  = Deno.env.get('COACH_PASSWORD_HASH') ?? '';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ── CORS + JSON helpers ────────────────────────────────────────────────────
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const ok  = (extra: Record<string, unknown> = {}) => json({ ok: true, ...extra });
const err = (reason: string, extra: Record<string, unknown> = {}) => json({ ok: false, error: reason, ...extra });

// ── auth ────────────────────────────────────────────────────────────────────
function verifyCoachToken(token: string | undefined): boolean {
  // Same shape as Apps Script — a coach session token is a SHA-256 of the
  // password + salt stored in COACH_PASSWORD_HASH. For migration we accept
  // the same hash the Apps Script accepts so coach dashboard keeps working
  // without a re-login. Move to Supabase Auth (magic-link email) post-migration.
  if (!token || !COACH_PASSWORD_HASH) return false;
  return token === COACH_PASSWORD_HASH;
}

// ── entitlements + capabilities ─────────────────────────────────────────────
// AUTHORITATIVE ACCESS MODEL.
//
// Capabilities are derived server-side from ACTIVE rows in client_entitlements.
// Nothing the caller sends influences the result: there is no tier in the
// request body, and clients.current_tier is display-only and never read here.
//
// Legacy safety: a client with NO entitlement rows resolves to locked_in_1to1.
// Every client predates this system, so the migration running late, partially,
// or not at all can never remove access from an existing 1:1 client.

type Capability =
  | 'view_program' | 'log_workout' | 'view_nutrition' | 'log_weight'
  | 'log_meal' | 'upload_photo' | 'view_progress'
  | 'submit_self_checkin' | 'receive_automated_progression'
  | 'receive_automated_adjustment' | 'view_recipes' | 'view_education'
  | 'direct_coach_messaging' | 'manual_coach_review'
  | 'coach_program_customisation' | 'coach_nutrition_adjustment' | 'form_review';

const ALL_CAPABILITIES: Capability[] = [
  'view_program', 'log_workout', 'view_nutrition', 'log_weight',
  'log_meal', 'upload_photo', 'view_progress',
  'submit_self_checkin', 'receive_automated_progression',
  'receive_automated_adjustment', 'view_recipes', 'view_education',
  'direct_coach_messaging', 'manual_coach_review',
  'coach_program_customisation', 'coach_nutrition_adjustment', 'form_review',
];

// One matrix. Do not scatter tier checks through handlers — call
// requireCapability() instead, so every gate reads from this table.
const PRODUCT_CAPABILITIES: Record<string, Partial<Record<Capability, boolean>>> = {
  locked_in_1to1: {
    view_program: true, log_workout: true, view_nutrition: true, log_weight: true,
    log_meal: true, upload_photo: true, view_progress: true,
    submit_self_checkin: true, receive_automated_progression: true,
    receive_automated_adjustment: false,          // a coach decides, not a rule engine
    view_recipes: true, view_education: true,
    direct_coach_messaging: true, manual_coach_review: true,
    coach_program_customisation: true, coach_nutrition_adjustment: true, form_review: true,
  },
  locked_in_self_guided_12w: {
    view_program: true, log_workout: true, view_nutrition: true, log_weight: true,
    log_meal: true, upload_photo: true, view_progress: true,
    submit_self_checkin: true, receive_automated_progression: true,
    receive_automated_adjustment: true,
    view_recipes: true, view_education: true,
    direct_coach_messaging: false, manual_coach_review: false,
    coach_program_customisation: false, coach_nutrition_adjustment: false, form_review: false,
  },
};

const LEGACY_PRODUCT_CODE = 'locked_in_1to1';
const DENIED_TIER = 'none';

// Is the entitlement system live yet? Probed once per isolate.
//
// If client_entitlements does not exist, the migration has not run, therefore
// no SELF-GUIDED customer can possibly have been provisioned and every client
// present is a 1:1 client. That is the ONLY condition under which a missing
// entitlement grants access. Any other database error fails closed.
type EntMode = 'strict' | 'pre_migration';
let _entModeCache: EntMode | null = null;

async function entitlementSystemMode(): Promise<EntMode> {
  if (_entModeCache === 'strict') return 'strict';   // a table cannot un-exist
  const { error } = await admin.from('client_entitlements').select('id').limit(1);
  if (!error) { _entModeCache = 'strict'; return 'strict'; }
  const code = String((error as any)?.code ?? '');
  const msg  = String((error as any)?.message ?? '');
  const undefinedTable =
    code === '42P01' || /^PGRST20[0-9]$/.test(code) ||
    /does not exist|could not find the table|unknown relation|schema cache/i.test(msg);
  if (undefinedTable) return 'pre_migration';
  throw new Error('entitlement_backend_unavailable');   // caller denies
}

function capabilitiesForProducts(codes: string[]): Record<Capability, boolean> {
  const out = {} as Record<Capability, boolean>;
  for (const c of ALL_CAPABILITIES) out[c] = false;
  for (const code of codes) {
    const grant = PRODUCT_CAPABILITIES[code];
    if (!grant) continue;                        // unknown product grants nothing
    for (const c of ALL_CAPABILITIES) if (grant[c]) out[c] = true;   // union; true wins
  }
  return out;
}

function entitlementRowIsActive(row: { status?: string; starts_at?: string | null; ends_at?: string | null }, nowMs: number): boolean {
  if (row?.status !== 'active') return false;
  if (row.starts_at && Date.parse(row.starts_at) > nowMs) return false;
  if (row.ends_at   && Date.parse(row.ends_at)  <= nowMs) return false;
  return true;
}

type Resolved = {
  products: string[];
  capabilities: Record<Capability, boolean>;
  legacy: boolean;
  tier: string;
  status: 'entitled' | 'provisioning_incomplete';
  basis: 'entitlement' | 'legacy_marker' | 'pre_migration' | 'none';
};

const DENIED_RESOLVED = (): Resolved => ({
  products: [], capabilities: capabilitiesForProducts([]),
  legacy: false, tier: DENIED_TIER,
  status: 'provisioning_incomplete', basis: 'none',
});

// AUTHORITATIVE RESOLUTION — fails closed.
//
//   active entitlement rows        -> those capabilities
//   none, entitlement_legacy=true  -> premium (pre-cutover client only)
//   none, entitlement_legacy=false -> DENIED  (new client, provisioning incomplete)
//
// A client created after the cutover defaults to entitlement_legacy = false, so
// a failed or missing entitlement grant can never promote them to premium.
async function resolveEntitlements(clientId: string): Promise<Resolved> {
  let mode: EntMode;
  try { mode = await entitlementSystemMode(); }
  catch { return DENIED_RESOLVED(); }              // backend unavailable -> deny

  if (mode === 'pre_migration') {
    return {
      products: [LEGACY_PRODUCT_CODE],
      capabilities: capabilitiesForProducts([LEGACY_PRODUCT_CODE]),
      legacy: true, tier: LEGACY_PRODUCT_CODE,
      status: 'entitled', basis: 'pre_migration',
    };
  }

  const nowMs = Date.now();
  const { data: rows, error: rowsErr } = await admin.from('client_entitlements')
    .select('product_code, status, starts_at, ends_at')
    .eq('client_id', clientId);
  if (rowsErr) return DENIED_RESOLVED();

  const active = (rows ?? []).filter((r) => entitlementRowIsActive(r, nowMs))
                             .map((r) => String(r.product_code));
  if (active.length > 0) {
    const tier = active.includes(LEGACY_PRODUCT_CODE) ? LEGACY_PRODUCT_CODE : active[0];
    return {
      products: active, capabilities: capabilitiesForProducts(active),
      legacy: false, tier, status: 'entitled', basis: 'entitlement',
    };
  }

  // No active grant. Only an explicit pre-cutover marker may rescue this.
  const { data: c, error: cErr } = await admin.from('clients')
    .select('entitlement_legacy').eq('id', clientId).single();
  if (cErr) return DENIED_RESOLVED();
  if (c?.entitlement_legacy === true) {
    return {
      products: [LEGACY_PRODUCT_CODE],
      capabilities: capabilitiesForProducts([LEGACY_PRODUCT_CODE]),
      legacy: true, tier: LEGACY_PRODUCT_CODE,
      status: 'entitled', basis: 'legacy_marker',
    };
  }
  return DENIED_RESOLVED();
}

// Gate helper. Resolves the client by storage key, then checks one capability.
async function requireCapability(storageKey: string, cap: Capability):
  Promise<{ ok: boolean; clientId?: string; resolved?: Resolved; reason?: string }> {
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', storageKey).single();
  if (!client) return { ok: false, reason: 'unknown_client' };
  const resolved = await resolveEntitlements(client.id);
  if (!resolved.capabilities[cap]) {
    const reason = resolved.status === 'provisioning_incomplete' ? 'provisioning_incomplete' : 'forbidden_tier';
    return { ok: false, clientId: client.id, resolved, reason };
  }
  return { ok: true, clientId: client.id, resolved };
}

// Standard denial for a client-authenticated action whose capability check
// failed. One shape everywhere, so the client shell can branch consistently.
function capabilityDenied(reason: string | undefined) {
  if (reason === 'provisioning_incomplete') {
    return err('provisioning_incomplete', { detail: 'Your account setup is not finished yet.' });
  }
  if (reason === 'unknown_client') return err('unknown_client');
  return err('forbidden_tier');
}

// ── INTENTIONALLY UNGATED CLIENT-CALLABLE ACTIONS ───────────────────────────
//
// Every other client-callable action is gated. These are not, and each
// is safe for a specific reason. Do not add another without a reason of the
// same kind.
//
//   testimonialFormGet / testimonialSubmit  Testimonials (2026-10-16). No client
//                   token at all: a coach-issued 30-day link token reaches ONE
//                   testimonials row. Returns only what that person typed and
//                   their first name; writes only their own answers + consent.
//
//   newieHook       Newie payments (2026-11-27). Not client-callable: Newie's own
//                   REST hook posts here, authorised only by the secret key in the
//                   hook URL (NEWIE_HOOK_KEY). Writes newie_events / client_payments;
//                   returns nothing but { received, matched }.
//
//   healthSelfDisconnect  Apple Health (2026-10-14). Stops sharing and DELETES
//                   the caller's own health data. A lapsed or revoked client
//                   must still be able to withdraw consent and erase sensitive
//                   health information (Australian Privacy Act), so it is never
//                   gated on a coaching entitlement. Own data only; returns no data.
//
//   authClient      Bootstrap. Answers "is this token valid for this key, and
//                   is the account active?" and nothing else. It returns no
//                   program, nutrition, log or photo data. Gating it would
//                   create a circular dependency: the shell could not discover
//                   that it is unentitled without already being entitled.
//
//   entitlementsGet Entitlement RESOLUTION itself. Gating the action that
//                   reports your capabilities on holding a capability is the
//                   same circularity. It is also the mechanism by which a
//                   denied client learns it is denied, which is what lets the
//                   shell show "setup isn't finished" instead of an error. It
//                   discloses only the caller's own tier and capability flags —
//                   never program, nutrition, log or photo data — and the
//                   caller's own token must still verify against the key.
//
//   accountInviteInspect / accountClaim   Client accounts V1. Authorised by a
//                   single-use, time-limited link Omar issued for ONE client
//                   (only its sha256 is stored). Inspect returns the first name
//                   and expiry only; claim sets that client's own login and links
//                   it to that client's profile. Neither returns client data.
//   accountSelfStatus / accountSelfSetup   In-app login setup (2026-10-15).
//                   Authorised by the phone's OWN verified access key, never a
//                   key that appears in the client's public page. Status returns
//                   only active/none + canSetup; setup creates that client's own
//                   login. Neither returns client data. Not gated on a coaching
//                   capability: a login is how a client reaches their account.
//   accountSession  Exchanges a verified Supabase session for a device key bound
//                   to the session's OWN client. Returns no programme or log
//                   data; every data op the key is later used for is gated.
//   accountSignOut  Revokes the presented device key only; always answers ok.
//
//   intakeSubmit    Public pre-client intake form. It has no client auth by
//                   design: the person filling it in is not a client yet. It
//                   writes ONLY to the intakes queue through a strict field
//                   allow-list (INTAKE_FIELD_MAP), cannot touch clients,
//                   programs, entitlements or any canonical client table, and
//                   cannot link itself to an existing client — linkage is a
//                   separate coach-authorised promotion step.
//
// Client-callable WRITES -> the capability each one requires.
//
// This map IS the enforcement boundary for the write surface. A kind absent
// from it is refused outright rather than defaulting to allowed, so adding a
// new client write without deciding its capability fails closed.
const CLIENT_WRITE_CAPABILITY: Record<string, Capability> = {
  weight:      'log_weight',
  checkin:     'submit_self_checkin',
  meal:        'log_meal',
  mealRemove:  'log_meal',   // FOOD-LOG: take back a food the client logged themselves (never a plan meal)
  workout:     'log_workout',
  // SET-CORRECTION-V1. Correcting a set the client already logged is the same
  // act as logging it, on the same data they own, so it carries the same
  // capability. It UPDATES one existing row and never inserts, so a correction
  // can never become a second history entry for one performance.
  workoutCorrect: 'log_workout',
  photoUpload: 'upload_photo',
};

// ── entitlement endpoints ───────────────────────────────────────────────────
async function entitlementsGet(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  const isCoach = verifyCoachToken(body?.coachToken);
  if (!v.ok && !isCoach) return err(v.reason ?? 'unauthorized');
  const key = String(body?.storageKey ?? body?.client ?? '').toLowerCase();
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', key).single();
  if (!client) return err('unknown_client');
  const r = await resolveEntitlements(client.id);
  return ok({ storageKey: key, tier: r.tier, products: r.products, capabilities: r.capabilities,
              legacy: r.legacy, status: r.status, basis: r.basis });
}

// Manual/admin provisioning. This is the seam a billing provider will later
// call on payment success — the application never talks to a payment provider.
async function entitlementGrant(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.storageKey ?? '').toLowerCase();
  const productCode = String(body?.productCode ?? '');
  if (!key || !productCode) return err('bad_params', { detail: 'storageKey and productCode required' });
  if (!PRODUCT_CAPABILITIES[productCode]) return err('unknown_product', { detail: productCode });
  const source = String(body?.source ?? 'manual');
  if (!['manual', 'billing', 'migration', 'admin', 'promotional'].includes(source)) return err('bad_params', { detail: 'bad source' });

  const { data: client } = await admin.from('clients').select('id').eq('storage_key', key).single();
  if (!client) return err('unknown_client');

  const startsAt = body?.startsAt ? new Date(body.startsAt).toISOString() : new Date().toISOString();
  let endsAt: string | null = body?.endsAt ? new Date(body.endsAt).toISOString() : null;
  if (!endsAt) {
    const { data: prod } = await admin.from('products').select('duration_weeks').eq('code', productCode).single();
    const weeks = Number(prod?.duration_weeks ?? 0);
    if (weeks > 0) endsAt = new Date(Date.parse(startsAt) + weeks * 7 * 86400_000).toISOString();
  }

  // Supersede any existing active grant of the same product rather than
  // inserting a duplicate (the partial unique index would reject it anyway).
  await admin.from('client_entitlements')
    .update({ status: 'revoked', updated_at: new Date().toISOString() })
    .eq('client_id', client.id).eq('product_code', productCode).eq('status', 'active');

  const { error: insErr } = await admin.from('client_entitlements').insert({
    client_id: client.id, product_code: productCode, status: 'active',
    starts_at: startsAt, ends_at: endsAt, source, notes: body?.notes ?? null,
  });
  if (insErr) { logEfError('entitlementGrant', key, 'grant_failed', insErr.message); return err('grant_failed', { detail: insErr.message }); }

  const r = await resolveEntitlements(client.id);
  await admin.from('clients').update({ current_tier: r.tier }).eq('id', client.id);
  return ok({ storageKey: key, productCode, startsAt, endsAt, tier: r.tier, capabilities: r.capabilities });
}

async function entitlementRevoke(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.storageKey ?? '').toLowerCase();
  const productCode = String(body?.productCode ?? '');
  if (!key || !productCode) return err('bad_params', { detail: 'storageKey and productCode required' });
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', key).single();
  if (!client) return err('unknown_client');
  await admin.from('client_entitlements')
    .update({ status: 'revoked', updated_at: new Date().toISOString() })
    .eq('client_id', client.id).eq('product_code', productCode).eq('status', 'active');
  const r = await resolveEntitlements(client.id);
  await admin.from('clients').update({ current_tier: r.tier }).eq('id', client.id);
  return ok({ storageKey: key, productCode, tier: r.tier, legacy: r.legacy });
}

// Provision a SELF-GUIDED customer in one authorised call.
//
// Full cross-table transactionality is not available through PostgREST, so
// safety comes from the fail-closed rule instead: a client created here has
// entitlement_legacy = false and therefore holds NO capabilities until the
// entitlement row lands. A partially provisioned account is unusable, never
// over-privileged. If step 2 fails the caller is told exactly how to finish.
async function provisionSelfGuidedClient(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  if (!storageKey) return err('bad_params', { detail: 'storageKey required' });
  const productCode = String(body?.productCode ?? 'locked_in_self_guided_12w');
  if (!PRODUCT_CAPABILITIES[productCode]) return err('unknown_product', { detail: productCode });

  // 1. Client row. Denied by default until step 2 succeeds.
  const createResp = await clientCreate(body);
  const created: any = await createResp.json();
  if (!created?.ok) return err('provision_failed', { stage: 'client_create', detail: created?.error });

  // 1b. Internal/test account marking. Display-only; grants nothing.
  if (body?.internal === true) {
    await admin.from('clients').update({ is_internal: true }).eq('id', created.clientId);
  }

  // 2. Entitlement.
  const grantResp = await entitlementGrant({ ...body, productCode, source: body?.source ?? 'manual' });
  const granted: any = await grantResp.json();
  if (!granted?.ok) {
    logEfError('provisionSelfGuidedClient', storageKey, 'grant_failed', String(granted?.error));
    return err('provisioning_incomplete', {
      stage: 'entitlement_grant', storageKey, clientId: created.clientId, detail: granted?.error,
      note: 'Client row exists but has no entitlement, so the account is denied all access. Re-run provisionSelfGuidedClient or call entitlementGrant to finish.',
    });
  }
  return ok({
    storageKey, clientId: created.clientId, alreadyExisted: !!created.already_exists,
    productCode, tier: granted.tier, startsAt: granted.startsAt, endsAt: granted.endsAt,
    capabilities: granted.capabilities,
    next: 'Call issueClientToken to mint the access link.',
  });
}

// Premium-only surface. This is the "Need more help?" path: it confirms the
// entitlement and nothing else. SELF-GUIDED receives forbidden_tier plus the
// upgrade message — enforced here, not in the UI.
async function coachReviewRequest(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(body?.storageKey ?? '').toLowerCase();
  const gate = await requireCapability(key, 'manual_coach_review');
  if (!gate.ok) {
    if (gate.reason === 'provisioning_incomplete') {
      return err('provisioning_incomplete', { detail: 'This account has no active entitlement.' });
    }
    if (gate.reason === 'forbidden_tier') {
      return err('forbidden_tier', {
        capability: 'manual_coach_review',
        upgrade: 'Direct coach support is available with LOCKED IN 1:1.',
      });
    }
    return err(gate.reason ?? 'unauthorized');
  }
  return ok({ storageKey: key, eligible: true, channel: 'coach' });
}
async function verifyClientToken(token: string | undefined, storageKey: string | undefined): Promise<{ ok: boolean; storageKey?: string; reason?: string }> {
  if (!token || !storageKey) return { ok: false, reason: 'missing_credentials' };
  const { data, error } = await admin
    .from('client_sessions')
    .select('token_hash, salt, access_status, clients(storage_key)')
    .eq('storage_key', storageKey.toLowerCase())
    .single();
  if (error || !data) return { ok: false, reason: 'unknown_client' };
  if (data.access_status === 'revoked')   return { ok: false, reason: 'access_revoked' };
  if (data.access_status === 'suspended') return { ok: false, reason: 'access_suspended' };
  const hash = await sha256(token + (data.salt ?? ''));
  if (hash === data.token_hash) return { ok: true, storageKey };
  // Client accounts V1: a per-device key minted after an email + password login.
  // Same access_status gate as above; each key expires and can be revoked alone.
  const { data: dev } = await admin
    .from('client_device_tokens')
    .select('id, expires_at, revoked_at')
    .eq('token_hash', await sha256(token))
    .eq('storage_key', storageKey.toLowerCase())
    .maybeSingle();
  if (!dev || dev.revoked_at || !(Date.parse(dev.expires_at) > Date.now())) return { ok: false, reason: 'bad_token' };
  // Omar 2026-12-18: a key renews itself whenever it is used, so a client who keeps opening the app never has to
  // log in again (Ibrahim, Jason and Jayden were locked out on day 60). Only 60 days without any use ends it.
  const patch: Record<string, string> = { last_used_at: new Date().toISOString() };
  if (Date.parse(dev.expires_at) - Date.now() < DEVICE_TTL_MS - 24 * 3600_000) {
    patch.expires_at = new Date(Date.now() + DEVICE_TTL_MS).toISOString();
  }
  await admin.from('client_device_tokens').update(patch).eq('id', dev.id);
  return { ok: true, storageKey };
}
async function sha256(s: string): Promise<string> {
  const buf = new TextEncoder().encode(s);
  const dig = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(dig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ── G4: structured error telemetry ────────────────────────────────────────
// Logs to Supabase function console (viewable in dashboard). Does not log
// raw tokens, passwords, photo payloads, or personal data.
function logEfError(op: string, clientKey: string | null, code: string, detail: string) {
  console.error(JSON.stringify({
    tag: 'EF_ERROR',
    ts:  new Date().toISOString(),
    op,
    client: clientKey,
    code,
    detail: detail.slice(0, 200),
  }));
}

// ── INTAKE BASELINE PHOTOS — shared constants + helpers ────────────────────
// The client-photos bucket is PRIVATE. Nothing in this file may call
// getPublicUrl(); every browser-visible URL is a short-lived signed URL
// minted by photosGet() behind the existing auth gate.
const PHOTO_BUCKET          = 'client-photos';
const SIGNED_URL_TTL_SEC    = 15 * 60;          // 15 minutes — see report
const PHOTO_VIEWS           = ['front', 'side', 'back'] as const;
const MAX_IMAGE_BYTES       = 3 * 1024 * 1024;  // per image, decoded
const MAX_TOTAL_IMAGE_BYTES = 9 * 1024 * 1024;  // per submission, decoded
const MAX_IMAGES            = 3;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Sniff = { ok: true; ext: string; mime: string } | { ok: false; reason: string };

// Magic-byte sniff on the DECODED bytes. The data: prefix and any
// caller-supplied mimeType are advisory only and are never trusted.
function sniffImage(b: Uint8Array): Sniff {
  if (b.length < 12) return { ok: false, reason: 'too_small' };
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) {
    // JPEG must also terminate with EOI, else it is truncated.
    if (!(b[b.length - 2] === 0xFF && b[b.length - 1] === 0xD9)) {
      return { ok: false, reason: 'truncated_jpeg' };
    }
    return { ok: true, ext: 'jpg', mime: 'image/jpeg' };
  }
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47 &&
      b[4] === 0x0D && b[5] === 0x0A && b[6] === 0x1A && b[7] === 0x0A) {
    return { ok: true, ext: 'png', mime: 'image/png' };
  }
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return { ok: true, ext: 'webp', mime: 'image/webp' };
  }
  return { ok: false, reason: 'unsupported_image_type' };
}

type Decoded = { ok: true; bytes: Uint8Array; ext: string; mime: string }
             | { ok: false; reason: string };

// Accepts only a well-formed data:image/...;base64,... URL and returns
// validated bytes. Rejects malformed base64, zero-byte payloads, oversized
// payloads (before allocation) and anything that is not a real image.
function decodeImageDataUrl(raw: unknown): Decoded {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return { ok: false, reason: 'empty' };
  const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(s);
  if (!m) return { ok: false, reason: 'not_an_image_data_url' };
  const b64 = m[1].replace(/\s+/g, '');
  if (!b64) return { ok: false, reason: 'empty' };
  // Cheap size gate before we allocate anything.
  if (b64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 8) {
    return { ok: false, reason: 'too_large' };
  }
  if (b64.length % 4 !== 0) return { ok: false, reason: 'bad_base64' };
  let bin: string;
  try { bin = atob(b64); } catch { return { ok: false, reason: 'bad_base64' }; }
  if (bin.length === 0)              return { ok: false, reason: 'zero_bytes' };
  if (bin.length > MAX_IMAGE_BYTES)  return { ok: false, reason: 'too_large' };
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  const sn = sniffImage(bytes);
  if (!sn.ok) return { ok: false, reason: sn.reason };
  return { ok: true, bytes, ext: sn.ext, mime: sn.mime };
}

async function sha256Bytes(b: Uint8Array): Promise<string> {
  const dig = await crypto.subtle.digest('SHA-256', b);
  return Array.from(new Uint8Array(dig)).map(x => x.toString(16).padStart(2, '0')).join('');
}

// ── router entry ───────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  if (req.method === 'GET') {
    const url = new URL(req.url);
    const t = url.searchParams.get('type');
    if (t === 'ping') return json({ ok: true, v: 'supabase-edge-v1' });

    // G2: Authenticated client cloud-restore endpoint.
    // Client shells call GET ?type=dashboard&client=<key>&token=<token>
    // to rebuild localStorage after iOS purge or fresh install.
    if (t === 'dashboard') {
      const clientKey = (url.searchParams.get('client') ?? '').toLowerCase();
      const token     = url.searchParams.get('token') ?? '';
      if (!clientKey || !token) return json({ ok: false, error: 'unauthorized' }, 401);
      const v = await verifyClientToken(token, clientKey);
      if (!v.ok) return json({ ok: false, error: v.reason ?? 'unauthorized' }, 401);
      return clientRestoreGet(clientKey);
    }

    // G1: Authenticated override pull.
    // Client shells call GET ?client=<key>&token=<token> to receive coach-set overrides.
    // Returns HTTP 401 on auth failure so the client's `if (!resp.ok) throw` guard
    // fires — preventing an error response from being saved as overrides.
    if (url.searchParams.has('client')) {
      const clientKey = (url.searchParams.get('client') ?? '').toLowerCase();
      const token     = url.searchParams.get('token') ?? '';
      if (!token) return json({ ok: false, error: 'unauthorized' }, 401);
      const v = await verifyClientToken(token, clientKey);
      if (!v.ok) return json({ ok: false, error: v.reason ?? 'unauthorized' }, 401);
      const { data: client } = await admin.from('clients').select('id').eq('storage_key', clientKey).single();
      if (!client) return json({ ok: false, error: 'unknown_client' }, 404);
      const { data } = await admin.from('client_overrides')
        .select('key, value_text, value_number')
        .eq('client_id', client.id)
        .is('valid_to', null);
      const keyed: Record<string, any> = {};
      for (const row of (data ?? [])) {
        let v: any = row.value_number ?? row.value_text;
        // JSON.parse arrays/objects so getDayExercises() receives real arrays, not strings
        if (typeof v === 'string' && (v.startsWith('[') || v.startsWith('{'))) {
          try { v = JSON.parse(v); } catch { /* leave as string if malformed */ }
        }
        keyed[row.key] = v;
      }
      return json(keyed); // raw keyed object — no ok wrapper, matches what saveOverridesLocal expects
    }

    return err('post_only');
  }

  if (req.method !== 'POST') return err('method_not_allowed');
  // Newie payments REST hook (2026-11-27): third-party POST, authorised by the secret key in its URL (see NEWIE PAYMENTS V1).
  { const hu = new URL(req.url); if (hu.searchParams.get('type') === 'newieHook') { try { return await newieHook(req, hu); } catch (e) { logEfError('newieHook', null, 'internal_error', String(e)); return err('internal_error'); } } }

  let body: any;
  try { body = await req.json(); } catch { return err('bad_json'); }
  const type: string = body?.type || '';

  try {
    switch (type) {
      case 'ping':               return ok({ v: 'supabase-edge-v1' });
      case 'authCoach':          return authCoach(body);
      case 'authClient':         return authClient(body);
      case 'dashboard':          return dashboard(body);
      case 'coachWorkoutCompletions': return coachWorkoutCompletions(body);
      case 'rosterGet':          return rosterGet(body);
      case 'rosterPut':          return rosterPut(body);
      case 'checkinDraftsGet':   return checkinDraftsGet(body);
      case 'coachSettingsGet':   return coachSettingsGet(body);
      case 'coachSettingsPut':   return coachSettingsPut(body);
      case 'checkinDraftsPut':   return checkinDraftsPut(body);
      case 'checkinDraftMark':   return checkinDraftMark(body);
      case 'coachClientHistory': return coachClientHistory(body);
      case 'healthKeyIssue':     return healthKeyIssue(body);
      case 'healthStatus':       return healthStatus(body);
      case 'healthConsent':      return healthConsent(body);
      case 'healthLog':          return healthLog(body);
      case 'healthRevoke':       return healthRevoke(body);
      case 'healthGet':          return healthGet(body);
      case 'healthSelfStatus':   return healthSelfStatus(body);
      case 'clientWeekGet':      return clientWeekGet(body);
      case 'healthSelfConnect':  return healthSelfConnect(body);
      case 'healthSelfDisconnect': return healthSelfDisconnect(body);
      case 'registryGetPrivate': return registryGetPrivate(body);
      case 'clientCreate':       return clientCreate(body);
      case 'issueClientToken':   return issueClientToken(body);
      case 'setAccessStatus':    return setAccessStatus(body);
      case 'accountInviteCreate':  return accountInviteCreate(body);
      case 'accountList':          return accountList(body);
      case 'accountInviteInspect': return accountInviteInspect(body);
      case 'accountClaim':         return accountClaim(body);
      case 'accountSession':       return accountSession(body);
      case 'accountSignOut':       return accountSignOut(body);
      case 'accountSelfStatus':    return accountSelfStatus(body);
      case 'accountSelfSetup':     return accountSelfSetup(body);
      case 'accountLegacyAudit':   return accountLegacyAudit(body);
      case 'setClientProgram':   return setClientProgram(body);
      case 'clientProgram':      return clientProgram(body);
      case 'entitlementsGet':    return entitlementsGet(body);
      case 'entitlementGrant':   return entitlementGrant(body);
      case 'entitlementRevoke':  return entitlementRevoke(body);
      case 'coachReviewRequest': return coachReviewRequest(body);
      case 'provisionSelfGuidedClient': return provisionSelfGuidedClient(body);
      case 'weightLog':          return weightLog(body);
      case 'photosGet':          return photosGet(body);
      case 'overrideGet':        return overrideGet(body);
      case 'overridePut':        return overridePut(body);
      case 'weight':             return clientWrite('weight', body);
      case 'checkin':            return clientWrite('checkin', body);
      case 'meal':               return clientWrite('meal', body);
      case 'mealRemove':         return clientWrite('mealRemove', body);
      case 'foodLogGet':         return foodLogGet(body);
      case 'workout':            return clientWrite('workout', body);
      case 'workoutCorrect':     return clientWrite('workoutCorrect', body);
      case 'workoutComplete':       return workoutComplete(body);
      case 'workoutCompleteUndo':   return workoutCompleteUndo(body);
      case 'workoutCompletionsGet': return workoutCompletionsGet(body);
      case 'photoUpload':        return clientWrite('photoUpload', body);
      // Coach adds a client's photos (e.g. sent on WhatsApp). Same validated
      // write path as the client's own upload; only the coach may name the client.
      case 'coachPhotoUpload': {
        if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
        const ck = String(body?.client ?? '').toLowerCase();
        if (!/^[a-z0-9_-]{1,64}$/.test(ck)) return err('bad_client');
        return doWrite('photoUpload', { ...body, client: ck });
      }
      case 'intake':             return intakeSubmit(body);   // legacy alias — same safe handler
      case 'intakeSubmit':       return intakeSubmit(body);
      case 'intakeList':         return intakeList(body);
      case 'intakeGet':          return intakeGet(body);    // READ-ONLY: one intake, coaching fields only
      case 'intakePhotosGet':    return intakePhotosGet(body);   // READ-ONLY: one intake's baseline photos (signed URLs)
      case 'intakeLink':         return intakeLink(body);
      case 'intakePromote':      return intakePromote(body);
      case 'legacyQueueGet':     return legacyQueueGet(body);
      case 'legacyQueuePromote': return legacyQueuePromote(body);
      case 'legacyQueueReject':  return legacyQueueReject(body);
      case 'progressionCompute':   return progressionCompute(body);
      case 'progressionApply':     return progressionApply(body);
      case 'progressionHistory':   return progressionHistory(body);
      case 'testimonialLinkCreate': return testimonialLinkCreate(body);
      case 'testimonialFormGet':   return testimonialFormGet(body);
      case 'testimonialSubmit':    return testimonialSubmit(body);
      case 'testimonialsGet':      return testimonialsGet(body);
      case 'coachPayments':        return coachPayments(body);
      case 'coachPaymentLink':     return coachPaymentLink(body);
      case 'coachPaymentsReprocess': return coachPaymentsReprocess(body);
      case 'coachMediaUploadUrl':  return coachMediaUploadUrl(body);   // COACH MEDIA (2026-11-27)
      case 'coachMediaCreate':     return coachMediaCreate(body);
      case 'coachMediaList':       return coachMediaList(body);
      case 'coachMediaDelete':     return coachMediaDelete(body);
      case 'clientMediaList':      return clientMediaList(body);
      case 'clientMediaSeen':      return clientMediaSeen(body);
      case 'communityFeed':        return communityFeed(body);       // COMMUNITY V1 (client): feed + leaderboard
      case 'communityJoin':        return communityJoin(body);
      case 'communityReact':       return communityReact(body);
      case 'communityComment':     return communityComment(body);
      case 'communityPost':        return communityPost(body);
      case 'communityDelete':      return communityDelete(body);
      case 'communityCoachGet':    return communityCoachGet(body);   // COMMUNITY V1 (coach token only)
      case 'communityCoachPost':   return communityCoachPost(body);
      case 'communityCoachComment': return communityCoachComment(body);
      case 'communityModDelete':   return communityModDelete(body);
      case 'communitySettingsPut': return communitySettingsPut(body);
      case 'communityPin':         return communityPin(body);          // COMMUNITY EXTRAS (2026-12-09): coach token
      case 'communityMemberSet':   return communityMemberSet(body);
      case 'communityReviewMark':  return communityReviewMark(body);
      case 'habitsGet':          return habitsGet(body);        // HABITS (2026-11-27): client, own key only
      case 'habitTick':          return habitTick(body);        // HABITS: client tick/untick, own key only
      case 'habitsCoachGet':     return habitsCoachGet(body);
      case 'surveyAnswer':       return surveyAnswer(body);     // CLIENT SURVEY (2026-12-09): client, own key only
      case 'surveyCoachGet':     return surveyCoachGet(body);   // coach token
      case 'surveyCoachSet':     return surveyCoachSet(body);
      case 'coachClientPreview': return coachClientPreview(body);   // COACH PREVIEW (2026-12-06): coach token, read only
      case 'habitsCoachSet':     return habitsCoachSet(body);
      case 'goalCoachSet':       return goalCoachSet(body);
      case 'habitScoresGet':     return habitScoresGet(body);
      case 'checkinWeekGet':     return checkinWeekGet(body);
      case 'coachScorecard': return coachScorecard(body);
      default: return err('unknown_type');
    }
  } catch (e) {
    const clientKey = body?.storageKey ?? body?.client ?? null;
    logEfError(type, clientKey, 'internal_error', String(e));
    return err('internal_error', { detail: String(e).slice(0, 300) });
  }
});

// ══════════════════════════════════════════════════════════════════════════
// Endpoint implementations
// ══════════════════════════════════════════════════════════════════════════

async function authCoach(body: any) {
  const pw = body?.password || '';
  // Same interface as Apps Script — coach POSTs password, backend returns token.
  // Token here IS the hash (coach dashboard already treats it as opaque).
  const hash = await sha256(pw);
  if (hash !== COACH_PASSWORD_HASH) return err('bad_password');
  return ok({ coachToken: hash });
}

async function authClient(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const { data } = await admin.from('client_sessions').select('access_status').eq('storage_key', body.storageKey).single();
  return ok({ storageKey: body.storageKey, accessStatus: data?.access_status ?? 'active' });
}

// ══════════════════════════════════════════════════════════════════════════
// COACH-WORKOUT-VIEW-V1 — read-only coach view of workout_completions.
//
//   coachWorkoutCompletions  { coachToken, storageKey?, includeInternal? }
//
// Coach token only (same gate as `dashboard`). SELECTs workout_completions and
// clients — never writes, never touches exercise logs, programmes or push.
// A completion means ONLY "the client pressed Finish Workout and the server
// accepted it". Absence of completions is reported as absence (zero counts,
// latest=null) — never as missed, behind, non-compliant or inactive. No
// adherence %, no mandatory-sessions-remaining, no programme-week or weekday
// assumptions. Weeks are the client's local CALENDAR weeks (Monday–Sunday),
// grouped on each completion's own local_date.
// ══════════════════════════════════════════════════════════════════════════
const CWV_HISTORY_DAYS = 120;
const CWV_HISTORY_MAX = 60;
const CWV_DEFAULT_TZ = 'Australia/Sydney';
const CWV_COLS = 'client_id, completion_ref, phase_key, day_index, day_label, session_kind, exercises_prescribed, exercises_logged, sets_logged, completed_at, recorded_at, local_date, timezone, status, revoked_at, revoked_by';

function cwvLocalDate(ms: number, tz: string): string {
  let zone = tz;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = CWV_DEFAULT_TZ; }
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function cwvAddDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** Monday of the calendar week containing `date` (YYYY-MM-DD). */
function cwvWeekStart(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();     // 0 = Sunday
  return cwvAddDays(date, -((dow + 6) % 7));
}
/** 'none' | 'partial' | 'all' | 'unknown' — from the counts recorded at the tap. */
function cwvLogged(r: any): string {
  const p = r.exercises_prescribed, l = r.exercises_logged;
  if (typeof l !== 'number' || typeof p !== 'number' || p <= 0) return 'unknown';
  if (l <= 0) return 'none';
  return l >= p ? 'all' : 'partial';
}
function cwvEvent(r: any) {
  return {
    ref: r.completion_ref, status: r.status, completedAt: r.completed_at, recordedAt: r.recorded_at,
    localDate: r.local_date, timezone: r.timezone ?? null, phase: r.phase_key, dayIdx: r.day_index,
    dayLabel: r.day_label, sessionKind: r.session_kind,
    exercisesPrescribed: r.exercises_prescribed ?? null, exercisesLogged: r.exercises_logged ?? null,
    setsLogged: r.sets_logged ?? null, logged: cwvLogged(r),
    revokedAt: r.revoked_at ?? null, revokedBy: r.revoked_by ?? null,
  };
}
function cwvValidTz(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
/**
 * Pure. rows = workout_completions rows of ONE client. The "current" week is the
 * calendar week containing today in the client's timezone, by precedence:
 *   1. the client's stored timezone (push_preferences.timezone — the only
 *      per-client timezone in the data model, saved at notification opt-in);
 *   2. the timezone of their most recent completion;
 *   3. Australia/Sydney.
 * Counts include only ACTIVE (status 'completed') events; revoked are counted
 * separately and stay visible in the history, marked.
 */
function cwvSummarize(rows: any[], nowMs: number, storedTz?: string | null) {
  const sorted = rows.slice().sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at));
  const fromRow = sorted.find((r) => cwvValidTz(r.timezone))?.timezone;
  const tz = cwvValidTz(storedTz) ? storedTz : (fromRow || CWV_DEFAULT_TZ);
  const timezoneSource = cwvValidTz(storedTz) ? 'client_setting' : fromRow ? 'latest_completion' : 'default';
  const today = cwvLocalDate(nowMs, tz);
  const curStart = cwvWeekStart(today), prevStart = cwvAddDays(curStart, -7);
  const curEnd = cwvAddDays(curStart, 6), prevEnd = cwvAddDays(prevStart, 6);
  const active = sorted.filter((r) => r.status === 'completed');
  const inRange = (r: any, a: string, b: string) => String(r.local_date) >= a && String(r.local_date) <= b;
  return {
    timezone: tz, timezoneSource,
    latest: active.length ? cwvEvent(active[0]) : null,
    thisWeek: { from: curStart, to: curEnd, completed: active.filter((r) => inRange(r, curStart, curEnd)).length },
    previousWeek: { from: prevStart, to: prevEnd, completed: active.filter((r) => inRange(r, prevStart, prevEnd)).length },
    totals: { completed: active.length, revoked: sorted.length - active.length, windowDays: CWV_HISTORY_DAYS },
    history: sorted.slice(0, CWV_HISTORY_MAX).map(cwvEvent),
  };
}

async function coachWorkoutCompletions(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const showInternal = body?.includeInternal === true;
  const only = body?.storageKey == null ? null : String(body.storageKey).toLowerCase();
  const { data: clientRows, error: cErr } = await admin.from('clients').select('id, storage_key, display_name, is_internal');
  if (cErr) { logEfError('coachWorkoutCompletions', null, 'clients_read_failed', cErr.message); return err('db_error'); }
  const clients = (clientRows ?? []).filter((c: any) => (showInternal || c.is_internal !== true) && (!only || c.storage_key === only));
  const since = new Date(Date.now() - CWV_HISTORY_DAYS * 86400_000).toISOString();
  const { data: rows, error: wErr } = await admin.from('workout_completions').select(CWV_COLS)
    .gte('completed_at', since).order('completed_at', { ascending: false }).limit(5000);
  if (wErr) { logEfError('coachWorkoutCompletions', null, 'completions_read_failed', wErr.message); return err('db_error'); }
  // Stored client timezone (read-only: client_id + timezone only). Optional
  // enrichment — if it cannot be read, precedence simply falls through.
  const { data: prefRows, error: tErr } = await admin.from('push_preferences').select('client_id, timezone');
  if (tErr) logEfError('coachWorkoutCompletions', null, 'timezone_read_failed', tErr.message);
  const tzById = new Map<string, string>((prefRows ?? []).filter((p: any) => cwvValidTz(p.timezone)).map((p: any) => [p.client_id, p.timezone]));
  const byClient = new Map<string, any[]>();
  for (const r of rows ?? []) { if (!byClient.has(r.client_id)) byClient.set(r.client_id, []); byClient.get(r.client_id)!.push(r); }
  const nowMs = Date.now();
  const out: Record<string, unknown> = {};
  for (const c of clients) {
    out[c.storage_key] = { displayName: c.display_name ?? null, ...cwvSummarize(byClient.get(c.id) ?? [], nowMs, tzById.get(c.id) ?? null) };
  }
  return ok({ generatedAt: new Date(nowMs).toISOString(), windowDays: CWV_HISTORY_DAYS, clients: out });
}
// ═══════════════════════════════════════ END COACH-WORKOUT-VIEW-V1

// ══════════════════════════════════════════════════════════════════════════
// CLIENT-ACCOUNTS-V1 — individual email + password logins, invitation-only
// ══════════════════════════════════════════════════════════════════════════
// Omar issues a single-use link FOR A SPECIFIC CLIENT from his dashboard and
// sends it himself (no email is sent by LOCKED IN). The client opens it on the
// shared login page, chooses an email + password, and the account (Supabase
// Auth) is linked to that client's existing profile — never guessed.
// After every login the page exchanges the Supabase session for a per-device
// access key (client_device_tokens), which the client token check accepts
// exactly like the legacy link token, so every existing client page works unchanged.
// Only sha256 hashes of invite tokens and device keys are ever stored.
const ACCOUNT_APP_URL = 'https://omarsoubra.github.io/DASHBOARD/login/';
const INVITE_TTL_MS = { invite: 7 * 24 * 3600_000, reset: 24 * 3600_000 } as const;
const DEVICE_TTL_MS = 60 * 24 * 3600_000;
const MAX_ACTIVE_DEVICES = 10;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;

function randomToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== 'string') return 'password_required';
  if (pw.length < 8) return 'password_too_short';
  if (pw.length > 72) return 'password_too_long';
  if (/^(.)\1*$/.test(pw)) return 'password_too_weak';
  return null;
}

/** Client row + its profile's linked auth account (null when not yet claimed). */
async function accountTarget(storageKey: string) {
  const { data: c } = await admin.from('clients')
    .select('id, storage_key, display_name, profile_id, program_url').eq('storage_key', storageKey).maybeSingle();
  if (!c?.id) return null;
  const { data: p } = await admin.from('profiles').select('id, auth_user_id, email').eq('id', c.profile_id).maybeSingle();
  const { data: s } = await admin.from('client_sessions').select('access_status').eq('storage_key', storageKey).maybeSingle();
  return { client: c, profile: p ?? null, accessStatus: s ? String(s.access_status ?? 'active') : 'none' };
}

async function openInvite(token: unknown) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return { error: 'invite_invalid' as const };
  const { data: inv } = await admin.from('client_invites')
    .select('id, client_id, storage_key, purpose, expires_at, used_at, revoked_at')
    .eq('token_hash', await sha256(token)).maybeSingle();
  if (!inv) return { error: 'invite_invalid' as const };
  if (inv.used_at) return { error: 'invite_used' as const };
  if (inv.revoked_at) return { error: 'invite_replaced' as const };
  if (!(Date.parse(inv.expires_at) > Date.now())) return { error: 'invite_expired' as const };
  return { inv };
}

// coach: issue (or re-issue) a link. A new link revokes the previous open one.
async function accountInviteCreate(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  const purpose = body?.purpose === 'reset' ? 'reset' : 'invite';
  const t = await accountTarget(storageKey);
  if (!t) return err('unknown_client');
  if (t.accessStatus === 'revoked' || t.accessStatus === 'suspended') return err('access_not_active');
  if (purpose === 'invite' && t.profile?.auth_user_id) return err('account_exists');
  if (purpose === 'reset' && !t.profile?.auth_user_id) return err('no_account');
  const nowIso = new Date().toISOString();
  await admin.from('client_invites').update({ revoked_at: nowIso })
    .eq('client_id', t.client.id).eq('purpose', purpose).is('used_at', null).is('revoked_at', null);
  const token = randomToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS[purpose]).toISOString();
  const { error } = await admin.from('client_invites').insert({
    client_id: t.client.id, storage_key: storageKey, purpose, token_hash: await sha256(token), expires_at: expiresAt,
  });
  if (error) { logEfError('accountInviteCreate', storageKey, 'insert_failed', error.message); return err('write_failed'); }
  // The token rides in the URL FRAGMENT: never sent to any server, never in access logs.
  return ok({ storageKey, purpose, expiresAt, link: `${ACCOUNT_APP_URL}#${purpose}=${token}` });
}

// coach: account / invite / device status for every client (no secrets).
async function accountList(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const [{ data: clients }, { data: profiles }, { data: invites }, { data: devices }, { data: sessions }] = await Promise.all([
    admin.from('clients').select('id, storage_key, display_name, profile_id, is_internal'),
    admin.from('profiles').select('id, auth_user_id, email'),
    admin.from('client_invites').select('client_id, purpose, created_at, expires_at, used_at, revoked_at').order('created_at', { ascending: false }),
    admin.from('client_device_tokens').select('client_id, created_at, last_used_at, revoked_at, expires_at'),
    admin.from('client_sessions').select('storage_key, access_status'),
  ]);
  const prof = new Map((profiles ?? []).map((p: any) => [p.id, p]));
  const access = new Map((sessions ?? []).map((s: any) => [s.storage_key, String(s.access_status ?? 'active')]));
  const nowMs = Date.now();
  const rows = (clients ?? []).map((c: any) => {
    const p: any = prof.get(c.profile_id) ?? {};
    const inv: any = (invites ?? []).find((i: any) => i.client_id === c.id);
    const inviteStatus = !inv ? 'none' : inv.used_at ? 'accepted' : inv.revoked_at ? 'replaced'
      : Date.parse(inv.expires_at) > nowMs ? 'pending' : 'expired';
    const devs = (devices ?? []).filter((d: any) => d.client_id === c.id);
    const active = devs.filter((d: any) => !d.revoked_at && Date.parse(d.expires_at) > nowMs);
    const seen = devs.map((d: any) => d.last_used_at ?? d.created_at).filter(Boolean).sort().pop() ?? null;
    return {
      storageKey: c.storage_key, name: c.display_name ?? null, internal: !!c.is_internal,
      account: p.auth_user_id ? 'active' : 'none', email: p.auth_user_id ? (p.email ?? null) : null,
      accessStatus: access.get(c.storage_key) ?? 'none',
      invite: { status: inviteStatus, purpose: inv?.purpose ?? null, expiresAt: inv?.expires_at ?? null },
      activeDevices: active.length, lastSeen: seen,
    };
  });
  return ok({ clients: rows });
}

// public: what does this link do? (name only — nothing sensitive)
async function accountInviteInspect(body: any) {
  const o = await openInvite(body?.token);
  if ('error' in o) return err(o.error);
  const { data: c } = await admin.from('clients').select('display_name').eq('id', o.inv.client_id).maybeSingle();
  const first = String(c?.display_name ?? '').trim().split(/\s+/)[0] || null;
  return ok({ purpose: o.inv.purpose, firstName: first, expiresAt: o.inv.expires_at });
}

// public: accept an invite (create the account) or a reset link (new password).
async function accountClaim(body: any) {
  const o = await openInvite(body?.token);
  if ('error' in o) return err(o.error);
  const pwErr = passwordProblem(body?.password);
  if (pwErr) return err(pwErr);
  const t = await accountTarget(o.inv.storage_key);
  if (!t || !t.profile) return err('unknown_client');
  if (t.accessStatus === 'revoked' || t.accessStatus === 'suspended') return err('access_not_active');
  // Claim the link FIRST (single use even under a double tap / race).
  const nowIso = new Date().toISOString();
  const { data: took } = await admin.from('client_invites').update({ used_at: nowIso })
    .eq('id', o.inv.id).is('used_at', null).is('revoked_at', null).select('id');
  if (!(took ?? []).length) return err('invite_used');
  const release = () => admin.from('client_invites').update({ used_at: null }).eq('id', o.inv.id);

  if (o.inv.purpose === 'invite') {
    const email = String(body?.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) { await release(); return err('bad_email'); }
    if (t.profile.auth_user_id) { await release(); return err('account_exists'); }
    const { data: created, error: cErr } = await admin.auth.admin.createUser({
      email, password: body.password, email_confirm: true, app_metadata: { storage_key: t.client.storage_key },
    });
    if (cErr || !created?.user?.id) {
      await release();
      return err(/already|registered|exists/i.test(cErr?.message ?? '') ? 'email_in_use' : 'account_create_failed');
    }
    const { data: linked, error: lErr } = await admin.from('profiles')
      .update({ auth_user_id: created.user.id, email, updated_at: nowIso })
      .eq('id', t.profile.id).is('auth_user_id', null).select('id');
    if (lErr || !(linked ?? []).length) {
      await admin.auth.admin.deleteUser(created.user.id);       // never leave an orphan login
      await release();
      return err('account_exists');
    }
    if (t.accessStatus === 'none') {                            // device keys need an access row
      const salt = randomToken();
      await admin.from('client_sessions').insert({
        client_id: t.client.id, storage_key: t.client.storage_key, token_hash: await sha256(randomToken() + salt),
        salt, access_status: 'active', rotation_count: 0,
      });
    }
    return ok({ purpose: 'invite', email });
  }
  // reset
  if (!t.profile.auth_user_id) { await release(); return err('no_account'); }
  const { error: uErr } = await admin.auth.admin.updateUserById(t.profile.auth_user_id, { password: body.password });
  if (uErr) { await release(); return err('password_update_failed'); }
  await admin.from('client_device_tokens').update({ revoked_at: nowIso, revoked_reason: 'password_reset' })
    .eq('client_id', t.client.id).is('revoked_at', null);
  return ok({ purpose: 'reset', email: t.profile.email ?? null });
}

// client: exchange a Supabase session (access token) for a per-device key.
async function accountSession(body: any) {
  const jwt = typeof body?.accessToken === 'string' ? body.accessToken : '';
  if (!jwt || jwt.length > 4096) return err('unauthorized');
  const { data: u, error } = await admin.auth.getUser(jwt);
  if (error || !u?.user?.id) return err('session_invalid');
  const { data: p } = await admin.from('profiles').select('id').eq('auth_user_id', u.user.id).maybeSingle();
  if (!p?.id) return err('no_client_for_account');
  const { data: c } = await admin.from('clients').select('id, storage_key, display_name, program_url').eq('profile_id', p.id).maybeSingle();
  if (!c?.id) return err('no_client_for_account');
  const t = await accountTarget(c.storage_key);
  if (!t || t.accessStatus !== 'active') return err('access_not_active');
  const nowMs = Date.now();
  const { data: live } = await admin.from('client_device_tokens').select('id, created_at')
    .eq('client_id', c.id).is('revoked_at', null).order('created_at', { ascending: true });
  const extra = (live ?? []).length - (MAX_ACTIVE_DEVICES - 1);
  if (extra > 0) {
    await admin.from('client_device_tokens').update({ revoked_at: new Date(nowMs).toISOString(), revoked_reason: 'superseded' })
      .in('id', (live ?? []).slice(0, extra).map((d: any) => d.id));
  }
  const deviceToken = randomToken();
  const label = String(body?.deviceLabel ?? '').slice(0, 80) || null;
  const { error: iErr } = await admin.from('client_device_tokens').insert({
    client_id: c.id, storage_key: c.storage_key, auth_user_id: u.user.id, token_hash: await sha256(deviceToken),
    device_label: label, expires_at: new Date(nowMs + DEVICE_TTL_MS).toISOString(),
  });
  if (iErr) { logEfError('accountSession', c.storage_key, 'insert_failed', iErr.message); return err('write_failed'); }
  const first = String(c.display_name ?? '').trim().split(/\s+/)[0] || null;
  return ok({ storageKey: c.storage_key, deviceToken, firstName: first, pagePath: `clients/${c.storage_key}/` });
}

// client: log this device out (revokes its key). Always ok — never reveals key validity.
async function accountSignOut(body: any) {
  const token = typeof body?.token === 'string' ? body.token : '';
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  if (token && storageKey) {
    await admin.from('client_device_tokens').update({ revoked_at: new Date().toISOString(), revoked_reason: 'logout' })
      .eq('token_hash', await sha256(token)).eq('storage_key', storageKey).is('revoked_at', null);
  }
  return ok({});
}

// ══════════════════════════════════════════════════════════════════════════
// IN-APP LOGIN SETUP (Omar 2026-10-15). A client already signed in to their own
// app on their own phone sets an email + password there — no invite link.
//
// Identity is the phone's existing access key (verifyClientToken). One extra
// rule: a key that appears in the client's PUBLIC page source (the old
// CLIENT_TOKEN_LEGACY fallback on older shells) proves nothing, so such a key
// may never create a login — that client gets a personal invite link instead
// (needs_invite). If the public page cannot be read the answer is the same:
// fail closed. Nothing here changes the existing key; the app keeps working.
// ══════════════════════════════════════════════════════════════════════════
const PUBLIC_PAGE_BASE = 'https://omarsoubra.github.io/DASHBOARD/clients/';

/** true = this key is visible in the client's public page (or the page can't be checked). */
async function keyIsPublic(storageKey: string, token: string): Promise<boolean> {
  if (!/^[a-z0-9_]{2,40}$/.test(storageKey)) return true;
  try {
    const r = await fetch(`${PUBLIC_PAGE_BASE}${storageKey}/?v=${Date.now()}`, { redirect: 'error', cache: 'no-store' });
    if (!r.ok) return true;
    return (await r.text()).includes(token);
  } catch { return true; }
}

// client: may this phone set up a login in the app?
async function accountSelfStatus(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(body.storageKey).toLowerCase();
  const t = await accountTarget(key);
  if (!t || !t.profile) return ok({ account: 'none', canSetup: false });
  if (t.profile.auth_user_id) return ok({ account: 'active', canSetup: false });
  return ok({ account: 'none', canSetup: !(await keyIsPublic(key, String(body.token))) });
}

// client: create the login for the client this phone is already signed in as.
async function accountSelfSetup(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(body.storageKey).toLowerCase();
  const email = String(body?.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return err('bad_email');
  const pwErr = passwordProblem(body?.password);
  if (pwErr) return err(pwErr);
  const t = await accountTarget(key);
  if (!t || !t.profile) return err('unknown_client');
  if (t.accessStatus === 'revoked' || t.accessStatus === 'suspended') return err('access_not_active');
  if (t.profile.auth_user_id) return err('account_exists');
  if (await keyIsPublic(key, String(body.token))) return err('needs_invite');
  const nowIso = new Date().toISOString();
  const { data: created, error: cErr } = await admin.auth.admin.createUser({
    email, password: body.password, email_confirm: true, app_metadata: { storage_key: key },
  });
  if (cErr || !created?.user?.id) return err(/already|registered|exists/i.test(cErr?.message ?? '') ? 'email_in_use' : 'account_create_failed');
  const { data: linked, error: lErr } = await admin.from('profiles')
    .update({ auth_user_id: created.user.id, email, updated_at: nowIso })
    .eq('id', t.profile.id).is('auth_user_id', null).select('id');
  if (lErr || !(linked ?? []).length) {
    await admin.auth.admin.deleteUser(created.user.id);         // never leave an orphan login (double tap / race)
    return err('account_exists');
  }
  return ok({ email });
}

// coach: who can set up in the app, and who needs a personal invite link?
// Returns booleans and dates only — never a key, hash or salt.
async function accountLegacyAudit(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const [{ data: clients }, { data: profiles }, { data: sessions }, { data: queue }] = await Promise.all([
    admin.from('clients').select('id, storage_key, display_name, profile_id, is_internal'),
    admin.from('profiles').select('id, auth_user_id'),
    admin.from('client_sessions').select('storage_key, token_hash, salt, access_status'),
    admin.from('legacy_intake_queue').select('client_key, received_at, reason').eq('status', 'pending'),
  ]);
  const prof = new Map((profiles ?? []).map((p: any) => [p.id, p]));
  const sess = new Map((sessions ?? []).map((x: any) => [x.storage_key, x]));
  const rows = await Promise.all((clients ?? []).filter((c: any) => !c.is_internal).map(async (c: any) => {
    const sx: any = sess.get(c.storage_key);
    let publishedKey = false, publishedKeyWorks = false, pageReadable = true;
    try {
      const r = await fetch(`${PUBLIC_PAGE_BASE}${c.storage_key}/?v=${Date.now()}`, { redirect: 'error', cache: 'no-store' });
      if (!r.ok) pageReadable = false;
      else {
        const m = /CLIENT_TOKEN_LEGACY\s*=\s*['"]([^'"]{16,200})['"]/.exec(await r.text());
        if (m) {
          publishedKey = true;
          publishedKeyWorks = !!sx && (await sha256(m[1] + (sx.salt ?? ''))) === sx.token_hash;
        }
      }
    } catch { pageReadable = false; }
    const q = (queue ?? []).filter((x: any) => String(x.client_key ?? '').toLowerCase() === c.storage_key);
    return {
      storageKey: c.storage_key, name: c.display_name ?? null,
      account: (prof.get(c.profile_id) as any)?.auth_user_id ? 'active' : 'none',
      accessStatus: sx ? String(sx.access_status ?? 'active') : 'none',
      pageReadable, publishedKey, publishedKeyWorks,
      tokenlessAttempts: q.length, lastTokenlessAt: q.map((x: any) => x.received_at).sort().pop() ?? null,
    };
  }));
  return ok({ clients: rows });
}
// ═══════════════════════════════════════ END CLIENT-ACCOUNTS-V1

// Reads every row of a query in 1,000-row pages (PostgREST returns at most 1,000 per request). `build` must return a
// fresh, ORDERED query each call. Stops at 50 pages so a runaway table can't hang the request.
async function pagedRows(build: () => any, page = 1000): Promise<{ data: any[] | null; error: any }> {
  const out: any[] = [];
  for (let from = 0; from < 50 * page; from += page) {
    const { data, error } = await build().range(from, from + page - 1);
    if (error) return { data: out.length ? out : null, error };
    out.push(...(data ?? []));
    if (!data || data.length < page) break;
  }
  return { data: out, error: null };
}

async function dashboard(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const ninetyAgo = new Date(Date.now() - 90 * 86400_000).toISOString();
  const weekAgo   = new Date(Date.now() -  7 * 86400_000).toISOString();
  const todayStr  = new Date().toISOString().slice(0, 10);
  // Internal/test accounts (sg_canary) are excluded from the numbers Omar
  // reads as his business. Pass includeInternal:true to see them deliberately.
  const showInternal = body?.includeInternal === true;
  // Every 90-day read is paged oldest-first (Omar 2026-11-04): one unpaged select stops at PostgREST's 1,000-row cap,
  // so once the fleet passed 1,000 meal / workout rows the NEWEST logs were silently dropped and active clients looked
  // quiet (latestWorkoutTs weeks stale for 24 clients). Oldest-first keeps the slice(-N) "most recent" lists below.
  const [{ data: clientsAll }, { data: weights }, { data: checkins }, { data: meals }, { data: workouts }] = await Promise.all([
    admin.from('clients').select('id, storage_key, is_internal'),
    pagedRows(() => admin.from('weight_logs').select('client_key, logged_at, weight_kg').gte('logged_at', ninetyAgo).order('logged_at', { ascending: true })),
    pagedRows(() => admin.from('check_ins').select('client_key, submitted_at, week_number, weight_kg, energy_1to10, sleep_hours, stress_1to10, diet_adherence_1to10, training_adherence_1to10, notes').gte('submitted_at', ninetyAgo).order('submitted_at', { ascending: true })),
    pagedRows(() => admin.from('meal_logs').select('client_id, logged_at, meal_name, kcal, protein_g, carbs_g, fat_g').gte('logged_at', ninetyAgo).order('logged_at', { ascending: true }).order('id', { ascending: true })),
    pagedRows(() => admin.from('workout_log_entries').select('client_key, logged_at, exercise_name, prescribed_exercise_name, weight, sets_done, reps_done, rpe, phase_key, day_index').gte('logged_at', ninetyAgo).order('logged_at', { ascending: true }).order('id', { ascending: true })),
  ]);
  const allRows = clientsAll ?? [];
  const hidden = new Set(allRows.filter((c: any) => c.is_internal === true).map((c: any) => c.storage_key));
  // Hide ONLY internal accounts. An unknown log key (a legacy or orphaned row)
  // still surfaces exactly as it did before, so nothing Omar could previously
  // see disappears; only the empty-key phantom is dropped.
  const visible = (key: string | undefined | null) =>
    !!key && (showInternal || !hidden.has(key));
  const clients = allRows.filter((c: any) => visible(c.storage_key));
  const emptyStats = () => ({
    latestWeight: null, latestWeightTs: null, weightHistory: [],
    latestWorkoutTs: null, workoutsThisWeek: 0,
    latestMealTs: null, mealsToday: 0,
    latestCheckinTs: null, recentMeals: [], recentWorkouts: [], recentCheckIns: [],
  });
  const per: Record<string, any> = {};
  // Rows for a hidden or unknown key accumulate into a throwaway that is never
  // returned, so no caller sees them and no phantom key appears.
  const ensure = (key: string) => visible(key) ? (per[key] ??= emptyStats()) : emptyStats();
  // Build client_id → storage_key map for meal_logs (no client_key column on
  // meal_logs). Built from ALL rows so a hidden client's meals resolve to its
  // real key and are then dropped by visible(), rather than becoming a phantom.
  const keyById: Record<string, string> = Object.fromEntries(allRows.map((c: any) => [c.id, c.storage_key]));
  clients.forEach((c: any) => ensure(c.storage_key));
  (weights ?? []).forEach(r => {
    const p = ensure(r.client_key);
    p.weightHistory.push({ ts: r.logged_at, kg: r.weight_kg });
    if (!p.latestWeightTs || r.logged_at > p.latestWeightTs) { p.latestWeightTs = r.logged_at; p.latestWeight = r.weight_kg; }
  });
  (checkins ?? []).forEach(r => {
    const p = ensure(r.client_key);
    p.recentCheckIns.push({
      timestamp: r.submitted_at, week: r.week_number, weightKg: r.weight_kg,
      energy1to10: r.energy_1to10, sleepHours: r.sleep_hours, stress1to10: r.stress_1to10,
      dietAdherence1to10: r.diet_adherence_1to10, trainingAdherence1to10: r.training_adherence_1to10,
      notes: r.notes,
    });
    if (!p.latestCheckinTs || r.submitted_at > p.latestCheckinTs) p.latestCheckinTs = r.submitted_at;
  });
  (meals ?? []).forEach(r => {
    const key = keyById[r.client_id] ?? '';
    if (!key) return;
    const p = ensure(key);
    // FOOD-LOG (Omar 2026-11-19): food a client logs on top of the plan ("Extra: ...") is activity, but it is not a plan
    // meal, so it stays out of the meal lists and counts. The coach reads it through foodLogGet.
    if (String(r.meal_name ?? '').startsWith('Extra: ')) {
      if (!p.latestMealTs || r.logged_at > p.latestMealTs) p.latestMealTs = r.logged_at;
      p.extraFoods7d = (p.extraFoods7d ?? 0) + (r.logged_at >= weekAgo ? 1 : 0);
      return;
    }
    p.recentMeals.push({ timestamp: r.logged_at, name: r.meal_name, cal: r.kcal, p: r.protein_g, c: r.carbs_g, f: r.fat_g });
    if (!p.latestMealTs || r.logged_at > p.latestMealTs) p.latestMealTs = r.logged_at;
    if (r.logged_at.slice(0, 10) === todayStr) p.mealsToday++;
  });
  (workouts ?? []).forEach(r => {
    const p = ensure(r.client_key);
    p.recentWorkouts.push({
      timestamp:    r.logged_at,
      exerciseName: r.exercise_name,
      prescribedExerciseName: r.prescribed_exercise_name ?? null,   // SUBSTITUTION-V1
      weightActual: r.weight,
      setsActual:   r.sets_done,
      repsActual:   r.reps_done,
      rpeActual:    r.rpe ?? '',
      phase:        r.phase_key ?? null,
      dayIdx:       r.day_index ?? null,
    });
    if (!p.latestWorkoutTs || r.logged_at > p.latestWorkoutTs) p.latestWorkoutTs = r.logged_at;
    if (r.logged_at >= weekAgo) p.workoutsThisWeek++;
  });
  Object.values(per).forEach((p: any) => {
    p.recentCheckIns  = p.recentCheckIns.slice(-12);
    p.recentMeals     = p.recentMeals.slice(-15);
    p.recentWorkouts  = p.recentWorkouts.slice(-10);
  });
  return ok({ dashboard: per });
}

// ── FOOD LOG, COACH VIEW (Omar 2026-11-19) ────────────────────────────────────────────────────────────────────────────
// What a client actually ate: the plan meals they ticked and the food they logged on top ("Extra: ..."), grouped by
// Sydney day. Coach-only, read-only. meal_logs is append-only for plan meals: an undo is an empty 0-kcal marker that
// does not say which meal it takes back, so it cancels the plan meal ticked just before it that day (the usual
// mis-tap), and a meal ticked twice in a day counts once (the later tick).
const EXTRA_FOOD_PREFIX = 'Extra: ';
function isExtraFood(name: unknown): boolean { return String(name ?? '').startsWith(EXTRA_FOOD_PREFIX); }
function foodLogDays(rows: any[]): any[] {
  const n1 = (v: unknown) => Math.round((Number(v) || 0) * 10) / 10;
  const by: Record<string, { plan: any[]; extra: any[] }> = {};
  for (const r of rows) {
    const d = sydneyDate(Date.parse(r.logged_at)), day = (by[d] ??= { plan: [], extra: [] });
    const name = String(r.meal_name ?? '');
    const item = { ts: r.logged_at, name, note: String(r.notes ?? ''), kcal: Math.round(Number(r.kcal) || 0), p: n1(r.protein_g), c: n1(r.carbs_g), f: n1(r.fat_g) };
    if (isExtraFood(name)) { day.extra.push({ ...item, name: name.slice(EXTRA_FOOD_PREFIX.length) }); continue; }
    if (!name.trim()) { day.plan.pop(); continue; }                          // undo marker
    const at = day.plan.findIndex((x) => x.name === name);
    if (at >= 0) day.plan.splice(at, 1);                                     // ticked again: the later tick stands
    day.plan.push(item);
  }
  return Object.keys(by).sort().map((d) => {
    const { plan, extra } = by[d], all = [...plan, ...extra];
    const sum = (k: string) => n1(all.reduce((a, x) => a + (Number(x[k]) || 0), 0));
    return { day: d, plan, extra, kcal: Math.round(sum('kcal')), p: sum('p'), c: sum('c'), f: sum('f'),
             planKcal: Math.round(plan.reduce((a, x) => a + x.kcal, 0)), extraKcal: Math.round(extra.reduce((a, x) => a + x.kcal, 0)) };
  }).filter((d) => d.plan.length || d.extra.length);
}
async function foodLogGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.client ?? body?.storageKey ?? '').toLowerCase();
  if (!CI_KEY_RE.test(key)) return err('bad_storageKey');
  const days = Math.min(120, Math.max(1, Math.floor(Number(body?.days) || 35)));
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', key).maybeSingle();
  if (!client?.id) return err('unknown_client');
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const { data, error } = await pagedRows(() => admin.from('meal_logs').select('logged_at, meal_name, notes, kcal, protein_g, carbs_g, fat_g')
    .eq('client_id', client.id).gte('logged_at', since).order('logged_at', { ascending: true }).order('id', { ascending: true }));
  if (error && !data) { logEfError('foodLogGet', key, 'read_failed', String(error?.message ?? error)); return err('read_failed'); }
  return ok({ storageKey: key, since, days: foodLogDays(data ?? []) });
}

async function rosterGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const { data } = await admin.from('roster_snapshots').select('*').order('snapshot_ts', { ascending: false }).limit(1).single();
  if (!data) return ok({ ts: 0, roster: [] });
  return ok({ ts: new Date(data.snapshot_ts).getTime(), roster: data.roster_json });
}

async function rosterPut(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const roster = body?.roster ?? [];
  await admin.from('roster_snapshots').insert({
    snapshot_ts: new Date(body?.ts ?? Date.now()).toISOString(),
    roster_json: roster,
    client_count: roster.length,
    author: 'coach',
  });
  return ok({ count: roster.length });
}

// ── CHECK-IN REPLY DRAFTS (Omar 2026-10-13) ───────────────────────────────────
// Agent-drafted replies to client check-ins, shown in the coach Check-ins panel.
// Coach-only on every path. Nothing is ever sent to a client from here: the
// coach copies the text himself; checkinDraftMark only records that he did.
const CI_KEY_RE = /^[a-z0-9_]{1,64}$/;
async function checkinDraftsGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const days = Math.min(Math.max(Number(body?.days) || 21, 1), 90);
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const { data, error } = await admin.from('checkin_drafts')
    .select('client_key, checkin_ts, action, for_coach, draft, created_at, sent_at')
    .gte('created_at', since).neq('client_key', COACH_SETTINGS_KEY).order('created_at', { ascending: false }).limit(500);
  if (error) return err('read_failed');
  return ok({ drafts: data ?? [] });
}
// ── COACH RULES (Omar 2026-10-14): the thresholds behind Today's flags, tuned from the dashboard and kept on the server
// so every device (and the check-in briefs) use the same numbers. Stored as one reserved row in checkin_drafts (coach-only
// table, no migration): client_key '_coach', checkin_ts 'settings:rules'. Only known rules, only within bounds.
const COACH_SETTINGS_KEY = '_coach', COACH_SETTINGS_TS = 'settings:rules';
const COACH_RULE_BOUNDS: Record<string, [number, number]> = {
  checkinStaleDays: [3, 21], weighinStaleDays: [3, 21], reviewStaleDays: [3, 21], disengageDays: [5, 45],
  quietDays: [2, 10], inactiveDays: [7, 60], wrongWayKg14: [0.2, 3], stallKg14: [0.1, 1.5],
  noReplyHours: [6, 96], blockEndingWeeks: [1, 6],
  lowSteps: [2000, 15000], stepsDropPct: [10, 70], underTargetPct: [50, 100], shortSleepMin: [240, 480],
  recoveryRhrUp: [2, 20], recoverySleepMaxMin: [300, 480],
  // scorecard goals (0 = no goal set)
  goalActive: [0, 500], goalNewWeek: [0, 50], goalChurn4Pct: [0, 50], goalCheckinPct: [0, 100], goalOnTrackPct: [0, 100],
};
async function coachSettingsGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const { data } = await admin.from('checkin_drafts').select('draft, created_at').eq('client_key', COACH_SETTINGS_KEY).eq('checkin_ts', COACH_SETTINGS_TS).maybeSingle();
  let rules = {}; try { rules = JSON.parse(data?.draft || '{}') || {}; } catch (_) { rules = {}; }
  return ok({ rules, updatedAt: data?.created_at ?? null });
}
async function coachSettingsPut(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const inRules = body?.rules && typeof body.rules === 'object' ? body.rules : null;
  if (!inRules) return err('bad_rules');
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(inRules)) {
    const b = COACH_RULE_BOUNDS[k], n = Number(v);
    if (!b) return err('unknown_rule', { rule: k });
    if (!Number.isFinite(n) || n < b[0] || n > b[1]) return err('out_of_range', { rule: k, min: b[0], max: b[1] });
    clean[k] = n;
  }
  const { error } = await admin.from('checkin_drafts').upsert({ client_key: COACH_SETTINGS_KEY, checkin_ts: COACH_SETTINGS_TS, action: 'settings',
    for_coach: [], draft: JSON.stringify(clean), created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, { onConflict: 'client_key,checkin_ts' });
  if (error) return err('write_failed');
  return ok({ rules: clean });
}
async function checkinDraftsPut(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const list = Array.isArray(body?.drafts) ? body.drafts.slice(0, 200) : [];
  const rows = [];
  for (const d of list) {
    const key = String(d?.clientKey ?? '').toLowerCase(), ts = String(d?.checkinTs ?? '');
    if (!CI_KEY_RE.test(key) || ts.length < 10 || ts.length > 40) return err('bad_draft', { clientKey: key });
    rows.push({
      client_key: key, checkin_ts: ts,
      action: String(d?.action ?? 'hold').slice(0, 32),
      for_coach: (Array.isArray(d?.forCoach) ? d.forCoach : []).slice(0, 12).map((x: any) => String(x).slice(0, 400)),
      draft: String(d?.draft ?? '').slice(0, 4000),
      updated_at: new Date().toISOString(),
    });
  }
  if (!rows.length) return ok({ count: 0 });
  // upsert never touches sent_at: re-publishing a draft keeps "already sent"
  const { error } = await admin.from('checkin_drafts').upsert(rows, { onConflict: 'client_key,checkin_ts' });
  if (error) return err('write_failed');
  return ok({ count: rows.length });
}
async function checkinDraftMark(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.clientKey ?? '').toLowerCase(), ts = String(body?.checkinTs ?? '');
  if (!CI_KEY_RE.test(key) || !ts) return err('bad_request');
  const upd: Record<string, unknown> = { sent_at: body?.sent === false ? null : new Date().toISOString() };
  // the text the coach actually sent (after his edits) - it is what the client sees in the app (Omar 2026-10-14)
  if (body?.sent !== false && typeof body?.draft === 'string' && body.draft.trim() && body.draft.length <= 4000) upd.draft = body.draft.trim();
  const { data, error } = await admin.from('checkin_drafts')
    .update(upd)
    .eq('client_key', key).eq('checkin_ts', ts).select('sent_at');
  if (error) return err('write_failed');
  if (!data || !data.length) return err('not_found');
  return ok({ sent_at: data[0].sent_at });
}

// CLIENT JOURNEY (Omar 2026-10-13): one client's whole logged history for the week-12
// progress report (client_template journey.py). Coach-only, read-only, paged so a long
// block is never cut at the 1000-row default. Nothing is written.
const HIST_PAGE = 1000, HIST_MAX = 10000;
async function readAll(table: string, cols: string, col: string, val: string, tsCol: string) {
  const out: any[] = [];
  for (let from = 0; from < HIST_MAX; from += HIST_PAGE) {
    const { data, error } = await admin.from(table).select(cols).eq(col, val)
      .order(tsCol, { ascending: true }).range(from, from + HIST_PAGE - 1);
    if (error) throw new Error(table + ': ' + error.message);
    out.push(...(data ?? []));
    if ((data ?? []).length < HIST_PAGE) break;
  }
  return out;
}
async function coachClientHistory(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.storageKey ?? '').toLowerCase();
  if (!CI_KEY_RE.test(key)) return err('bad_storageKey');
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', key).maybeSingle();
  if (!client?.id) return err('unknown_client');
  // detail:true (coach dashboard Strength / Compare check-ins / Trends, 2026-11-27) also returns the swap, RPE and day
  // of each set and the client's written check-in answers. Without it the reply is exactly as before (journey.py).
  const more = body?.detail === true;
  try {
    const [weights, workouts, checkins] = await Promise.all([
      readAll('weight_logs', 'logged_at, weight_kg', 'client_key', key, 'logged_at'),
      readAll('workout_log_entries', 'logged_at, exercise_name, weight, sets_done, reps_done, phase_key' + (more ? ', prescribed_exercise_name, rpe, day_index' : ''), 'client_key', key, 'logged_at'),
      readAll('check_ins', 'submitted_at, week_number, weight_kg, energy_1to10, sleep_hours, stress_1to10, diet_adherence_1to10, training_adherence_1to10' + (more ? ', notes' : ''), 'client_key', key, 'submitted_at'),
    ]);
    return ok({ storageKey: key, weights, workouts, checkins });
  } catch (e) {
    logEfError('coachClientHistory', key, 'read_failed', String((e as any)?.message ?? e));
    return err('read_failed');
  }
}

// APPLE HEALTH V1 (Omar 2026-10-14). The client's own iPhone Shortcut sends daily totals from Apple Health
// (steps, active energy, exercise minutes, resting heart rate, sleep) once a day. Auth is a per-client UPLOAD KEY:
// issued by the coach, inactive until the client agrees on the setup page, able only to write that client's
// daily totals (it reads nothing back but the client's first name and its own status), revocable by either side.
// Only sha256(key) is stored. Health information is sensitive: collected with consent, read only by the coach,
// deleted when the client switches it off.
const HEALTH_CONSENT_VERSION = 'health-v1-2026-10-14';
const HEALTH_SETUP_URL = 'https://omarsoubra.github.io/DASHBOARD/health/';
const HEALTH_KEY_RE = /^lih_[0-9a-f]{40}$/;
const HEALTH_MAX_UPLOADS_PER_DAY = 60;   // v5 Shortcut: 6 small POSTs per run
function sydneyDate(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
/** Lenient number from a Shortcut ("8,432", "8432.0", 8432, "7.5 hr"); null when absent or not a number. */
function healthNum(v: any): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
}
async function healthKeyRow(key: unknown) {
  if (typeof key !== 'string' || !HEALTH_KEY_RE.test(key)) return null;
  const { data } = await admin.from('health_keys').select('id, client_id, storage_key, consent_at, revoked_at, uploads_today, uploads_day, last_used_at')
    .eq('key_hash', await sha256(key)).maybeSingle();
  return data ?? null;
}
async function healthKeyIssue(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.storageKey ?? '').toLowerCase();
  if (!CI_KEY_RE.test(key)) return err('bad_storageKey');
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', key).maybeSingle();
  if (!client?.id) return err('unknown_client');
  const now = new Date().toISOString();
  await admin.from('health_keys').update({ revoked_at: now, revoked_by: 'replaced' }).eq('client_id', client.id).is('revoked_at', null);
  const raw = new Uint8Array(20); crypto.getRandomValues(raw);
  const upload = 'lih_' + Array.from(raw, (b) => b.toString(16).padStart(2, '0')).join('');
  const { error } = await admin.from('health_keys').insert({ client_id: client.id, storage_key: key, key_hash: await sha256(upload), created_at: now });
  if (error) return err('write_failed');
  // the key travels in the URL FRAGMENT: browsers never send it to any server or log
  return ok({ storageKey: key, setupUrl: HEALTH_SETUP_URL + '#k=' + upload });
}
async function healthStatus(body: any) {
  const row = await healthKeyRow(body?.healthKey);
  if (!row || row.revoked_at) return err('invalid_key');
  const { data: c } = await admin.from('clients').select('display_name').eq('id', row.client_id).maybeSingle();
  const { data: last } = await admin.from('health_daily').select('day, received_at').eq('client_id', row.client_id).order('day', { ascending: false }).limit(1);
  return ok({ firstName: String(c?.display_name ?? '').split(' ')[0] || null, active: !!row.consent_at, consentVersion: HEALTH_CONSENT_VERSION,
              lastDay: (last ?? [])[0]?.day ?? null, lastReceivedAt: (last ?? [])[0]?.received_at ?? null });
}
async function healthConsent(body: any) {
  const row = await healthKeyRow(body?.healthKey);
  if (!row || row.revoked_at) return err('invalid_key');
  if (body?.agree !== true || body?.version !== HEALTH_CONSENT_VERSION) return err('consent_required');
  if (!row.consent_at) {
    const { error } = await admin.from('health_keys').update({ consent_at: new Date().toISOString(), consent_version: HEALTH_CONSENT_VERSION }).eq('id', row.id);
    if (error) return err('write_failed');
  }
  return ok({ active: true });
}
async function healthLog(body: any) {
  const row = await healthKeyRow(body?.healthKey);
  if (!row || row.revoked_at) return err('invalid_key');
  if (!row.consent_at) return err('consent_required');
  // first upload with this code: it is the one on the phone, so any spare code from a repeated set-up is switched off
  if (!row.last_used_at) await admin.from('health_keys').update({ revoked_at: new Date().toISOString(), revoked_by: 'superseded' })
    .eq('client_id', row.client_id).is('revoked_at', null).neq('id', row.id);
  const nowMs = Date.now(), today = sydneyDate(nowMs);
  const used = row.uploads_day === today ? (row.uploads_today ?? 0) : 0;
  if (used >= HEALTH_MAX_UPLOADS_PER_DAY) return err('rate_limited');
  // the day the totals belong to: the Shortcut's date if it is today or up to 7 days back, else today (Sydney)
  let day = today;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(body?.date ?? ''));
  if (m) {
    const d = m[0], ageDays = (Date.parse(today) - Date.parse(d)) / 86400000;
    if (ageDays >= 0 && ageDays <= 7) day = d; else return err('bad_date');
  }
  const int = (v: number | null, lo: number, hi: number) => v === null ? null : Math.round(v) >= lo && Math.round(v) <= hi ? Math.round(v) : NaN;
  const sleepMin = healthNum(body?.sleepMin) ?? (healthNum(body?.sleepHours) !== null ? (healthNum(body?.sleepHours) as number) * 60 : null);
  // v2 Shortcut: every reading of today with its source (newline lists, as Shortcuts writes a list into JSON text).
  // Apple Health de-duplicates overlapping sources (iPhone + Watch); summing per source and taking the largest source
  // matches it without double counting.
  const perSource = (vals: any, srcs: any): { total: number | null; sources: Record<string, number> } => {
    const v = String(vals ?? '').split(/\r?\n/).map((x) => healthNum(x));
    if (!v.some((x) => x !== null)) return { total: null, sources: {} };
    const sl = String(srcs ?? '').split(/\r?\n/);
    const sums: Record<string, number> = {};
    v.forEach((x, i) => { if (x !== null) { const k = (sl[i] || 'unknown').trim().slice(0, 60) || 'unknown'; sums[k] = (sums[k] ?? 0) + x; } });
    return { total: Math.max(...Object.values(sums)), sources: Object.fromEntries(Object.entries(sums).map(([k, n]) => [k, Math.round(n)])) };
  };
  // v4 Shortcut (2026-10-14): every reading of the last three days with its start time (sleep: stages with start + end), so YESTERDAY is re-sent with its
  // final total (a 9pm sync never sees 9pm-midnight) and each reading lands on its own Sydney day.
  if (body?.stepsDates || body?.activeDates || body?.exerciseDates || body?.sleepStarts || body?.restingHrDate) return healthLogDays(row, body, today, used);
  const stepsPS = perSource(body?.stepsList, body?.stepsSources), activePS = perSource(body?.activeList, body?.activeSources);
  if (stepsPS.total !== null) body.steps = stepsPS.total;
  if (activePS.total !== null) body.activeKcal = activePS.total;
  const vals = {
    steps: int(healthNum(body?.steps), 0, 150000), active_kcal: int(healthNum(body?.activeKcal), 0, 10000),
    exercise_min: int(healthNum(body?.exerciseMin), 0, 1440), resting_hr: int(healthNum(body?.restingHr), 20, 250),
    sleep_min: int(sleepMin, 0, 1440),
  };
  const bad = Object.entries(vals).filter(([, v]) => Number.isNaN(v)).map(([k]) => k);
  if (bad.length) return err('out_of_range', { fields: bad });
  if (Object.values(vals).every((v) => v === null)) return err('no_values');
  // a missing value never erases one already received for that day (later runs only fill in / update)
  const fields: Record<string, unknown> = Object.fromEntries(Object.entries(vals).filter(([, v]) => v !== null));
  const { data: ex } = await admin.from('health_daily').select('id').eq('client_id', row.client_id).eq('day', day).maybeSingle();
  const nowIso = new Date(nowMs).toISOString();
  const { error } = ex?.id
    ? await admin.from('health_daily').update({ ...fields, received_at: nowIso }).eq('id', ex.id)
    : await admin.from('health_daily').insert({ client_id: row.client_id, storage_key: row.storage_key, day, ...fields, received_at: nowIso });
  if (error) { logEfError('healthLog', row.storage_key, 'write_failed', error.message); return err('write_failed'); }
  await admin.from('health_keys').update({ last_used_at: nowIso, uploads_today: used + 1, uploads_day: today }).eq('id', row.id);
  return ok({ day, saved: Object.keys(fields), ...(Object.keys(stepsPS.sources).length ? { stepsBySource: stepsPS.sources } : {}),
              ...(Object.keys(activePS.sources).length ? { activeBySource: activePS.sources } : {}) });
}
/** Sydney day ('YYYY-MM-DD') of a Shortcut date: ISO 8601 with an offset ('2026-10-14T10:26:00+11:00'); null otherwise. */
function healthDay(raw: string): string | null {
  const t = Date.parse(String(raw ?? '').trim());
  return Number.isFinite(t) ? sydneyDate(t) : null;
}
/** Readings (values / sources / start dates as newline lists) -> { day: { "source|start ms": value } }. iOS lets a
 *  Shortcut send at most ~100 Health items at once (150 is refused), so the v5 Shortcut sends each day in small
 *  overlapping slices (newest 90, oldest 90). Keyed by device + exact start time, a reading sent twice counts once. */
function healthReadings(vals: any, srcs: any, dates: any): Record<string, Record<string, number>> {
  const v = String(vals ?? '').split(/\r?\n/), s = String(srcs ?? '').split(/\r?\n/), d = String(dates ?? '').split(/\r?\n/);
  const out: Record<string, Record<string, number>> = {};
  v.forEach((x, i) => {
    const n = healthNum(x), t = Date.parse(String(d[i] ?? '').trim());
    if (n === null || !Number.isFinite(t)) return;
    const src = (s[i] || 'unknown').trim().slice(0, 60).replace(/\|/g, '/') || 'unknown';
    (out[sydneyDate(t)] ??= {})[src + '|' + t] = n;
  });
  return out;
}
/** Readings (values / sources / start dates as newline lists) -> { day: { source: sum } }. */
function healthBuckets(vals: any, srcs: any, dates: any): Record<string, Record<string, number>> {
  const v = String(vals ?? '').split(/\r?\n/), s = String(srcs ?? '').split(/\r?\n/), d = String(dates ?? '').split(/\r?\n/);
  const out: Record<string, Record<string, number>> = {};
  v.forEach((x, i) => {
    const n = healthNum(x), day = healthDay(d[i]);
    if (n === null || !day) return;
    const src = (s[i] || 'unknown').trim().slice(0, 60) || 'unknown';
    (out[day] ??= {})[src] = ((out[day] ?? {})[src] ?? 0) + n;
  });
  return out;
}
// Sleep (v4): Apple Health sleep stages as Shortcuts writes them. Time asleep = Core + Deep + REM (+ "Asleep" from older
// sources), never In Bed or Awake. Overlapping stages from two devices are merged, never added twice.
const HEALTH_NOT_ASLEEP = new Set(['in bed', 'awake', 'inbed']);
/** Sleep stages (values / starts / ends as newline lists) -> { day: { min, stages } }. A night belongs to the day you
 *  wake up (an interval's end + 6 h, Sydney), so 23:00-23:06 and 06:00-07:00 are the same night. */
function healthSleep(vals: any, starts: any, ends: any): Record<string, { min: number; stages: Record<string, number> }> {
  const v = String(vals ?? '').split(/\r?\n/), s = String(starts ?? '').split(/\r?\n/), e = String(ends ?? '').split(/\r?\n/);
  const per: Record<string, { iv: [number, number][]; stages: Record<string, number> }> = {};
  v.forEach((raw, i) => {
    const a = Date.parse(String(s[i] ?? '').trim()), b = Date.parse(String(e[i] ?? '').trim());
    const stage = String(raw ?? '').trim().toLowerCase();
    if (!stage || !Number.isFinite(a) || !Number.isFinite(b) || b <= a || b - a > 16 * 3600e3) return;
    const day = sydneyDate(b + 6 * 3600e3), d = (per[day] ??= { iv: [], stages: {} });
    const k = stage.slice(0, 20);
    d.stages[k] = (d.stages[k] ?? 0) + (b - a) / 60000;
    if (!HEALTH_NOT_ASLEEP.has(stage)) d.iv.push([a, b]);
  });
  const out: Record<string, { min: number; stages: Record<string, number> }> = {};
  for (const [day, d] of Object.entries(per)) {
    if (!d.iv.length) continue;
    d.iv.sort((x, y) => x[0] - y[0]);
    let total = 0, [cs, ce] = d.iv[0];
    for (const [a, b] of d.iv.slice(1)) { if (a <= ce) ce = Math.max(ce, b); else { total += ce - cs; cs = a; ce = b; } }
    total += ce - cs;
    out[day] = { min: Math.round(total / 60000), stages: Object.fromEntries(Object.entries(d.stages).map(([k, n]) => [k, Math.round(n)])) };
  }
  return out;
}
async function healthLogDays(row: any, body: any, today: string, used: number) {
  const steps = healthReadings(body?.stepsList, body?.stepsSources, body?.stepsDates);
  const active = healthReadings(body?.activeList, body?.activeSources, body?.activeDates);
  const exercise = healthReadings(body?.exerciseList, body?.exerciseSources, body?.exerciseDates);
  const sleep = healthSleep(body?.sleepValues, body?.sleepStarts, body?.sleepEnds);
  // resting heart rate: the latest reading, on its own day
  const rhr: Record<string, number> = {};
  { const n = healthNum(body?.restingHr), d = healthDay(String(body?.restingHrDate ?? '').split(/\r?\n/)[0]);
    if (n !== null && d && n >= 20 && n <= 250) rhr[d] = Math.round(n); }
  const days = [...new Set([steps, active, exercise, sleep, rhr].flatMap((m) => Object.keys(m)))]
    .filter((d) => { const age = (Date.parse(today) - Date.parse(d)) / 86400000; return age >= 0 && age <= 7; }).sort();
  if (!days.length) return err('no_values');
  const nowIso = new Date().toISOString(), saved: Record<string, unknown> = {};
  const round = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).map(([k, n]) => [k, Math.round(n)]));
  // Every reading is kept per day (device + exact start time), so the slices of one run and the overlapping window of
  // the next run merge without double counting, and yesterday's late readings complete yesterday. Per device the
  // readings are summed; the largest device wins (Apple Health's own de-duplication of iPhone + Watch / Garmin).
  for (const day of days) {
    const { data: ex } = await admin.from('health_daily').select('id, sources, steps, active_kcal, exercise_min, sleep_min').eq('client_id', row.client_id).eq('day', day).maybeSingle();
    const src: Record<string, any> = { ...(ex?.sources ?? {}) }, fields: Record<string, unknown> = {};
    const grow = (col: string, key: string, inc: Record<string, number> | undefined, max: number) => {
      if (!inc) return;
      const r: Record<string, number> = { ...((src.r ?? {})[key] ?? {}), ...inc };
      const per: Record<string, number> = {};
      for (const [k, n] of Object.entries(r)) { const d = k.slice(0, k.lastIndexOf('|')); per[d] = (per[d] ?? 0) + n; }
      const n = Object.keys(per).length ? Math.round(Math.max(...Object.values(per))) : null;
      if (n === null || n > max) return;
      src.r = { ...(src.r ?? {}), [key]: r };
      src[key] = Object.fromEntries(Object.entries(per).map(([k, x]) => [k, Math.round(x)]));
      fields[col] = n;
    };
    grow('steps', 'steps', steps[day], 150000);
    grow('active_kcal', 'active', active[day], 10000);
    grow('exercise_min', 'exercise', exercise[day], 1440);
    if (sleep[day] && sleep[day].min <= 1440 && sleep[day].min >= (ex?.sleep_min ?? 0)) { fields.sleep_min = sleep[day].min; src.sleep = sleep[day].stages; }
    if (rhr[day] !== undefined) fields.resting_hr = rhr[day];
    if (!Object.keys(fields).length) continue;
    fields.sources = src;
    const { error } = ex?.id
      ? await admin.from('health_daily').update({ ...fields, received_at: nowIso }).eq('id', ex.id)
      : await admin.from('health_daily').insert({ client_id: row.client_id, storage_key: row.storage_key, day, ...fields, received_at: nowIso });
    if (error) { logEfError('healthLog', row.storage_key, 'write_failed', error.message); return err('write_failed'); }
    saved[day] = Object.fromEntries(Object.entries(fields).filter(([k]) => k !== 'sources'));
  }
  // nothing new (e.g. a partial window that is smaller than what we already have) is still a successful sync
  await admin.from('health_keys').update({ last_used_at: nowIso, uploads_today: used + 1, uploads_day: today }).eq('id', row.id);
  return ok({ days: saved });
}
async function healthRevoke(body: any) {
  const isCoach = verifyCoachToken(body?.coachToken);
  let clientId: string | null = null, by = 'client';
  if (isCoach) {
    const { data: c } = await admin.from('clients').select('id').eq('storage_key', String(body?.storageKey ?? '').toLowerCase()).maybeSingle();
    clientId = c?.id ?? null; by = 'coach';
  } else {
    const row = await healthKeyRow(body?.healthKey);
    if (!row) return err('invalid_key');
    clientId = row.client_id;
  }
  if (!clientId) return err('unknown_client');
  await admin.from('health_keys').update({ revoked_at: new Date().toISOString(), revoked_by: by }).eq('client_id', clientId).is('revoked_at', null);
  // switching off from the setup page also deletes everything received (the client's choice; the coach cannot)
  let deleted = 0;
  if (!isCoach && body?.deleteData === true) {
    const { data } = await admin.from('health_daily').delete().eq('client_id', clientId).select('id');
    deleted = (data ?? []).length;
  }
  return ok({ revoked: true, deleted });
}
// IN-APP (Omar 2026-10-14): the client connects from inside their own app with their existing login, no link from the
// coach. Auth = the client's own access token; a client can only ever touch their own key and data. Status and connect
// need an active coaching entitlement; disconnect never does (see the ungated allow-list: deleting your own health data
// must always be possible).
async function healthClientRow(key: string): Promise<{ id: string; key: string } | Response> {
  const { data: c } = await admin.from('clients').select('id').eq('storage_key', key).maybeSingle();
  if (!c?.id) return err('unknown_client');
  return { id: c.id, key };
}
// STEP TARGET (Omar 2026-10-14): each client's own goal from their first two weeks of synced steps - their usual (median of
// the first 14 days with steps, 7+ needed) + 1,500, rounded to 500, between 7,000 and 12,000 (anyone already above 12,000
// keeps their own number). Fixed once set, so it never chases a bad week. Same number in the app, the coach dashboard and
// the check-in briefs.
const STEP_TARGET = { firstDays: 14, minDays: 7, plus: 1500, min: 7000, max: 12000, round: 500 };
function healthStepTarget(stepsByDayAsc: number[]): { steps: number; baseline: number; days: number } | null {
  const v = stepsByDayAsc.filter((x) => typeof x === 'number' && x >= 0).slice(0, STEP_TARGET.firstDays);
  if (v.length < STEP_TARGET.minDays) return null;
  const s = v.slice().sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  const baseline = Math.round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
  const r = (n: number) => Math.round(n / STEP_TARGET.round) * STEP_TARGET.round;
  const steps = baseline >= STEP_TARGET.max ? r(baseline) : Math.min(STEP_TARGET.max, Math.max(STEP_TARGET.min, r(baseline + STEP_TARGET.plus)));
  return { steps, baseline, days: v.length };
}
async function healthTargetsFor(clientIds: string[] | null): Promise<Record<string, { steps: number; baseline: number; days: number }>> {
  let q = admin.from('health_daily').select('client_id, storage_key, day, steps').not('steps', 'is', null).order('day', { ascending: true }).limit(20000);
  if (clientIds) q = q.in('client_id', clientIds);
  const { data } = await q;
  const by: Record<string, number[]> = {};
  for (const r of data ?? []) (by[r.storage_key] ??= []).push(r.steps);
  const out: Record<string, { steps: number; baseline: number; days: number }> = {};
  for (const [k, v] of Object.entries(by)) { const t = healthStepTarget(v); if (t) out[k] = t; }
  return out;
}
// ── YOUR WEEK + FROM OMAR (Omar 2026-10-14) ─────────────────────────────────────────────────────────────────────────
// The client's own app: last week's recap (sessions, PRs, weight, meals, steps, sleep vs the week before) and the replies
// Omar actually SENT to their check-ins. Client token + coaching entitlement; a client only ever reads their own rows.
// Journey (sales) messages are not shown here; only check-in replies.
function weekNum(s: unknown): number | null { const m = /(\d+(?:\.\d+)?)/.exec(String(s ?? '')); return m ? Number(m[1]) : null; }
function mondayOf(ms: number): string {           // Sydney Monday (YYYY-MM-DD) of the week containing ms
  const d = sydneyDate(ms), dt = new Date(d + 'T12:00:00Z'), dow = (dt.getUTCDay() + 6) % 7;
  return new Date(dt.getTime() - dow * 86400000).toISOString().slice(0, 10);
}
async function clientWeekGet(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(v.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'view_progress');
  if (!gate.ok) return capabilityDenied(gate.reason);
  const c = await healthClientRow(key); if (c instanceof Response) return c;
  const now = Date.now(), thisMon = mondayOf(now);
  const wkFrom = new Date(Date.parse(thisMon + 'T00:00:00Z') - 7 * 86400000).toISOString().slice(0, 10);   // last full week
  const prevFrom = new Date(Date.parse(wkFrom + 'T00:00:00Z') - 7 * 86400000).toISOString().slice(0, 10);
  const since = new Date(now - 120 * 86400000).toISOString();
  const day = (iso: string) => sydneyDate(Date.parse(iso));
  const inWk = (d: string) => d >= wkFrom && d < thisMon, inPrev = (d: string) => d >= prevFrom && d < wkFrom;
  const [wc, wl, wt, ml, hd, dr, ci] = await Promise.all([
    admin.from('workout_completions').select('completed_at, local_date, status, revoked_at').eq('client_id', c.id).gte('completed_at', since),
    admin.from('workout_log_entries').select('logged_at, exercise_name, weight').eq('client_key', key).gte('logged_at', since).limit(5000),
    admin.from('weight_logs').select('logged_at, weight_kg').eq('client_key', key).gte('logged_at', since),
    admin.from('meal_logs').select('logged_at').eq('client_id', c.id).gte('logged_at', since).limit(5000),
    admin.from('health_daily').select('day, steps, sleep_min').eq('client_id', c.id).gte('day', prevFrom),
    admin.from('checkin_drafts').select('checkin_ts, draft, sent_at').eq('client_key', key).not('sent_at', 'is', null).order('sent_at', { ascending: false }).limit(10),
    admin.from('check_ins').select('submitted_at, weight_kg').eq('client_key', key).gte('submitted_at', since),
  ]);
  const sess = (f: (d: string) => boolean) => (wc.data ?? []).filter((r: any) => !r.revoked_at && r.status !== 'revoked' && f(r.local_date || day(r.completed_at))).length;
  // PRs: a heavier top set in the week than anything logged on that exercise before it
  const best: Record<string, number> = {}, wkBest: Record<string, number> = {};
  for (const r of (wl.data ?? []).slice().sort((a: any, b: any) => a.logged_at < b.logged_at ? -1 : 1)) {
    const kg = weekNum(r.weight), d = day(r.logged_at), ex = String(r.exercise_name || '').trim();
    if (kg === null || !ex || kg <= 0) continue;
    if (d < wkFrom) best[ex] = Math.max(best[ex] ?? 0, kg);
    else if (inWk(d)) wkBest[ex] = Math.max(wkBest[ex] ?? 0, kg);
  }
  const prs = Object.entries(wkBest).filter(([ex, kg]) => best[ex] && kg > best[ex]).map(([ex, kg]) => ({ exercise: ex, kg, prev: best[ex] }))
    .sort((a, b) => (b.kg - b.prev) - (a.kg - a.prev)).slice(0, 5);
  const weights = [...(wt.data ?? []).map((r: any) => ({ d: day(r.logged_at), kg: Number(r.weight_kg) })), ...(ci.data ?? []).map((r: any) => ({ d: day(r.submitted_at), kg: Number(r.weight_kg) }))]
    .filter((x) => x.kg > 0);
  const avg = (a: number[]) => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length * 10) / 10 : null;
  const mealDays = (f: (d: string) => boolean) => new Set((ml.data ?? []).map((r: any) => day(r.logged_at)).filter(f)).size;
  const hAvg = (f: (d: string) => boolean, col: string, min: number) => { const v2 = (hd.data ?? []).filter((r: any) => f(r.day) && r[col] != null).map((r: any) => r[col]); return v2.length >= min ? Math.round(v2.reduce((x: number, y: number) => x + y, 0) / v2.length) : null; };
  const target = ((await healthTargetsFor([c.id]))[key] ?? null);
  const feedback = (dr.data ?? []).filter((r: any) => !String(r.checkin_ts).startsWith('journey:') && String(r.draft || '').trim())
    .slice(0, 3).map((r: any) => ({ text: String(r.draft).trim(), sentAt: r.sent_at, checkinTs: r.checkin_ts }));
  return ok({
    week: { from: wkFrom, to: new Date(Date.parse(thisMon + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10) },
    sessions: sess(inWk), sessionsPrev: sess(inPrev), prs,
    weightAvg: avg(weights.filter((x) => inWk(x.d)).map((x) => x.kg)), weightAvgPrev: avg(weights.filter((x) => inPrev(x.d)).map((x) => x.kg)),
    mealDays: mealDays(inWk), mealDaysPrev: mealDays(inPrev),
    steps: hAvg(inWk, 'steps', 4), stepsPrev: hAvg(inPrev, 'steps', 4), sleepMin: hAvg(inWk, 'sleep_min', 3), stepTarget: target ? target.steps : null,
    feedback,
  });
}
async function healthSelfStatus(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const gate = await requireCapability(String(v.storageKey).toLowerCase(), 'view_progress');
  if (!gate.ok) return capabilityDenied(gate.reason);
  const c = await healthClientRow(String(v.storageKey).toLowerCase()); if (c instanceof Response) return c;
  const { data: k } = await admin.from('health_keys').select('consent_at, last_used_at').eq('client_id', c.id).is('revoked_at', null).limit(1);
  const since = sydneyDate(Date.now() - 7 * 86400000);
  const { data: rows } = await admin.from('health_daily').select('day, steps, active_kcal, exercise_min, resting_hr, sleep_min, received_at')
    .eq('client_id', c.id).gte('day', since).order('day', { ascending: false }).limit(8);
  const active = !!(k ?? [])[0]?.consent_at;
  const stepTarget = active ? ((await healthTargetsFor([c.id]))[c.key] ?? null) : null;
  return ok({ connected: active, days: active ? (rows ?? []) : [], lastSyncAt: active ? ((k ?? [])[0]?.last_used_at ?? null) : null, consentVersion: HEALTH_CONSENT_VERSION, stepTarget });
}
async function healthSelfConnect(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const gate = await requireCapability(String(v.storageKey).toLowerCase(), 'view_progress');
  if (!gate.ok) return capabilityDenied(gate.reason);
  const c = await healthClientRow(String(v.storageKey).toLowerCase()); if (c instanceof Response) return c;
  if (body?.agree !== true || body?.version !== HEALTH_CONSENT_VERSION) return err('consent_required');
  const now = new Date().toISOString();
  // Setting up again replaces the old code - except one made in the last 30 minutes that has never uploaded: tapping
  // "Set it up" twice must not break the Shortcut that was just added with the first code (Omar 2026-10-14). Whichever
  // code uploads first wins; healthLog then switches the spare off.
  const grace = new Date(Date.now() - 30 * 60000).toISOString();
  const { data: act } = await admin.from('health_keys').select('id, created_at, last_used_at').eq('client_id', c.id).is('revoked_at', null);
  const old = (act ?? []).filter((k: any) => k.last_used_at || !(k.created_at > grace)).map((k: any) => k.id);
  if (old.length) await admin.from('health_keys').update({ revoked_at: now, revoked_by: 'replaced' }).in('id', old);
  const raw = new Uint8Array(20); crypto.getRandomValues(raw);
  const upload = 'lih_' + Array.from(raw, (b) => b.toString(16).padStart(2, '0')).join('');
  const { error } = await admin.from('health_keys').insert({ client_id: c.id, storage_key: c.key, key_hash: await sha256(upload), created_at: now,
                                                              consent_at: now, consent_version: HEALTH_CONSENT_VERSION });
  if (error) return err('write_failed');
  // returned ONCE to the client's own app, which puts it on the clipboard for the Shortcut's set-up question
  return ok({ healthKey: upload });
}
async function healthSelfDisconnect(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const c = await healthClientRow(String(v.storageKey).toLowerCase()); if (c instanceof Response) return c;
  await admin.from('health_keys').update({ revoked_at: new Date().toISOString(), revoked_by: 'client' }).eq('client_id', c.id).is('revoked_at', null);
  const { data } = await admin.from('health_daily').delete().eq('client_id', c.id).select('id');
  return ok({ revoked: true, deleted: (data ?? []).length });
}
async function healthGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const days = Math.min(Math.max(Number(body?.days) || 30, 1), 120);
  const since = sydneyDate(Date.now() - days * 86400000);
  const { data: rows, error } = await admin.from('health_daily')
    .select('storage_key, day, steps, active_kcal, exercise_min, resting_hr, sleep_min, received_at, sources').gte('day', since).order('day', { ascending: true }).limit(5000);
  if (error) return err('read_failed');
  const { data: keys } = await admin.from('health_keys').select('storage_key, consent_at, revoked_at, last_used_at, created_at').is('revoked_at', null);
  const status: Record<string, unknown> = {};
  for (const k of keys ?? []) status[k.storage_key] = { state: k.consent_at ? 'active' : 'pending', consentAt: k.consent_at, lastUsedAt: k.last_used_at, issuedAt: k.created_at };
  return ok({ rows: rows ?? [], status, targets: await healthTargetsFor(null) });
}

async function registryGetPrivate(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const { data } = await admin.from('clients')
    .select('id, storage_key, display_name, program_type, start_weight, goal_weight, start_date, program_url, phone, is_internal');
  const rows = (data ?? []).filter((c: any) => body?.includeInternal === true || c.is_internal !== true);
  return ok({ clients: rows });
}

async function issueClientToken(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  if (!storageKey) return err('bad_storageKey');
  const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  const salt  = crypto.randomUUID().replace(/-/g, '');
  const hash  = await sha256(token + salt);
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', storageKey).single();
  if (!client) return err('unknown_client');
  const { error: sessErr } = await admin.from('client_sessions').upsert({
    client_id: client.id, storage_key: storageKey,
    token_hash: hash, salt: salt,
    access_status: 'active', rotation_count: 0,
    last_access_at: null,
  }, { onConflict: 'storage_key' });
  if (sessErr) {
    logEfError('issueClientToken', storageKey, 'session_write_failed', sessErr.message);
    return err('session_write_failed', { detail: sessErr.message });
  }
  await admin.from('access_log').insert({
    client_id: client.id, client_key: storageKey, event: 'issued', source: 'coach',
    reason: body?.reason ?? 'coach_issue', token_hash: hash,
  });
  return ok({ token, storageKey });
}

// ── NEW CLIENT ONBOARDING ──────────────────────────────────────────────────
// The only supported way to create a canonical public.clients row. The coach
// dashboard Add Client form calls this BEFORE it persists a roster snapshot,
// so the roster can never again claim a client that does not exist in the
// database. Strictly allow-listed: no field of the request body reaches the
// database unless it is named below. Idempotent on storage_key.
const CLIENT_KEY_RE = /^[a-z0-9_]{2,40}$/;

function _numField(v: any, min: number, max: number): number | null | false {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return false;   // false = invalid
  return n;
}

async function clientCreate(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');

  const storageKey  = String(body?.storageKey ?? '').trim().toLowerCase();
  const displayName = String(body?.displayName ?? '').trim();
  if (!CLIENT_KEY_RE.test(storageKey)) return err('bad_storageKey');
  if (!displayName || displayName.length > 120) return err('bad_displayName');

  const age         = _numField(body?.age,          10,  100);
  const heightCm    = _numField(body?.heightCm,     100, 250);
  const startWeight = _numField(body?.startWeight,  25,  400);
  const goalWeight  = _numField(body?.goalWeight,   25,  400);
  if (age === false || heightCm === false || startWeight === false || goalWeight === false) {
    return err('bad_numeric_field');
  }

  const programType = body?.programType ? String(body.programType).trim().slice(0, 80)  : null;
  const programUrl  = body?.programUrl  ? String(body.programUrl).trim().slice(0, 300)  : null;
  const email       = body?.email       ? String(body.email).trim().slice(0, 200)       : null;
  const phone       = body?.phone       ? String(body.phone).trim().slice(0, 40)        : null;
  const startDate   = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.startDate ?? ''))
                        ? String(body.startDate) : null;

  // ── idempotency / duplicate safety ───────────────────────────────────────
  const { data: existing } = await admin.from('clients')
    .select('id, storage_key, display_name')
    .eq('storage_key', storageKey).maybeSingle();
  if (existing) {
    const sameIdentity =
      String(existing.display_name ?? '').trim().toLowerCase() === displayName.toLowerCase();
    if (!sameIdentity) {
      return err('storage_key_conflict', {
        storageKey, existingDisplayName: existing.display_name,
      });
    }
    return ok({ clientId: existing.id, storageKey, already_exists: true });
  }

  // clients.profile_id is NOT NULL, so the profile comes first. If the client
  // insert then fails the profile is removed again - no orphan is left behind.
  const { data: profile, error: pErr } = await admin.from('profiles')
    .insert({ role: 'client', full_name: displayName, email, phone })
    .select('id').single();
  if (pErr || !profile?.id) {
    logEfError('clientCreate', storageKey, 'profile_insert_failed', pErr?.message ?? 'no_id');
    return err('profile_insert_failed', { detail: pErr?.message });
  }

  const { data: created, error: cErr } = await admin.from('clients').insert({
    profile_id:   profile.id,
    storage_key:  storageKey,
    display_name: displayName,
    age, height_cm: heightCm,
    start_weight: startWeight,
    goal_weight:  goalWeight,
    start_date:   startDate,
    program_type: programType,
    program_url:  programUrl,
  }).select('id').single();

  if (cErr || !created?.id) {
    await admin.from('profiles').delete().eq('id', profile.id);
    // A concurrent create trips clients_storage_key_key. That is a duplicate
    // request, not a server fault - return the winner.
    if (/duplicate key|23505/i.test((cErr?.message ?? '') + ' ' + ((cErr as any)?.code ?? ''))) {
      const { data: winner } = await admin.from('clients')
        .select('id').eq('storage_key', storageKey).maybeSingle();
      if (winner) return ok({ clientId: winner.id, storageKey, already_exists: true });
    }
    logEfError('clientCreate', storageKey, 'client_insert_failed', cErr?.message ?? 'no_id');
    return err('client_insert_failed', { detail: cErr?.message });
  }

  return ok({ clientId: created.id, storageKey, already_exists: false });
}

async function setAccessStatus(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  const status = String(body?.status ?? body?.accessStatus ?? '').toLowerCase();
  if (!['active','suspended','revoked'].includes(status)) return err('bad_status');
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', storageKey).single();
  if (!client) return err('unknown_client');
  await admin.from('client_sessions').update({
    access_status: status,
    revoked_at: status === 'revoked' ? new Date().toISOString() : null,
    restored_at: status === 'active' ? new Date().toISOString() : null,
  }).eq('storage_key', storageKey);
  if (status === 'revoked') {
    // Client accounts V1: a revoked client's logged-in devices are signed out for good.
    await admin.from('client_device_tokens').update({ revoked_at: new Date().toISOString(), revoked_reason: 'deactivated' })
      .eq('client_id', client.id).is('revoked_at', null);
  }
  await admin.from('access_log').insert({
    client_id: client.id, client_key: storageKey,
    event: status === 'revoked' ? 'revoked' : status === 'suspended' ? 'suspended' : 'restored',
    source: 'coach', reason: body?.reason ?? '',
  });
  return ok({ storageKey, accessStatus: status });
}

async function setClientProgram(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  // Program payload written verbatim into programs table. Coach dashboard
  // handles the multi-table breakdown; this endpoint just persists the JSON.
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  let program = body?.program ?? {};
  // v3 is held to the schema. Older shapes are still accepted (the coach
  // dashboard writes them) but never stored with credential-shaped keys.
  if (Number((program as any)?.schemaVersion) === 3) {
    const v = validateProgramV3(program);
    if (!v.ok) return err('invalid_program_v3', { reason: v.error, detail: v.detail });
  } else {
    program = stripUnsafe(program);
  }
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', storageKey).single();
  if (!client) return err('unknown_client');
  // Derive duration_weeks from program payload (coach JSON) or default 0
  const durationWeeks = Number(
    program?.durationWeeks ?? program?.duration_weeks ??
    (Array.isArray(program?.phases) ? Math.max(0, ...program.phases.map((p: any) => Number(p.weeksTo ?? p.weeks_to ?? 0))) : 0)
  ) || 0;
  await admin.from('programs').upsert({
    client_id: client.id, storage_key: storageKey,
    payload: program, duration_weeks: durationWeeks,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'storage_key' });
  return ok({ storageKey });
}

// ════════════════════════════════════════════════════════════════════════════
// CLIENT PROGRAM PAYLOAD — v3 ALLOWLIST
// ════════════════════════════════════════════════════════════════════════════
// The client shell is thin: it holds no program data and fetches everything
// from clientProgram after authenticating. That makes this response the only
// delivery path for a client's program, so it is an allowlist, not a filter.
//
// Two rules:
//   1. Unknown TOP-LEVEL keys never reach the browser. A future generator that
//      starts stashing state in the payload cannot leak it by accident.
//   2. Any key that looks like a credential is dropped at any depth. This is
//      defence in depth: 33 stored payloads were found carrying
//      CLIENT_CONFIG.trainerPassword on 2026-09-12. They were cleaned, and this
//      guarantees a dirty row can never be served even if one reappears.
//
// Phase unlock codes are deliberately dropped. The client-side phase lock was
// decorative (the codes and the locked content both shipped in the page) and is
// retired: an authenticated client sees their whole approved program.

const UNSAFE_KEY_RE =
  /(password|passwd|secret|credential|coach_?token|api_?key|bearer|private_?key|token_hash|salt)/i;

const PROGRAM_V3_KEYS = [
  'schemaVersion', 'generatedAt', 'storageKey',
  'client', 'copy', 'rationale', 'dayTypes', 'phases', 'mealPlan', 'nutrition',
] as const;

// Legacy rows (schemaVersion 2, and three older coach-authored shapes) are still
// served while clients migrate. They get their own allowlist rather than a free
// pass, so nothing new can ride along.
const PROGRAM_LEGACY_KEYS = [
  'schemaVersion', 'generatedAt', 'client', 'CLIENT_CONFIG', 'howTos', 'phases',
  'mealPlan', 'branding', 'nutrition', 'training', 'trainingPlan', 'lifestyle',
  'tracker', 'clientFacingNotes', 'durationWeeks',
];

function stripUnsafe(v: any, depth = 0): any {
  if (depth > 40 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => stripUnsafe(x, depth + 1));
  const out: Record<string, any> = {};
  for (const k of Object.keys(v)) {
    if (UNSAFE_KEY_RE.test(k)) continue;
    if (k === 'unlockCode' || k === 'unlock') continue;   // retired phase locks
    out[k] = stripUnsafe(v[k], depth + 1);
  }
  return out;
}

function projectProgram(payload: any): any {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const v3 = Number(payload.schemaVersion) === 3;
  const allow: readonly string[] = v3 ? PROGRAM_V3_KEYS : PROGRAM_LEGACY_KEYS;
  const out: Record<string, any> = {};
  for (const k of allow) {
    if (payload[k] !== undefined) out[k] = stripUnsafe(payload[k]);
  }
  return out;
}

function unsafeKeyPaths(v: any, path = '', depth = 0, hits: string[] = []): string[] {
  if (depth > 40 || v === null || typeof v !== 'object') return hits;
  if (Array.isArray(v)) { v.forEach((x, i) => unsafeKeyPaths(x, path + '[' + i + ']', depth + 1, hits)); return hits; }
  for (const k of Object.keys(v)) {
    if (UNSAFE_KEY_RE.test(k) || k === 'unlockCode' || k === 'unlock') { hits.push(path + '.' + k); continue; }
    unsafeKeyPaths(v[k], path + '.' + k, depth + 1, hits);
  }
  return hits;
}

// Write-side validation. A v3 payload is held to the schema; anything else is
// accepted (the coach dashboard still writes older shapes) but is stripped of
// credential-shaped keys before it is stored, so the database cannot re-acquire
// the problem this allowlist exists to contain.
function validateProgramV3(payload: any): { ok: boolean; error?: string; detail?: any } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'payload_not_object' };
  }
  const extra = Object.keys(payload).filter((k) => !(PROGRAM_V3_KEYS as readonly string[]).includes(k));
  if (extra.length) return { ok: false, error: 'unknown_top_level_fields', detail: extra };

  const unsafe = unsafeKeyPaths(payload);
  if (unsafe.length) return { ok: false, error: 'unsafe_fields', detail: unsafe.slice(0, 20) };

  const c = payload.client;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return { ok: false, error: 'client_missing' };
  if (!c.firstName || typeof c.firstName !== 'string') return { ok: false, error: 'client_firstName_missing' };

  const mp = payload.mealPlan;
  if (!mp || typeof mp !== 'object' || Array.isArray(mp)) return { ok: false, error: 'mealPlan_missing' };
  const weeks = Object.keys(mp);
  if (!weeks.length) return { ok: false, error: 'mealPlan_empty' };
  for (const w of weeks) {
    if (!Array.isArray(mp[w])) return { ok: false, error: 'mealPlan_week_not_array', detail: w };
  }

  const ph = payload.phases;
  if (!ph || typeof ph !== 'object' || Array.isArray(ph)) return { ok: false, error: 'phases_missing' };
  if (!Object.keys(ph).length) return { ok: false, error: 'phases_empty' };

  if (payload.rationale !== undefined && !Array.isArray(payload.rationale)) {
    return { ok: false, error: 'rationale_not_array' };
  }
  if (payload.dayTypes !== undefined && !Array.isArray(payload.dayTypes)) {
    return { ok: false, error: 'dayTypes_not_array' };
  }
  if (payload.copy !== undefined && (typeof payload.copy !== 'object' || Array.isArray(payload.copy))) {
    return { ok: false, error: 'copy_not_object' };
  }

  const bytes = JSON.stringify(payload).length;
  if (bytes > 2_000_000) return { ok: false, error: 'payload_too_large', detail: bytes };

  return { ok: true };
}


async function clientProgram(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  const isCoach = verifyCoachToken(body?.coachToken);
  if (!v.ok && !isCoach) return err(v.reason ?? 'unauthorized');
  const key = String(body?.storageKey ?? body?.client ?? '').toLowerCase();
  // Entitlement gate. Coach reads bypass it; a client must hold view_program.
  if (!isCoach) {
    const gate = await requireCapability(key, 'view_program');
    if (!gate.ok) {
      if (gate.reason === 'provisioning_incomplete') {
        return err('provisioning_incomplete', { detail: 'Your account setup is not finished yet.' });
      }
      return err(gate.reason ?? 'forbidden_tier');
    }
  }
  const { data } = await admin.from('programs').select('payload').eq('storage_key', key).single();
  if (!data) return err('program_missing');
  // Never return the stored object verbatim - project it through the allowlist.
  return ok({ program: projectProgram(data.payload) });
}

async function weightLog(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  const isCoach = verifyCoachToken(body?.coachToken);
  if (!v.ok && !isCoach) return err(v.reason ?? 'unauthorized');
  // A client may only ever read its OWN data: the key is the one its token was verified
  // against. Only the coach may name another client (body.client).
  const key = String(isCoach ? (body?.client ?? body?.storageKey ?? '') : (v.storageKey ?? '')).toLowerCase();
  // ENTITLEMENT GATE (coach reads bypass — Omar must be able to inspect a
  // revoked or lapsed client's data).
  if (!isCoach) {
    const gate = await requireCapability(key, 'view_progress');
    if (!gate.ok) return capabilityDenied(gate.reason);
  }
  const { data } = await admin.from('weight_logs').select('logged_at, weight_kg, notes').eq('client_key', key).order('logged_at', { ascending: true });
  return json((data ?? []).map(r => ({ timestamp: r.logged_at, weightKg: r.weight_kg, notes: r.notes })));
}

// photosGet — the authenticated read gate for a PRIVATE bucket.
// Auth is unchanged (coach token, or the matching client's own token).
// What changed: the bucket is private, so a stored storage_url is no longer
// browser-usable. Every row with a storage_path gets a fresh short-lived
// signed URL. storage_url survives only as backward-compatible metadata for
// pre-migration rows that have no storage_path (legacy Google Drive links).
// Signed URLs are returned to the caller and never written back to the table.
async function photosGet(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  const isCoach = verifyCoachToken(body?.coachToken);
  if (!v.ok && !isCoach) return err(v.reason ?? 'unauthorized');
  // A client may only ever read its OWN data: the key is the one its token was verified
  // against. Only the coach may name another client (body.client).
  const key = String(isCoach ? (body?.client ?? body?.storageKey ?? '') : (v.storageKey ?? '')).toLowerCase();
  if (!key) return err('bad_storageKey');
  // ENTITLEMENT GATE (coach reads bypass — Omar must be able to inspect a
  // revoked or lapsed client's data).
  if (!isCoach) {
    const gate = await requireCapability(key, 'view_progress');
    if (!gate.ok) return capabilityDenied(gate.reason);
  }

  const { data, error: selErr } = await admin.from('photo_uploads')
    .select('id, storage_url, storage_path, view, week, uploaded_at, source, intake_id, bytes_size, mime_type')
    .eq('client_key', key)
    .order('uploaded_at', { ascending: true });
  if (selErr) {
    logEfError('photosGet', key, 'photo_select_failed', selErr.message);
    return err('photo_select_failed', { detail: selErr.message });
  }
  const rows = data ?? [];

  // Baseline weight comes ONLY from the linked intake row, never from a
  // weekly check-in. Fetch just the intakes actually referenced here.
  const intakeIds = [...new Set(rows.filter(r => r.source === 'intake' && r.intake_id).map(r => r.intake_id))];
  const intakeById: Record<string, any> = {};
  if (intakeIds.length) {
    const { data: ints } = await admin.from('intakes')
      .select('id, weight_kg, submitted_at, linked_client_id').in('id', intakeIds);
    for (const i of (ints ?? [])) intakeById[i.id] = i;
  }

  // One batched signing call for every private object on this client.
  const paths = [...new Set(rows.map(r => r.storage_path).filter(Boolean))] as string[];
  const signedByPath: Record<string, string> = {};
  if (paths.length) {
    const { data: signed, error: sErr } = await admin.storage
      .from(PHOTO_BUCKET).createSignedUrls(paths, SIGNED_URL_TTL_SEC);
    if (sErr) logEfError('photosGet', key, 'sign_failed', sErr.message);
    for (const s of (signed ?? [])) {
      if (s && (s as any).signedUrl && !(s as any).error) signedByPath[(s as any).path] = (s as any).signedUrl;
    }
  }

  const photos = rows.map(r => {
    const source = r.source ?? 'checkin';
    const isIntake = source === 'intake';
    const signed = r.storage_path ? (signedByPath[r.storage_path] ?? null) : null;
    // Legacy fallback: rows written before this migration have no
    // storage_path. Their stored URL is a Google Drive link, still valid.
    const url = signed ?? (r.storage_path ? null : (r.storage_url ?? null));
    return {
      url,
      urlKind:  signed ? 'signed' : (url ? 'legacy' : 'unavailable'),
      view:     r.view,
      week:     isIntake ? null : r.week,
      ts:       r.uploaded_at,
      source,
      intakeId: r.intake_id ?? null,
      label:    isIntake ? 'Baseline'
                         : (r.week != null && r.week !== '' ? 'Week ' + r.week : null),
      baselineWeight: isIntake ? (intakeById[r.intake_id]?.weight_kg ?? null) : null,
    };
  });

  // Never pick between competing baselines here — surface the conflict and
  // let the coach resolve it.
  const baselineIntakeIds = [...new Set(rows.filter(r => r.source === 'intake' && r.intake_id).map(r => r.intake_id))];
  return ok({
    photos,
    signedUrlTtlSec:    SIGNED_URL_TTL_SEC,
    baselineIntakeIds,
    multipleBaselines:  baselineIntakeIds.length > 1,
  });
}

// G1: Override GET — fixed to use correct client_overrides schema
// (columns: client_id uuid, key text, value_text text, value_number numeric, valid_to timestamptz)
async function overrideGet(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  const isCoach = verifyCoachToken(body?.coachToken);
  if (!v.ok && !isCoach) return err(v.reason ?? 'unauthorized');
  // A client may only ever read its OWN data: the key is the one its token was verified
  // against. Only the coach may name another client (body.client).
  const key = String(isCoach ? (body?.client ?? body?.storageKey ?? '') : (v.storageKey ?? '')).toLowerCase();
  // ENTITLEMENT GATE (coach reads bypass — Omar must be able to inspect a
  // revoked or lapsed client's data).
  if (!isCoach) {
    const gate = await requireCapability(key, 'view_program');
    if (!gate.ok) return capabilityDenied(gate.reason);
  }
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', key).single();
  if (!client) return err('unknown_client');
  const { data } = await admin.from('client_overrides')
    .select('key, value_text, value_number')
    .eq('client_id', client.id)
    .is('valid_to', null);
  const keyed: Record<string, any> = {};
  for (const row of (data ?? [])) { keyed[row.key] = row.value_number ?? row.value_text; }
  return ok(keyed);
}

// G1: Override PUT — fixed to use correct client_overrides schema with temporal versioning
async function overridePut(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  // Defence in depth: even a valid coach token cannot hand-customise the
  // program of a client whose product does not include coach customisation.
  {
    const targetKey = String(body?.storageKey ?? '').toLowerCase();
    if (targetKey) {
      const gate = await requireCapability(targetKey, 'coach_program_customisation');
      if (!gate.ok && gate.reason === 'forbidden_tier') {
        return err('forbidden_tier', { capability: 'coach_program_customisation', storageKey: targetKey });
      }
    }
  }
  const storageKey = String(body?.client ?? body?.storageKey ?? '').toLowerCase();
  const overrideKey = String(body?.key ?? '');
  const value = body?.value;
  if (!storageKey || !overrideKey) return err('bad_params');
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', storageKey).single();
  if (!client) return err('unknown_client');
  // Expire any existing active override for this key before inserting the new one
  await admin.from('client_overrides')
    .update({ valid_to: new Date().toISOString() })
    .eq('client_id', client.id)
    .eq('key', overrideKey)
    .is('valid_to', null);
  const isNum = (typeof value === 'number') ||
    (typeof value === 'string' && value.trim() !== '' && !isNaN(Number(value)));
  const isObj = value !== null && typeof value === 'object';
  const { error: insErr } = await admin.from('client_overrides').insert({
    client_id: client.id,
    key: overrideKey,
    value_text:   isNum ? null : isObj ? JSON.stringify(value) : String(value ?? ''),
    value_number: isNum ? Number(value) : null,
  });
  if (insErr) {
    logEfError('overridePut', storageKey, 'override_write_failed', insErr.message);
    return err('override_write_failed', { detail: insErr.message });
  }
  return ok({ key: overrideKey, storageKey });
}

// G2: Client-authenticated restore endpoint for GET ?type=dashboard.
// Returns a 90-day slice of the client's data in the format the client shell
// expects: { [storageKey]: { recentMeals, recentCheckIns, recentWorkouts, weightHistory } }.
// Meal entries lack week/dayIdx/mealIdx (not stored in DB) — client code skips
// those entries gracefully. Workout entries include phase/dayIdx/exerciseName
// and CAN be used to rebuild the workout log.
async function clientRestoreGet(clientKey: string) {
  const ninetyAgo = new Date(Date.now() - 90 * 86400_000).toISOString();
  const { data: client } = await admin.from('clients').select('id').eq('storage_key', clientKey).single();
  if (!client) return json({ ok: false, error: 'unknown_client' }, 404);
  const [
    { data: weights },
    { data: checkins },
    { data: meals },
    { data: workouts },
  ] = await Promise.all([
    admin.from('weight_logs')
      .select('logged_at, weight_kg, notes')
      .eq('client_key', clientKey)
      .gte('logged_at', ninetyAgo)
      .order('logged_at', { ascending: false })
      .limit(30),
    admin.from('check_ins')
      .select('submitted_at, week_number, weight_kg, energy_1to10, sleep_hours, stress_1to10, diet_adherence_1to10, training_adherence_1to10, notes')
      .eq('client_key', clientKey)
      .gte('submitted_at', ninetyAgo)
      .order('submitted_at', { ascending: false })
      .limit(20),
    admin.from('meal_logs')
      .select('logged_at, meal_name, notes, kcal, protein_g, carbs_g, fat_g')
      .eq('client_id', client.id)
      .gte('logged_at', ninetyAgo)
      .order('logged_at', { ascending: false })
      .limit(30),
    admin.from('workout_log_entries')
      .select('logged_at, exercise_name, prescribed_exercise_name, weight, sets_done, reps_done, rpe, notes, phase_key, day_index')
      .eq('client_key', clientKey)
      .gte('logged_at', ninetyAgo)
      .order('logged_at', { ascending: false })
      .limit(30),
  ]);
  return json({
    [clientKey]: {
      recentMeals: (meals ?? []).map(m => ({
        timestamp: m.logged_at,
        mealName: m.meal_name,
        swapDesc: m.notes ?? '',
        cal: m.kcal,     calActual: m.kcal,
        p:   m.protein_g, pActual: m.protein_g,
        c:   m.carbs_g,   cActual: m.carbs_g,
        f:   m.fat_g,     fActual: m.fat_g,
        // week/dayIdx/mealIdx intentionally absent — client restore code skips
        // entries missing these fields (graceful no-op)
      })),
      recentCheckIns: (checkins ?? []).map(r => ({
        timestamp: r.submitted_at, week: r.week_number, weightKg: r.weight_kg,
        energy1to10: r.energy_1to10, sleepHours: r.sleep_hours, stress1to10: r.stress_1to10,
        dietAdherence1to10: r.diet_adherence_1to10,
        trainingAdherence1to10: r.training_adherence_1to10,
        notes: r.notes,
      })),
      recentWorkouts: (workouts ?? []).map(r => ({
        timestamp: r.logged_at,
        exerciseName: r.exercise_name,
        prescribedExerciseName: r.prescribed_exercise_name ?? null,  // SUBSTITUTION-V1
        phase: r.phase_key,
        dayIdx: r.day_index,
        weightActual: r.weight,
        setsActual:   r.sets_done,
        repsActual:   r.reps_done,
        rpeActual:    r.rpe,
        notes:        r.notes ?? '',
      })),
      weightHistory: (weights ?? []).map(r => ({ ts: r.logged_at, kg: r.weight_kg })),
    },
  });
}

// Client writes (weight/checkin/meal/workout/photoUpload).
// Valid token → entitlement gate → write to the client's own canonical data.
// No valid token → NOTHING is written to any client's canonical data. A
// checkin/weight naming a known active client is only recorded in
// legacy_intake_queue (status pending) so a genuine legacy-shell submission is
// not lost; it reaches the client's record only if the coach promotes it
// (legacyQueuePromote). The old auto-promote "mirror" let anyone who knew a
// storage key write weigh-ins/check-ins into that client's history with no
// token at all, and is removed (security fix 2026-10-11).
async function clientWrite(kind: string, body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  const storageKey = String((v.ok ? body.storageKey : body?.client) ?? '').toLowerCase();

  if (v.ok) {
    // ENTITLEMENT GATE. A valid token proves identity, not entitlement. A
    // revoked, expired or never-provisioned client authenticates but holds no
    // capabilities and must not be able to write client-owned data.
    const cap = CLIENT_WRITE_CAPABILITY[kind];
    if (!cap) return err('unknown_write_kind', { kind });
    const gate = await requireCapability(v.storageKey!, cap);
    if (!gate.ok) return capabilityDenied(gate.reason);
    return doWrite(kind, { ...body, client: v.storageKey! });
  }
  // Unauthenticated: quarantine only. The queue row records the ATTEMPT for the
  // coach to review; it is never written to canonical client data here.
  if (['checkin','weight'].includes(kind) && await isKnownActiveRosterKey(storageKey)) {
    await queueInsert(kind, body, v.reason ?? 'unauthorized');
  }
  return err(v.reason ?? 'unauthorized'); // same opaque response as Apps Script (mode:no-cors clients don't read it)
}

// ══════════════════════════════════════════════════════════════════════════
// WORKOUT-COMPLETION-V1 — the client's EXPLICIT "I completed this session".
//
// One row per Finish Workout tap (public.workout_completions). Never inferred
// from exercise logs, never backfilled, never deleted (undo = status 'revoked').
//
//   workoutComplete        record one completion (idempotent on completion_ref)
//   workoutCompleteUndo    revoke the client's OWN LATEST completion, <= 24 h
//   workoutCompletionsGet  the client's own completions (restore on a new device)
//
// Identity: verifyClientToken + requireCapability('log_workout') — the same
// path as the `workout` write. client_id comes from the verified storage key;
// any client_id in the body is ignored. The session fields are a
// shape-validated snapshot asserted by the client's own shell: the server
// proves WHO and WHEN, not that the session exists in the current programme.
// Exercise logging (workout / workoutCorrect) is not touched by any of this.
// ══════════════════════════════════════════════════════════════════════════
const WC_REF_RE = /^cmp_[A-Za-z0-9_-]{16,64}$/;
const WC_PHASE_RE = /^[0-9]{1,2}$/;
const WC_SHA_RE = /^[0-9a-f]{64}$/;
const WC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WC_KINDS = ['mandatory', 'optional', 'unspecified'];
const WC_BACKDATE_MS = 72 * 3600_000;     // an offline tap keeps its time for up to 72 h
const WC_UNDO_MS = 24 * 3600_000;         // client may undo its latest completion for 24 h
const WC_HISTORY_DAYS = 120;
const WC_COLS = 'completion_ref, phase_key, day_index, day_label, session_kind, rx_fingerprint, exercises_prescribed, exercises_logged, sets_logged, completed_at, recorded_at, local_date, timezone, status, revoked_at, revoked_by';

function wcPublic(r: any) {
  return {
    ref: r.completion_ref, phase: r.phase_key, dayIdx: r.day_index, dayLabel: r.day_label,
    sessionKind: r.session_kind, rxFingerprint: r.rx_fingerprint ?? null,
    exercisesPrescribed: r.exercises_prescribed ?? null, exercisesLogged: r.exercises_logged ?? null, setsLogged: r.sets_logged ?? null,
    completedAt: r.completed_at, recordedAt: r.recorded_at, localDate: r.local_date, timezone: r.timezone ?? null,
    status: r.status, revokedAt: r.revoked_at ?? null, revokedBy: r.revoked_by ?? null,
  };
}
function wcCount(v: unknown, max: number): number | null | undefined {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : undefined;   // undefined = invalid
}
function wcValidTz(tz: unknown): boolean {
  if (typeof tz !== 'string' || !tz || tz.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(tz)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

async function workoutComplete(body: any) {
  // Identity: verified token → canonical key → log_workout capability (inline, so the
  // structural gate test in tests/write_enforcement.test.js sees every step).
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(body.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'log_workout');
  if (!gate.ok || !gate.clientId) return capabilityDenied(gate.reason);
  const a = { clientId: gate.clientId, key };
  const c = body?.completion;
  if (!c || typeof c !== 'object') return err('bad_completion');
  const ref = String(c.ref ?? '');
  if (!WC_REF_RE.test(ref)) return err('bad_completion_ref');
  const phase = String(c.phase ?? '');
  if (!WC_PHASE_RE.test(phase)) return err('bad_phase');
  const dayIdx = Number(c.dayIdx);
  if (!Number.isInteger(dayIdx) || dayIdx < 0 || dayIdx > 13) return err('bad_day');
  const label = String(c.dayLabel ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
  if (!label) return err('bad_day_label');
  const kind = String(c.sessionKind ?? '');
  if (!WC_KINDS.includes(kind)) return err('bad_session_kind');
  const fp = c.rxFingerprint == null || c.rxFingerprint === '' ? null : String(c.rxFingerprint);
  if (fp !== null && !WC_SHA_RE.test(fp)) return err('bad_rx_fingerprint');
  const exP = wcCount(c.exercisesPrescribed, 99), exL = wcCount(c.exercisesLogged, 99), sets = wcCount(c.setsLogged, 999);
  if (exP === undefined || exL === undefined || sets === undefined) return err('bad_counts');
  const tz = c.timezone == null || c.timezone === '' ? null : String(c.timezone);
  if (tz !== null && !wcValidTz(tz)) return err('bad_timezone');
  const localDate = String(c.localDate ?? '');
  if (!WC_DATE_RE.test(localDate) || isNaN(Date.parse(localDate + 'T00:00:00Z'))) return err('bad_local_date');

  // Idempotency: the device mints one ref per occurrence and re-sends it on
  // every retry, so a ref already on a row for THIS client is that same tap.
  const { data: prior, error: pErr } = await admin.from('workout_completions').select(WC_COLS)
    .eq('client_id', a.clientId).eq('completion_ref', ref).maybeSingle();
  if (pErr) { logEfError('workoutComplete', a.key, 'read_failed', pErr.message); return err('db_error'); }
  if (prior) return ok({ completion: wcPublic(prior), duplicate: true });

  const nowMs = Date.now();
  const tapMs = Date.parse(String(c.completedAt ?? ''));
  const completedMs = isNaN(tapMs) ? nowMs : Math.min(nowMs, Math.max(nowMs - WC_BACKDATE_MS, tapMs));
  // The local calendar date must be the tap's own day (± the widest UTC offsets).
  if (Math.abs(Date.parse(localDate + 'T12:00:00Z') - completedMs) > 38 * 3600_000) return err('bad_local_date');

  const row = {
    client_id: a.clientId, storage_key: a.key, completion_ref: ref, phase_key: phase, day_index: dayIdx,
    day_label: label, session_kind: kind, rx_fingerprint: fp, exercises_prescribed: exP, exercises_logged: exL,
    sets_logged: sets, completed_at: new Date(completedMs).toISOString(), recorded_at: new Date(nowMs).toISOString(),
    local_date: localDate, timezone: tz, status: 'completed',
  };
  const { data: ins, error: iErr } = await admin.from('workout_completions').insert(row).select(WC_COLS).single();
  if (iErr || !ins) {
    if (/duplicate key|23505/i.test((iErr?.message ?? '') + ' ' + ((iErr as any)?.code ?? ''))) {
      const { data: raced } = await admin.from('workout_completions').select(WC_COLS)
        .eq('client_id', a.clientId).eq('completion_ref', ref).maybeSingle();
      if (raced) return ok({ completion: wcPublic(raced), duplicate: true });
    }
    logEfError('workoutComplete', a.key, 'insert_failed', iErr?.message ?? 'no_row');
    return err('write_failed');
  }
  return ok({ completion: wcPublic(ins), duplicate: false });
}

async function workoutCompleteUndo(body: any) {
  // Identity: verified token → canonical key → log_workout capability (inline, so the
  // structural gate test in tests/write_enforcement.test.js sees every step).
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(body.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'log_workout');
  if (!gate.ok || !gate.clientId) return capabilityDenied(gate.reason);
  const a = { clientId: gate.clientId, key };
  const ref = String(body?.ref ?? '');
  if (!WC_REF_RE.test(ref)) return err('bad_completion_ref');
  const { data: row, error: rErr } = await admin.from('workout_completions').select('id, ' + WC_COLS)
    .eq('client_id', a.clientId).eq('completion_ref', ref).maybeSingle();
  if (rErr) { logEfError('workoutCompleteUndo', a.key, 'read_failed', rErr.message); return err('db_error'); }
  if (!row) return err('not_found');                                   // another client's ref matches nothing
  if (row.status === 'revoked') return ok({ completion: wcPublic(row), alreadyRevoked: true });
  const { data: latest, error: lErr } = await admin.from('workout_completions').select('completion_ref')
    .eq('client_id', a.clientId).eq('status', 'completed').order('completed_at', { ascending: false }).limit(1);
  if (lErr) { logEfError('workoutCompleteUndo', a.key, 'read_failed', lErr.message); return err('db_error'); }
  if (!latest?.length || latest[0].completion_ref !== ref) return err('not_latest');
  const nowMs = Date.now();
  if (nowMs - Date.parse(row.recorded_at) > WC_UNDO_MS) return err('undo_window_closed');
  const { data: upd, error: uErr } = await admin.from('workout_completions')
    .update({ status: 'revoked', revoked_at: new Date(nowMs).toISOString(), revoked_by: 'client' })
    .eq('id', row.id).eq('client_id', a.clientId).eq('status', 'completed').select(WC_COLS);
  if (uErr) { logEfError('workoutCompleteUndo', a.key, 'update_failed', uErr.message); return err('write_failed'); }
  if (!upd?.length) return ok({ completion: wcPublic(row), alreadyRevoked: true });   // raced with another undo
  return ok({ completion: wcPublic(upd[0]), alreadyRevoked: false });
}

async function workoutCompletionsGet(body: any) {
  // Identity: verified token → canonical key → log_workout capability (inline, so the
  // structural gate test in tests/write_enforcement.test.js sees every step).
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(body.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'log_workout');
  if (!gate.ok || !gate.clientId) return capabilityDenied(gate.reason);
  const a = { clientId: gate.clientId, key };
  const since = new Date(Date.now() - WC_HISTORY_DAYS * 86400_000).toISOString();
  const { data, error } = await admin.from('workout_completions').select(WC_COLS)
    .eq('client_id', a.clientId).gte('completed_at', since).order('completed_at', { ascending: false }).limit(500);
  if (error) { logEfError('workoutCompletionsGet', a.key, 'read_failed', error.message); return err('db_error'); }
  return ok({ completions: (data ?? []).map(wcPublic) });
}

async function doWrite(kind: string, body: any, silent = false): Promise<any> {
  const key = String(body.client ?? '').toLowerCase();
  const { data: client, error: clientErr } = await admin.from('clients').select('id').eq('storage_key', key).single();
  const clientId = client?.id ?? null;
  if (!clientId) {
    logEfError(kind, key, 'unknown_client_key', clientErr?.message ?? 'no row');
    return err('unknown_client_key', { key, dbError: clientErr?.message });
  }
  if (kind === 'weight' || kind === 'checkin') {
    let weight_id: string | undefined;
    if (body.weightKg) {
      const { data, error: wErr } = await admin.from('weight_logs').insert({
        client_id: clientId, client_key: key, weight_kg: body.weightKg,
        notes: body.notes ?? (kind === 'checkin' ? `check-in wk ${body.week ?? '?'}` : ''),
        logged_at: body.timestamp ?? new Date().toISOString(),
      }).select('id').single();
      if (wErr) {
        logEfError(kind, key, 'weight_log_insert_failed', wErr.message);
        if (!silent) return err('write_failed', { table: 'weight_logs', detail: wErr.message });
      }
      weight_id = data?.id;
    }
    if (kind === 'checkin') {
      const { data, error: cErr } = await admin.from('check_ins').insert({
        client_id: clientId, client_key: key,
        week_number: body.week, weight_kg: body.weightKg,
        energy_1to10: body.energy1to10, sleep_hours: body.sleepHours, stress_1to10: body.stress1to10,
        diet_adherence_1to10: body.dietAdherence1to10,
        training_adherence_1to10: body.trainingAdherence1to10,
        notes: body.notes,
        submitted_at: body.timestamp ?? new Date().toISOString(),
      }).select('id').single();
      if (cErr) {
        logEfError(kind, key, 'check_in_insert_failed', cErr.message);
        if (!silent) return err('write_failed', { table: 'check_ins', detail: cErr.message });
      }
      if (silent) return { checkin_id: data?.id, weight_id };
      return ok({ tab: 'check_ins', id: data?.id, weight_id });
    }
    if (silent) return { weight_id };
    return ok({ tab: 'weight_logs', id: weight_id });
  }
  if (kind === 'meal') {
    const row = {
      client_id: clientId,
      meal_name: body.mealName ?? body.name ?? '',
      notes:     body.swapDesc ?? body.desc ?? '',
      kcal:      body.calActual ?? body.cal ?? 0,
      protein_g: body.pActual   ?? body.p   ?? 0,
      carbs_g:   body.cActual   ?? body.c   ?? 0,
      fat_g:     body.fActual   ?? body.f   ?? 0,
      logged_at: body.timestamp ?? new Date().toISOString(),
    };
    // MEAL-SWAP-FIX 2026-10-11 — idempotency. The shell sends each meal log
    // with the log entry's own time and re-sends that same time on a retry
    // (lost response, Retry tap). A row already stored for this client with
    // the same time and content is that same log arriving twice: answer with
    // the existing row instead of storing a duplicate that double-counts.
    if (body.timestamp) {
      const { data: dup } = await admin.from('meal_logs').select('id')
        .eq('client_id', clientId).eq('logged_at', row.logged_at)
        .eq('meal_name', row.meal_name).eq('notes', row.notes).eq('kcal', row.kcal)
        .limit(1).maybeSingle();
      if (dup?.id) return ok({ tab: 'meal_logs', id: dup.id, deduped: true });
    }
    const { data, error: mErr } = await admin.from('meal_logs').insert(row).select('id').single();
    // A failed insert is a failed save: say so, so the shell keeps the log
    // queued and never shows "synced" for something that was not stored.
    if (mErr) {
      logEfError(kind, key, 'meal_log_insert_failed', mErr.message);
      return err('write_failed', { table: 'meal_logs' });
    }
    return ok({ tab: 'meal_logs', id: data?.id });
  }
  if (kind === 'mealRemove') {
    // FOOD-LOG (Omar 2026-11-19): the client took back a food they logged themselves. Only an "Extra: ..." row of this
    // client at exactly that time and name can go; a plan meal can never be deleted from here. Removing something
    // that is already gone is still a success, so a retry settles.
    const name = String(body.mealName ?? ''), at = String(body.timestamp ?? '');
    if (!name.startsWith('Extra: ') || name.length > 200 || isNaN(Date.parse(at))) return err('bad_request');
    const { data, error: dErr } = await admin.from('meal_logs').delete()
      .eq('client_id', clientId).eq('logged_at', at).eq('meal_name', name).select('id');
    if (dErr) {
      logEfError(kind, key, 'meal_log_delete_failed', dErr.message);
      return err('write_failed', { table: 'meal_logs' });
    }
    return ok({ tab: 'meal_logs', removed: (data ?? []).length });
  }
  if (kind === 'workout') {
    // SET-CORRECTION-V1 — idempotency. The shell mints one reference per
    // performance (one exercise in one session occurrence) BEFORE the row
    // exists and re-sends the same reference on a retry. A write whose
    // reference is already on a row for this client is that same performance
    // arriving twice (lost response, retry, double tap): the existing row is
    // returned and nothing is inserted, so history can never gain a twin.
    const clientRef = String(body.clientRef ?? '').trim() || null;
    if (clientRef) {
      const { data: dupe } = await admin.from('workout_log_entries')
        .select('id').eq('client_id', clientId).eq('client_ref', clientRef).maybeSingle();
      if (dupe?.id) return ok({ tab: 'workout_log_entries', id: dupe.id, deduped: true });
    }
    // ══ SUBSTITUTION-V1 — the AUTHORITATIVE prescribed identity ═════════════
    // A performance can be a coach-approved substitute for the exercise the
    // program asked for. The row records both, and this is the only place that
    // record is created, so it is validated here rather than trusted:
    //
    //   exercise_name            = what was PERFORMED. Never rewritten to the
    //                              prescription: progression, Find Load and
    //                              SET-CORRECTION-V1 all key on it.
    //   prescribed_exercise_name = what the program asked for, or NULL.
    //
    // NULL is the single representation of "performed as prescribed". Every
    // row written before this column existed is NULL and genuinely was
    // performed as prescribed, so their meaning does not change. A value equal
    // to the performed name is collapsed to NULL for the same reason — a row
    // must not claim a substitution that did not happen.
    const _perfName = String(body.exerciseName ?? body.exercise ?? '');
    const _rawRx = String(body.prescribedExerciseName ?? '').trim().slice(0, 200);
    const prescribedEx = (!_rawRx || _rawRx === _perfName.trim()) ? null : _rawRx;
    const { data, error: wkErr } = await admin.from('workout_log_entries').insert({
      client_ref: clientRef,
      prescribed_exercise_name: prescribedEx,
      client_id: clientId, client_key: key,
      exercise_name: body.exerciseName ?? body.exercise ?? '',
      phase_key:  body.phase  != null ? String(body.phase)  : null,
      day_index:  body.dayIdx != null ? Number(body.dayIdx) : null,
      weight:     String(body.weightActual ?? body.weight ?? ''),
      reps_done:  String(body.repsActual   ?? body.reps   ?? ''),
      sets_done:  String(body.setsActual   ?? body.sets   ?? ''),
      rpe:        String(body.rpeActual    ?? body.rpe    ?? ''),
      notes:      body.notes ?? '',
      logged_at:  body.timestamp ?? new Date().toISOString(),
    }).select('id').single();
    if (wkErr) logEfError(kind, key, 'workout_insert_failed', wkErr.message);
    if (!wkErr && data?.id && clientId) {
      try { await _autoProgressAfterWorkout(key, clientId, body); }
      catch (autoErr) { logEfError('autoProgress', key, 'auto_progression_failed', String(autoErr)); }
    }
    return ok({ tab: 'workout_log_entries', id: data?.id });
  }
  if (kind === 'workoutCorrect') {
    // SET-CORRECTION-V1 — in-place correction of ONE workout_log_entries row.
    // Targeting is EXACT and never approximate: the row id the shell kept from
    // its own insert, or the performance reference the shell minted and the row
    // stores. Both are scoped to the authenticated client's id, so a token can
    // only ever correct its own rows and a stale or foreign id matches nothing.
    // A correction that can name neither is REFUSED (no_row_to_correct); it is
    // never widened into a "most recent similar row" match, and no replacement
    // row is inserted. See the targeting note below before changing this.
    const exName = String(body.exerciseName ?? body.exercise ?? '');
    const phaseKey = body.phase != null ? String(body.phase) : null;
    const dayIdx = body.dayIdx != null ? Number(body.dayIdx) : null;
    if (!exName || phaseKey == null || dayIdx == null || isNaN(dayIdx)) {
      return err('bad_params', { detail: 'exerciseName, phase and dayIdx are required' });
    }
    // TARGETING. Exactly two ways to name the row, both scoped to the
    // authenticated client's own id, which comes from the verified token and
    // never from the body:
    //   1. the row id this client's own insert returned, or
    //   2. the performance reference this client minted and the row stores.
    // There is deliberately NO "most recent row that looks similar" fallback:
    // the same exercise can be performed twice on the same day, in the same
    // phase, in two occurrences, and a correction must never land on the wrong
    // one. A correction that can name neither is refused and stays local.
    const clientRef = String(body.clientRef ?? '').trim() || null;
    let targetId: string | null = null;
    if (body.rowId) {
      const { data: owned } = await admin.from('workout_log_entries')
        .select('id').eq('id', String(body.rowId)).eq('client_id', clientId).maybeSingle();
      if (owned?.id) targetId = owned.id;          // another client's id (or a stale one) matches nothing
    }
    if (!targetId && clientRef) {
      const { data: byRef } = await admin.from('workout_log_entries')
        .select('id').eq('client_id', clientId).eq('client_ref', clientRef).maybeSingle();
      if (byRef?.id) targetId = byRef.id;
    }
    // Nothing addressable: the performance was never sent from this device
    // (offline, corrected before the exercise completed, or logged on another
    // device whose reference this one never had). The shell keeps the corrected
    // values locally and marks them; no row is touched and none is created.
    if (!targetId) return err('no_row_to_correct');
    // SET PERFORMANCE ONLY. The columns below are exhaustive and deliberately
    // exclude every identity the row carries: exercise_name (performed),
    // prescribed_exercise_name (SUBSTITUTION-V1), client_ref, id, client_id and
    // logged_at. A correction fixes what the numbers say happened; it can never
    // change WHICH performance this row is, or what it stood in for.
    const { error: upErr } = await admin.from('workout_log_entries').update({
      weight:    String(body.weightActual ?? body.weight ?? ''),
      reps_done: String(body.repsActual   ?? body.reps   ?? ''),
      sets_done: String(body.setsActual   ?? body.sets   ?? ''),
      rpe:       String(body.rpeActual    ?? body.rpe    ?? ''),
      // logged_at is NOT touched: the performance happened when it happened, and
      // every reader orders by it. No corrected_at column is assumed to exist;
      // the correction is marked in notes instead, which is already free text.
      notes:     String(body.notes ?? '') + (body.notes ? ' · ' : '') + 'corrected ' + new Date().toISOString().slice(0, 16).replace('T', ' '),
    }).eq('id', targetId).eq('client_id', clientId);
    if (upErr) { logEfError(kind, key, 'workout_correct_failed', upErr.message); return err('db_error'); }
    // The progression engine reads the latest row for this exercise, which is
    // the row just corrected. Re-evaluate it so next session's prescription
    // comes from what actually happened, not from the number being corrected.
    try { await _autoProgressAfterWorkout(key, clientId, body); }
    catch (autoErr) { logEfError('autoProgress', key, 'auto_progression_failed_after_correction', String(autoErr)); }
    return ok({ tab: 'workout_log_entries', id: targetId, corrected: true });
  }
  if (kind === 'photoUpload') {
    // Weekly check-in photo. `key` is derived from the verified client token,
    // never from the body. Hardened: view is allow-listed, week is coerced to
    // an integer, and the image is validated by magic bytes and size before
    // anything is written — previously both view and week were interpolated
    // into the storage path straight from caller input.
    const view = String(body.view ?? '').toLowerCase();
    if (!(PHOTO_VIEWS as readonly string[]).includes(view)) {
      logEfError('photoUpload', key, 'bad_view', view.slice(0, 40));
      return err('bad_view', { allowed: PHOTO_VIEWS });
    }
    const weekNum = Number(body.week);
    const week = Number.isFinite(weekNum) ? Math.trunc(weekNum) : null;
    if (week !== null && (week < 0 || week > 520)) return err('bad_week');

    // Client shells send bare base64; accept a full data: URL too.
    const rawB64 = String(body.base64 ?? '');
    const dataUrl = rawB64.startsWith('data:')
      ? rawB64
      : `data:${String(body.mimeType ?? 'image/jpeg')};base64,${rawB64}`;
    const dec = decodeImageDataUrl(dataUrl);
    if (!dec.ok) {
      logEfError('photoUpload', key, 'image_rejected', dec.reason);
      return err('image_rejected', { reason: dec.reason });
    }

    const ts   = (body.timestamp ?? new Date().toISOString()).replace(/[:.]/g, '-');
    const path = `${key}/wk${week ?? 0}/${view}-${ts}.${dec.ext}`;
    const { error: upErr } = await admin.storage.from(PHOTO_BUCKET)
      .upload(path, dec.bytes, { contentType: dec.mime, upsert: true });
    if (upErr) {
      logEfError('photoUpload', key, 'storage_upload_failed', upErr.message);
      return err('storage_upload_failed', { detail: upErr.message });
    }
    // NOTE: no getPublicUrl(). The bucket is private; photosGet signs on read.
    // original_base64_sha256 stores the SHA-256 of the DECODED image bytes
    // (not of the base64 text) so it is encoding-independent and usable for
    // duplicate detection. No prior code wrote this column.
    const { data, error: insErr } = await admin.from('photo_uploads').insert({
      client_id: clientId, client_key: key, week, view,
      source: 'checkin', intake_id: null,
      mime_type: dec.mime, bytes_size: dec.bytes.byteLength,
      original_base64_sha256: await sha256Bytes(dec.bytes),
      storage_url: null, storage_path: path,
      uploaded_at: body.timestamp ?? new Date().toISOString(),
    }).select('id').single();
    if (insErr) {
      logEfError('photoUpload', key, 'photo_insert_failed', insErr.message);
      return err('write_failed', { table: 'photo_uploads', detail: insErr.message });
    }
    return ok({ tab: 'photo_uploads', id: data?.id, path });
  }
  return err('unknown_write_kind');
}

async function queueInsert(kind: string, body: any, reason: string): Promise<any> {
  const { data } = await admin.from('legacy_intake_queue').insert({
    client_key: String(body.client ?? '').toLowerCase(),
    type: kind,
    week: body.week, weight_kg: body.weightKg,
    energy_1to10: body.energy1to10, sleep_hours: body.sleepHours, stress_1to10: body.stress1to10,
    diet_adh_1to10: body.dietAdherence1to10, train_adh_1to10: body.trainingAdherence1to10,
    notes: body.notes, reason,
    received_at: body.timestamp ?? new Date().toISOString(),
    raw_body_json: body,
  }).select('id').single();
  return data ?? { id: null };
}

async function isKnownActiveRosterKey(key: string): Promise<boolean> {
  const { data } = await admin.from('roster_snapshots').select('roster_json').order('snapshot_ts', { ascending: false }).limit(1).single();
  const roster = (data?.roster_json ?? []) as any[];
  return roster.some((c) => String(c.storageKey).toLowerCase() === key && String(c.accessStatus ?? '').toLowerCase() === 'active');
}

// ============================================================================
// PUBLIC INTAKE — safe ingestion
//
// Replaces the previous handler, which spread `...body` straight into the
// insert (mass assignment), never checked the DB error, and returned ok:true
// after a failed write. Nothing about a caller's payload can now reach a
// canonical field: id, submitted_at, status, linked_client_id and every
// storage path are server-controlled.
// ============================================================================

// Form field -> DB column. This allow-list IS the security boundary: a key
// that is not in it cannot reach the database, whatever the caller sends.
const INTAKE_FIELD_MAP: Record<string, string> = {
  fullName:           'full_name',
  age:                'age',
  sex:                'sex',
  heightCm:           'height_cm',
  weightKg:           'weight_kg',
  location:           'location',
  phone:              'phone',
  email:              'email',
  goal:               'goal',
  successVision:      'success_vision',
  whyNow:             'why_now',
  trainingHistory:    'training_history',
  currentRoutine:     'current_routine',
  stoppedConsistency: 'stopped_consistency',
  daysPerWeek:        'days_per_week',
  trainingLocation:   'training_location',
  trainingTime:       'training_time',
  jobActivity:        'job_activity',
  mealsPerDay:        'meals_per_day',
  foodRestrictions:   'food_restrictions',
  tracksMacros:       'tracks_macros',
  enjoyEating:        'enjoy_eating',
  mealVariety:        'meal_variety',
  injuries:           'injuries',
  sleepHours:         'sleep_hours',
  stressLevel:        'stress_level',
  // Omar 2026-10-13: what the meal-plan agents used to guess
  halalPref:          'halal_pref',
  workDays:           'work_days',
  workHours:          'work_hours',
  cookingTime:        'cooking_time',
  shakesOk:           'shakes_ok',
  foodOut:            'food_out',
};
// Server-side mirror of the form's own min/max. Never trust the browser.
const INTAKE_NUMERIC: Record<string, [number, number]> = {
  age:           [12, 99],
  height_cm:     [120, 230],
  weight_kg:     [30, 250],
  days_per_week: [1, 7],
  meals_per_day: [1, 8],
  sleep_hours:   [3, 12],
};
// Confirmed live column types: age integer, days_per_week smallint,
// meals_per_day smallint. Reject fractional input rather than letting
// Postgres round or error at insert time.
const INTAKE_INTEGER = new Set(['age', 'days_per_week', 'meals_per_day']);
const INTAKE_ENUM: Record<string, string[]> = {
  sex:               ['male', 'female'],
  training_location: ['gym', 'home', 'hybrid'],
  job_activity:      ['sedentary', 'moderate', 'active', 'very_active'],
  tracks_macros:     ['yes_actively', 'have_app', 'no'],
  meal_variety:      ['variety', 'rotating', 'repetitive'],
  stress_level:      ['low', 'moderate', 'high'],
  halal_pref:        ['halal_only', 'prefer', 'no'],
  cooking_time:      ['minimal', 'some', 'plenty', 'batch'],
  shakes_ok:         ['yes', 'sometimes', 'no'],
  food_out:          ['rarely', 'weekly', 'often'],
};
// work_days: comma-separated weekday codes (each at most once) or 'varies'
const WORK_DAYS_RE = /^(varies|(mon|tue|wed|thu|fri|sat|sun)(,(mon|tue|wed|thu|fri|sat|sun)){0,6})$/;
const INTAKE_TEXT_MAX = 4000;

function intakePhotoPath(intakeId: string, view: string, ext: string): string {
  // Deterministic and entirely server-derived: the DB-generated intake UUID
  // plus an allow-listed view. No caller input reaches this string.
  return `intakes/${intakeId}/${view}.${ext}`;
}

// Whitelist + validate the intake's scalar answers (pure; unit-tested in tests/intake_preferences.test.js).
function validateIntakeFields(body: any): { row: Record<string, unknown>; fieldErrors: Record<string, string> } {
  const row: Record<string, unknown> = {};
  const fieldErrors: Record<string, string> = {};
  for (const [formKey, col] of Object.entries(INTAKE_FIELD_MAP)) {
    const raw = body?.[formKey];
    if (raw === undefined || raw === null || raw === '') continue;
    if (INTAKE_NUMERIC[col]) {
      const n = Number(raw);
      const [lo, hi] = INTAKE_NUMERIC[col];
      if (!Number.isFinite(n) || n < lo || n > hi) { fieldErrors[formKey] = `out_of_range_${lo}_${hi}`; continue; }
      if (INTAKE_INTEGER.has(col) && !Number.isInteger(n)) { fieldErrors[formKey] = 'must_be_whole_number'; continue; }
      row[col] = n;
      continue;
    }
    const s = String(raw);
    if (col === 'work_days') {
      const parts = s.toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
      const v = parts.join(',');
      if (!WORK_DAYS_RE.test(v) || new Set(parts).size !== parts.length) { fieldErrors[formKey] = 'not_an_allowed_value'; continue; }
      row[col] = v;
      continue;
    }
    if (INTAKE_ENUM[col]) {
      if (!INTAKE_ENUM[col].includes(s)) { fieldErrors[formKey] = 'not_an_allowed_value'; continue; }
      row[col] = s;
      continue;
    }
    if (s.length > INTAKE_TEXT_MAX) { fieldErrors[formKey] = 'too_long'; continue; }
    row[col] = s;
  }
  return { row, fieldErrors };
}

async function intakeSubmit(body: any) {
  // ── 1. Idempotency / resume key. A browser-generated UUID identifies one
  //      submission ATTEMPT and is replayed on every retry. Idempotency token
  //      only: no identity, no access, no influence on client linkage.
  const rawKey = typeof body?.submissionKey === 'string' ? body.submissionKey.trim().toLowerCase() : '';
  const submissionKey = UUID_RE.test(rawKey) ? rawKey : null;

  // ── 2. Whitelist + validate scalars (validateIntakeFields). Runs on every attempt, including
  //      retries, so a mutated retry payload cannot smuggle anything in.
  const { row, fieldErrors } = validateIntakeFields(body);
  if (!row.full_name) fieldErrors.fullName = 'required';
  if (Object.keys(fieldErrors).length) return err('validation_failed', { fields: fieldErrors });

  // ── 3. Validate every image supplied in THIS request, before any mutation.
  const supplied: Record<string, { bytes: Uint8Array; ext: string; mime: string }> = {};
  const photoErrors: Record<string, string> = {};
  let totalBytes = 0;
  for (const view of PHOTO_VIEWS) {
    const raw = body?.['photo' + view.charAt(0).toUpperCase() + view.slice(1)];
    if (raw === undefined || raw === null || raw === '') continue;   // not selected — legitimate
    const dec = decodeImageDataUrl(raw);
    if (!dec.ok) { photoErrors[view] = dec.reason; continue; }
    totalBytes += dec.bytes.byteLength;
    supplied[view] = { bytes: dec.bytes, ext: dec.ext, mime: dec.mime };
  }
  if (Object.keys(photoErrors).length)     return err('image_rejected', { photos: photoErrors });
  const suppliedViews = Object.keys(supplied);
  if (suppliedViews.length > MAX_IMAGES)   return err('too_many_images', { max: MAX_IMAGES });
  if (totalBytes > MAX_TOTAL_IMAGE_BYTES)  return err('payload_too_large', { max: MAX_TOTAL_IMAGE_BYTES });

  // ── 4. Resume or create. A submission_key NEVER produces a second intake.
  let existing: any = null;
  if (submissionKey) {
    const { data } = await admin.from('intakes')
      .select('id, ingestion_state, ingestion_expected_views, photo_front_path, photo_side_path, photo_back_path')
      .eq('submission_key', submissionKey).maybeSingle();
    existing = data ?? null;
  }

  // CASE 1 — already fully ingested. Idempotent success, no re-upload, no new row.
  if (existing && existing.ingestion_state === 'complete') {
    return ok({
      intakeId: existing.id, deduped: true, ingestionState: 'complete',
      photos: photoStatusMap(existing),
    });
  }

  // CASE 2 — resume a pending / photo_failed submission on its existing row.
  let intakeId!: string;
  let stored!: Record<string, string | null>;
  let expected!: string[];
  let joinedRace = false;

  if (!existing) {
    const firstExpected = PHOTO_VIEWS.filter(v => suppliedViews.includes(v));
    row.submitted_at             = new Date().toISOString();   // server clock is canonical
    row.status                   = 'new';                      // business lifecycle — server owned
    row.submission_key           = submissionKey;
    row.ingestion_expected_views = firstExpected.length ? firstExpected : null;
    // A no-photo intake is complete the moment the row lands.
    row.ingestion_state          = firstExpected.length ? 'pending' : 'complete';
    const { data: created, error: insErr } = await admin.from('intakes')
      .insert(row).select('id').single();

    if (insErr || !created?.id) {
      // ── SAME-KEY RACE ────────────────────────────────────────────────────
      // Two concurrent requests can both find nothing and both insert; the
      // loser trips intakes_submission_key_uniq. That is a legitimate
      // double-submit, NOT a server error. Load the winner's canonical row
      // and join its submission instead of failing the person.
      const raced = submissionKey && /submission_key|duplicate key|23505/i.test(
        (insErr?.message ?? '') + ' ' + ((insErr as any)?.code ?? ''));
      if (raced) {
        const { data: winner } = await admin.from('intakes')
          .select('id, ingestion_state, ingestion_expected_views, photo_front_path, photo_side_path, photo_back_path')
          .eq('submission_key', submissionKey).maybeSingle();
        if (winner) {
          if (winner.ingestion_state === 'complete') {
            return ok({ intakeId: winner.id, deduped: true, ingestionState: 'complete',
                        photos: photoStatusMap(winner) });
          }
          existing = winner;
          joinedRace = true;
        }
      }
      if (!existing) {
        logEfError('intakeSubmit', null, 'intake_insert_failed', insErr?.message ?? 'no row');
        return err('intake_insert_failed', { detail: insErr?.message ?? 'no row returned' });
      }
    } else {
      intakeId = created.id;
      stored = { front: null, side: null, back: null };
      expected = firstExpected;
      if (!expected.length) {
        return ok({ intakeId, deduped: false, ingestionState: 'complete',
                    photos: { front: 'absent', side: 'absent', back: 'absent' } });
      }
    }
  }

  if (existing) {
    intakeId = existing.id;
    stored = { front: existing.photo_front_path, side: existing.photo_side_path, back: existing.photo_back_path };
    // Views the original attempt committed to, plus anything this retry adds.
    // A retry cannot quietly drop a view the prospect already selected.
    const prior: string[] = Array.isArray(existing.ingestion_expected_views) ? existing.ingestion_expected_views : [];
    expected = PHOTO_VIEWS.filter(v => prior.includes(v) || suppliedViews.includes(v) || stored[v]);
  }

  // ── 5. A view the prospect selected, that is not stored and whose bytes are
  //      not in this request, cannot be recovered here. The ANSWERS ARE KEPT;
  //      the caller is told to reselect that photo. Never a fake success.
  const missing = expected.filter(v => !stored[v] && !supplied[v]);
  if (missing.length) {
    await markIngestion(intakeId!, 'photo_failed', expected, {});
    return err('photo_reselection_required', {
      intakeId, ingestionState: 'photo_failed', views: missing,
      detail: 'Answers are saved. Reselect these photos and submit again.',
    });
  }

  // ── 6. Upload only what is not already stored.
  //
  //      Re-read the row first: a concurrent request with the same key may
  //      have confirmed a view since step 4. Picking that up here is what
  //      makes "the other request already stored Front" a SATISFIED view
  //      rather than a redundant upload.
  //
  //      Paths are deterministic by (intake_id, view), so even when two
  //      requests do race onto the same path, upsert writes identical bytes
  //      to one object — a collision can never produce a duplicate or a
  //      spurious "already exists" failure.
  const { data: fresh } = await admin.from('intakes')
    .select('photo_front_path, photo_side_path, photo_back_path')
    .eq('id', intakeId!).maybeSingle();
  if (fresh) {
    for (const v of PHOTO_VIEWS) stored[v] = stored[v] ?? fresh['photo_' + v + '_path'];
  }

  const pathPatch: Record<string, string> = {};
  for (const view of expected) {
    if (stored[view]) continue;                       // already confirmed — never re-uploaded
    const img = supplied[view];
    const path = intakePhotoPath(intakeId, view, img.ext);
    const { error: upErr } = await admin.storage.from(PHOTO_BUCKET)
      .upload(path, img.bytes, { contentType: img.mime, upsert: true });
    if (upErr) {
      logEfError('intakeSubmit', intakeId, 'intake_photo_upload_failed', upErr.message);
      // Persist whatever DID succeed so the retry can skip it, keep the
      // answers, and report failure honestly. The intake row is NOT deleted.
      await markIngestion(intakeId!, 'photo_failed', expected, pathPatch);
      return err('photo_upload_failed', {
        intakeId, ingestionState: 'photo_failed', view, detail: upErr.message,
      });
    }
    pathPatch['photo_' + view + '_path'] = path;
  }

  // ── 7. Every selected view is stored. Persist paths and complete, in one
  //      write, so 'complete' can never be set without its paths.
  const { error: updErr } = await admin.from('intakes').update({
    ...pathPatch,
    ingestion_state: 'complete',
    ingestion_expected_views: expected.length ? expected : null,
  }).eq('id', intakeId!);
  if (updErr) {
    logEfError('intakeSubmit', intakeId!, 'intake_path_update_failed', updErr.message);
    await markIngestion(intakeId!, 'photo_failed', expected, pathPatch);
    return err('photo_link_failed', { intakeId, ingestionState: 'photo_failed', detail: updErr.message });
  }

  const finalPaths = { ...stored, ...Object.fromEntries(Object.entries(pathPatch).map(([k, v]) => [k.slice(6, -5), v])) };
  return ok({
    intakeId, deduped: !!existing || joinedRace, ingestionState: 'complete',
    photos: {
      front: finalPaths.front ? 'stored' : 'absent',
      side:  finalPaths.side  ? 'stored' : 'absent',
      back:  finalPaths.back  ? 'stored' : 'absent',
    },
  });
}

function photoStatusMap(intakeRow: any) {
  return {
    front: intakeRow.photo_front_path ? 'stored' : 'absent',
    side:  intakeRow.photo_side_path  ? 'stored' : 'absent',
    back:  intakeRow.photo_back_path  ? 'stored' : 'absent',
  };
}

// Records ingestion progress WITHOUT ever discarding the prospect's answers.
// Successfully stored objects are kept: their paths are deterministic, so a
// retry reuses them instead of uploading again.
async function markIngestion(intakeId: string, state: string, expected: string[], pathPatch: Record<string, string>) {
  // 'complete' is TERMINAL. A slower concurrent request that fails after a
  // faster one already finished must never drag the submission backwards to
  // photo_failed — the guard below makes that write a no-op.
  let q = admin.from('intakes').update({
    ...pathPatch,
    ingestion_state: state,
    ingestion_expected_views: expected.length ? expected : null,
  }).eq('id', intakeId);
  if (state !== 'complete') q = q.neq('ingestion_state', 'complete');
  const { error } = await q;
  if (error) logEfError('intakeSubmit', intakeId, 'ingestion_mark_failed', error.message);
}

// ── COACH: list intakes for the link picker ────────────────────────────────
async function intakeList(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const { data, error } = await admin.from('intakes')
    .select('id, submitted_at, full_name, phone, email, weight_kg, status, ingestion_state, linked_client_id, photo_front_path, photo_side_path, photo_back_path, photo_front_url, photo_side_url, photo_back_url')
    .order('submitted_at', { ascending: false });
  if (error) return err('intake_list_failed', { detail: error.message });
  // Resolve linked client UUIDs to storage keys server-side so the dashboard
  // never has to know or handle raw client UUIDs.
  const linkedIds = [...new Set((data ?? []).map((i: any) => i.linked_client_id).filter(Boolean))];
  const keyById: Record<string, string> = {};
  if (linkedIds.length) {
    const { data: cs } = await admin.from('clients').select('id, storage_key').in('id', linkedIds);
    for (const c of (cs ?? [])) keyById[c.id] = c.storage_key;
  }
  const rows = (data ?? []).map((i: any) => ({
    intakeId:    i.id,
    submittedAt: i.submitted_at,
    fullName:    i.full_name,
    phone:       i.phone,
    email:       i.email,
    weightKg:    i.weight_kg,
    status:         i.status,
    ingestionState: i.ingestion_state ?? 'complete',
    linkedClientId:   i.linked_client_id ?? null,
    linkedStorageKey: i.linked_client_id ? (keyById[i.linked_client_id] ?? null) : null,
    photoViews:  PHOTO_VIEWS.filter(v => i['photo_' + v + '_path']),
    legacyPhotoViews: PHOTO_VIEWS.filter(v => !i['photo_' + v + '_path'] && i['photo_' + v + '_url']),
  }));
  return ok({ intakes: rows });
}

// ── COACH: read ONE intake's coaching answers (READ-ONLY) ──────────────────
// Used by the LOCKED IN trusted acquisition helper to build an immutable client
// snapshot. SELECT only: no insert/update/upsert/delete/rpc/storage call. Scoped
// to exactly one intake UUID; unknown or malformed ids fail closed. Returns only
// coaching-relevant columns: no phone, email, location, full name or photo
// paths/URLs (identity is resolved by the caller from intakeList).
const INTAKE_COACHING_COLUMNS = [
  'id', 'submitted_at', 'status', 'ingestion_state', 'linked_client_id',
  'age', 'sex', 'height_cm', 'weight_kg',
  'goal', 'success_vision', 'why_now',
  'training_history', 'current_routine', 'stopped_consistency',
  'days_per_week', 'training_location', 'training_time', 'job_activity',
  'meals_per_day', 'food_restrictions', 'tracks_macros', 'enjoy_eating', 'meal_variety',
  'injuries', 'sleep_hours', 'stress_level',
  'halal_pref', 'work_days', 'work_hours', 'cooking_time', 'shakes_ok', 'food_out',
];
async function intakeGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const intakeId = String(body?.intakeId ?? '').trim().toLowerCase();
  if (!UUID_RE.test(intakeId)) return err('bad_intake_id');
  const { data: intake, error } = await admin.from('intakes')
    .select(INTAKE_COACHING_COLUMNS.join(', ')).eq('id', intakeId).maybeSingle();
  if (error) return err('intake_get_failed', { detail: error.message });
  if (!intake) return err('unknown_intake');
  let linkedStorageKey: string | null = null;
  if ((intake as any).linked_client_id) {
    const { data: c } = await admin.from('clients').select('storage_key')
      .eq('id', (intake as any).linked_client_id).maybeSingle();
    linkedStorageKey = c?.storage_key ?? null;
  }
  const { linked_client_id: _omit, ...fields } = intake as any;   // raw client UUID never leaves the server
  return ok({ intake: fields, linkedStorageKey });
}

// ── COACH MEDIA: video / voice-note / Loom feedback on a check-in (Omar 2026-11-27, CoachVault parity) ─────────────
// Omar records (or uploads, or pastes a Loom link) inside the check-in review; it lands in that client's app.
// Files live in the PRIVATE `coach-media` bucket under `<client_key>/<uuid>.<ext>`. Nothing is ever public:
//   coach   coachMediaUploadUrl  { coachToken, client, kind, mime, bytes }     -> one signed upload URL for a fresh path
//           coachMediaCreate     { coachToken, client, kind, path|url, ... }   -> the row (file must already be uploaded)
//           coachMediaList       { coachToken, client }                        -> that client's media + signed URLs
//           coachMediaDelete     { coachToken, id }                            -> hidden from the client, file removed
//   client  clientMediaList      { token, storageKey }  -> ONLY their own rows, signed URLs that expire (MEDIA_URL_TTL_SEC)
//           clientMediaSeen      { token, storageKey, id } -> stamps seen_at on their OWN row only
// The client's key always comes from the verified token, never from the body. Storage paths never leave the server.
const MEDIA_BUCKET = 'coach-media';
const MEDIA_URL_TTL_SEC = 60 * 60;                  // a 5-minute video still plays after a pause; re-listed after that
const MEDIA_MAX_BYTES = 50 * 1024 * 1024;           // = the bucket's file_size_limit (Supabase free-plan cap)
const MEDIA_MAX_SEC = 5 * 60;
const MEDIA_KEY_RE = /^[a-z0-9_]{1,64}$/;
const MEDIA_MIME: Record<string, { kind: 'video' | 'audio'; ext: string }> = {
  'video/mp4': { kind: 'video', ext: 'mp4' }, 'video/quicktime': { kind: 'video', ext: 'mov' }, 'video/webm': { kind: 'video', ext: 'webm' },
  'audio/mp4': { kind: 'audio', ext: 'm4a' }, 'audio/x-m4a': { kind: 'audio', ext: 'm4a' }, 'audio/aac': { kind: 'audio', ext: 'aac' },
  'audio/mpeg': { kind: 'audio', ext: 'mp3' }, 'audio/webm': { kind: 'audio', ext: 'webm' }, 'audio/ogg': { kind: 'audio', ext: 'ogg' },
};
const LOOM_RE = /^https:\/\/(www\.)?loom\.com\/(share|embed)\/([0-9a-f]{20,40})(\?[^\s"'<>]*)?$/i;
const MEDIA_COLS = 'id, client_key, kind, storage_path, url, mime_type, bytes_size, checkin_ts, week, duration_sec, created_at, seen_at';
function mediaMime(m: unknown): string { return String(m ?? '').split(';')[0].trim().toLowerCase(); }
function mediaPathOk(key: string, p: unknown): p is string {
  return typeof p === 'string' && new RegExp('^' + key + '/[0-9a-f-]{36}\\.(mp4|mov|webm|m4a|aac|mp3|ogg)$').test(p);
}
async function mediaClientExists(key: string): Promise<boolean> {
  const { data } = await admin.from('clients').select('id').eq('storage_key', key).maybeSingle();
  return !!data;
}
// One batched signing call; each row gets { url, urlExpiresAt } and loses storage_path.
async function mediaShape(rows: any[], forCoach: boolean) {
  const paths = rows.map((r) => r.storage_path).filter(Boolean) as string[];
  const signed: Record<string, string> = {};
  if (paths.length) {
    const { data, error } = await admin.storage.from(MEDIA_BUCKET).createSignedUrls(paths, MEDIA_URL_TTL_SEC);
    if (error) logEfError('media', null, 'sign_failed', error.message);
    for (const s of (data ?? [])) if (s && (s as any).signedUrl && !(s as any).error) signed[(s as any).path] = (s as any).signedUrl;
  }
  const exp = new Date(Date.now() + MEDIA_URL_TTL_SEC * 1000).toISOString();
  return rows.map((r) => {
    const out: Record<string, unknown> = {
      id: r.id, kind: r.kind, mime: r.mime_type ?? null, durationSec: r.duration_sec ?? null,
      checkinTs: r.checkin_ts ?? null, week: r.week ?? null, createdAt: r.created_at, seenAt: r.seen_at ?? null,
      url: r.kind === 'loom' ? r.url : (signed[r.storage_path] ?? null),
      urlExpiresAt: r.kind === 'loom' ? null : (signed[r.storage_path] ? exp : null),
    };
    if (forCoach) out.bytes = r.bytes_size ?? null;
    return out;
  });
}
async function coachMediaUploadUrl(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.client ?? '').toLowerCase();
  if (!MEDIA_KEY_RE.test(key)) return err('bad_client');
  const mime = mediaMime(body?.mime), m = MEDIA_MIME[mime];
  if (!m || m.kind !== body?.kind) return err('bad_type', { allowed: Object.keys(MEDIA_MIME) });
  const bytes = Number(body?.bytes);
  if (!(bytes > 0)) return err('bad_size');
  if (bytes > MEDIA_MAX_BYTES) return err('too_big', { maxBytes: MEDIA_MAX_BYTES });
  if (!(await mediaClientExists(key))) return err('unknown_client');
  const path = `${key}/${crypto.randomUUID()}.${m.ext}`;
  const { data, error } = await admin.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
  if (error || !data?.signedUrl) return err('upload_url_failed', { detail: error?.message });
  return ok({ path, uploadUrl: data.signedUrl, maxBytes: MEDIA_MAX_BYTES });
}
async function coachMediaCreate(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.client ?? '').toLowerCase();
  if (!MEDIA_KEY_RE.test(key)) return err('bad_client');
  const kind = String(body?.kind ?? '');
  if (!['video', 'audio', 'loom'].includes(kind)) return err('bad_kind');
  if (!(await mediaClientExists(key))) return err('unknown_client');
  const dur = body?.durationSec == null || body.durationSec === '' ? null : Math.round(Number(body.durationSec));
  if (dur !== null && !(dur >= 0 && dur <= MEDIA_MAX_SEC + 30)) return err('too_long', { maxSec: MEDIA_MAX_SEC });
  const week = body?.week == null || body.week === '' ? null : Math.round(Number(body.week));
  const row: Record<string, unknown> = {
    client_key: key, kind, duration_sec: dur, week: Number.isFinite(week as number) ? week : null,
    checkin_ts: body?.checkinTs ? String(body.checkinTs).slice(0, 64) : null,
  };
  if (kind === 'loom') {
    const url = String(body?.url ?? '').trim();
    if (!LOOM_RE.test(url)) return err('bad_loom_url');
    row.url = url;
  } else {
    const path = body?.path;
    if (!mediaPathOk(key, path)) return err('bad_path');          // only a path under THIS client's folder
    const mime = mediaMime(body?.mime), m = MEDIA_MIME[mime];
    if (!m || m.kind !== kind || !path.endsWith('.' + m.ext)) return err('bad_type');
    const dir = path.slice(0, path.lastIndexOf('/')), name = path.slice(path.lastIndexOf('/') + 1);
    const { data: listed } = await admin.storage.from(MEDIA_BUCKET).list(dir, { search: name });
    const obj = (listed ?? []).find((f: any) => f.name === name);
    if (!obj) return err('not_uploaded');
    const size = Number((obj as any)?.metadata?.size ?? 0) || null;
    if (size && size > MEDIA_MAX_BYTES) { await admin.storage.from(MEDIA_BUCKET).remove([path]); return err('too_big'); }
    const { data: dup } = await admin.from('coach_media').select('id').eq('storage_path', path).maybeSingle();
    if (dup) return err('already_saved');
    Object.assign(row, { storage_path: path, mime_type: mime, bytes_size: size });
  }
  const { data, error } = await admin.from('coach_media').insert(row).select(MEDIA_COLS).single();
  if (error || !data) { logEfError('coachMediaCreate', key, 'insert_failed', String(error?.message)); return err('save_failed'); }
  return ok({ media: (await mediaShape([data], true))[0] });
}
async function coachMediaList(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.client ?? '').toLowerCase();
  if (!MEDIA_KEY_RE.test(key)) return err('bad_client');
  const { data, error } = await admin.from('coach_media').select(MEDIA_COLS)
    .eq('client_key', key).is('deleted_at', null).order('created_at', { ascending: false }).limit(50);
  if (error) return err('read_failed');
  return ok({ media: await mediaShape(data ?? [], true), signedUrlTtlSec: MEDIA_URL_TTL_SEC });
}
async function coachMediaDelete(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const id = String(body?.id ?? '').toLowerCase();
  if (!UUID_RE.test(id)) return err('bad_id');
  const { data: row } = await admin.from('coach_media').select('id, storage_path, deleted_at').eq('id', id).maybeSingle();
  if (!row) return err('not_found');
  if (!row.deleted_at) {
    const { error } = await admin.from('coach_media').update({ deleted_at: new Date().toISOString() }).eq('id', id);
    if (error) return err('delete_failed');
  }
  if (row.storage_path) await admin.storage.from(MEDIA_BUCKET).remove([row.storage_path]);   // file gone; row kept as a record
  return ok({ id });
}
async function clientMediaList(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(v.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'manual_coach_review');
  if (!gate.ok) return capabilityDenied(gate.reason);
  const { data, error } = await admin.from('coach_media').select(MEDIA_COLS)
    .eq('client_key', key).is('deleted_at', null).order('created_at', { ascending: false }).limit(20);
  if (error) return err('read_failed');
  return ok({ media: await mediaShape(data ?? [], false), signedUrlTtlSec: MEDIA_URL_TTL_SEC });
}
async function clientMediaSeen(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(v.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'manual_coach_review');
  if (!gate.ok) return capabilityDenied(gate.reason);
  const id = String(body?.id ?? '').toLowerCase();
  if (!UUID_RE.test(id)) return err('bad_id');
  const { data, error } = await admin.from('coach_media').update({ seen_at: new Date().toISOString() })
    .eq('id', id).eq('client_key', key).is('seen_at', null).is('deleted_at', null).select('id');
  if (error) return err('write_failed');
  return ok({ updated: (data ?? []).length });
}
// ── end COACH MEDIA ──

// ── COACH: one intake's baseline photos as short-lived signed URLs (Omar 2026-10-19, physique agent) ──
// READ-ONLY, coach-only. Lets the onboarding autopilot assess a NEW intake's photos before it is linked to a client
// (photosGet only covers linked clients). The paths come from this intake's own row - never from the request - and
// are never returned; only signed URLs (same TTL as photosGet) leave the server.
async function intakePhotosGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const intakeId = String(body?.intakeId ?? '').trim().toLowerCase();
  if (!UUID_RE.test(intakeId)) return err('bad_intake_id');
  const { data: row, error } = await admin.from('intakes')
    .select('photo_front_path, photo_side_path, photo_back_path').eq('id', intakeId).maybeSingle();
  if (error) return err('intake_get_failed');
  if (!row) return err('unknown_intake');
  const views = (['front', 'side', 'back'] as const).map((v) => ({ view: v, path: (row as any)[`photo_${v}_path`] as string | null }))
    .filter((x) => typeof x.path === 'string' && x.path.startsWith(`intakes/${intakeId}/`));
  if (!views.length) return ok({ photos: [], signedUrlTtlSec: SIGNED_URL_TTL_SEC });
  const { data: signed, error: sErr } = await admin.storage.from(PHOTO_BUCKET)
    .createSignedUrls(views.map((x) => x.path as string), SIGNED_URL_TTL_SEC);
  if (sErr || !signed) return err('sign_failed');
  const photos = views.map((x, n) => ({ view: x.view, url: signed[n]?.signedUrl ?? null, urlKind: signed[n]?.signedUrl ? 'signed' : 'unavailable' }));
  return ok({ photos, signedUrlTtlSec: SIGNED_URL_TTL_SEC });
}

// ── COACH: link an intake to a client, then promote its baseline photos ────
// Linkage is by exact intake UUID chosen by the coach. Name slugs are never
// consulted and nothing is ever matched automatically.
async function intakeLink(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const intakeId = String(body?.intakeId ?? '').trim().toLowerCase();
  if (!UUID_RE.test(intakeId)) return err('bad_intake_id');
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  if (!storageKey) return err('bad_storageKey');

  const { data: client } = await admin.from('clients')
    .select('id, storage_key').eq('storage_key', storageKey).single();
  if (!client) return err('unknown_client', { storageKey });

  const { data: intake } = await admin.from('intakes')
    .select('id, submitted_at, linked_client_id, photo_front_path, photo_side_path, photo_back_path')
    .eq('id', intakeId).single();
  if (!intake) return err('unknown_intake');

  // Never silently re-point an intake that is already attached elsewhere.
  if (intake.linked_client_id && intake.linked_client_id !== client.id) {
    return err('intake_already_linked', { linkedClientId: intake.linked_client_id });
  }
  if (!intake.linked_client_id) {
    const { error: linkErr } = await admin.from('intakes')
      .update({ linked_client_id: client.id, status: 'linked' }).eq('id', intakeId);
    if (linkErr) {
      logEfError('intakeLink', storageKey, 'intake_link_failed', linkErr.message);
      return err('intake_link_failed', { detail: linkErr.message });
    }
  }
  const promoted = await promoteIntakeBaseline(intake, client);
  return ok({ intakeId, clientId: client.id, storageKey, promoted });
}

// ── COACH: re-run promotion for an already linked intake ───────────────────
async function intakePromote(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const intakeId = String(body?.intakeId ?? '').trim().toLowerCase();
  if (!UUID_RE.test(intakeId)) return err('bad_intake_id');
  const { data: intake } = await admin.from('intakes')
    .select('id, submitted_at, linked_client_id, photo_front_path, photo_side_path, photo_back_path')
    .eq('id', intakeId).single();
  if (!intake) return err('unknown_intake');
  if (!intake.linked_client_id) return err('intake_not_linked');
  const { data: client } = await admin.from('clients')
    .select('id, storage_key').eq('id', intake.linked_client_id).single();
  if (!client) return err('unknown_client');
  const promoted = await promoteIntakeBaseline(intake, client);
  return ok({ intakeId, clientId: client.id, storageKey: client.storage_key, promoted });
}

// Idempotent baseline promotion. Guarded twice: a pre-check, plus the partial
// unique index photo_uploads_intake_view_uniq which makes a concurrent double
// promotion impossible. One Storage object, one canonical path — the intake's
// object IS the baseline object; nothing is copied.
async function promoteIntakeBaseline(intake: any, client: any): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const view of PHOTO_VIEWS) {
    const path = intake['photo_' + view + '_path'];
    if (!path) { out[view] = 'no_photo'; continue; }

    const { data: existing } = await admin.from('photo_uploads')
      .select('id').eq('intake_id', intake.id).eq('view', view).eq('source', 'intake').maybeSingle();
    if (existing) { out[view] = 'already_promoted'; continue; }

    // bytes_size is best-effort metadata; its absence must never block a promotion.
    let bytes: number | null = null;
    try {
      const dir = path.slice(0, path.lastIndexOf('/'));
      const name = path.slice(path.lastIndexOf('/') + 1);
      const { data: listed } = await admin.storage.from(PHOTO_BUCKET).list(dir, { search: name });
      bytes = (listed ?? []).find((f: any) => f.name === name)?.metadata?.size ?? null;
    } catch { /* metadata only */ }

    const { error: insErr } = await admin.from('photo_uploads').insert({
      client_id:   client.id,
      client_key:  client.storage_key,
      week:        null,               // a baseline is not a week
      view,
      source:      'intake',
      intake_id:   intake.id,
      mime_type:   'image/jpeg',
      bytes_size:  bytes,
      storage_url: null,               // private bucket — photosGet signs on read
      storage_path: path,
      uploaded_at: intake.submitted_at,
    });
    if (insErr) {
      // The unique index firing means another run already promoted this view.
      if (/photo_uploads_intake_view_uniq/i.test(insErr.message || '')) { out[view] = 'already_promoted'; continue; }
      logEfError('promoteIntakeBaseline', client.storage_key, 'promote_insert_failed', insErr.message);
      out[view] = 'failed';
      continue;
    }
    out[view] = 'promoted';
  }
  return out;
}

async function legacyQueueGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const { data } = await admin.from('legacy_intake_queue').select('*').order('received_at', { ascending: false });
  const counts = { pending: 0, promoted: 0, rejected: 0 };
  (data ?? []).forEach((r: any) => { counts[r.status as keyof typeof counts] = (counts[r.status as keyof typeof counts] ?? 0) + 1; });
  return ok({ rows: data ?? [], counts });
}

async function legacyQueuePromote(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const { data: row } = await admin.from('legacy_intake_queue').select('*').eq('id', body.id).single();
  if (!row) return err('not_found');
  if (row.status !== 'pending') return err('already_processed');
  const overrideClient = String(body?.overrideClient ?? row.client_key).toLowerCase();
  const canonical = await doWrite(row.type, { ...row, client: overrideClient, timestamp: row.received_at }, true);
  await admin.from('legacy_intake_queue').update({
    status: 'promoted', promoted_at: new Date().toISOString(),
    promoted_by: body?.promotedBy ?? 'coach', resolved_client_id: null,
    promoted_to_checkin_id: canonical.checkin_id ?? null,
    promoted_to_weight_id:  canonical.weight_id  ?? null,
  }).eq('id', body.id);
  return ok({ promotedTo: row.type === 'checkin' ? 'check_ins' : 'weight_logs', client: overrideClient });
}

async function legacyQueueReject(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  await admin.from('legacy_intake_queue').update({
    status: 'rejected', promoted_at: new Date().toISOString(), promoted_by: body?.rejectedBy ?? 'coach',
  }).eq('id', body.id);
  return ok();
}

// ============================================================================
// WORKOUT PROGRESSION ENGINE
// Double-progression model: accumulate reps within range, then increase load.
// All decisions are deterministic and explainable. Coach override always wins.
// ============================================================================

type WeightParsed = { value: number | null; qualifier: 'absolute' | 'per_hand' | 'bodyweight' | 'bw_plus' | 'unparseable' | 'empty' };
type RepRange     = { min: number; max: number };
type Decision     = 'PROGRESS_LOAD' | 'HOLD_LOAD' | 'REBASE_HOLD' | 'INSUFFICIENT_DATA' | 'FLAG_FOR_REVIEW' | 'NO_DATA';

interface ProgressionResult {
  decision:         Decision;
  anchor:           number | null;
  nextLoad:         number | null;
  nextLoadStr:      string | null;
  nextSets:         number | null;
  nextReps:         string | null;
  reason:           string;
  loadRebased:      boolean;       // true when actual was materially below prescription → adaptive rebase applied
  rebasedFrom:      number | null; // the bypassed prescribed load, null if no rebase
  volumeComplete:   boolean;       // false when prescribed set count was not completed
  progressEligible: boolean;       // false when volume incomplete — upward progression blocked
}

function _parseWeightNum(s: string): WeightParsed {
  if (!s || !s.trim()) return { value: null, qualifier: 'empty' };
  const lower = s.toLowerCase().trim();
  if (lower === 'bw' || lower === 'bodyweight' || lower === 'body weight') return { value: null, qualifier: 'bodyweight' };
  // BW+Xkg (added load)
  const bwPlus = lower.match(/^bw\s*\+\s*([\d.]+)/);
  if (bwPlus) return { value: parseFloat(bwPlus[1]), qualifier: 'bw_plus' };
  // Per-hand: "36kg ea", "36 each", "36 per hand"
  const ea = lower.match(/^([\d.]+)\s*(?:kg|lb)?\s*(?:ea|each|per\s*hand)$/);
  if (ea) return { value: parseFloat(ea[1]), qualifier: 'per_hand' };
  // Standard: "90kg", "90.5 kg", "90"
  const num = lower.match(/^([\d.]+)/);
  if (num) return { value: parseFloat(num[1]), qualifier: 'absolute' };
  return { value: null, qualifier: 'unparseable' };
}

function _parseRepRange(s: string): RepRange | null {
  if (!s) return null;
  const clean = s.replace(/[–—]/g, '-').trim();
  const range = clean.match(/^(\d+)\s*-\s*(\d+)$/);
  if (range) return { min: parseInt(range[1]), max: parseInt(range[2]) };
  const single = clean.match(/^(\d+)$/);
  if (single) { const n = parseInt(single[1]); return { min: n, max: n }; }
  return null;
}

function _parseActualReps(s: string): number[] {
  if (!s) return [];
  const clean = s.trim();
  /* PROGRESSION-B1B2: Training V2 emits "12, 10, 10". This used to work only by
     accident — the whitespace split produced ["12,","10,","10"] and parseInt
     stopped at each comma. B2 relies on positional alignment with the load list,
     so the comma form is now explicit. */
  if (clean.includes(',')) {
    const nums = clean.split(',').map(x => parseInt(x.trim(), 10)).filter(n => !isNaN(n));
    if (nums.length > 0) return nums;
  }
  // Slash-separated: "10/9/8"
  if (clean.includes('/')) {
    const nums = clean.split('/').map(x => parseInt(x.trim())).filter(n => !isNaN(n));
    if (nums.length > 0) return nums;
  }
  // Space-separated: "10 9 8"
  const parts = clean.split(/\s+/);
  if (parts.length > 1) {
    const nums = parts.map(x => parseInt(x)).filter(n => !isNaN(n));
    if (nums.length > 1) return nums;
  }
  // Single value
  const n = parseInt(clean);
  return isNaN(n) ? [] : [n];
}

function _parseSets(s: string): number {
  if (!s) return 0;
  // Handle "3-4" range — use min (conservative)
  const range = s.trim().match(/^(\d+)\s*-\s*\d+$/);
  if (range) return parseInt(range[1]);
  const n = parseInt(s.trim());
  return isNaN(n) ? 0 : n;
}

// Conservative load increment: ~2-5%, rounded to nearest practical gym increment.
function _nextLoadValue(load: number, qualifier: WeightParsed['qualifier']): number {
  if (qualifier === 'per_hand') {
    // Dumbbell: smallest standard increment is 2 kg per dumbbell
    return Math.round((load + 2) * 10) / 10;
  }
  // Barbell / machine: aim for 2-5% increase, minimum 2.5 kg
  const pct3 = load * 0.03;
  const increment = Math.max(2.5, Math.round(pct3 / 2.5) * 2.5);
  const capped    = Math.min(increment, Math.max(2.5, Math.round(load * 0.05 / 2.5) * 2.5));
  return Math.round((load + capped) * 10) / 10;
}

function _fmtLoad(value: number, qualifier: WeightParsed['qualifier']): string {
  const str = value % 1 === 0 ? String(value) : String(value);
  return qualifier === 'per_hand' ? `${str}kg ea` : `${str}kg`;
}

/* PROGRESSION-B1B2 */
// ══ B1 — PRESCRIPTION CLASS ════════════════════════════════════════════════
// `exercise.weight` carries three different kinds of instruction. Only one of
// them is a number the engine may read or replace.
//
//   parseFloat("2 RIR")  === 2     ← the bug this exists to stop
//   parseFloat("RPE 8")  === 8
//   "Find load"                    ← unparseable, so the carry-forward guard was
//                                    skipped entirely and the write proceeded
//
// Classification is by explicit pattern. parseFloat is never used to decide
// what something IS — only to read a value once the class is already known.
type RxClass =
  | 'numeric_load'    // a genuine kg figure: "60kg", "10kg ea", "45kg sled", "+12.5kg"
  | 'modality_load'   // load-bearing but not a plain kg: "BW", "BW + 10kg", "Assist -15"
  | 'effort'          // "2 RIR", "1-2 RIR", "RPE 8"
  | 'discovery'       // "Find load", "Beat the log - RIR 2", "Your logged load", "set wk1"
  | 'empty'
  | 'unclassified';   // anything else — treated as non-load, never written

const _RX_EFFORT    = /^\s*(?:\d+(?:\s*[-–]\s*\d+)?\s*\+?\s*rir|rir\s*\d+(?:\s*[-–]\s*\d+)?\s*\+?|rpe\s*\d+(?:\s*[-–]\s*\d+)?)\s*$/i;
const _RX_DISCOVERY = /find\s+(?:your\s+)?load|beat\s+the\s+log|your\s+logged\s+load|^\s*set\s+wk\d+/i;
const _RX_ANY_EFFORT= /\brir\b|\brpe\b/i;
const _RX_BW        = /^\s*(?:bw|bodyweight|body\s*weight)\s*$/i;
const _RX_BW_PLUS   = /^\s*bw\s*\+/i;
const _RX_ASSIST    = /^\s*assist\w*\s*[-–]?\s*\d/i;
const _RX_KG        = /(?:^|[\s+])[+-]?\d+(?:\.\d+)?\s*kg\b|^\s*[+-]?\d+(?:\.\d+)?\s*$/i;

function _classifyRx(raw: string | null | undefined): RxClass {
  const s = String(raw ?? '').trim();
  if (!s) return 'empty';
  // Discovery first: "Find load - RIR 3" is a discovery instruction, not an effort target,
  // and neither is a load. Both classes are protected, so the order only affects reporting.
  if (_RX_DISCOVERY.test(s)) return 'discovery';
  if (_RX_EFFORT.test(s))    return 'effort';
  if (_RX_ANY_EFFORT.test(s)) return 'effort';   // any residual RIR/RPE mention is never a load
  if (_RX_BW.test(s))        return 'modality_load';
  if (_RX_BW_PLUS.test(s))   return 'modality_load';
  if (_RX_ASSIST.test(s))    return 'modality_load';
  if (_RX_KG.test(s))        return 'numeric_load';
  return 'unclassified';
}

// May the engine READ a kilogram value out of this prescription?
// Only a plain kg figure. This is what feeds `prescribedLoad`, and therefore the
// rebase and overshoot comparisons.
function _rxReadableLoad(cls: RxClass): boolean { return cls === 'numeric_load'; }

// May the engine WRITE a kilogram string over this prescription?
// Only a plain kg figure. "BW", "BW + 10kg" and "Assist -15" are load-bearing but
// are NOT plain kg: replacing them with "40kg" would destroy a modality
// instruction, so they are read-protected and write-protected alike.
function _rxWritable(cls: RxClass): boolean { return cls === 'numeric_load'; }

// ══ B2 — SET-ORDERED ACTUAL LOAD LIST ══════════════════════════════════════
// Training V2's summarise() emits one entry per logged set, in set order, joined
// with ", " — and emits the reps list the same way, positionally aligned:
//     weight: uw.length === 1 ? uw[0] : w.join(', ')
//     reps:   ur.length === 1 ? ur[0] : r.join(', ')
// The previous parser took /^([\d.]+)/ — the FIRST set. On a ramped session
// ("50kg, 60kg, 70kg") that anchors progression on the warm-up.
//
// RULE: the anchor is the HEAVIEST load in the list, and rep evaluation is
// restricted to the sets performed at that load.
//   · order-independent, so ramps and back-offs need no pattern detection;
//   · the engine's question is "did every set reach the top of the range AT THIS
//     LOAD" — reps done at a lighter set do not answer it;
//   · conservative: progression is earned only at the heaviest load used.
// A single-value string is unchanged: one token, so the anchor is that token and
// every rep belongs to it.
type ActualPerf = {
  weight:      WeightParsed;
  reps:        number[];
  sets:        number;
  loadList:    number[] | null;   // null when not a multi-load list
  setsAtAnchor: number | null;
};

function _splitList(s: string): string[] {
  return String(s ?? '').split(',').map(x => x.trim()).filter(x => x !== '');
}

function _resolveActualPerformance(weightStr: string, repsStr: string, setsStr: string): ActualPerf {
  const rawW = String(weightStr ?? '').trim();
  const reps = _parseActualReps(repsStr);
  const sets = _parseSets(setsStr);

  if (!rawW.includes(',')) {
    return { weight: _parseWeightNum(rawW), reps, sets, loadList: null, setsAtAnchor: null };
  }

  const tokens = _splitList(rawW);
  const parsed = tokens.map(t => _parseWeightNum(t));

  // Fail safe: one unreadable or empty token poisons the list. Mixed qualifiers
  // (e.g. "BW, 20kg") are not a single progression subject either.
  const bad = parsed.some(p => p.qualifier === 'unparseable' || p.qualifier === 'empty');
  const quals = Array.from(new Set(parsed.map(p => p.qualifier)));
  if (bad || quals.length !== 1) {
    return { weight: { value: null, qualifier: 'unparseable' }, reps, sets, loadList: null, setsAtAnchor: null };
  }
  const qual = quals[0];
  if (qual === 'bodyweight') {
    return { weight: { value: null, qualifier: 'bodyweight' }, reps, sets, loadList: null, setsAtAnchor: null };
  }
  const values = parsed.map(p => p.value).filter((v): v is number => v !== null);
  if (values.length !== tokens.length) {
    return { weight: { value: null, qualifier: 'unparseable' }, reps, sets, loadList: null, setsAtAnchor: null };
  }

  const anchor = Math.max(...values);
  const atAnchor: number[] = [];
  for (let i = 0; i < values.length; i++) if (values[i] === anchor) atAnchor.push(i);

  // Reps are positionally aligned with loads when both lists are the same length.
  // If they are not, fall back to every rep — never invent an alignment.
  const repsAtAnchor = (reps.length === values.length)
    ? atAnchor.map(i => reps[i]).filter(n => !isNaN(n))
    : reps;

  return {
    weight: { value: anchor, qualifier: qual },
    reps: repsAtAnchor,
    sets: atAnchor.length,
    loadList: values,
    setsAtAnchor: atAnchor.length,
  };
}

function _decideProgression(params: {
  exerciseName:   string;
  prescribedSets?: number;
  repRange?:       RepRange;
  prescribedLoad?: number;
  actualWeight:    WeightParsed;
  actualSets:      number;
  actualReps:      number[];
  actualRpe?:      number | null;
}): ProgressionResult {
  const { prescribedSets, repRange, prescribedLoad, actualWeight, actualSets, actualReps, actualRpe } = params;

  // No data at all
  if (actualReps.length === 0 || actualSets === 0) {
    return { decision: 'NO_DATA', anchor: null, nextLoad: null, nextLoadStr: null, nextSets: null, nextReps: null,
      reason: 'No workout log found for this exercise.',
      loadRebased: false, rebasedFrom: null, volumeComplete: false, progressEligible: false };
  }

  // Bodyweight-based — can't auto-increment load
  if (actualWeight.qualifier === 'bodyweight') {
    return { decision: 'FLAG_FOR_REVIEW', anchor: null, nextLoad: null, nextLoadStr: null,
      nextSets: prescribedSets ?? actualSets, nextReps: repRange ? `${repRange.min}–${repRange.max}` : null,
      reason: 'Bodyweight exercise — coach sets progression manually.',
      loadRebased: false, rebasedFrom: null, volumeComplete: false, progressEligible: false };
  }
  if (actualWeight.qualifier === 'bw_plus') {
    const v = actualWeight.value!;
    return { decision: 'FLAG_FOR_REVIEW', anchor: v, nextLoad: null, nextLoadStr: null,
      nextSets: prescribedSets ?? actualSets, nextReps: repRange ? `${repRange.min}–${repRange.max}` : null,
      reason: 'BW+load exercise — coach sets added-load increment manually.',
      loadRebased: false, rebasedFrom: null, volumeComplete: false, progressEligible: false };
  }
  if (actualWeight.qualifier === 'unparseable' || actualWeight.value === null) {
    return { decision: 'FLAG_FOR_REVIEW', anchor: null, nextLoad: null, nextLoadStr: null, nextSets: null, nextReps: null,
      reason: `Could not parse weight value — coach review required.`,
      loadRebased: false, rebasedFrom: null, volumeComplete: false, progressEligible: false };
  }

  const load     = actualWeight.value;
  const setsDone = actualSets;
  const reqSets  = prescribedSets ?? setsDone; // if no prescription, use what was logged

  // Zero/negative load is not a valid working performance.
  if (load <= 0) {
    return { decision: 'FLAG_FOR_REVIEW', anchor: null, nextLoad: null, nextLoadStr: null, nextSets: null, nextReps: null,
      reason: 'Weight logged as zero or negative — verify the entry. No progression applied.',
      loadRebased: false, rebasedFrom: null, volumeComplete: false, progressEligible: false };
  }

  // Adaptive rebase: when actual load is materially below the current effective prescription,
  // treat actual as the new adaptive baseline. Progression continues from actual — no coach
  // intervention required. A LOAD_REBASED annotation is added to the reason for coach visibility.
  let loadRebased = false;
  let rebasedFrom: number | null = null;
  if (prescribedLoad !== undefined && load < prescribedLoad * 0.97) {
    loadRebased = true;
    rebasedFrom = prescribedLoad;
  }
  const rebasePct  = (loadRebased && rebasedFrom) ? Math.round((load / rebasedFrom - 1) * 100) : 0;
  const rebaseNote = loadRebased && rebasedFrom !== null
    ? `[LOAD REBASED: prescribed ${_fmtLoad(rebasedFrom, actualWeight.qualifier)}, actual ${_fmtLoad(load, actualWeight.qualifier)} (${rebasePct}%). Progression continues from ${_fmtLoad(load, actualWeight.qualifier)}.] `
    : '';

  // Insufficient sets gate (section 15/Case E)
  if (reqSets > 0 && setsDone < reqSets) {
    // Severe downward rebase with sufficient evidence: establish actual as new working baseline
    // even when prescribed set count was not completed. Minimum 2 valid working sets required
    // to guard against single accidental entries.
    const MIN_REBASE_SETS = 2;
    const hasValidReps = actualReps.length > 0 && Math.min(...actualReps) > 0;
    if (loadRebased && setsDone >= MIN_REBASE_SETS && hasValidReps) {
      const fromStr = _fmtLoad(rebasedFrom!, actualWeight.qualifier);
      const toStr   = _fmtLoad(load, actualWeight.qualifier);
      return {
        decision: 'REBASE_HOLD',
        anchor: load, nextLoad: load,
        nextLoadStr: toStr,
        nextSets: reqSets, nextReps: repRange ? `${repRange.min}–${repRange.max}` : null,
        reason: `[LOAD REBASED: prescribed ${fromStr}, actual ${toStr} (${rebasePct}%). Active baseline set to ${toStr}.] ` +
                `Only ${setsDone}/${reqSets} prescribed sets completed — upward progression held until full volume demonstrated at ${toStr}.`,
        loadRebased, rebasedFrom,
        volumeComplete: false, progressEligible: false,
      };
    }
    // Normal incomplete session or insufficient evidence for rebase
    return { decision: 'INSUFFICIENT_DATA', anchor: load, nextLoad: load,
      nextLoadStr: _fmtLoad(load, actualWeight.qualifier),
      nextSets: reqSets, nextReps: repRange ? `${repRange.min}–${repRange.max}` : null,
      reason: `${rebaseNote}Only ${setsDone}/${reqSets} required sets logged. No progression — carry forward.`,
      loadRebased, rebasedFrom, volumeComplete: false, progressEligible: false };
  }

  // Without a rep range we can hold but not auto-progress
  if (!repRange) {
    return { decision: 'HOLD_LOAD', anchor: load, nextLoad: load,
      nextLoadStr: _fmtLoad(load, actualWeight.qualifier),
      nextSets: reqSets, nextReps: null,
      reason: `${rebaseNote}No rep range specified. Holding load. Provide rep range to enable auto-progression.`,
      loadRebased, rebasedFrom, volumeComplete: true, progressEligible: false };
  }

  // Normalise per-set reps: single logged value → apply to all sets
  const repsPerSet = actualReps.length === 1
    ? new Array<number>(setsDone).fill(actualReps[0])
    : actualReps;
  const minReps = Math.min(...repsPerSet);
  const allSetsAtTop  = repsPerSet.every(r => r >= repRange.max);
  const allSetsInRange = repsPerSet.every(r => r >= repRange.min);

  // RPE failure gate (section 6): top-of-range at RPE ≥ 9.5 → hold
  const atFailure = actualRpe != null && !isNaN(actualRpe) && actualRpe >= 9.5;

  // Reps below minimum → failed or bad overshoot (sections 4D, 15, 16)
  if (minReps < repRange.min) {
    // Overshoot guard only applies when actual EXCEEDS the effective prescription — mutually exclusive with rebase.
    const wasOvershoot = !loadRebased && prescribedLoad !== undefined && load > prescribedLoad * 1.02;
    if (wasOvershoot) {
      return { decision: 'FLAG_FOR_REVIEW', anchor: prescribedLoad!, nextLoad: prescribedLoad!,
        nextLoadStr: _fmtLoad(prescribedLoad!, actualWeight.qualifier),
        nextSets: reqSets, nextReps: `${repRange.min}–${repRange.max}`,
        reason: `Overshoot not earned: logged ${load}kg (prescribed ${prescribedLoad}kg) but reps fell to ${minReps} ` +
                `(minimum: ${repRange.min}). Reverting anchor to last valid prescription ${prescribedLoad}kg.`,
        loadRebased: false, rebasedFrom: null, volumeComplete: true, progressEligible: false };
    }
    return { decision: 'FLAG_FOR_REVIEW', anchor: load, nextLoad: load,
      nextLoadStr: _fmtLoad(load, actualWeight.qualifier),
      nextSets: reqSets, nextReps: `${repRange.min}–${repRange.max}`,
      reason: `${rebaseNote}Reps fell to ${minReps} (minimum: ${repRange.min}). Do not progress. Coach review recommended.`,
      loadRebased, rebasedFrom, volumeComplete: true, progressEligible: false };
  }

  // Case A / section 5: all sets at top of range, no failure → PROGRESS (section 2 overshoot anchor)
  if (allSetsAtTop && !atFailure) {
    const anchor      = load; // validated actual IS the new anchor (section 2)
    const next        = _nextLoadValue(anchor, actualWeight.qualifier);
    const nextStr     = _fmtLoad(next, actualWeight.qualifier);
    // Overshoot note only applies when actual exceeds prescription — not applicable when rebasing down.
    const overshootNote = (!loadRebased && prescribedLoad !== undefined && load > prescribedLoad * 1.02)
      ? ` Overshoot validated: client performed ${load}kg vs prescribed ${prescribedLoad}kg — new anchor is ${anchor}kg.`
      : '';
    return { decision: 'PROGRESS_LOAD', anchor, nextLoad: next, nextLoadStr: nextStr,
      nextSets: reqSets, nextReps: `${repRange.min}–${repRange.max}`,
      reason: `${rebaseNote}All ${setsDone} sets at top of rep range (${repRange.max}).${overshootNote} ` +
              `Load increases: ${anchor}kg → ${next}kg. Sets (${reqSets}) and rep range (${repRange.min}–${repRange.max}) unchanged.`,
      loadRebased, rebasedFrom, volumeComplete: true, progressEligible: true };
  }

  // Top reached but near failure → hold conservatively (section 6)
  if (allSetsAtTop && atFailure) {
    return { decision: 'HOLD_LOAD', anchor: load, nextLoad: load,
      nextLoadStr: _fmtLoad(load, actualWeight.qualifier),
      nextSets: reqSets, nextReps: `${repRange.min}–${repRange.max}`,
      reason: `${rebaseNote}All sets reached top of rep range but RPE ${actualRpe} indicates near-failure. ` +
              `Holding ${load}kg — avoid routine failure accumulation (section 6).`,
      loadRebased, rebasedFrom, volumeComplete: true, progressEligible: false };
  }

  // Cases B/C: all sets in range, some below top → hold, accumulate reps
  if (allSetsInRange) {
    return { decision: 'HOLD_LOAD', anchor: load, nextLoad: load,
      nextLoadStr: _fmtLoad(load, actualWeight.qualifier),
      nextSets: reqSets, nextReps: `${repRange.min}–${repRange.max}`,
      reason: `${rebaseNote}Sets complete (${repsPerSet.join('/')} reps) — all within range but not all at top (${repRange.max}). ` +
              `Holding ${load}kg. Build reps within ${repRange.min}–${repRange.max} before progressing.`,
      loadRebased, rebasedFrom, volumeComplete: true, progressEligible: false };
  }

  // Shouldn't reach here given the minReps < repRange.min check above
  return { decision: 'FLAG_FOR_REVIEW', anchor: load, nextLoad: load,
    nextLoadStr: _fmtLoad(load, actualWeight.qualifier),
    nextSets: reqSets, nextReps: `${repRange.min}–${repRange.max}`,
    reason: `${rebaseNote}Unexpected performance pattern — coach review recommended.`,
    loadRebased, rebasedFrom, volumeComplete: false, progressEligible: false };
}

async function progressionCompute(body: any): Promise<Response> {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  if (!storageKey) return err('bad_params', { detail: 'storageKey required' });

  // Fetch recent workout logs (last 90 days, up to 300 rows to cover all exercises)
  const ninetyAgo = new Date(Date.now() - 90 * 86400_000).toISOString();
  const [{ data: logs, error: logsErr }, { data: progData }, { data: clientRow }] = await Promise.all([
    admin.from('workout_log_entries')
      .select('logged_at, exercise_name, weight, sets_done, reps_done, rpe, phase_key, day_index')
      .eq('client_key', storageKey)
      .gte('logged_at', ninetyAgo)
      .order('logged_at', { ascending: false })
      .limit(300),
    admin.from('programs').select('payload').eq('storage_key', storageKey).single(),
    admin.from('clients').select('id').eq('storage_key', storageKey).single(),
  ]);

  if (logsErr) { logEfError('progressionCompute', storageKey, 'db_error', logsErr.message); return err('db_error'); }
  if (!logs || logs.length === 0) return ok({ decisions: [], note: 'No workout logs in the last 90 days.' });

  // Fetch active day overrides — these hold the current effective prescription after any prior rebase.
  const { data: activeOverrides } = clientRow
    ? await admin.from('client_overrides')
        .select('key, value_text').eq('client_id', clientRow.id).is('valid_to', null)
    : { data: null };
  // Build per-exercise effective rx map from active day overrides (p{n}.d{n} keys only)
  const overrideExMap: Record<string, { sets?: string; repRange?: string; load?: string }> = {};
  for (const row of (activeOverrides ?? [])) {
    if (!/^p[\d.]+\.d\d+$/.test(row.key) || !row.value_text) continue;
    try {
      const exs: any[] = JSON.parse(row.value_text);
      for (const ex of exs) {
        if (!ex.name) continue;
        overrideExMap[String(ex.name).toLowerCase()] = {
          sets:     ex.sets   ? String(ex.sets)   : undefined,
          repRange: ex.reps   ? String(ex.reps)   : undefined,
          load:     ex.weight ? String(ex.weight) : undefined,
        };
      }
    } catch { /* skip malformed */ }
  }

  // Most recent log entry per exercise (already in desc order)
  const latestByEx: Record<string, typeof logs[0]> = {};
  for (const log of logs) {
    const k = (log.exercise_name ?? '').trim();
    if (k && !latestByEx[k]) latestByEx[k] = log;
  }

  // Auto-build prescription map from authored program (phases[phase_key].days[day_index])
  const programPhases: any = progData?.payload?.phases ?? {};
  const programRxMap: Record<string, { sets?: string; repRange?: string; load?: string }> = {};
  for (const [exName, log] of Object.entries(latestByEx)) {
    const phKey = String(log.phase_key ?? '');
    const dayIdx = Number(log.day_index ?? -1);
    if (!phKey || dayIdx < 0) continue;
    const phase = programPhases[phKey];
    if (!phase || !Array.isArray(phase.days)) continue;
    const day = phase.days[dayIdx];
    if (!day || !Array.isArray(day.exercises)) continue;
    const progEx = day.exercises.find((ex: any) =>
      String(ex.name ?? '').toLowerCase() === exName.toLowerCase()
    );
    if (!progEx) continue;
    programRxMap[exName] = {
      sets:     progEx.sets  ? String(progEx.sets)   : undefined,
      repRange: progEx.reps  ? String(progEx.reps)   : undefined,
      load:     progEx.weight ? String(progEx.weight) : undefined,
    };
  }

  // Coach-supplied exercises overlay takes priority over auto-sourced program values
  const coachRxMap: Record<string, { sets?: string; repRange?: string; load?: string }> = {};
  if (Array.isArray(body.exercises)) {
    for (const ex of body.exercises) {
      if (ex.name) coachRxMap[String(ex.name)] = ex;
    }
  }

  const decisions = Object.entries(latestByEx).map(([exName, log]) => {
    // Priority: coach-explicit > active override (rebase-adjusted) > authored program
    const rx = {
      ...(programRxMap[exName]   ?? {}),
      ...(overrideExMap[exName.toLowerCase()] ?? {}),
      ...(coachRxMap[exName]     ?? {}),
    };
    /* PROGRESSION-B1B2 */
    const perf         = _resolveActualPerformance(log.weight ?? '', log.reps_done ?? '', log.sets_done ?? '');
    const actualWeight = perf.weight;
    const actualSets   = perf.sets;
    const actualReps   = perf.reps;
    const actualRpe    = log.rpe ? parseFloat(log.rpe) : null;
    const repRange     = rx.repRange ? _parseRepRange(rx.repRange) ?? undefined : undefined;
    const prescribedSets = rx.sets ? _parseSets(rx.sets) : undefined;
    // B1: only a plain kg prescription yields a numeric load. "2 RIR" / "Find load"
    // must never become a number here.
    const rxClass        = _classifyRx(rx.load);
    const prescribedLoad = _rxReadableLoad(rxClass) ? parseFloat(String(rx.load).replace(/^[^\d.+-]*/, '')) : undefined;

    const result = _decideProgression({
      exerciseName: exName,
      prescribedSets,
      repRange,
      prescribedLoad: (prescribedLoad != null && !isNaN(prescribedLoad)) ? prescribedLoad : undefined,
      actualWeight,
      actualSets,
      actualReps,
      actualRpe: (actualRpe != null && !isNaN(actualRpe)) ? actualRpe : null,
    });

    return {
      exerciseName: exName,
      phase:        log.phase_key,
      dayIdx:       log.day_index,
      lastLogged:   log.logged_at,
      actual:       { weight: log.weight, sets: log.sets_done, reps: log.reps_done, rpe: log.rpe },
      prescribed:   Object.keys(rx).length ? rx : null,
      rxSource:     coachRxMap[exName] ? 'coach' : overrideExMap[exName.toLowerCase()] ? 'override' : programRxMap[exName] ? 'program' : 'none',
      rxClass,                                         /* PROGRESSION-B1B2 */
      rxWritable:   _rxWritable(rxClass),              /* PROGRESSION-B1B2 */
      actualLoadList: perf.loadList,                   /* PROGRESSION-B1B2 */
      ...result,
    };
  });

  return ok({ decisions, storageKey, computedAt: new Date().toISOString() });
}

// ── Shared day-level apply logic ──────────────────────────────────────────
// Used by both progressionApply (coach-triggered) and _autoProgressAfterWorkout.
// Returns { applied: true } on success, { applied: false, skipped: reason } otherwise.
// Throws on DB write failure — callers must catch.
async function _applyDayDecisions(
  clientId: string,
  dayKey: string,
  dayDecisions: any[],
  programPhases: any,
  externalExercises?: any[] | null,
): Promise<{ applied: boolean; skipped?: string }> {
  const pgMarkerKey = `${dayKey}._pg`;
  const now = new Date().toISOString();

  const [{ data: existingOverride }, { data: pgMarker }] = await Promise.all([
    admin.from('client_overrides').select('value_text').eq('client_id', clientId)
      .eq('key', dayKey).is('valid_to', null).maybeSingle(),
    admin.from('client_overrides').select('key').eq('client_id', clientId)
      .eq('key', pgMarkerKey).is('valid_to', null).maybeSingle(),
  ]);

  // Coach-override protection: active override with no _pg marker → coach-written → skip
  if (existingOverride && !pgMarker) {
    return { applied: false, skipped: `${dayKey}: coach-authored override protected — clear it manually to enable auto-progression` };
  }

  // Resolve exercise array: caller-supplied → existing progression override → authored program
  let exercises: any[] | null = externalExercises ?? null;
  if (!exercises && existingOverride?.value_text) {
    try { exercises = JSON.parse(existingOverride.value_text); } catch { /* leave null */ }
  }
  if (!exercises) {
    const m = dayKey.match(/^p(\d+(?:\.\d+)?)\.d(\d+)$/);
    if (m) {
      const phase = programPhases[m[1]];
      if (phase && Array.isArray(phase.days) && phase.days[parseInt(m[2])]) {
        exercises = phase.days[parseInt(m[2])].exercises ?? null;
        if (exercises) exercises = exercises.map((e: any) => ({ ...e }));
      }
    }
  }
  if (!Array.isArray(exercises) || exercises.length === 0) {
    return { applied: false, skipped: `${dayKey}: no exercise array — not in program, no override, not in request` };
  }

  let changed = false;
  const misses: string[] = [];
  for (const d of dayDecisions) {
    const idx = exercises.findIndex((ex: any) =>
      String(ex.name ?? '').toLowerCase() === String(d.exerciseName ?? '').toLowerCase()
    );
    if (idx === -1) { misses.push(`${d.exerciseName}: not found`); continue; }

    /* PROGRESSION-B1B2 — B1 write guard.
       The prescription currently in the day array decides whether a kilogram
       string may replace it. An effort target ("2 RIR"), a discovery instruction
       ("Find load - RIR 3"), a modality ("BW", "Assist -15") or anything
       unclassified is preserved verbatim. Sets and reps are unaffected: only the
       `weight` field is protected. */
    const curRxClass = _classifyRx(String(exercises[idx].weight ?? ''));
    const mayWriteLoad = _rxWritable(curRxClass);
    if (!mayWriteLoad) {
      misses.push(`${d.exerciseName}: load write refused — prescription is ${curRxClass}, not a kg load`);
    }

    if (d.decision === 'HOLD_LOAD' || d.decision === 'REBASE_HOLD') {
      if (!d.nextLoadStr || d.nextLoad == null) continue;
      if (!mayWriteLoad) continue;
      if (!d.loadRebased) {
        // Normal hold: only write if load needs carry-forward (not already at or above target).
        const cur = _parseWeightNum(String(exercises[idx].weight ?? ''));
        if (cur.value !== null && d.nextLoad <= cur.value) continue;
      }
      // REBASE_HOLD or rebased hold: always write — lower adaptive baseline must persist.
      exercises[idx] = { ...exercises[idx], weight: d.nextLoadStr };
      changed = true;
    } else {
      // PROGRESS_LOAD
      if (d.nextLoadStr && mayWriteLoad) { exercises[idx] = { ...exercises[idx], weight: d.nextLoadStr }; changed = true; }
      if (d.nextSets != null) { exercises[idx] = { ...exercises[idx], sets: String(d.nextSets) }; changed = true; }
      if (d.nextReps) { exercises[idx] = { ...exercises[idx], reps: d.nextReps }; changed = true; }
    }
  }

  if (!changed) return { applied: false, skipped: misses.join('; ') || undefined };

  // Expire old override + _pg marker, then write new pair
  await Promise.all([
    admin.from('client_overrides').update({ valid_to: now }).eq('client_id', clientId).eq('key', dayKey).is('valid_to', null),
    admin.from('client_overrides').update({ valid_to: now }).eq('client_id', clientId).eq('key', pgMarkerKey).is('valid_to', null),
  ]);
  const [{ error: insErr }] = await Promise.all([
    admin.from('client_overrides').insert({ client_id: clientId, key: dayKey, value_text: JSON.stringify(exercises), value_number: null }),
    admin.from('client_overrides').insert({ client_id: clientId, key: pgMarkerKey, value_text: '1', value_number: null }),
  ]);
  if (insErr) throw new Error(`override_write_failed: ${insErr.message}`);
  return { applied: true };
}

async function progressionApply(body: any): Promise<Response> {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  const decisions: any[] = Array.isArray(body.decisions) ? body.decisions : [];
  const currentExercises: Record<string, any[]> = body.currentExercises ?? {};

  if (!storageKey || decisions.length === 0) return err('bad_params');

  const [{ data: client }, { data: progData }] = await Promise.all([
    admin.from('clients').select('id').eq('storage_key', storageKey).single(),
    admin.from('programs').select('payload').eq('storage_key', storageKey).single(),
  ]);
  if (!client) return err('unknown_client');

  const programPhases: any = progData?.payload?.phases ?? {};

  const byDay: Record<string, any[]> = {};
  for (const d of decisions) {
    if (d.decision !== 'PROGRESS_LOAD' && d.decision !== 'HOLD_LOAD' && d.decision !== 'REBASE_HOLD') continue;
    const dayKey = `p${d.phase}.d${d.dayIdx}`;
    (byDay[dayKey] = byDay[dayKey] ?? []).push(d);
  }

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const [dayKey, dayDecisions] of Object.entries(byDay)) {
    try {
      const r = await _applyDayDecisions(client.id, dayKey, dayDecisions, programPhases, currentExercises[dayKey] ?? null);
      if (r.applied) applied.push(dayKey);
      else if (r.skipped) skipped.push(r.skipped);
    } catch (e) {
      logEfError('progressionApply', storageKey, 'override_write_failed', String(e));
      skipped.push(`${dayKey}: ${String(e).slice(0, 100)}`);
    }
  }

  return ok({ applied, skipped, storageKey });
}

// ── Auto-progression helpers ───────────────────────────────────────────────

// Normalize exercise name to a key safe for use in client_overrides key field.
function _normExKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

// Called after every successful workout_log_entries insert.
// Evaluates the single exercise that was just logged and, when the decision is
// PROGRESS_LOAD or HOLD_LOAD (carry-forward), writes the override immediately.
// All errors are bubbled to the caller which catches and logs — never fails the write.
async function _autoProgressAfterWorkout(key: string, clientId: string, body: any): Promise<void> {
  const exName  = String(body.exerciseName ?? body.exercise ?? '').trim();
  const phase   = body.phase  != null ? String(body.phase)  : null;
  const dayIdx  = body.dayIdx != null ? Number(body.dayIdx) : null;
  if (!exName || phase == null || dayIdx == null || isNaN(dayIdx)) return;

  const normEx   = _normExKey(exName);
  const dateStr  = (body.timestamp ?? new Date().toISOString()).slice(0, 10);
  const weight   = String(body.weightActual ?? body.weight ?? '');
  const repsDone = String(body.repsActual   ?? body.reps   ?? '');
  const setsDone = String(body.setsActual   ?? body.sets   ?? '');
  const rpe      = String(body.rpeActual    ?? body.rpe    ?? '');

  // Content fingerprint — same data on the same day → already handled, skip.
  const fingerprint = `${weight}:${repsDone}:${setsDone}:${phase}:${dayIdx}:${dateStr}`;
  const doneKey = `_pg_done.${normEx}`;
  const histKey = `_pg_hist.${normEx}`;

  const { data: existingDone } = await admin.from('client_overrides')
    .select('value_text').eq('client_id', clientId).eq('key', doneKey).is('valid_to', null).maybeSingle();
  if (existingDone?.value_text === fingerprint) {
    // Fingerprint matches a previous run. Check whether that run actually applied the override.
    // If applied=false (e.g. prior code returned INSUFFICIENT_DATA and couldn't write), allow retry.
    const { data: prevHist } = await admin.from('client_overrides')
      .select('value_text').eq('client_id', clientId).eq('key', histKey).is('valid_to', null).maybeSingle();
    let prevApplied = true; // default: assume applied (safe — avoids phantom retries)
    if (prevHist?.value_text) {
      try {
        const arr: any[] = JSON.parse(prevHist.value_text);
        const entry = arr.find((h: any) => h.fingerprint === fingerprint);
        if (entry) prevApplied = entry.applied === true;
      } catch { /* use default */ }
    }
    if (prevApplied) return; // genuinely already applied — skip
    // Previous run did not apply — fall through to retry with corrected logic
  }

  const dayKey = `p${phase}.d${dayIdx}`;

  // Look up prescription from authored program
  const { data: progData } = await admin.from('programs').select('payload').eq('storage_key', key).single();
  const programPhases: any = progData?.payload?.phases ?? {};
  let rx: { sets?: string; repRange?: string; load?: string } = {};
  const phaseData = programPhases[phase];
  if (phaseData && Array.isArray(phaseData.days)) {
    const day = phaseData.days[dayIdx];
    if (day && Array.isArray(day.exercises)) {
      const progEx = day.exercises.find((ex: any) => String(ex.name ?? '').toLowerCase() === exName.toLowerCase());
      if (progEx) rx = {
        sets:     progEx.sets   ? String(progEx.sets)   : undefined,
        repRange: progEx.reps   ? String(progEx.reps)   : undefined,
        load:     progEx.weight ? String(progEx.weight) : undefined,
      };
    }
  }

  // Overlay with the current active day override (if any) to get the effective prescription.
  // After a rebase session writes a 60kg override from a 95kg authored program, subsequent
  // sessions must evaluate from 60kg — not from 95kg — so the rebase sticks.
  const { data: dayOverride } = await admin.from('client_overrides')
    .select('value_text').eq('client_id', clientId).eq('key', dayKey).is('valid_to', null).maybeSingle();
  if (dayOverride?.value_text) {
    try {
      const overrideExs: any[] = JSON.parse(dayOverride.value_text);
      const overrideEx = overrideExs.find((ex: any) =>
        String(ex.name ?? '').toLowerCase() === exName.toLowerCase()
      );
      if (overrideEx) {
        if (overrideEx.weight) rx.load     = String(overrideEx.weight);
        if (overrideEx.sets)   rx.sets     = String(overrideEx.sets);
        if (overrideEx.reps)   rx.repRange = String(overrideEx.reps);
      }
    } catch { /* leave rx from authored program */ }
  }

  // Run the decision engine
  /* PROGRESSION-B1B2 */
  const perf              = _resolveActualPerformance(weight, repsDone, setsDone);
  const actualWeight      = perf.weight;
  const actualSets        = perf.sets;
  const actualReps        = perf.reps;
  const rpeNum            = rpe ? parseFloat(rpe) : null;
  const repRange          = rx.repRange ? _parseRepRange(rx.repRange) ?? undefined : undefined;
  const prescribedSets    = rx.sets  ? _parseSets(rx.sets)  : undefined;
  // B1: classify before reading. parseFloat never decides what a prescription IS.
  const rxClass           = _classifyRx(rx.load);
  const prescribedLoadRaw = _rxReadableLoad(rxClass) ? parseFloat(String(rx.load).replace(/^[^\d.+-]*/, '')) : undefined;
  const prescribedLoad    = (prescribedLoadRaw != null && !isNaN(prescribedLoadRaw)) ? prescribedLoadRaw : undefined;

  const result = _decideProgression({
    exerciseName: exName, prescribedSets, repRange, prescribedLoad,
    actualWeight, actualSets, actualReps,
    actualRpe: (rpeNum != null && !isNaN(rpeNum)) ? rpeNum : null,
  });

  const now = new Date().toISOString();

  // PROGRESS_LOAD, HOLD_LOAD, and REBASE_HOLD are auto-applied.
  // FLAG_FOR_REVIEW / INSUFFICIENT_DATA / NO_DATA are recorded in history but not applied.
  let applyResult: { applied: boolean; skipped?: string } = { applied: false };
  if (result.decision === 'PROGRESS_LOAD' || result.decision === 'HOLD_LOAD' || result.decision === 'REBASE_HOLD') {
    try {
      applyResult = await _applyDayDecisions(clientId, dayKey, [{ exerciseName: exName, ...result }], programPhases);
    } catch (applyErr) {
      logEfError('autoProgress', key, 'apply_failed', String(applyErr));
      applyResult = { applied: false, skipped: String(applyErr).slice(0, 120) };
    }
  }

  // Write idempotency record (expire old, insert current fingerprint)
  await admin.from('client_overrides').update({ valid_to: now })
    .eq('client_id', clientId).eq('key', doneKey).is('valid_to', null);
  await admin.from('client_overrides').insert({
    client_id: clientId, key: doneKey, value_text: fingerprint, value_number: null,
  });

  // Append event to rolling audit history (last 20 per exercise)
  const histEvent = {
    ts: now, exerciseName: exName,
    decision: result.decision, reason: result.reason,
    prevLoad: rx.load ?? null,
    nextLoad: result.nextLoadStr, nextReps: result.nextReps, nextSets: result.nextSets,
    applied: applyResult.applied, skippedReason: applyResult.skipped ?? null,
    loadRebased: result.loadRebased, rebasedFrom: result.rebasedFrom,
    fingerprint,
  };
  const { data: histRow } = await admin.from('client_overrides')
    .select('value_text').eq('client_id', clientId).eq('key', histKey).is('valid_to', null).maybeSingle();
  let histArr: any[] = [];
  if (histRow?.value_text) { try { histArr = JSON.parse(histRow.value_text); } catch { histArr = []; } }
  histArr = [histEvent, ...histArr].slice(0, 20);
  await admin.from('client_overrides').update({ valid_to: now })
    .eq('client_id', clientId).eq('key', histKey).is('valid_to', null);
  await admin.from('client_overrides').insert({
    client_id: clientId, key: histKey, value_text: JSON.stringify(histArr), value_number: null,
  });
}

// Coach-auth endpoint: returns the auto-progression audit log for a client.
// Reads _pg_hist.{normEx} keys from client_overrides (valid_to IS NULL only).
async function progressionHistory(body: any): Promise<Response> {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const storageKey = String(body?.storageKey ?? '').toLowerCase();
  if (!storageKey) return err('bad_params', { detail: 'storageKey required' });

  const { data: client } = await admin.from('clients').select('id').eq('storage_key', storageKey).single();
  if (!client) return err('unknown_client');

  const { data: rows } = await admin.from('client_overrides')
    .select('key, value_text')
    .eq('client_id', client.id)
    .like('key', '_pg_hist.%')
    .is('valid_to', null);

  const history: Record<string, any[]> = {};
  for (const row of (rows ?? [])) {
    const exKey = row.key.slice('_pg_hist.'.length);
    try { history[exKey] = JSON.parse(row.value_text ?? '[]'); } catch { history[exKey] = []; }
  }

  return ok({ history, storageKey });
}

// ══════════════════════════════════════════════════════════════════════════
// TESTIMONIALS V1 (Omar 2026-10-16). The coach creates a private link for one client; the client answers on
// testimonial.html; the coach reads the answers + sharing consent and turns them into story cards in the dashboard.
// The link token is the only credential on the client side: 32 random bytes, only its sha256 stored, 30-day expiry.
// It reaches one row only and returns only what that client typed (plus their first name). No client data is read.
// ══════════════════════════════════════════════════════════════════════════
const TESTI_TTL_DAYS = 30;
const TESTI_QS = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'];
const TESTI_CONSENT: Record<string, string[]> = { name: ['yes', 'initials', 'no'], photos: ['yes', 'face_hidden', 'no'], numbers: ['yes', 'no'] };
const TESTI_KEY_RE = /^[a-z0-9_]{1,64}$/;

async function testiByToken(tok: unknown) {
  if (typeof tok !== 'string' || tok.length < 30 || tok.length > 100 || !/^[A-Za-z0-9_-]+$/.test(tok)) return null;
  const { data } = await admin.from('testimonials')
    .select('id, client_key, first_name, expires_at, submitted_at, answers, consent')
    .eq('token_hash', await sha256(tok)).maybeSingle();
  if (!data || !(Date.parse(data.expires_at) > Date.now())) return null;
  return data;
}

async function testimonialLinkCreate(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.client ?? '').toLowerCase();
  if (!TESTI_KEY_RE.test(key)) return err('bad_client');
  const { data: c } = await admin.from('clients').select('display_name').eq('storage_key', key).maybeSingle();
  if (!c) return err('unknown_client');
  const first = String(c.display_name || key).trim().split(/\s+/)[0].slice(0, 40);
  const token = randomToken();
  const expiresAt = new Date(Date.now() + TESTI_TTL_DAYS * 86400000).toISOString();
  const { error } = await admin.from('testimonials').insert({ client_key: key, first_name: first, token_hash: await sha256(token), expires_at: expiresAt });
  if (error) return err('write_failed');
  return ok({ token, firstName: first, expiresAt });
}

// Public (link token only): the form greets the client and shows any answers they already sent.
async function testimonialFormGet(body: any) {
  const row = await testiByToken(body?.t);
  if (!row) return err('link_invalid');
  return ok({ firstName: row.first_name, submittedAt: row.submitted_at, answers: row.answers ?? {}, consent: row.consent ?? {} });
}

// Public (link token only): saves the client's own answers to their own row. Editable until the link expires.
async function testimonialSubmit(body: any) {
  const row = await testiByToken(body?.t);
  if (!row) return err('link_invalid');
  const a = body?.answers && typeof body.answers === 'object' ? body.answers : {};
  const answers: Record<string, string> = {};
  const name = String(a.name ?? '').trim().slice(0, 40);
  if (name) answers.name = name;
  for (const q of TESTI_QS) {
    const v = String(a[q] ?? '').replace(/\r\n?/g, '\n').trim();
    if (v.length > 1500) return err('too_long', { field: q });
    if (v) answers[q] = v;
  }
  if (!['q1', 'q2', 'q3', 'q4', 'q5'].some((q) => answers[q])) return err('empty');
  const c = body?.consent && typeof body.consent === 'object' ? body.consent : {};
  const consent: Record<string, string> = {};
  for (const [k, allowed] of Object.entries(TESTI_CONSENT)) {
    const v = String(c[k] ?? '');
    if (v && !allowed.includes(v)) return err('bad_consent', { field: k });
    consent[k] = v || 'no';                                      // unanswered = no
  }
  const now = new Date().toISOString();
  const { error } = await admin.from('testimonials')
    .update({ answers, consent, submitted_at: row.submitted_at ?? now, updated_at: now }).eq('id', row.id);
  if (error) return err('write_failed');
  return ok({ submittedAt: row.submitted_at ?? now });
}

async function testimonialsGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const { data, error } = await admin.from('testimonials')
    .select('id, client_key, first_name, created_at, expires_at, submitted_at, updated_at, answers, consent')
    .order('created_at', { ascending: false }).limit(300);
  if (error) return err('read_failed');
  return ok({ testimonials: data ?? [] });
}

// ══════════════════════════════════════════════════════════════════════════
// NEWIE PAYMENTS V1 (Omar 2026-11-27) — who has paid, who is overdue, when the
// next payment / end date is. Clients pay through Newie (Australian coaching
// payments app). Newie calls us through REST hooks (scripts/newie_hooks.py
// registers them); we keep every event raw, then pull out what we can.
//
//   newieHook          POST ?type=newieHook&k=<NEWIE_HOOK_KEY>[&e=<event>]
//                      Public URL, authorised ONLY by the secret key in the URL
//                      (constant-time compare; refused if the secret is unset
//                      or shorter than 16 chars). Body: whatever Newie sends
//                      (JSON, or form-encoded). Stored raw in newie_events, then
//                      best-effort: customer email, amount, status, dates,
//                      subscription id, product. Matched to a client by email
//                      (coach's email map, roster email, account email, linked
//                      intake email; an email that points at two clients in one
//                      source is never guessed). Matched -> client_payments.
//   coachPayments      coach token: every client's payment summary + the
//                      unmatched events grouped by email.
//   coachPaymentLink   coach token: email -> client (newie_email_map), moves that
//                      email's events to the client and rebuilds the summaries.
//
// The payload shape is NOT documented by Newie, so extraction is defensive and
// the event name from the hook URL (&e=) wins over anything in the body.
// Nothing here is ever sent to a client; no client token can call these.
// ══════════════════════════════════════════════════════════════════════════
const NEWIE_EMAIL_RE = /^[^\s@<>"',;:()\[\]\\]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const NEWIE_KEY_RE = /^[a-z0-9_]{1,64}$/;
const NEWIE_MAX_BYTES = 256 * 1024;
const NEWIE_LEAF_CAP = 3000;

function newieSafeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function newieParseBody(text: string): any {
  const s = String(text ?? '').trim();
  if (!s) return {};
  try {
    const v = JSON.parse(s);
    if (v && typeof v === 'object') return Array.isArray(v) ? { items: v } : v;
    return { value: v };
  } catch { /* not JSON */ }
  if (/^[^=&\s]+=/.test(s)) {
    const o: Record<string, unknown> = {};
    for (const [k, v] of new URLSearchParams(s)) {
      let val: unknown = v;
      if (/^[\[{]/.test(v)) { try { val = JSON.parse(v); } catch { /* keep text */ } }
      o[k] = val;
    }
    return o;
  }
  return { _text: s.slice(0, 2000) };
}

// Breadth-first (shallow fields first). Firestore timestamps count as one value.
type NewieLeaf = { path: string[]; key: string; norm: string; parent: string; value: any };
function newieLeaves(root: any): NewieLeaf[] {
  const out: NewieLeaf[] = [];
  const q: Array<{ node: any; path: string[] }> = [{ node: root, path: [] }];
  while (q.length && out.length < NEWIE_LEAF_CAP) {
    const { node, path } = q.shift()!;
    if (path.length > 10) continue;
    const entries: Array<[string, any]> = Array.isArray(node) ? node.map((v, i) => [String(i), v]) : Object.entries(node ?? {});
    for (const [k, v] of entries) {
      const isIdx = Array.isArray(node);
      const p = isIdx ? path : [...path, k];
      const key = isIdx ? (path[path.length - 1] ?? '') : k;
      const parent = (isIdx ? path[path.length - 2] : path[path.length - 1]) ?? '';
      const ts = v && typeof v === 'object' && !Array.isArray(v)
        ? (typeof v._seconds === 'number' ? v._seconds : (typeof v.seconds === 'number' && 'nanoseconds' in v ? v.seconds : null)) : null;
      if (ts !== null) { out.push({ path: p, key, norm: newieNorm(key), parent: newieNorm(parent), value: ts }); continue; }
      if (v && typeof v === 'object') { q.push({ node: v, path: p }); continue; }
      out.push({ path: p, key, norm: newieNorm(key), parent: newieNorm(parent), value: v });
    }
  }
  return out;
}
function newieNorm(k: string): string { return String(k ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

function newieDate(v: any): string | null {
  let ms: number | null = null;
  if (typeof v === 'number' && isFinite(v)) ms = v > 1e12 && v < 1e14 ? v : v > 1e9 && v < 1e11 ? v * 1000 : null;
  else if (typeof v === 'string' && v.trim()) {
    const s = v.trim();
    if (/^\d{10}(\.\d+)?$/.test(s)) ms = Number(s) * 1000;
    else if (/^\d{13}$/.test(s)) ms = Number(s);
    else if (/\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3}|[A-Za-z]{3}\s+\d{1,2}/.test(s)) { const p = Date.parse(s); ms = isNaN(p) ? null : p; }
  }
  if (ms === null || isNaN(ms)) return null;
  const y = new Date(ms).getUTCFullYear();
  return y >= 2000 && y <= 2100 ? new Date(ms).toISOString() : null;
}
function newieMoney(v: any): number | null {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string') { const m = v.replace(/[,\s]/g, '').match(/^[A-Za-z$]{0,4}(-?\d+(\.\d+)?)$/); return m ? Number(m[1]) : null; }
  return null;
}

// Event name -> status. Order matters ('unpaid' before 'paid', 'unpause' before 'pause').
function newieStatusFromEvent(name: string | null): { status: string | null; paid: boolean } {
  const n = String(name ?? '').toLowerCase().replace(/[^a-z]+/g, '_');
  if (!n) return { status: null, paid: false };
  if (/uncollect|fail|declin/.test(n)) return { status: 'failed', paid: false };
  if (/overdue|past_due|unpaid/.test(n)) return { status: 'overdue', paid: false };
  if (/void|skip|refund/.test(n)) return { status: null, paid: false };
  if (/resum|unpause/.test(n)) return { status: 'paying', paid: false };
  if (/pause/.test(n)) return { status: 'paused', paid: false };
  if (/(^|_)end|cancel|delet|expir/.test(n)) return { status: 'ended', paid: false };
  if (/paid|succeed|renew|purchase/.test(n)) return { status: 'paying', paid: true };
  if (/start|creat|activ/.test(n) && /subscri/.test(n)) return { status: 'paying', paid: false };
  return { status: null, paid: false };
}
function newieStatusFromValue(v: string): { status: string | null; paid: boolean } {
  const s = String(v ?? '').toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, '');
  if (['paid', 'succeeded', 'success', 'successful', 'complete', 'completed'].includes(s)) return { status: 'paying', paid: true };
  if (['active', 'trialing', 'current', 'ongoing', 'resumed'].includes(s)) return { status: 'paying', paid: false };
  if (['past_due', 'overdue', 'unpaid', 'late'].includes(s)) return { status: 'overdue', paid: false };
  if (['failed', 'uncollectible', 'declined', 'requires_payment_method', 'payment_failed'].includes(s)) return { status: 'failed', paid: false };
  if (['paused'].includes(s)) return { status: 'paused', paid: false };
  if (['canceled', 'cancelled', 'ended', 'expired', 'inactive', 'incomplete_expired', 'deleted', 'finished'].includes(s)) return { status: 'ended', paid: false };
  return { status: null, paid: false };
}

const NEWIE_PERSON = /customer|client|buyer|payer|subscriber|member|user|contact|purchaser|billing|recipient|athlete/;
const NEWIE_NOT_PERSON = /provider|coach|business|merchant|owner|seller|creator|trainer|vendor|account(owner|manager)|payout/;

// Newie's real hook body (seen 2026-12-04, schemaVersion 2): { event, eventID, occurredAt, reason, schemaVersion, payload }
// where payload.user is the CLIENT, payload.offeringUser is the provider (the coach, never a client), payload.amount is
// in CENTS with payload.formattedAmount beside it, and payload.subscription carries the dates. Read exactly, no guessing.
function newieIsV2(raw: any): boolean {
  return !!raw && typeof raw === 'object' && raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload) &&
    (raw.schemaVersion != null || raw.eventID != null) && typeof (raw.event ?? '') === 'string';
}
function newieExtractV2(raw: any, hookEvent: string | null) {
  const p = raw.payload, obj = (v: any) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const txt = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  const event = txt(hookEvent, 80) ?? txt(raw.event, 80);
  // a subscription.* event's payload is the subscription itself; a payment.* event carries it under .subscription
  const sub = obj(p.subscription) ?? (p.subscriptionID && !('invoiceStatus' in p) && ('renewsAt' in p || 'nextChargeAt' in p || 'startAt' in p) ? p : null);
  const user = obj(p.user) ?? obj(sub?.user) ?? obj(obj(p.purchase)?.user);
  const ignore = new Set(String(Deno.env.get('NEWIE_IGNORE_EMAILS') ?? '').toLowerCase().split(/[,\s]+/).filter(Boolean));
  const provider = String(obj(p.offeringUser)?.email ?? obj(sub?.offeringUser)?.email ?? '').toLowerCase().trim();
  const em = String(user?.email ?? '').toLowerCase().trim().replace(/^mailto:/, '');
  const email = em && NEWIE_EMAIL_RE.test(em) && !ignore.has(em) && em !== provider ? em : null;
  const ev = newieStatusFromEvent(event);
  const fv = newieStatusFromValue(String(p.invoiceStatus ?? sub?.status ?? p.status ?? ''));
  const status = ev.status ?? fv.status;
  const voidish = /void|skip|refund/.test(String(event ?? '').toLowerCase());
  const paid = !voidish && (ev.paid || (!ev.status && fv.paid) || (ev.status === 'paying' && fv.paid));
  // cents -> dollars; formattedAmount ("$90.00") settles it when it is there
  let amount: number | null = null;
  const rawAmt = typeof p.amount === 'number' ? p.amount : typeof obj(sub?.price)?.amount === 'number' ? obj(sub?.price).amount : null;
  if (rawAmt !== null && Number.isFinite(rawAmt)) {
    const shown = newieMoney(p.formattedAmount ?? obj(sub?.price)?.formattedAmount ?? null);
    const dollars = shown !== null && Math.abs(shown - rawAmt) < 0.005 ? rawAmt : rawAmt / 100;
    amount = Math.abs(dollars) < 1e8 ? Math.round(dollars * 100) / 100 : null;
  }
  const cur = txt(p.currency ?? obj(sub?.price)?.currency, 3);
  const product = txt(obj(p.offering)?.name ?? obj(sub?.offering)?.name, 120);
  const subId = p.subscriptionID ?? sub?.subscriptionID ?? null;
  const overdue = Number(sub?.overdueInvoiceCount);
  return { event, emails: email ? [email] : [], email, status, paid, amount, currency: cur && /^[A-Za-z]{3}$/.test(cur) ? cur.toUpperCase() : null,
    nextDueAt: newieDate(sub?.nextChargeAt) ?? newieDate(sub?.renewsAt) ?? newieDate(p.retriesAt), endsAt: newieDate(sub?.expiresAt) ?? newieDate(sub?.cancelAt) ?? newieDate(sub?.cancelledAt),
    paidAt: newieDate(p.paidAt), subscriptionId: subId != null ? String(subId).slice(0, 120) : null, product, name: txt(user?.name, 80),
    // extras the dashboard can show: how many invoices are overdue on the subscription, why it failed, when Newie retries
    overdueCount: Number.isFinite(overdue) && overdue >= 0 ? overdue : null, reason: txt(p.reason ?? raw.reason, 60), retriesAt: newieDate(p.retriesAt), v: 2 };
}
function newieExtract(raw: any, hookEvent: string | null) {
  if (newieIsV2(raw)) return newieExtractV2(raw, hookEvent);
  const L = newieLeaves(raw);
  const str = (l: NewieLeaf) => typeof l.value === 'string' ? l.value.trim() : '';
  const shallowEvent = L.find((l) => l.path.length <= 2 && /^(event|eventtype|eventname|trigger|topic|action|type)$/.test(l.norm) && str(l) && str(l).length <= 80 && !/@/.test(str(l)));
  const event = (hookEvent && hookEvent.trim()) || (shallowEvent ? str(shallowEvent) : null);

  // emails, best first: a field named *email* under a customer-like object, never the provider's own
  const ignore = new Set(String(Deno.env.get('NEWIE_IGNORE_EMAILS') ?? '').toLowerCase().split(/[,\s]+/).filter(Boolean));
  const cands: Array<{ email: string; score: number; i: number }> = [];
  L.forEach((l, i) => {
    const e = str(l).toLowerCase().replace(/^mailto:/, '');
    if (!e || !NEWIE_EMAIL_RE.test(e) || ignore.has(e)) return;
    const p = l.path.map(newieNorm).join('.');
    let score = 0;
    if (/email/.test(l.norm)) score += 3;
    if (NEWIE_PERSON.test(p)) score += 2;
    if (NEWIE_NOT_PERSON.test(p)) score -= 5;
    cands.push({ email: e, score, i });
  });
  cands.sort((a, b) => b.score - a.score || a.i - b.i);
  const emails: string[] = [];
  for (const c of cands) if (c.score > -3 && !emails.includes(c.email)) emails.push(c.email);

  // status: the event name wins; else the shallowest status-like field
  const ev = newieStatusFromEvent(event);
  let fv = { status: null as string | null, paid: false };
  for (const l of L) {
    if (!/^(status|state|paymentstatus|subscriptionstatus|invoicestatus)$/.test(l.norm) || !str(l)) continue;
    const r = newieStatusFromValue(str(l)); if (r.status) { fv = r; break; }
  }
  const status = ev.status ?? fv.status;
  const voidish = /void|skip|refund/.test(String(event ?? '').toLowerCase());
  const paid = !voidish && (ev.paid || (!ev.status && fv.paid) || (ev.status === 'paying' && fv.paid));

  // amount (dollars). Cents when the field says so, or a Stripe-shaped integer.
  const stripe = !!(raw && raw.data && raw.data.object && typeof raw.data.object === 'object');
  const AMT = ['amountpaid', 'amountcents', 'amountpaidcents', 'amount', 'total', 'totalcents', 'amounttotal', 'amountdue', 'price', 'pricecents', 'cost', 'fee'];
  let amount: number | null = null;
  for (const want of AMT) {
    const l = L.find((x) => (x.norm === want || (x.norm === 'value' && x.parent === want)) && newieMoney(x.value) !== null);
    if (!l) continue;
    let v = newieMoney(l.value)!;
    if (/cents/.test(l.norm) || (stripe && Number.isInteger(v))) v = v / 100;
    amount = Math.abs(v) < 1e8 ? Math.round(v * 100) / 100 : null; break;
  }
  const curL = L.find((l) => l.norm === 'currency' && /^[A-Za-z]{3}$/.test(str(l)));
  const currency = curL ? str(curL).toUpperCase() : null;

  const firstDate = (re: RegExp, not?: RegExp) => {
    for (const l of L) { if (re.test(l.norm) && !(not && not.test(l.norm))) { const d = newieDate(l.value); if (d) return d; } }
    return null;
  };
  const nextDueAt = firstDate(/^next|^due(date|at|on)?$|duedate$|currentperiodend$|^periodend$|renew(s|al)?(at|date|on)$/, /nextpage|nexturl/);
  const endsAt = firstDate(/^ends?(at|on|date)?$|^enddate$|^endedat$|^cancel(l)?(ed)?at$|^cancelon$|^expires?(at|on)?$|^expir(y|ation)date$|^finish(es|ed)?(at|date|on)$|^subscriptionend(date|at)?$/);
  const paidAt = firstDate(/^paid(at|on|date)?$|^datepaid$|^paymentdate$|^charged(at|on)$|^paidtimestamp$/);

  const subL = L.find((l) => /^subscription(id|uid)$/.test(l.norm) && (typeof l.value === 'string' || typeof l.value === 'number'))
    ?? L.find((l) => l.norm === 'subscription' && typeof l.value === 'string')
    ?? L.find((l) => /^(id|uid)$/.test(l.norm) && l.parent === 'subscription')
    ?? (stripe && raw.data.object.object === 'subscription' ? L.find((l) => l.norm === 'id' && l.parent === 'object') : undefined)
    ?? (stripe ? L.find((l) => l.norm === 'subscription' && typeof l.value === 'string') : undefined);
  const subscriptionId = subL ? String(subL.value).slice(0, 120) : null;

  const prodL = L.find((l) => /^(productname|planname|packagename|offeringname|servicename|programname)$/.test(l.norm) && str(l))
    ?? L.find((l) => /^(name|nickname|title)$/.test(l.norm) && /^(product|plan|package|offering|price|service|program)$/.test(l.parent) && str(l))
    ?? L.find((l) => /^(product|plan|package)$/.test(l.norm) && str(l) && !/^(prod|price|plan)_[A-Za-z0-9]+$/.test(str(l)));
  const product = prodL ? str(prodL).slice(0, 120) : null;

  const nameL = L.find((l) => /^(customername|clientname|fullname|payername|buyername|subscribername)$/.test(l.norm) && str(l))
    ?? L.find((l) => /^(name|displayname|fullname)$/.test(l.norm) && NEWIE_PERSON.test(l.parent) && str(l));
  const firstL = !nameL ? L.find((l) => l.norm === 'firstname' && str(l)) : undefined;
  const lastL = firstL ? L.find((l) => l.norm === 'lastname' && l.parent === firstL.parent && str(l)) : undefined;
  const name = nameL ? str(nameL).slice(0, 80) : firstL ? (str(firstL) + (lastL ? ' ' + str(lastL) : '')).slice(0, 80) : null;

  return { event: event ? String(event).slice(0, 80) : null, emails: emails.slice(0, 5), email: emails[0] ?? null, status, paid,
    amount, currency, nextDueAt, endsAt, paidAt, subscriptionId, product, name };
}

// Name -> client, when the email matched nobody (Omar 2026-12-04 "find a way to link them yourself"): clients often pay
// with a different email from the one on the roster. Only a FULL name (two words or more) that is exactly one roster
// client's name links, and it is saved in newie_email_map so every later event from that email matches straight away.
// One-word names, near misses and names shared by two clients are left for the coach.
function newieNameKey(n: unknown): string { return String(n ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
async function newieMatchByName(name: string | null, email: string | null): Promise<{ clientKey: string; by: string; email: string } | null> {
  const want = newieNameKey(name);
  if (!email || want.split(' ').length < 2) return null;
  const { data: snap } = await admin.from('roster_snapshots').select('roster_json').order('snapshot_ts', { ascending: false }).limit(1).maybeSingle();
  const hits = (Array.isArray(snap?.roster_json) ? snap.roster_json : []).filter((c: any) => c?.storageKey && newieNameKey(c.displayName) === want);
  if (hits.length !== 1) return null;
  const key = String(hits[0].storageKey).toLowerCase();
  if (!NEWIE_KEY_RE.test(key)) return null;
  const { data: c } = await admin.from('clients').select('storage_key').eq('storage_key', key).maybeSingle();
  if (!c) return null;
  const { error } = await admin.from('newie_email_map').upsert({ email, client_key: key, created_at: new Date().toISOString() }, { onConflict: 'email' });
  return error ? null : { clientKey: key, by: 'map', email };
}
// Email -> client. Coach map first, then roster, account, linked intake. Ambiguous = no match.
async function newieMatch(emails: string[]): Promise<{ clientKey: string; by: string; email: string } | null> {
  if (!emails.length) return null;
  const [mapR, cliR, profR, intR, snapR] = await Promise.all([
    admin.from('newie_email_map').select('email, client_key').in('email', emails),
    admin.from('clients').select('id, storage_key, profile_id'),
    admin.from('profiles').select('id, email'),
    admin.from('intakes').select('email, linked_client_id'),
    admin.from('roster_snapshots').select('roster_json').order('snapshot_ts', { ascending: false }).limit(1),
  ]);
  const clients: any[] = cliR.data ?? [];
  const keyById = new Map(clients.map((c) => [c.id, c.storage_key]));
  const keyByProfile = new Map(clients.filter((c) => c.profile_id).map((c) => [c.profile_id, c.storage_key]));
  const lc = (s: any) => String(s ?? '').trim().toLowerCase();
  const roster: any[] = Array.isArray(snapR.data?.[0]?.roster_json) ? snapR.data[0].roster_json : [];
  const sources: Array<[string, (e: string) => string[]]> = [
    ['map', (e) => (mapR.data ?? []).filter((m: any) => lc(m.email) === e).map((m: any) => m.client_key)],
    ['roster', (e) => roster.filter((r) => r && lc(r.email) === e).map((r) => lc(r.storageKey))],
    ['account', (e) => (profR.data ?? []).filter((p: any) => lc(p.email) === e).map((p: any) => keyByProfile.get(p.id)).filter(Boolean) as string[]],
    ['intake', (e) => (intR.data ?? []).filter((i: any) => lc(i.email) === e && i.linked_client_id).map((i: any) => keyById.get(i.linked_client_id)).filter(Boolean) as string[]],
  ];
  for (const email of emails) {
    for (const [by, find] of sources) {
      const keys = [...new Set(find(email).filter((k) => NEWIE_KEY_RE.test(String(k))))];
      if (keys.length === 1) return { clientKey: keys[0], by, email };
      // two different clients on one email in the same source: never guess, try the next source
    }
  }
  return null;
}

// Fold one event into a client's running summary.
function newieFold(prev: any, x: any, eventId: number | null, receivedAt: string, clientKey: string) {
  const p = prev ?? {};
  const status = x.status ?? p.status ?? 'unknown';
  const row: any = {
    client_key: clientKey,
    status: ['paying', 'overdue', 'failed', 'paused', 'ended', 'unknown'].includes(status) ? status : 'unknown',
    last_paid_at: p.last_paid_at ?? null,
    last_amount: p.last_amount ?? null,
    currency: x.currency ?? p.currency ?? null,
    next_due_at: x.nextDueAt ?? p.next_due_at ?? null,
    ends_at: x.endsAt ?? p.ends_at ?? null,
    subscription_id: x.subscriptionId ?? p.subscription_id ?? null,
    product: x.product ?? p.product ?? null,
    email: x.email ?? p.email ?? null,
    updated_at: new Date().toISOString(),
    raw_last_event_id: eventId ?? p.raw_last_event_id ?? null,
  };
  if (x.paid) {
    row.last_paid_at = x.paidAt ?? receivedAt;
    if (x.amount !== null && x.amount !== undefined) row.last_amount = x.amount;
  }
  if (row.status === 'ended' && !row.ends_at) row.ends_at = receivedAt;
  if (row.status === 'paying' && !x.endsAt && x.status === 'paying' && p.status === 'ended') row.ends_at = null;   // came back
  return row;
}

// The hook key (2026-12-03): either the function secret NEWIE_HOOK_KEY, or a key whose SHA-256 the connect workflow
// stored in the reserved coach row (checkin_drafts '_coach' / 'secret:newie_hook'). Only the hash is ever stored: the
// key itself lives in the hook URLs Newie holds and nowhere else. (The deploy token cannot write function secrets.)
const NEWIE_HOOK_ROW_TS = 'secret:newie_hook';
let newieHashCache: { hash: string; at: number } | null = null;
async function newieStoredHash(): Promise<string> {
  if (newieHashCache && Date.now() - newieHashCache.at < 60000) return newieHashCache.hash;
  const { data } = await admin.from('checkin_drafts').select('draft').eq('client_key', COACH_SETTINGS_KEY).eq('checkin_ts', NEWIE_HOOK_ROW_TS).maybeSingle();
  const hash = /^[0-9a-f]{64}$/.test(String(data?.draft ?? '')) ? String(data!.draft) : '';
  newieHashCache = { hash, at: Date.now() };
  return hash;
}
async function newieSha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function newieKeyOk(got: string): Promise<boolean> {
  const want = String(Deno.env.get('NEWIE_HOOK_KEY') ?? '');
  if (want.length >= 16 && newieSafeEq(got, want)) return true;
  if (got.length < 32 || got.length > 128) return false;
  const stored = await newieStoredHash();
  return !!stored && newieSafeEq(await newieSha256Hex(got), stored);
}
async function newieHookReady(): Promise<boolean> {
  return String(Deno.env.get('NEWIE_HOOK_KEY') ?? '').length >= 16 || !!(await newieStoredHash());
}

async function newieHook(req: Request, url: URL) {
  const got = String(url.searchParams.get('k') ?? '');
  if (!(await newieKeyOk(got))) return json({ ok: false, error: 'unauthorized' }, 401);
  const text = await req.text();
  if (text.length > NEWIE_MAX_BYTES) return json({ ok: false, error: 'too_large' }, 413);
  const raw = newieParseBody(text);
  const hookEvent = String(url.searchParams.get('e') ?? '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 64) || null;
  const x = newieExtract(raw, hookEvent);
  const m = (await newieMatch(x.emails)) ?? (await newieMatchByName(x.name, x.email));
  const receivedAt = new Date().toISOString();
  const extracted = { ...x, emails: undefined };
  const { data: ins, error } = await admin.from('newie_events').insert({
    received_at: receivedAt, event: x.event, email: m?.email ?? x.email, name: x.name, status: x.status, amount: x.amount,
    client_key: m?.clientKey ?? null, matched_by: m?.by ?? null, raw, extracted,
  }).select('id').single();
  if (error) {
    // never lose an event: retry with the raw payload only (still listed as unmatched for Omar)
    logEfError('newieHook', m?.clientKey ?? null, 'insert_failed', error.message ?? String(error));
    const { error: e2 } = await admin.from('newie_events').insert({ received_at: receivedAt, raw }).select('id').single();
    if (e2) return json({ ok: false, error: 'write_failed' }, 500);
    return ok({ received: true, matched: false });
  }
  if (m) {
    const { data: prev } = await admin.from('client_payments').select('*').eq('client_key', m.clientKey).maybeSingle();
    const row = newieFold(prev, { ...x, email: m.email }, ins?.id ?? null, receivedAt, m.clientKey);
    const { error: uErr } = await admin.from('client_payments').upsert(row, { onConflict: 'client_key' });
    if (uErr) logEfError('newieHook', m.clientKey, 'summary_failed', uErr.message ?? String(uErr));
  }
  return ok({ received: true, matched: !!m });
}

// Rebuild one client's summary from all of its events (after a coach link).
async function newieRebuild(clientKey: string) {
  const { data: evs } = await admin.from('newie_events').select('id, received_at, extracted, email').eq('client_key', clientKey).order('id', { ascending: true });
  if (!evs || !evs.length) { await admin.from('client_payments').delete().eq('client_key', clientKey); return; }
  let row: any = null;
  for (const e of evs) row = newieFold(row, { ...(e.extracted ?? {}), email: e.email ?? e.extracted?.email ?? null }, e.id, e.received_at, clientKey);
  await admin.from('client_payments').upsert(row, { onConflict: 'client_key' });
}

// Re-read every stored Newie event with today's reader (the raw body is always kept), match it again and rebuild every
// client's payment summary. For when the reader improves. A link Omar made by hand (matched_by 'coach') is never undone.
async function coachPaymentsReprocess(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const { data: evs, error } = await pagedRows(() => admin.from('newie_events').select('id, event, raw, client_key, matched_by').order('id', { ascending: true }));
  if (error && !evs) return err('read_failed');
  const touched = new Set<string>(); let changed = 0, matched = 0;
  for (const e of (evs ?? []) as any[]) {
    if (e.client_key) touched.add(e.client_key);
    const x = newieExtract(e.raw ?? {}, e.event ?? null);
    const byHand = e.matched_by === 'coach' && e.client_key;
    const m = byHand ? { clientKey: e.client_key, by: 'coach', email: x.email } : ((await newieMatch(x.emails)) ?? (await newieMatchByName(x.name, x.email)));
    if (m) { matched++; touched.add(m.clientKey); }
    const { error: uErr } = await admin.from('newie_events').update({ event: x.event, email: (m?.email ?? x.email) ?? null, name: x.name, status: x.status, amount: x.amount,
      client_key: m?.clientKey ?? null, matched_by: m?.by ?? null, extracted: { ...x, emails: undefined } }).eq('id', e.id);
    if (!uErr) changed++;
  }
  for (const k of touched) await newieRebuild(k);
  return ok({ events: (evs ?? []).length, updated: changed, matched, clients: touched.size });
}

async function coachPayments(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const [sumR, unR, lastR] = await Promise.all([
    admin.from('client_payments').select('client_key, status, last_paid_at, last_amount, currency, next_due_at, ends_at, subscription_id, product, email, updated_at, raw_last_event_id'),
    admin.from('newie_events').select('id, received_at, event, email, name, status, amount').is('client_key', null).order('id', { ascending: false }).limit(300),
    admin.from('newie_events').select('received_at').order('id', { ascending: false }).limit(1),
  ]);
  if (sumR.error || unR.error) return err('read_failed');
  const groups = new Map<string, any>();
  for (const e of (unR.data ?? [])) {
    const k = e.email ?? '';
    const g = groups.get(k) ?? { email: e.email ?? null, name: null, events: 0, lastEvent: e.event ?? null, lastAt: e.received_at, lastStatus: e.status ?? null, amount: null };
    g.events += 1;
    if (!g.name && e.name) g.name = e.name;
    if (g.amount === null && e.amount !== null && e.amount !== undefined) g.amount = e.amount;
    groups.set(k, g);
  }
  // what the latest event said beyond the summary columns: invoices overdue, why it failed, when Newie tries again, the amount due
  const lastIds = (sumR.data ?? []).map((r: any) => r.raw_last_event_id).filter((x: any) => x != null);
  const more: Record<string, any> = {};
  if (lastIds.length) {
    const { data: le } = await admin.from('newie_events').select('id, amount, extracted').in('id', lastIds);
    for (const e of le ?? []) more[String(e.id)] = e;
  }
  for (const r of (sumR.data ?? []) as any[]) {
    const e = more[String(r.raw_last_event_id)], x = e?.extracted ?? {};
    r.overdue_count = typeof x.overdueCount === 'number' ? x.overdueCount : null;
    r.fail_reason = typeof x.reason === 'string' ? x.reason : null;
    r.retries_at = typeof x.retriesAt === 'string' ? x.retriesAt : null;
    r.last_event_amount = e?.amount ?? null;
  }
  return ok({
    payments: sumR.data ?? [],
    unmatched: [...groups.values()],
    lastEventAt: lastR.data?.[0]?.received_at ?? null,
    hookReady: await newieHookReady(),
  });
}

async function coachPaymentLink(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const email = String(body?.email ?? '').trim().toLowerCase();
  if (!NEWIE_EMAIL_RE.test(email)) return err('bad_email');
  const key = String(body?.client ?? '').trim().toLowerCase();
  if (!NEWIE_KEY_RE.test(key)) return err('bad_client');
  const { data: c } = await admin.from('clients').select('storage_key').eq('storage_key', key).maybeSingle();
  if (!c) return err('unknown_client');
  const { error: mErr } = await admin.from('newie_email_map').upsert({ email, client_key: key, created_at: new Date().toISOString() }, { onConflict: 'email' });
  if (mErr) return err('write_failed');
  const { data: evs } = await admin.from('newie_events').select('id, client_key').eq('email', email);
  const touched = new Set<string>([key]);
  for (const e of (evs ?? [])) if (e.client_key) touched.add(e.client_key);
  if ((evs ?? []).length) {
    const { error: uErr } = await admin.from('newie_events').update({ client_key: key, matched_by: 'coach' }).eq('email', email);
    if (uErr) return err('write_failed');
  }
  for (const k of touched) await newieRebuild(k);
  return ok({ email, client: key, events: (evs ?? []).length });
}
// ── NEWIE PAYMENTS V1 END ──

// ── COMMUNITY V1 (Omar 2026-11-27, CoachVault parity) ─────────────────────────────────────────────────────────────────
// An in-app feed (coach announcements + wins, client wins when the coach allows it) with likes and comments, and a
// leaderboard of how consistently clients log (7 days / 30 days / all time). Tables: migration 20261127120200_community.
//
// PRIVACY (paying clients): a client is shown to OTHER clients only while they opted in AND the coach has them visible.
// Checked here at read time, so hiding someone also hides everything they wrote. Other clients get a name ("First L.")
// and initials, never a storage key, weight, photo or plan data. Likes are counts only (no names). Opted-out clients
// can read and like; posting and commenting need the opt-in, because both show your name.
//
// Client actions: client token + storageKey, gated on the coaching entitlement (view_progress) like clientWeekGet.
// Coach actions: coach token only. A client token can never reach a coach action (they check verifyCoachToken only).
const COMM_KEY_RE = /^[a-z0-9_]{1,64}$/;
const COMM_POST_MAX = 1000, COMM_COMMENT_MAX = 500, COMM_PRIZE_MAX = 160;
const COMM_FEED_LIMIT = 50;
const COMM_DAY_LIMIT = { post: 3, comment: 30 };
// Points (shown to clients under "How points work"). Per-day caps keep it about showing up, not tapping.
const COMM_POINTS = {
  workout: { each: 3, perDay: 2, label: 'Workout done' },
  meal:    { each: 1, perDay: 5, label: 'Meal logged' },
  weighin: { each: 1, perDay: 1, label: 'Weigh-in' },
  checkin: { each: 5, perDay: 1, label: 'Weekly check-in' },
  habit:   { each: 1, perDay: 5, label: 'Daily check-in answer' },   // Omar 2026-12-02: the Today habits count too (answers since 2026-12-04)
  // Omar 2026-12-04 ("1"): pay for the results of the day and for taking part, not only for logging.
  steps:   { each: 3, perDay: 1, label: 'Step goal hit' },
  foodday: { each: 2, perDay: 1, label: 'Full day of food logged (3+ meals)' },
  water:   { each: 1, perDay: 1, label: 'Water target hit' },
  post:    { each: 2, perDay: 1, label: 'Shared a win' },
  comment: { each: 1, perDay: 2, label: 'Commented on a post' },
  liked:   { each: 1, perDay: 3, label: 'Someone liked your post' },
} as const;
const COMM_FOODDAY_MEALS = 3;      // meals logged in one day for it to count as a full day
const COMM_STEP_FALLBACK = 8000;   // step goal for a client with no Apple Health history (they type their steps)
type CommKind = keyof typeof COMM_POINTS;
type CommDays = Partial<Record<CommKind, string[]>>;   // Sydney YYYY-MM-DD, one entry per logged thing

function commDisplayName(full: unknown): string {
  const parts = String(full ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Member';
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const first = cap(parts[0]).slice(0, 30);
  return parts.length > 1 ? first + ' ' + parts[parts.length - 1].charAt(0).toUpperCase() + '.' : first;
}
function commInitials(name: string): string {
  const p = String(name || '').replace(/\./g, '').trim().split(/\s+/).filter(Boolean);
  return ((p[0] || '?').charAt(0) + (p.length > 1 ? p[p.length - 1].charAt(0) : '')).toUpperCase();
}
function commText(v: unknown, max: number): string | null {
  const s = String(v ?? '').replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '')
    .replace(/\n{3,}/g, '\n\n').trim();
  return s.length > max ? null : s;
}
/** Points from one client's logged days, counting days >= fromDay (null = all time). */
function commPoints(days: CommDays, fromDay: string | null): number {
  let total = 0;
  for (const k of Object.keys(COMM_POINTS) as CommKind[]) {
    const per: Record<string, number> = {};
    for (const d of days[k] ?? []) if (d && (!fromDay || d >= fromDay)) per[d] = (per[d] ?? 0) + 1;
    for (const n of Object.values(per)) total += Math.min(n, COMM_POINTS[k].perDay) * COMM_POINTS[k].each;
  }
  return total;
}
/** Ranked rows (ties share a rank). Members with 0 points are left off the board. */
function commRank(members: { key: string; name: string }[], events: Record<string, CommDays>, fromDay: string | null) {
  const rows = members.map((m) => ({ key: m.key, name: m.name, initials: commInitials(m.name), points: commPoints(events[m.key] ?? {}, fromDay) }))
    .filter((r) => r.points > 0)
    .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
  let rank = 0, prev = -1;
  return rows.map((r, i) => { if (r.points !== prev) { rank = i + 1; prev = r.points; } return { rank, ...r }; });
}
function commWindows(nowMs: number) {
  return { d7: sydneyDate(nowMs - 6 * 86400000), d30: sydneyDate(nowMs - 29 * 86400000), all: null as string | null };
}

async function commSettings() {
  const { data } = await admin.from('community_settings').select('clients_can_post, prize_text, coach_name').eq('id', 1).maybeSingle();
  return { clientsCanPost: data?.clients_can_post === true, prizeText: String(data?.prize_text ?? ''), coachName: String(data?.coach_name || 'Omar') };
}
async function commClients(): Promise<any[]> {
  const { data } = await admin.from('clients').select('id, storage_key, display_name, is_internal');
  return data ?? [];
}
async function commMemberMap(): Promise<Record<string, any>> {
  const { data } = await admin.from('community_members').select('client_key, display_name, opted_in, asked_at, opted_at, visible, hidden_at');
  const m: Record<string, any> = {};
  for (const r of data ?? []) m[r.client_key] = r;
  return m;
}
/** Keys other clients may see: opted in, coach-visible, a real (non-internal) client. */
function commShownKeys(clients: any[], members: Record<string, any>): Set<string> {
  const real = new Set(clients.filter((c: any) => c.is_internal !== true).map((c: any) => c.storage_key));
  return new Set(Object.values(members).filter((m: any) => m.opted_in === true && m.visible !== false && real.has(m.client_key)).map((m: any) => m.client_key));
}
async function commEvents(keys: string[], clients: any[]): Promise<Record<string, CommDays>> {
  const out: Record<string, CommDays> = {};
  if (!keys.length) return out;
  const idToKey: Record<string, string> = {};
  for (const c of clients) if (keys.includes(c.storage_key)) idToKey[c.id] = c.storage_key;
  const ids = Object.keys(idToKey);
  const push = (key: string | undefined, k: CommKind, day: string) => { if (key) ((out[key] ??= {})[k] ??= []).push(day); };
  const day = (iso: string) => sydneyDate(Date.parse(iso));
  const [wc, ml, wt, ci, hb] = await Promise.all([
    ids.length ? pagedRows(() => admin.from('workout_completions').select('client_id, local_date, completed_at, status, revoked_at').in('client_id', ids).order('completed_at', { ascending: true })) : { data: [] },
    ids.length ? pagedRows(() => admin.from('meal_logs').select('client_id, logged_at, meal_name').in('client_id', ids).order('logged_at', { ascending: true })) : { data: [] },
    pagedRows(() => admin.from('weight_logs').select('client_key, logged_at').in('client_key', keys).order('logged_at', { ascending: true })),
    pagedRows(() => admin.from('check_ins').select('client_key, submitted_at').in('client_key', keys).order('submitted_at', { ascending: true })),
    ids.length ? pagedRows(() => admin.from('habit_ticks').select('client_id, local_date, habit_id, value').in('client_id', ids).order('id', { ascending: true })) : { data: [] },
  ]);
  const [hd, ps, cm] = await Promise.all([
    ids.length ? pagedRows(() => admin.from('health_daily').select('client_id, day, steps').in('client_id', ids).order('day', { ascending: true })) : { data: [] },
    pagedRows(() => admin.from('community_posts').select('id, client_key, author_kind, created_at, deleted_at').in('client_key', keys).order('id', { ascending: true })),
    pagedRows(() => admin.from('community_comments').select('client_key, author_kind, created_at, deleted_at').in('client_key', keys).order('id', { ascending: true })),
  ]);
  // steps per day: Apple Health, or the number they typed into the daily check-in (the higher of the two)
  const stepDay: Record<string, Record<string, number>> = {}, healthSteps: Record<string, number[]> = {};
  const setStep = (key: string | undefined, d: string, n: number) => { if (key && Number.isFinite(n) && n >= 0) { const m = (stepDay[key] ??= {}); m[d] = Math.max(m[d] ?? 0, n); } };
  for (const r of (hd as any).data ?? []) { const key = idToKey[r.client_id]; if (!key || r.steps == null) continue; (healthSteps[key] ??= []).push(Number(r.steps)); setStep(key, String(r.day).slice(0, 10), Number(r.steps)); }
  for (const r of (hb as any).data ?? []) {
    if (!r.local_date) continue;
    const key = idToKey[r.client_id], d = String(r.local_date).slice(0, 10);
    push(key, 'habit', d);   // table not there yet -> no rows, no points
    if (r.habit_id === 'water' && r.value !== 'no') push(key, 'water', d);
    if (r.habit_id === 'steps' && r.value != null) setStep(key, d, Number(r.value));
  }
  for (const [key, m] of Object.entries(stepDay)) {
    const target = healthStepTarget(healthSteps[key] ?? [])?.steps ?? COMM_STEP_FALLBACK;
    for (const [d, n] of Object.entries(m)) if (n >= target) push(key, 'steps', d);
  }
  const mealsPerDay: Record<string, Record<string, number>> = {};
  for (const r of (ml as any).data ?? []) if (String(r.meal_name ?? '').trim() && idToKey[r.client_id]) { const m = (mealsPerDay[idToKey[r.client_id]] ??= {}), d = day(r.logged_at); m[d] = (m[d] ?? 0) + 1; }
  for (const [key, m] of Object.entries(mealsPerDay)) for (const [d, n] of Object.entries(m)) if (n >= COMM_FOODDAY_MEALS) push(key, 'foodday', d);
  // taking part: a deleted post or comment earns nothing, and neither does liking your own post
  const postOwner: Record<string, string> = {};
  for (const r of (ps as any).data ?? []) if (r.author_kind === 'client' && r.client_key && !r.deleted_at) { postOwner[String(r.id)] = r.client_key; push(keys.includes(r.client_key) ? r.client_key : undefined, 'post', day(r.created_at)); }
  for (const r of (cm as any).data ?? []) if (r.author_kind === 'client' && r.client_key && !r.deleted_at) push(keys.includes(r.client_key) ? r.client_key : undefined, 'comment', day(r.created_at));
  const postIds = Object.keys(postOwner).map(Number);
  if (postIds.length) {
    const rx = await pagedRows(() => admin.from('community_reactions').select('post_id, client_key, created_at').in('post_id', postIds).order('created_at', { ascending: true }));
    for (const r of (rx as any).data ?? []) { const owner = postOwner[String(r.post_id)]; if (owner && r.client_key !== owner) push(owner, 'liked', day(r.created_at)); }
  }
  for (const r of (wc as any).data ?? []) if (!r.revoked_at && r.status !== 'revoked') push(idToKey[r.client_id], 'workout', r.local_date || day(r.completed_at));
  for (const r of (ml as any).data ?? []) if (String(r.meal_name ?? '').trim()) push(idToKey[r.client_id], 'meal', day(r.logged_at));   // empty name = an undo marker
  for (const r of (wt as any).data ?? []) push(r.client_key, 'weighin', day(r.logged_at));
  for (const r of (ci as any).data ?? []) push(r.client_key, 'checkin', day(r.submitted_at));
  return out;
}
// The board is the same for everyone, so it is kept for 5 minutes per isolate; joining / hiding clears it.
let COMM_BOARD: { at: number; sig: string; board: any } | null = null;
async function commBoard(clients: any[], members: Record<string, any>, nowMs = Date.now()) {
  const shown = commShownKeys(clients, members);
  const list = [...shown].sort().map((k) => ({ key: k, name: String(members[k].display_name || 'Member') }));
  const sig = list.map((m) => m.key + ':' + m.name).join('|');
  if (COMM_BOARD && COMM_BOARD.sig === sig && nowMs - COMM_BOARD.at < 5 * 60000) return COMM_BOARD.board;
  const events = await commEvents(list.map((m) => m.key), clients);
  const w = commWindows(nowMs);
  const board = { d7: commRank(list, events, w.d7), d30: commRank(list, events, w.d30), all: commRank(list, events, w.all) };
  COMM_BOARD = { at: nowMs, sig, board };
  return board;
}
async function commMyPoints(key: string, clients: any[], board: any, nowMs = Date.now()) {
  const find = (rows: any[]) => rows.find((r: any) => r.key === key);
  if (find(board.d7) || find(board.d30) || find(board.all)) {
    return { d7: find(board.d7)?.points ?? 0, d30: find(board.d30)?.points ?? 0, all: find(board.all)?.points ?? 0 };
  }
  const ev = (await commEvents([key], clients))[key] ?? {}, w = commWindows(nowMs);
  return { d7: commPoints(ev, w.d7), d30: commPoints(ev, w.d30), all: commPoints(ev, w.all) };
}
function commPublicRows(rows: any[], me: string | null, limit = 20) {
  const out = rows.slice(0, limit).map((r: any) => ({ rank: r.rank, name: r.name, initials: r.initials, points: r.points, me: r.key === me }));
  const mine = me ? rows.find((r: any) => r.key === me) : null;
  if (mine && mine.rank > limit && !out.some((r) => r.me)) out.push({ rank: mine.rank, name: mine.name, initials: mine.initials, points: mine.points, me: true });
  return out;
}
/** Posts + comments + like counts. viewer = a client key (hides authors who are not shown) or null for the coach. */
// ── COMMUNITY EXTRAS (Omar 2026-12-09): a photo on a post, and one pinned post. Kept in the reserved coach row
// (checkin_drafts '_coach' / 'settings:community_x') so no table changes: { pinned: postId | null, images: { postId: path } }.
// The file sits in the private photo bucket under community/; the feed hands out short-lived signed links.
const COMM_X_TS = 'settings:community_x';
type CommX = { pinned?: number | null; images?: Record<string, string> };
async function commX(): Promise<CommX> {
  const { data } = await admin.from('checkin_drafts').select('draft').eq('client_key', COACH_SETTINGS_KEY).eq('checkin_ts', COMM_X_TS).maybeSingle();
  try { const o = JSON.parse(data?.draft || '{}'); return o && typeof o === 'object' ? o : {}; } catch (_) { return {}; }
}
async function commXSave(x: CommX): Promise<boolean> {
  const { error } = await admin.from('checkin_drafts').upsert({ client_key: COACH_SETTINGS_KEY, checkin_ts: COMM_X_TS, action: 'settings',
    for_coach: [], draft: JSON.stringify(x), created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, { onConflict: 'client_key,checkin_ts' });
  return !error;
}
/** Store the photo for a post that was just written. false = the post stands without its photo. */
async function commImagePut(postId: number, img: { bytes: Uint8Array; ext: string; mime: string }): Promise<boolean> {
  const path = 'community/' + postId + '.' + img.ext;
  const { error } = await admin.storage.from(PHOTO_BUCKET).upload(path, img.bytes, { contentType: img.mime, upsert: true });
  if (error) { logEfError('community', null, 'image_upload_failed', error.message); return false; }
  const x = await commX(); (x.images ??= {})[String(postId)] = path;
  return await commXSave(x);
}
/** A deleted post takes its photo and its pin with it. */
async function commPostGone(postId: number) {
  const x = await commX(), path = (x.images ?? {})[String(postId)];
  if (!path && x.pinned !== postId) return;
  if (path) { try { await admin.storage.from(PHOTO_BUCKET).remove([path]); } catch (_) { /* the row is what hides it */ } delete x.images![String(postId)]; }
  if (x.pinned === postId) x.pinned = null;
  await commXSave(x);
}
/** Optional photo on a post: undefined = none sent, a Decoded = use it, a string = why it was refused. */
function commImageIn(raw: unknown) {
  if (raw == null || raw === '') return undefined;
  const d = decodeImageDataUrl(raw);
  return d.ok ? d : 'bad_image';
}
async function commFeed(viewer: string | null, shown: Set<string>, members: Record<string, any>, settings: any, filter: string, limit: number) {
  let q = admin.from('community_posts').select('id, author_kind, client_key, kind, body, created_at, reviewed_at').is('deleted_at', null);
  if (filter === 'announcement' || filter === 'win') q = q.eq('kind', filter);
  const { data: raw } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit * 3);   // id breaks same-instant ties
  const can = (r: any) => r.author_kind === 'coach' || viewer === null || r.client_key === viewer || shown.has(r.client_key);
  let posts = (raw ?? []).filter(can).slice(0, limit);
  const x = await commX(), pin = Number(x.pinned) || 0;
  if (pin) {                                                        // the pinned post leads, even when it is an old one
    let pp = posts.find((p: any) => p.id === pin);
    if (!pp) { const { data: one } = await admin.from('community_posts').select('id, author_kind, client_key, kind, body, created_at, reviewed_at').eq('id', pin).is('deleted_at', null).maybeSingle(); if (one && can(one) && (filter === 'all' || one.kind === filter)) pp = one; }
    if (pp) posts = [pp, ...posts.filter((p: any) => p.id !== pin)];
  }
  const ids = posts.map((p: any) => p.id);
  const imgPaths = ids.map((id: number) => (x.images ?? {})[String(id)]).filter(Boolean) as string[], imgUrl: Record<string, string> = {};
  if (imgPaths.length) {
    const { data: signed } = await admin.storage.from(PHOTO_BUCKET).createSignedUrls(imgPaths, SIGNED_URL_TTL_SEC);
    for (const sg of signed ?? []) if (sg?.path && sg?.signedUrl) imgUrl[sg.path] = sg.signedUrl;
  }
  const [{ data: cm }, { data: rx }] = ids.length ? await Promise.all([
    admin.from('community_comments').select('id, post_id, author_kind, client_key, body, created_at, reviewed_at').in('post_id', ids).is('deleted_at', null).order('created_at', { ascending: true }),
    admin.from('community_reactions').select('post_id, client_key').in('post_id', ids),
  ]) : [{ data: [] }, { data: [] }];
  const author = (r: any) => {
    if (r.author_kind === 'coach') return { name: settings.coachName, initials: commInitials(settings.coachName), coach: true, me: false };
    const name = String(members[r.client_key]?.display_name || 'Member');
    const a: any = { name, initials: commInitials(name), coach: false, me: viewer !== null && r.client_key === viewer };
    if (viewer === null) { a.key = r.client_key; a.shown = shown.has(r.client_key); }   // coach view only
    return a;
  };
  return posts.map((p: any) => {
    const likes = (rx ?? []).filter((x: any) => x.post_id === p.id);
    const comments = (cm ?? []).filter((c: any) => c.post_id === p.id && can(c)).slice(-50)
      .map((c: any) => ({ id: c.id, author: author(c), body: c.body, createdAt: c.created_at, ...(viewer === null ? { reviewed: !!c.reviewed_at || c.author_kind === 'coach' } : {}) }));
    return { id: p.id, kind: p.kind, author: author(p), body: String(p.body ?? '').trim(), createdAt: p.created_at, likes: likes.length,   // a photo-only post is stored as one space
             pinned: p.id === pin, image: imgUrl[(x.images ?? {})[String(p.id)] ?? ''] ?? null,
             liked: viewer !== null && likes.some((x: any) => x.client_key === viewer), comments,
             ...(viewer === null ? { reviewed: !!p.reviewed_at || p.author_kind === 'coach' } : {}) };
  });
}
async function commClient(body: any): Promise<{ key: string; client: any; clients: any[] } | Response> {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(v.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'view_progress');
  if (!gate.ok) return capabilityDenied(gate.reason);
  const clients = await commClients();
  const client = clients.find((c: any) => c.storage_key === key);
  if (!client) return err('unknown_client');
  return { key, client, clients };
}
/** A post the viewer may see (and so like / comment on). */
async function commVisiblePost(postId: unknown, viewer: string, shown: Set<string>) {
  const id = Number(postId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const { data: p } = await admin.from('community_posts').select('id, author_kind, client_key, deleted_at').eq('id', id).maybeSingle();
  if (!p || p.deleted_at) return null;
  if (p.author_kind === 'client' && p.client_key !== viewer && !shown.has(p.client_key)) return null;
  return p;
}
async function commRecentCount(table: string, key: string): Promise<number> {
  const { data } = await admin.from(table).select('id').eq('client_key', key).gte('created_at', new Date(Date.now() - 86400000).toISOString());
  return (data ?? []).length;
}

// ── client actions ──
async function communityFeed(body: any) {
  const c = await commClient(body); if (c instanceof Response) return c;
  return ok(await commFeedPayload(c.key, c.client, c.clients, body?.filter));
}
async function commFeedPayload(key: string, client: any, clients: any[], filterIn: unknown) {
  const c = { key, client, clients };
  const [settings, members] = await Promise.all([commSettings(), commMemberMap()]);
  const shown = commShownKeys(c.clients, members);
  const filter = ['announcement', 'win'].includes(filterIn as string) ? filterIn as string : 'all';
  const posts = await commFeed(c.key, shown, members, settings, filter, COMM_FEED_LIMIT);
  const board = await commBoard(c.clients, members);
  const m = members[c.key];
  const joined = m?.opted_in === true && m?.visible !== false;
  const leader = board.d30[0] ? { name: board.d30[0].name, initials: board.d30[0].initials, points: board.d30[0].points, me: board.d30[0].key === c.key } : null;
  return ({
    me: { asked: !!m, optedIn: m?.opted_in === true, hiddenByCoach: m?.visible === false, name: commDisplayName(c.client.display_name),
          canComment: joined, canPost: joined && settings.clientsCanPost, points: await commMyPoints(c.key, c.clients, board) },
    settings: { clientsCanPost: settings.clientsCanPost, prizeText: settings.prizeText, coachName: settings.coachName },
    posts, leader,
    leaderboard: { d7: commPublicRows(board.d7, c.key), d30: commPublicRows(board.d30, c.key), all: commPublicRows(board.all, c.key) },
    pointsRules: Object.values(COMM_POINTS).map((p) => ({ label: p.label, points: p.each, perDay: p.perDay })),
  });
}
async function communityJoin(body: any) {
  const c = await commClient(body); if (c instanceof Response) return c;
  if (typeof body?.optIn !== 'boolean') return err('bad_request');
  const now = new Date().toISOString();
  const row: any = { client_key: c.key, display_name: commDisplayName(c.client.display_name), opted_in: body.optIn, updated_at: now };
  if (body.optIn) row.opted_at = now;
  const { error } = await admin.from('community_members').upsert(row, { onConflict: 'client_key' });
  if (error) return err('write_failed');
  COMM_BOARD = null;
  return ok({ optedIn: body.optIn, name: row.display_name });
}
async function communityReact(body: any) {
  const c = await commClient(body); if (c instanceof Response) return c;
  const members = await commMemberMap();
  const p = await commVisiblePost(body?.postId, c.key, commShownKeys(c.clients, members));
  if (!p) return err('not_found');
  if (body?.like === false) await admin.from('community_reactions').delete().eq('post_id', p.id).eq('client_key', c.key);
  else {
    const { error } = await admin.from('community_reactions').upsert({ post_id: p.id, client_key: c.key }, { onConflict: 'post_id,client_key', ignoreDuplicates: true });
    if (error) return err('write_failed');
  }
  const { data } = await admin.from('community_reactions').select('client_key').eq('post_id', p.id);
  return ok({ likes: (data ?? []).length, liked: (data ?? []).some((x: any) => x.client_key === c.key) });
}
async function communityComment(body: any) {
  const c = await commClient(body); if (c instanceof Response) return c;
  const members = await commMemberMap(), m = members[c.key];
  if (!(m?.opted_in === true && m?.visible !== false)) return err('not_joined');
  const text = commText(body?.body, COMM_COMMENT_MAX);
  if (text === null) return err('too_long');
  if (!text) return err('empty');
  const p = await commVisiblePost(body?.postId, c.key, commShownKeys(c.clients, members));
  if (!p) return err('not_found');
  if (await commRecentCount('community_comments', c.key) >= COMM_DAY_LIMIT.comment) return err('slow_down');
  const { data, error } = await admin.from('community_comments').insert({ post_id: p.id, author_kind: 'client', client_key: c.key, body: text }).select('id').single();
  if (error) return err('write_failed');
  return ok({ id: data?.id ?? null });
}
async function communityPost(body: any) {
  const c = await commClient(body); if (c instanceof Response) return c;
  const [settings, members] = await Promise.all([commSettings(), commMemberMap()]);
  if (!settings.clientsCanPost) return err('posting_off');
  const m = members[c.key];
  if (!(m?.opted_in === true && m?.visible !== false)) return err('not_joined');
  const text = commText(body?.body, COMM_POST_MAX);
  if (text === null) return err('too_long');
  const img = commImageIn(body?.image);
  if (typeof img === 'string') return err(img);
  if (!text && !img) return err('empty');
  if (await commRecentCount('community_posts', c.key) >= COMM_DAY_LIMIT.post) return err('slow_down');
  const { data, error } = await admin.from('community_posts').insert({ author_kind: 'client', client_key: c.key, kind: 'win', body: text || ' ' }).select('id').single();
  if (error || !data?.id) return err('write_failed');
  const photo = img ? await commImagePut(data.id, img) : null;
  return ok({ id: data.id, ...(img ? { photo } : {}) });
}
/** A client takes back their OWN post or comment. Anyone else's is refused. */
async function communityDelete(body: any) {
  const c = await commClient(body); if (c instanceof Response) return c;
  const table = body?.commentId != null ? 'community_comments' : 'community_posts';
  const id = Number(body?.commentId ?? body?.postId);
  if (!Number.isInteger(id) || id <= 0) return err('bad_request');
  const { data: r } = await admin.from(table).select('id, author_kind, client_key, deleted_at').eq('id', id).maybeSingle();
  if (!r || r.deleted_at) return err('not_found');
  if (r.author_kind !== 'client' || r.client_key !== c.key) return err('not_yours');
  const { error } = await admin.from(table).update({ deleted_at: new Date().toISOString(), deleted_by: 'author' }).eq('id', id);
  if (error) return err('write_failed');
  if (table === 'community_posts') await commPostGone(id);
  COMM_BOARD = null;   // a deleted post or comment takes its points with it straight away
  return ok({ deleted: true });
}

// ── coach actions ──
async function communityCoachGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const [settings, members, clients] = await Promise.all([commSettings(), commMemberMap(), commClients()]);
  const shown = commShownKeys(clients, members);
  const posts = await commFeed(null, shown, members, settings, 'all', 100);
  const board = await commBoard(clients, members);
  const real = clients.filter((c: any) => c.is_internal !== true);
  const memberList = real.map((c: any) => {
    const m = members[c.storage_key];
    return { key: c.storage_key, fullName: c.display_name ?? c.storage_key, shownAs: m?.display_name || commDisplayName(c.display_name),
             status: !m ? 'not_asked' : m.opted_in ? 'joined' : 'not_now', visible: m ? m.visible !== false : true, shown: shown.has(c.storage_key) };
  }).sort((a: any, b: any) => String(a.fullName).localeCompare(String(b.fullName)));
  // to review: client posts + comments the coach has not marked seen, newest first
  const review: any[] = [];
  for (const p of posts) {
    if (!p.author.coach && !p.reviewed) review.push({ type: 'post', id: p.id, postId: p.id, author: p.author, body: p.body, createdAt: p.createdAt });
    for (const cm of p.comments) if (!cm.author.coach && !cm.reviewed) review.push({ type: 'comment', id: cm.id, postId: p.id, postBody: p.body.slice(0, 80), author: cm.author, body: cm.body, createdAt: cm.createdAt });
  }
  review.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const rows = (r: any[]) => r.slice(0, 50).map((x: any) => ({ rank: x.rank, key: x.key, name: x.name, initials: x.initials, points: x.points }));
  return ok({ settings, posts, review, members: memberList, leaderboard: { d7: rows(board.d7), d30: rows(board.d30), all: rows(board.all) },
              leader: board.d30[0] ? { name: board.d30[0].name, initials: board.d30[0].initials, key: board.d30[0].key, points: board.d30[0].points } : null,
              pointsRules: Object.values(COMM_POINTS).map((p) => ({ label: p.label, points: p.each, perDay: p.perDay })) });
}
async function communityCoachPost(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const kind = body?.kind === 'win' ? 'win' : body?.kind === 'announcement' ? 'announcement' : null;
  if (!kind) return err('bad_kind');
  const text = commText(body?.body, COMM_POST_MAX);
  if (text === null) return err('too_long');
  const img = commImageIn(body?.image);
  if (typeof img === 'string') return err(img);
  if (!text && !img) return err('empty');
  const { data, error } = await admin.from('community_posts').insert({ author_kind: 'coach', client_key: null, kind, body: text || ' ' }).select('id').single();
  if (error || !data?.id) return err('write_failed');
  const photo = img ? await commImagePut(data.id, img) : null;
  if (body?.pin === true) { const x = await commX(); x.pinned = data.id; await commXSave(x); }
  return ok({ id: data.id, ...(img ? { photo } : {}) });
}
/** Coach pins one post to the top of everyone's feed (postId), or unpins (postId: null). */
async function communityPin(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const x = await commX();
  if (body?.postId == null) x.pinned = null;
  else {
    const id = Number(body.postId);
    if (!Number.isInteger(id) || id <= 0) return err('bad_request');
    const { data: p } = await admin.from('community_posts').select('id, deleted_at').eq('id', id).maybeSingle();
    if (!p || p.deleted_at) return err('not_found');
    x.pinned = id;
  }
  if (!(await commXSave(x))) return err('write_failed');
  return ok({ pinned: x.pinned ?? null });
}
async function communityCoachComment(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const text = commText(body?.body, COMM_COMMENT_MAX);
  if (text === null) return err('too_long');
  if (!text) return err('empty');
  const id = Number(body?.postId);
  const { data: p } = Number.isInteger(id) && id > 0 ? await admin.from('community_posts').select('id, deleted_at').eq('id', id).maybeSingle() : { data: null };
  if (!p || p.deleted_at) return err('not_found');
  const { data, error } = await admin.from('community_comments').insert({ post_id: id, author_kind: 'coach', client_key: null, body: text }).select('id').single();
  if (error) return err('write_failed');
  return ok({ id: data?.id ?? null });
}
async function communityModDelete(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const table = body?.commentId != null ? 'community_comments' : 'community_posts';
  const id = Number(body?.commentId ?? body?.postId);
  if (!Number.isInteger(id) || id <= 0) return err('bad_request');
  const { data: r } = await admin.from(table).select('id').eq('id', id).maybeSingle();
  if (!r) return err('not_found');
  const { error } = await admin.from(table).update({ deleted_at: new Date().toISOString(), deleted_by: 'coach' }).eq('id', id);
  if (error) return err('write_failed');
  if (table === 'community_posts') await commPostGone(id);
  COMM_BOARD = null;   // a deleted post or comment takes its points with it straight away
  return ok({ deleted: true });
}
async function communitySettingsPut(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const row: any = { id: 1, updated_at: new Date().toISOString() };
  if (body?.clientsCanPost !== undefined) { if (typeof body.clientsCanPost !== 'boolean') return err('bad_request'); row.clients_can_post = body.clientsCanPost; }
  if (body?.prizeText !== undefined) { const t = commText(body.prizeText, COMM_PRIZE_MAX); if (t === null) return err('too_long'); row.prize_text = t.replace(/\n+/g, ' '); }
  if (body?.coachName !== undefined) { const t = commText(body.coachName, 40); if (!t) return err('bad_request'); row.coach_name = t.replace(/\n+/g, ' '); }
  const { error } = await admin.from('community_settings').upsert(row, { onConflict: 'id' });
  if (error) return err('write_failed');
  return ok({ settings: await commSettings() });
}
async function communityMemberSet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.client ?? '').toLowerCase();
  if (!COMM_KEY_RE.test(key)) return err('bad_client');
  if (typeof body?.visible !== 'boolean') return err('bad_request');
  const { data: c } = await admin.from('clients').select('display_name').eq('storage_key', key).maybeSingle();
  if (!c) return err('unknown_client');
  const members = await commMemberMap(), now = new Date().toISOString();
  const row: any = { client_key: key, visible: body.visible, hidden_at: body.visible ? null : now, updated_at: now };
  if (!members[key]) { row.display_name = commDisplayName(c.display_name); row.opted_in = false; }
  const { error } = await admin.from('community_members').upsert(row, { onConflict: 'client_key' });
  if (error) return err('write_failed');
  COMM_BOARD = null;
  return ok({ client: key, visible: body.visible });
}
async function communityReviewMark(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const ids = (v: any) => (Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
  const now = new Date().toISOString(), posts = ids(body?.postIds), comments = ids(body?.commentIds);
  if (posts.length) await admin.from('community_posts').update({ reviewed_at: now }).in('id', posts).is('reviewed_at', null);
  if (comments.length) await admin.from('community_comments').update({ reviewed_at: now }).in('id', comments).is('reviewed_at', null);
  return ok({ posts: posts.length, comments: comments.length });
}

// ── HABITS + DAY STREAK + WEEKLY SCORE (Omar 2026-11-27, CoachVault parity) ─────────────────────────────────────────────
// The client app Home: a "Today" checklist (after waking / later today) the client ticks, a day streak (consecutive Sydney
// days with ANY log: weigh-in, check-in, meal, workout, habit) and a score out of 100 for the last 7 days from four parts:
// workouts done vs planned (roster trainingDaysPerWeek, else the plan page's own, else 4), days with meals logged, habits done %, steps vs their own
// step target. A part with nothing to measure (no habits ticked yet, no Apple Health steps) is left out and the others
// share its weight. The coach sets each client's habits (client_habits); none set = HB_DEFAULT.
// Client calls: verified token -> its OWN key only (habitsGet / habitTick). Coach calls: coach token (habitsCoachGet /
// habitsCoachSet / habitScoresGet). Ticks live in habit_ticks (migration 20261127120300_habits).
// DAILY CHECK-IN (Omar 2026-12-04, build 3): a habit is now a question. type 'tick' (the old kind, a box to tick),
// 'yesno' (two answers, worded by the coach), 'choice' (pick one of a few; each option says whether it counts as done),
// 'number' (a typed number with a unit; done when answered, or when it reaches `goal` / the client's step target).
// The answer is stored in habit_ticks.value (NULL for a tick). Everything that counted "ticks" now counts answers that
// are good ("done"); an answer like "Not today" is still an answer (the day is active, the streak holds) but not done.
const HB_ID_RE = /^[a-z0-9_]{1,24}$/;
const HB_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HB_WHEN = ['morning', 'later'];
const HB_TYPES = ['tick', 'yesno', 'choice', 'number'];
const HB_MAX = 10;   // the client_habits table refuses a longer list
type HbOption = { v: string; label: string; good?: boolean };
type HbHabit = { id: string; label: string; when: string; type?: string; yes?: string; no?: string; options?: HbOption[]; unit?: string; goal?: number };
const HB_SLEEP_H: HbOption[] = [{ v: 'u5', label: 'Under 5h', good: false }, { v: '5_6', label: '5–6h', good: false }, { v: '6_7', label: '6–7h', good: false }, { v: '7_8', label: '7–8h' }, { v: '8p', label: '8h+' }];
// every question the coach can switch on for a client (habitsCoachGet sends this list; the dashboard draws from it)
const HB_LIBRARY: HbHabit[] = [
  { id: 'weigh', label: 'Weigh in', when: 'morning', type: 'tick' },
  { id: 'sleep_h', label: 'How long did you sleep?', when: 'morning', type: 'choice', options: HB_SLEEP_H },
  { id: 'sleep_q', label: 'How was your sleep?', when: 'morning', type: 'choice', options: [{ v: 'poor', label: 'Poor' }, { v: 'okay', label: 'Okay' }, { v: 'good', label: 'Good' }] },
  { id: 'water', label: 'Did you hit your water target?', when: 'later', type: 'yesno', yes: 'Hit target', no: 'Not today' },
  { id: 'steps', label: 'Today\'s steps', when: 'later', type: 'number', unit: 'steps' },
  { id: 'nutrition', label: 'Did you follow your nutrition plan?', when: 'later', type: 'yesno', yes: 'On plan', no: 'Off plan' },
  { id: 'training', label: 'Did you do today\'s training?', when: 'later', type: 'choice', options: [{ v: 'done', label: 'Completed' }, { v: 'rest', label: 'Rest day' }, { v: 'skip', label: 'Skipped', good: false }] },
  { id: 'energy', label: 'How\'s your energy?', when: 'later', type: 'choice', options: [{ v: 'low', label: 'Low' }, { v: 'meh', label: 'Meh' }, { v: 'solid', label: 'Solid' }, { v: 'great', label: 'Great' }] },
  { id: 'supps', label: 'Did you take your supplements?', when: 'later', type: 'yesno', yes: 'Took them', no: 'Skipped' },
  { id: 'protein', label: 'Did you hit your protein target?', when: 'later', type: 'yesno', yes: 'Hit it', no: 'Missed' },
  { id: 'hunger', label: 'How hungry were you?', when: 'later', type: 'choice', options: [{ v: 'fine', label: 'Fine' }, { v: 'bit', label: 'A bit hungry' }, { v: 'very', label: 'Very hungry' }] },
  { id: 'stress', label: 'How stressed were you?', when: 'later', type: 'choice', options: [{ v: 'low', label: 'Low' }, { v: 'mid', label: 'Medium' }, { v: 'high', label: 'High' }] },
];
const HB_DEFAULT_IDS = ['weigh', 'sleep_h', 'sleep_q', 'water', 'steps', 'nutrition', 'training', 'energy'];
const HB_DEFAULT: HbHabit[] = HB_DEFAULT_IDS.map((id) => HB_LIBRARY.find((h) => h.id === id)!);
const HB_LOOKBACK_DAYS = 120;      // the client's own streak counts back this far
const HB_FLEET_DAYS = 60;          // the coach's client list (one read for everyone)
const HB_TICK_BACK_DAYS = 6;       // a day can still be answered (or an offline answer can land) up to 6 days late
const HB_PLANNED_DEFAULT = 4;      // same default as the dashboard (trainingDaysPerWeek || 4)
const HB_WEIGHT = { workouts: 25, meals: 25, habits: 25, steps: 25 };

type HbDay = { weigh?: boolean; meal?: boolean; workout?: boolean; ticks?: string[]; steps?: number | null; ans?: Record<string, string>; late?: Record<string, boolean> };

function hbAddDays(date: string, n: number): string {
  return new Date(Date.parse(date + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}
function hbMonday(date: string): string {
  const dow = (new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7;   // 0 = Monday
  return hbAddDays(date, -dow);
}
/** Coach input -> a clean question list, or an error code. Ids are kept when valid, else made from the label. */
function hbClean(list: unknown): { habits?: HbHabit[]; error?: string } {
  if (!Array.isArray(list)) return { error: 'bad_habits' };
  if (list.length > HB_MAX) return { error: 'too_many_habits' };
  const text = (v: unknown, n: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n + 1);
  const out: HbHabit[] = [], seen = new Set<string>();
  for (const h of list) {
    if (!h || typeof h !== 'object') return { error: 'bad_habit' };
    const label = text((h as any).label, 60);
    if (!label || label.length > 60) return { error: 'bad_label' };
    const when = String((h as any).when ?? '');
    if (!HB_WHEN.includes(when)) return { error: 'bad_when' };
    const type = (h as any).type == null || (h as any).type === '' ? 'tick' : String((h as any).type);
    if (!HB_TYPES.includes(type)) return { error: 'bad_type' };
    let id = String((h as any).id ?? '');
    if (!HB_ID_RE.test(id)) id = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'habit';
    let base = id, n = 2;
    while (seen.has(id)) id = base.slice(0, 21) + '_' + n++;
    seen.add(id);
    const row: HbHabit = { id, label, when };
    if (type !== 'tick') row.type = type;
    if (type === 'yesno') {
      const yes = text((h as any).yes, 24) || 'Yes', no = text((h as any).no, 24) || 'No';
      if (yes.length > 24 || no.length > 24) return { error: 'bad_answer_label' };
      row.yes = yes; row.no = no;
    } else if (type === 'choice') {
      const opts = Array.isArray((h as any).options) ? (h as any).options : null;
      if (!opts || opts.length < 2 || opts.length > 6) return { error: 'bad_options' };
      const os: HbOption[] = [], vs = new Set<string>();
      for (const o of opts) {
        const ol = text(o?.label, 24);
        if (!ol || ol.length > 24) return { error: 'bad_option_label' };
        let v = String(o?.v ?? '');
        if (!/^[a-z0-9_]{1,16}$/.test(v)) v = ol.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 14) || 'opt';
        let vb = v, k = 2; while (vs.has(v)) v = vb.slice(0, 13) + '_' + k++;
        vs.add(v);
        os.push(o?.good === false ? { v, label: ol, good: false } : { v, label: ol });
      }
      if (!os.some((o) => o.good !== false)) return { error: 'bad_options' };     // at least one answer must be able to count
      row.options = os;
    } else if (type === 'number') {
      const unit = text((h as any).unit, 10);
      if (unit.length > 10) return { error: 'bad_unit' };
      if (unit) row.unit = unit;
      const g = (h as any).goal;
      if (g != null && g !== '') { const gn = Number(g); if (!Number.isFinite(gn) || gn <= 0 || gn > 1e6) return { error: 'bad_goal' }; row.goal = gn; }
    }
    out.push(row);
  }
  return { habits: out };
}
/** Pure. Is this stored answer allowed for this question? Returns the value to store (null for a plain tick), or undefined. */
function hbValue(h: HbHabit, raw: unknown): string | null | undefined {
  const type = h.type ?? 'tick';
  if (type === 'tick') return raw == null || raw === '' || raw === 'yes' ? null : undefined;
  const v = String(raw ?? '').trim();
  if (type === 'yesno') return v === 'yes' || v === 'no' ? v : undefined;
  if (type === 'choice') return (h.options ?? []).some((o) => o.v === v) ? v : undefined;
  if (type === 'number') { const n = Number(v.replace(/,/g, '')); return v !== '' && Number.isFinite(n) && n >= 0 && n <= 1e6 ? String(Math.round(n * 100) / 100) : undefined; }
  return undefined;
}
/** Pure. Does this answer count as done? A row written before typed answers (value NULL) was a tick, so it counts. */
function hbGood(h: HbHabit | undefined, value: string | null | undefined, stepTarget: number | null): boolean {
  if (!h) return true;
  const type = h.type ?? 'tick';
  if (value == null || type === 'tick') return true;
  if (type === 'yesno') return value !== 'no';
  if (type === 'choice') { const o = (h.options ?? []).find((x) => x.v === value); return !o || o.good !== false; }
  if (type === 'number') { const n = Number(value), goal = h.goal ?? (h.id === 'steps' ? stepTarget : null); return goal && goal > 0 ? n >= goal : true; }
  return true;
}
/** Pure. The answer as the coach and client read it: "Hit target", "7–8h", "11,348 steps", "✓". */
function hbShow(h: HbHabit | undefined, value: string | null | undefined): string {
  const type = h?.type ?? 'tick';
  if (value == null || type === 'tick') return '✓';
  if (type === 'yesno') return value === 'no' ? (h!.no ?? 'No') : (h!.yes ?? 'Yes');
  if (type === 'choice') return (h!.options ?? []).find((o) => o.v === value)?.label ?? value;
  if (type === 'number') { const n = Number(value); return Number.isFinite(n) ? n.toLocaleString('en-AU') + (h!.unit && h!.unit !== 'steps' ? ' ' + h!.unit : '') : value; }
  return value;
}
/** Done today for one habit: a tick, or the app saw it happen (weigh-in logged / step target reached). */
function hbDone(day: HbDay | undefined, id: string, stepTarget: number | null): boolean {
  if (!day) return false;
  if ((day.ticks ?? []).includes(id)) return true;
  if (id === 'weigh' && day.weigh) return true;
  if (id === 'steps' && stepTarget && (day.steps ?? 0) >= stepTarget) return true;
  if (id === 'training' && day.workout) return true;
  return false;
}
function hbAuto(day: HbDay | undefined, id: string, stepTarget: number | null): boolean {
  return !!day && ((id === 'weigh' && !!day.weigh) || (id === 'steps' && !!stepTarget && (day.steps ?? 0) >= stepTarget) || (id === 'training' && !!day.workout));
}
/** Pure. What the app already knows for a question that day, in words (so the client does not have to answer it). */
function hbAutoShow(day: HbDay | undefined, id: string): string | null {
  if (!day) return null;
  if (id === 'weigh' && day.weigh) return 'Logged';
  if (id === 'steps' && typeof day.steps === 'number') return Math.round(day.steps).toLocaleString('en-AU');
  if (id === 'training' && day.workout) return 'Completed';
  return null;
}
/** Pure. Answered that day: the client answered it, or the app already knows. */
function hbAnswered(day: HbDay | undefined, id: string): boolean {
  return !!day && (!!day.ans && id in day.ans || (day.ticks ?? []).includes(id) || hbAutoShow(day, id) !== null);
}
/** Pure maths (tests/habits.test.js): streak, 7-day score + its parts, the score 7 days earlier, this week's grid. */
function hbStats(days: Record<string, HbDay>, today: string,
                 opt: { habits: HbHabit[]; planned: number | null; stepTarget: number | null; lookback?: number }) {
  const habits = opt.habits ?? [], ids = habits.map((h) => h.id), target = opt.stepTarget && opt.stepTarget > 0 ? opt.stepTarget : null;
  const planned = Math.min(7, Math.max(1, Math.round(Number(opt.planned) || HB_PLANNED_DEFAULT)));
  const active = (d: string) => { const x = days[d]; return !!x && !!(x.weigh || x.meal || x.workout || (x.ticks ?? []).length || (x.ans && Object.keys(x.ans).length)); };
  // streak: an empty today does not break it (the day is not over); it counts back from yesterday instead
  let streak = 0, d = active(today) ? today : hbAddDays(today, -1);
  const lookback = opt.lookback ?? HB_LOOKBACK_DAYS;
  while (streak < lookback && active(d)) { streak++; d = hbAddDays(d, -1); }
  // habits only count from the first day the client ticked one (so the weeks before the feature are not misses)
  let firstTick: string | null = null;
  for (const [k, v] of Object.entries(days)) if (((v.ticks ?? []).some((t) => ids.includes(t)) || Object.keys(v.ans ?? {}).some((t) => ids.includes(t))) && (!firstTick || k < firstTick)) firstTick = k;
  const pct = (f: number) => Math.round(f * 100);
  const score = (end: string) => {
    const win: string[] = []; for (let i = 6; i >= 0; i--) win.push(hbAddDays(end, -i));
    const done = win.filter((x) => days[x]?.workout).length;
    const mealDays = win.filter((x) => days[x]?.meal).length;
    const parts: Record<string, any> = {
      workouts: { done, planned, pct: pct(Math.min(1, done / planned)) },
      meals: { days: mealDays, of: 7, pct: pct(mealDays / 7) },
      habits: null, steps: null,
    };
    const hDays = firstTick && ids.length ? win.filter((x) => x >= (firstTick as string)) : [];
    if (hDays.length) {
      const total = ids.length * hDays.length;
      const hDone = hDays.reduce((a, x) => a + ids.filter((id) => hbDone(days[x], id, target)).length, 0);
      parts.habits = { done: hDone, total, pct: pct(hDone / total) };
    }
    const st = win.map((x) => days[x]?.steps).filter((v): v is number => typeof v === 'number' && v >= 0);
    if (target && st.length) {
      const avg = Math.round(st.reduce((a, b) => a + b, 0) / st.length);
      parts.steps = { avg, target, pct: pct(Math.min(1, avg / target)) };
    }
    let num = 0, den = 0;
    for (const [k, w] of Object.entries(HB_WEIGHT)) if (parts[k]) { num += w * Math.min(100, parts[k].pct); den += w; }
    return { score: den ? Math.round(num / den) : 0, parts };
  };
  const cur = score(today), prev = score(hbAddDays(today, -7));
  const mon = hbMonday(today), week: string[] = []; for (let i = 0; i < 7; i++) week.push(hbAddDays(mon, i));
  const elapsed = week.filter((x) => x <= today).length;
  const grid = habits.map((h) => ({ id: h.id, done: week.map((x) => x > today ? null : hbDone(days[x], h.id, target)) }));
  const gDone = grid.reduce((a, r) => a + r.done.filter((x) => x === true).length, 0);
  return {
    streak, activeToday: active(today), score: cur.score, parts: cur.parts, prevScore: prev.score, delta: cur.score - prev.score,
    week: { days: week, rows: grid, done: gDone, total: habits.length * elapsed, pct: habits.length && elapsed ? pct(gDone / (habits.length * elapsed)) : null },
  };
}
/** Pure. Weeks in a row (Monday to Sunday, Sydney) with a weekly check-in. This week not being in yet does not break it. */
function hbCheckinStreak(checkinDays: string[], today: string): number {
  const weeks = new Set(checkinDays.filter((d) => d && d <= today).map(hbMonday));
  let w = hbMonday(today), n = 0;
  if (!weeks.has(w)) w = hbAddDays(w, -7);
  while (weeks.has(w) && n < 520) { n++; w = hbAddDays(w, -7); }
  return n;
}
// ── GOAL ON THE CLIENT'S HOME (Omar 2026-12-04, "2"): the coach sets a goal weight (and a date if he wants one); the client
// sees how far they have come and what is left. The goal weight defaults to the one on the client's record. Coach changes
// live in the reserved coach row (checkin_drafts '_coach' / 'settings:goals'), so no new table.
const GOAL_TS = 'settings:goals';
type GoalSet = { target?: number; date?: string; off?: boolean; ok?: boolean };
/** Pure (tests/habits.test.js). null = nothing to show. */
function hbGoal(o: { start: number | null; target: number | null; current: number | null; weighedOn: string | null; date: string | null; today: string }) {
  const start = Number(o.start), target = Number(o.target);
  if (!(start > 0) || !(target > 0) || Math.abs(target - start) < 0.5) return null;
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const lose = target < start, current = o.current != null && Number(o.current) > 0 ? Number(o.current) : start;
  const total = Math.abs(target - start), moved = lose ? start - current : current - start;
  const reached = lose ? current <= target : current >= target;
  const date = o.date && HB_DATE_RE.test(o.date) ? o.date : null;
  const daysLeft = date ? Math.round((Date.parse(date + 'T12:00:00Z') - Date.parse(o.today + 'T12:00:00Z')) / 86400000) : null;
  return { dir: lose ? 'lose' : 'gain', start: r1(start), target: r1(target), current: r1(current), weighedOn: o.current != null ? o.weighedOn : null,
    moved: r1(Math.max(0, moved)), toGo: reached ? 0 : r1(Math.abs(target - current)), pct: Math.round(Math.max(0, Math.min(1, moved / total)) * 100), reached,
    date, daysLeft: daysLeft != null && daysLeft >= 0 ? daysLeft : null };
}
async function hbGoalSets(): Promise<Record<string, GoalSet>> {
  const { data } = await admin.from('checkin_drafts').select('draft').eq('client_key', COACH_SETTINGS_KEY).eq('checkin_ts', GOAL_TS).maybeSingle();
  try { const o = JSON.parse(data?.draft || '{}'); return o && typeof o === 'object' ? o : {}; } catch (_) { return {}; }
}
/** The goal card for one client: coach setting first, then the client's record (roster, then the clients table). */
async function hbGoalFor(c: { id: string; key: string }, today: string) {
  const [sets, rec, snap, last, first, cis] = await Promise.all([
    hbGoalSets(),
    admin.from('clients').select('start_weight, goal_weight').eq('id', c.id).maybeSingle(),
    admin.from('roster_snapshots').select('roster_json').order('snapshot_ts', { ascending: false }).limit(1).maybeSingle(),
    admin.from('weight_logs').select('logged_at, weight_kg').eq('client_key', c.key).order('logged_at', { ascending: false }).limit(1),
    admin.from('weight_logs').select('logged_at, weight_kg').eq('client_key', c.key).order('logged_at', { ascending: true }).limit(1),
    admin.from('check_ins').select('submitted_at, weight_kg').eq('client_key', c.key).order('submitted_at', { ascending: false }).limit(8),
  ]);
  const set: GoalSet = sets[c.key] ?? {};
  const ros = (Array.isArray(snap.data?.roster_json) ? snap.data.roster_json : []).find((x: any) => String(x?.storageKey ?? '').toLowerCase() === c.key) ?? {};
  const num = (...v: unknown[]) => { for (const x of v) { const n = Number(x); if (n > 0) return n; } return null; };
  // the newest weight they gave us: a weigh-in, or the weight on a weekly check-in
  const cw = (cis.data ?? []).find((r: any) => Number(r.weight_kg) > 0), wl = (last.data ?? [])[0], fw = (first.data ?? [])[0];
  const lw = cw && (!wl || String(cw.submitted_at) > String(wl.logged_at)) ? { logged_at: cw.submitted_at, weight_kg: cw.weight_kg } : wl;
  const recordTarget = num(ros.goalWeight, rec.data?.goal_weight);
  const preview = hbGoal({ start: num(ros.startWeight, rec.data?.start_weight, fw?.weight_kg), target: num(set.target, recordTarget),
    current: num(lw?.weight_kg), weighedOn: lw?.logged_at ? sydneyDate(Date.parse(lw.logged_at)) : null, date: set.date ?? null, today });
  // Omar 2026-12-05: the client sees a goal only once the coach has confirmed it (many goal weights on record are old
  // intake numbers). No entry for the client = nothing shown; `preview` is what the coach would be confirming.
  const confirmed = !!sets[c.key] && !set.off;
  return { goal: confirmed ? preview : null, set, recordTarget, preview, confirmed };
}
async function goalCoachSet(body: any) {
  const c = await hbCoachClient(body); if (c instanceof Response) return c;
  const today = sydneyDate(Date.now()), next: GoalSet = {};
  if (body?.target != null && body.target !== '') { const n = Number(body.target); if (!Number.isFinite(n) || n < 25 || n > 400) return err('bad_target'); next.target = Math.round(n * 10) / 10; }
  if (body?.date != null && body.date !== '') { const d = String(body.date); if (!HB_DATE_RE.test(d) || Number.isNaN(Date.parse(d + 'T12:00:00Z')) || d < today || d > hbAddDays(today, 730)) return err('bad_date'); next.date = d; }
  if (body?.off === true) next.off = true;
  const sets = await hbGoalSets();
  if (body?.clear === true) delete sets[c.key]; else { next.ok = true; sets[c.key] = next; }      // saving = confirming; clear = back to not shown
  const { error } = await admin.from('checkin_drafts').upsert({ client_key: COACH_SETTINGS_KEY, checkin_ts: GOAL_TS, action: 'settings',
    for_coach: [], draft: JSON.stringify(sets), created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, { onConflict: 'client_key,checkin_ts' });
  if (error) return err('write_failed');
  return ok({ storageKey: c.key, ...(await hbGoalFor(c, today)) });
}
// ── CLIENT SURVEY (Omar 2026-12-09, CoachVault parity): every 4 weeks the client's Home asks two things: how coaching is
// going (1-5) and whether they would recommend it (0-10), with room for a line of feedback. Answers go to the coach
// only (scorecard + a card on Today when someone is unhappy). Kept in the reserved coach row (checkin_drafts '_coach' /
// 'settings:survey'), so no new table. OFF until the coach switches it on.
const SV_TS = 'settings:survey';
const SV_EVERY_DAYS = 28, SV_AFTER_START_DAYS = 14, SV_KEEP = 12, SV_NOTE_MAX = 500;
type SvAnswer = { at: string; sat: number; rec?: number | null; note?: string };
type SvState = { on?: boolean; answers?: Record<string, SvAnswer[]> };
async function svState(): Promise<SvState> {
  const { data } = await admin.from('checkin_drafts').select('draft').eq('client_key', COACH_SETTINGS_KEY).eq('checkin_ts', SV_TS).maybeSingle();
  try { const o = JSON.parse(data?.draft || '{}'); return o && typeof o === 'object' ? o : {}; } catch (_) { return {}; }
}
async function svSave(st: SvState): Promise<boolean> {
  const { error } = await admin.from('checkin_drafts').upsert({ client_key: COACH_SETTINGS_KEY, checkin_ts: SV_TS, action: 'settings',
    for_coach: [], draft: JSON.stringify(st), created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, { onConflict: 'client_key,checkin_ts' });
  return !error;
}
/** Pure (tests/habits.test.js). Asked when it is on, the client is at least two weeks in, and four weeks have passed since their last answer. */
function svDue(st: SvState, key: string, startDate: string | null, today: string): boolean {
  if (st?.on !== true) return false;
  if (startDate && HB_DATE_RE.test(startDate) && hbAddDays(startDate, SV_AFTER_START_DAYS) > today) return false;
  const list = (st.answers ?? {})[key] ?? [], last = list.length ? list[list.length - 1] : null;
  return !last || hbAddDays(String(last.at).slice(0, 10), SV_EVERY_DAYS) <= today;
}
/** Pure. Each client's newest answer -> average out of 5, recommend score (% 9-10 minus % 0-6), and who is unhappy. */
function svSummary(st: SvState) {
  const latest: (SvAnswer & { key: string })[] = [];
  for (const [key, list] of Object.entries(st?.answers ?? {})) if (Array.isArray(list) && list.length) latest.push({ key, ...list[list.length - 1] });
  latest.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const sats = latest.map((a) => a.sat).filter((n) => Number.isFinite(n)), recs = latest.map((a) => a.rec).filter((n) => typeof n === 'number') as number[];
  const avg = sats.length ? Math.round((sats.reduce((x, y) => x + y, 0) / sats.length) * 10) / 10 : null;
  const nps = recs.length ? Math.round((recs.filter((n) => n >= 9).length - recs.filter((n) => n <= 6).length) / recs.length * 100) : null;
  return { responses: latest.length, avg, nps, latest, low: latest.filter((a) => a.sat <= 2 || (typeof a.rec === 'number' && a.rec <= 5)).map((a) => a.key) };
}
async function svStartDate(key: string): Promise<string | null> {
  const { data } = await admin.from('roster_snapshots').select('roster_json').order('snapshot_ts', { ascending: false }).limit(1).maybeSingle();
  const c = (Array.isArray(data?.roster_json) ? data.roster_json : []).find((x: any) => String(x?.storageKey ?? '').toLowerCase() === key);
  return c?.startDate ? String(c.startDate).slice(0, 10) : null;
}
async function surveyAnswer(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(v.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'view_progress');
  if (!gate.ok || !gate.clientId) return capabilityDenied(gate.reason);
  const sat = Number(body?.sat), rec = body?.rec == null || body.rec === '' ? null : Number(body.rec);
  if (!Number.isInteger(sat) || sat < 1 || sat > 5) return err('bad_value');
  if (rec !== null && (!Number.isInteger(rec) || rec < 0 || rec > 10)) return err('bad_value');
  const note = String(body?.note ?? '').replace(/\s+/g, ' ').trim();
  if (note.length > SV_NOTE_MAX) return err('too_long');
  const today = sydneyDate(Date.now()), st = await svState();
  if (st.on !== true) return err('survey_off');
  const list = ((st.answers ??= {})[key] ??= []);
  if (list.length && hbAddDays(String(list[list.length - 1].at).slice(0, 10), SV_EVERY_DAYS) > today) return ok({ saved: false, already: true });   // one answer per round
  list.push({ at: new Date().toISOString(), sat, rec, ...(note ? { note } : {}) });
  st.answers[key] = list.slice(-SV_KEEP);
  if (!(await svSave(st))) return err('write_failed');
  return ok({ saved: true });
}
async function surveyCoachGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const st = await svState();
  return ok({ on: st.on === true, everyDays: SV_EVERY_DAYS, ...svSummary(st), history: st.answers ?? {} });
}
async function surveyCoachSet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  if (typeof body?.on !== 'boolean') return err('bad_request');
  const st = await svState(); st.on = body.on;
  if (!(await svSave(st))) return err('write_failed');
  return ok({ on: st.on });
}
async function hbPlanned(): Promise<Record<string, number>> {
  const [{ data }, facts] = await Promise.all([
    admin.from('roster_snapshots').select('roster_json').order('snapshot_ts', { ascending: false }).limit(1).maybeSingle(),
    // sessions a week read off each client's own plan page (scripts/push/plan_facts.mjs); a failed read just means the default
    admin.from('push_plan_facts').select('storage_key, training_days_per_week'),
  ]);
  const out: Record<string, number> = {};
  for (const f of (facts as any)?.data ?? []) {
    const n = Number(f?.training_days_per_week);
    if (f?.storage_key && n >= 1 && n <= 7) out[String(f.storage_key).toLowerCase()] = Math.round(n);
  }
  // what the coach typed on the roster wins over the page
  for (const c of Array.isArray(data?.roster_json) ? data.roster_json : []) {
    const n = Number(c?.trainingDaysPerWeek);
    if (c?.storageKey && n >= 1 && n <= 7) out[String(c.storageKey).toLowerCase()] = Math.round(n);
  }
  return out;
}
/** Everything the score + streak need, per client, from the tables the app already writes. clients = null -> everyone. */
async function hbReport(clients: { id: string; key: string }[] | null, today: string, lookback: number,
                        raw?: Record<string, { days: Record<string, HbDay>; habits: HbHabit[]; planned: number | null; stepTarget: number | null }>) {
  const since = hbAddDays(today, -lookback), sinceIso = new Date(Date.parse(since + 'T00:00:00Z') - 86400000).toISOString();
  let list = clients;
  if (!list) {
    const { data } = await admin.from('clients').select('id, storage_key, is_internal');
    list = (data ?? []).filter((c: any) => c.is_internal !== true && c.storage_key).map((c: any) => ({ id: c.id, key: String(c.storage_key) }));
  }
  const ids = list.map((c) => c.id), keys = list.map((c) => c.key), keyById: Record<string, string> = {};
  for (const c of list) keyById[c.id] = c.key;
  if (!list.length) return {};
  const byId = <T>(q: any) => (clients ? q.in('client_id', ids) : q) as T;
  const byKey = <T>(q: any) => (clients ? q.in('client_key', keys) : q) as T;
  const [hb, tk, wl, ci, ml, wc, we, hd, planned, targets] = await Promise.all([
    byId<any>(admin.from('client_habits').select('client_id, habits')),
    pagedRows(() => byId<any>(admin.from('habit_ticks').select('client_id, local_date, habit_id, value, done_at').gte('local_date', since).order('id', { ascending: true }))),
    pagedRows(() => byKey<any>(admin.from('weight_logs').select('client_key, logged_at').gte('logged_at', sinceIso).order('logged_at', { ascending: true }))),
    pagedRows(() => byKey<any>(admin.from('check_ins').select('client_key, submitted_at').gte('submitted_at', sinceIso).order('submitted_at', { ascending: true }))),
    pagedRows(() => byId<any>(admin.from('meal_logs').select('client_id, logged_at, meal_name, kcal').gte('logged_at', sinceIso).order('logged_at', { ascending: true }).order('id', { ascending: true }))),
    pagedRows(() => byId<any>(admin.from('workout_completions').select('client_id, completed_at, local_date, status, revoked_at').gte('completed_at', sinceIso).order('completed_at', { ascending: true }))),
    pagedRows(() => byKey<any>(admin.from('workout_log_entries').select('client_key, logged_at').gte('logged_at', sinceIso).order('logged_at', { ascending: true }).order('id', { ascending: true }))),
    pagedRows(() => byId<any>(admin.from('health_daily').select('client_id, day, steps').gte('day', since).order('day', { ascending: true }))),
    hbPlanned(),
    healthTargetsFor(clients ? ids : null),
  ]);
  const days: Record<string, Record<string, HbDay>> = {};
  const at = (key: string | undefined, d: string) => key ? ((days[key] ??= {})[d] ??= {}) : ({} as HbDay);
  const syd = (iso: string) => sydneyDate(Date.parse(iso));
  const habitsOf: Record<string, HbHabit[]> = {};
  for (const r of (hb as any).data ?? []) if (Array.isArray(r.habits) && keyById[r.client_id]) habitsOf[keyById[r.client_id]] = r.habits;
  for (const r of tk.data ?? []) {
    const key = keyById[r.client_id], date = String(r.local_date).slice(0, 10), id = String(r.habit_id), x = at(key, date);
    const def = key ? (habitsOf[key] ?? HB_DEFAULT).find((h) => h.id === id) : undefined;
    const val = r.value == null ? null : String(r.value);
    (x.ans ??= {})[id] = val ?? 'yes';
    if (hbGood(def, val, key ? (targets[key]?.steps ?? null) : null)) (x.ticks ??= []).push(id);     // "ticks" = answers that count as done
    if (r.done_at && syd(r.done_at) > date) (x.late ??= {})[id] = true;
  }
  for (const r of wl.data ?? []) at(r.client_key, syd(r.logged_at)).weigh = true;
  const ciDays: Record<string, string[]> = {};
  for (const r of ci.data ?? []) { const d = syd(r.submitted_at); at(r.client_key, d).weigh = true; (ciDays[r.client_key] ??= []).push(d); }
  const mealsBy: Record<string, any[]> = {};
  for (const r of ml.data ?? []) (mealsBy[r.client_id] ??= []).push(r);
  for (const [cid, rows] of Object.entries(mealsBy)) for (const d of foodLogDays(rows)) at(keyById[cid], d.day).meal = true;   // undo markers cancel
  for (const r of wc.data ?? []) if (!r.revoked_at && r.status !== 'revoked') at(keyById[r.client_id], r.local_date ? String(r.local_date).slice(0, 10) : syd(r.completed_at)).workout = true;
  for (const r of we.data ?? []) at(r.client_key, syd(r.logged_at)).workout = true;
  for (const r of hd.data ?? []) if (r.steps != null) at(keyById[r.client_id], String(r.day).slice(0, 10)).steps = Number(r.steps);
  const out: Record<string, any> = {};
  for (const c of list) {
    const habits = habitsOf[c.key] ?? HB_DEFAULT, target = targets[c.key]?.steps ?? null, dd = days[c.key] ?? {};
    const s = hbStats(dd, today, { habits, planned: planned[c.key] ?? null, stepTarget: target, lookback });
    if (raw) raw[c.key] = { days: dd, habits, planned: planned[c.key] ?? null, stepTarget: target };
    // the last few days, for the client's card: what they answered, what counts as done, what the app already knows
    const recent: Record<string, string[]> = {}, auto: Record<string, string[]> = {}, answers: Record<string, Record<string, string>> = {}, known: Record<string, Record<string, string>> = {};
    for (let i = 0; i <= HB_TICK_BACK_DAYS; i++) {
      const d = hbAddDays(today, -i);
      recent[d] = habits.filter((h) => (dd[d]?.ticks ?? []).includes(h.id)).map((h) => h.id);
      auto[d] = habits.filter((h) => hbAuto(dd[d], h.id, target)).map((h) => h.id);
      answers[d] = {}; known[d] = {};
      for (const h of habits) {
        const a = dd[d]?.ans?.[h.id]; if (a != null) answers[d][h.id] = a;
        const k = hbAutoShow(dd[d], h.id); if (k !== null) known[d][h.id] = k;
      }
    }
    out[c.key] = { habits, isDefault: !habitsOf[c.key], ticks: recent, auto, answers, known, backDays: HB_TICK_BACK_DAYS, stepTarget: target, checkinStreak: hbCheckinStreak(ciDays[c.key] ?? [], today), ...s };
  }
  return out;
}
async function habitsGet(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(v.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'view_progress');
  if (!gate.ok || !gate.clientId) return capabilityDenied(gate.reason);
  const today = sydneyDate(Date.now());
  const p = await hbClientPayload({ id: gate.clientId, key }, today);
  if (!p) return err('read_failed');
  return ok(p);
}
/** What the client's own Home is drawn from (habitsGet, and the coach's read-only preview). */
async function hbClientPayload(c: { id: string; key: string }, today: string) {
  const r = (await hbReport([c], today, HB_LOOKBACK_DAYS))[c.key];
  if (!r) return null;
  const [goal, sv, start] = await Promise.all([hbGoalFor(c, today), svState(), svStartDate(c.key)]);
  return { today, ...r, goal: goal.goal, survey: svDue(sv, c.key, start, today) ? { due: true } : null };
}
// COACH PREVIEW (Omar 2026-12-06): the coach's "View plan" shows the client's Home and Community exactly as the client
// gets them. Coach token, read only, nothing written: the same two payloads the client's app reads (habitsGet,
// communityFeed), for one client.
async function coachClientPreview(body: any) {
  const c = await hbCoachClient(body); if (c instanceof Response) return c;
  const today = sydneyDate(Date.now());
  const clients = await commClients();
  const client = clients.find((x: any) => x.storage_key === c.key);
  const [habits, community] = await Promise.all([hbClientPayload(c, today), client ? commFeedPayload(c.key, client, clients, 'all') : Promise.resolve(null)]);
  return ok({ storageKey: c.key, habits: habits ? { ok: true, ...habits } : null, community: community ? { ok: true, ...community } : null });
}
async function habitTick(body: any) {
  const v = await verifyClientToken(body?.token, body?.storageKey);
  if (!v.ok) return err(v.reason ?? 'unauthorized');
  const key = String(v.storageKey).toLowerCase();
  const gate = await requireCapability(key, 'view_progress');
  if (!gate.ok || !gate.clientId) return capabilityDenied(gate.reason);
  const date = String(body?.date ?? ''), habitId = String(body?.habitId ?? ''), done = body?.done !== false;
  const today = sydneyDate(Date.now());
  if (!HB_DATE_RE.test(date) || date > today || date < hbAddDays(today, -HB_TICK_BACK_DAYS)) return err('bad_date');
  if (!HB_ID_RE.test(habitId)) return err('bad_habit');
  const { data: row } = await admin.from('client_habits').select('habits').eq('client_id', gate.clientId).maybeSingle();
  const habits: HbHabit[] = Array.isArray(row?.habits) ? row.habits : HB_DEFAULT;
  const def = habits.find((h) => h.id === habitId);
  if (!def) return err('unknown_habit');
  if (done) {
    // a typed question needs its answer. An app copy from before typed answers sends none: 'bad_habit' makes it drop
    // that tap instead of retrying it for ever.
    const value = hbValue(def, body?.value);
    if (value === undefined) return err((def.type ?? 'tick') !== 'tick' && body?.value == null ? 'bad_habit' : 'bad_value');
    const { error } = await admin.from('habit_ticks').upsert({ client_id: gate.clientId, client_key: key, local_date: date, habit_id: habitId,
      value, done_at: new Date().toISOString() }, { onConflict: 'client_id,local_date,habit_id' });      // a changed answer replaces the old one
    if (error) { logEfError('habitTick', key, 'write_failed', error.message); return err('write_failed'); }
    return ok({ date, habitId, done: true, value: value ?? 'yes', good: hbGood(def, value, null) });
  }
  const { error } = await admin.from('habit_ticks').delete().eq('client_id', gate.clientId).eq('local_date', date).eq('habit_id', habitId);
  if (error) { logEfError('habitTick', key, 'write_failed', error.message); return err('write_failed'); }
  return ok({ date, habitId, done: false });
}
async function hbCoachClient(body: any): Promise<{ id: string; key: string } | Response> {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const key = String(body?.client ?? body?.storageKey ?? '').toLowerCase();
  if (!CI_KEY_RE.test(key)) return err('bad_storageKey');
  const { data: c } = await admin.from('clients').select('id').eq('storage_key', key).maybeSingle();
  if (!c?.id) return err('unknown_client');
  return { id: c.id, key };
}
async function habitsCoachGet(body: any) {
  const c = await hbCoachClient(body); if (c instanceof Response) return c;
  const today = sydneyDate(Date.now());
  const g = await hbGoalFor(c, today);
  return ok({ today, storageKey: c.key, defaults: HB_DEFAULT, library: HB_LIBRARY, max: HB_MAX, ...(await hbReport([c], today, HB_LOOKBACK_DAYS))[c.key], goal: g.goal, goalSet: g.set, goalRecordTarget: g.recordTarget, goalPreview: g.preview, goalConfirmed: g.confirmed });
}
async function habitsCoachSet(body: any) {
  const c = await hbCoachClient(body); if (c instanceof Response) return c;
  if (body?.habits === null) {                                     // back to the fleet default
    const { error } = await admin.from('client_habits').delete().eq('client_id', c.id);
    if (error) return err('write_failed');
    return ok({ storageKey: c.key, habits: HB_DEFAULT, isDefault: true });
  }
  const r = hbClean(body?.habits);
  if (r.error) return err(r.error);
  const { error } = await admin.from('client_habits').upsert({ client_id: c.id, client_key: c.key, habits: r.habits,
    updated_at: new Date().toISOString() }, { onConflict: 'client_id' });
  if (error) return err('write_failed');
  return ok({ storageKey: c.key, habits: r.habits, isDefault: false });
}
async function habitScoresGet(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const today = sydneyDate(Date.now()), all = await hbReport(null, today, HB_FLEET_DAYS), scores: Record<string, unknown> = {};
  for (const [k, r] of Object.entries(all)) scores[k] = { score: r.score, delta: r.delta, streak: r.streak, parts: r.parts };
  return ok({ today, streakCap: HB_FLEET_DAYS, scores });
}

// ─── CHECK-IN REVIEW: THE WEEK AT A GLANCE (Omar 2026-12-02, CoachVault parity) ──────────────────────────────────────
// Coach read only. The 7 Sydney days ending on a check-in's date: per day workout / meals logged / steps / habits done,
// the same score the client sees (as it stood that day) and the score on the four weeks before, so the review can say
// "down 13 since 4 weeks ago". Same tables and maths as the habits block above; nothing is written.
const CW_TREND_WEEKS = 4;
/** Pure (tests/checkin_week.test.js). */
function hbWeekAt(days: Record<string, HbDay>, end: string,
                  opt: { habits: HbHabit[]; planned: number | null; stepTarget: number | null }) {
  const habits = opt.habits ?? [], ids = habits.map((h) => h.id), target = opt.stepTarget && opt.stepTarget > 0 ? opt.stepTarget : null;
  let firstTick: string | null = null;
  for (const [k, v] of Object.entries(days)) if (((v.ticks ?? []).some((t) => ids.includes(t)) || Object.keys(v.ans ?? {}).some((t) => ids.includes(t))) && (!firstTick || k < firstTick)) firstTick = k;
  const any = (x: HbDay | undefined) => !!x && !!(x.weigh || x.meal || x.workout || (x.ticks ?? []).length || (x.ans && Object.keys(x.ans).length) || typeof x.steps === 'number');
  const win: any[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = hbAddDays(end, -i), x = days[d], counted = !!firstTick && ids.length > 0 && d >= firstTick;
    win.push({ day: d, workout: !!x?.workout, meal: !!x?.meal, weigh: !!x?.weigh, steps: typeof x?.steps === 'number' ? x.steps : null,
      hDone: counted ? ids.filter((id) => hbDone(x, id, target)).length : 0, hTotal: counted ? ids.length : 0,
      // answered at all (good or not, typed or known by the app), and how many of those were filled in on a later day
      hAns: counted ? ids.filter((id) => hbAnswered(x, id)).length : 0, hLate: counted ? ids.filter((id) => x?.late?.[id]).length : 0 });
  }
  const trend: { end: string; score: number; active: number }[] = [];
  for (let k = CW_TREND_WEEKS; k >= 0; k--) {
    const e = hbAddDays(end, -7 * k);
    let active = 0; for (let i = 0; i < 7; i++) if (any(days[hbAddDays(e, -i)])) active++;
    trend.push({ end: e, score: hbStats(days, e, opt).score, active });
  }
  const cur = hbStats(days, end, opt);
  // day by day, one row per question: done true / false (null before they started), and the answer in words
  // ('' = not answered) so the coach reads "Off plan", "6-7h", "11,348" and not just a tick
  const grid = habits.map((h) => ({ id: h.id, label: h.label, type: h.type ?? 'tick',
    done: win.map((w) => w.hTotal ? hbDone(days[w.day], h.id, target) : null),
    ans: win.map((w) => { if (!w.hTotal) return null; const x = days[w.day], a = x?.ans?.[h.id]; return a != null ? hbShow(h, a === 'yes' && (h.type ?? 'tick') === 'tick' ? null : a) : (hbAutoShow(x, h.id) ?? ''); }),
    late: win.map((w) => !!days[w.day]?.late?.[h.id]) }));
  return { days: win, score: cur.score, parts: cur.parts, trend, stepTarget: target, grid };
}
const CW_WEIGHT_DAYS = 35;         // weigh-ins sent with the week: this week, the week before, and three more for the chart
/** Pure. The last weigh-in of each day in [from, end], oldest first, and the average of the 7 days to `end` against the
 *  7 days before that (null when a week has no weigh-in). */
function cwWeights(rows: { day: string; kg: unknown }[], from: string, end: string) {
  const by: Record<string, number> = {};
  for (const w of rows) { const n = Number(w.kg); if (w.day && w.day >= from && w.day <= end && Number.isFinite(n) && n > 0) by[w.day] = Math.round(n * 10) / 10; }
  const series = Object.keys(by).sort().map((day) => ({ day, kg: by[day] }));
  const avg = (a: string, b: string) => { const v = series.filter((x) => x.day >= a && x.day <= b).map((x) => x.kg); return v.length ? Math.round(10 * v.reduce((p, c) => p + c, 0) / v.length) / 10 : null; };
  const now = avg(hbAddDays(end, -6), end), before = avg(hbAddDays(end, -13), hbAddDays(end, -7));
  return { series, avg: now, prevAvg: before, change: now != null && before != null ? Math.round((now - before) * 10) / 10 : null };
}
/** Pure. Puts kg (the last weigh-in of the day) and sleepMin on each day of the week; null when there is none. */
function cwAttach(win: any[], weights: { day: string; kg: unknown }[], health: { day: unknown; sleep_min: unknown }[]) {
  const kg: Record<string, number> = {}, sl: Record<string, number> = {};
  for (const w of weights) { const n = Number(w.kg); if (w.day && Number.isFinite(n) && n > 0) kg[w.day] = Math.round(n * 10) / 10; }
  for (const h of health) { const n = Number(h.sleep_min); if (h.sleep_min != null && Number.isFinite(n) && n > 0) sl[String(h.day).slice(0, 10)] = Math.round(n); }
  for (const d of win) { d.kg = kg[d.day] ?? null; d.sleepMin = sl[d.day] ?? null; }
  return win;
}
async function checkinWeekGet(body: any) {
  const c = await hbCoachClient(body); if (c instanceof Response) return c;
  const today = sydneyDate(Date.now());
  let end = String(body?.end ?? '');
  if (!HB_DATE_RE.test(end)) return err('bad_date');
  if (end > today) end = today;
  // older than the data we read (the trend needs 5 weeks before the check-in) -> say so instead of showing zeros
  if (end < hbAddDays(today, -(HB_LOOKBACK_DAYS - 7 * (CW_TREND_WEEKS + 1)))) return ok({ storageKey: c.key, end, available: false });
  const raw: Record<string, any> = {};
  await hbReport([c], today, HB_LOOKBACK_DAYS, raw);
  const r = raw[c.key];
  if (!r) return err('read_failed');
  const wk = hbWeekAt(r.days, end, r), from = wk.days[0].day;
  // the numbers behind the ticks: the weight they logged each day and the sleep Apple Health sent
  const wFrom = hbAddDays(end, -(CW_WEIGHT_DAYS - 1));
  const [wl, hd, sy] = await Promise.all([
    admin.from('weight_logs').select('logged_at, weight_kg').eq('client_key', c.key).gte('logged_at', new Date(Date.parse(wFrom + 'T00:00:00Z') - 86400000).toISOString())
      .order('logged_at', { ascending: true }).limit(400),
    admin.from('health_daily').select('day, sleep_min').eq('client_id', c.id).gte('day', from).lte('day', end),
    admin.from('health_daily').select('received_at').eq('client_id', c.id).order('received_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  const weighs = (wl.data ?? []).map((x: any) => ({ day: sydneyDate(Date.parse(x.logged_at)), kg: x.weight_kg }));
  cwAttach(wk.days, weighs.filter((x: any) => x.day >= from && x.day <= end), hd.data ?? []);
  return ok({ storageKey: c.key, end, available: true, ...wk, weight: cwWeights(weighs, wFrom, end), healthSyncedAt: sy.data?.received_at ?? null, weights: HB_WEIGHT });
}

// ─── COACH SCORECARD (Omar 2026-12-02, CoachVault parity) ────────────────────────────────────────────────────────────
// Coach read only. One column per Monday-to-Sunday week (Sydney): clients on the books, new, lost, churn over the last
// four weeks, check-ins in, share of clients on track (the same 0-100 score the client sees, 70+), average score and who
// logged nothing. The client counts come from the roster as it was saved at the end of each week (roster_snapshots), so
// history does not change when a client is archived later. Nothing is written.
const SC_WEEKS = 8;                // columns shown: 7 finished weeks + this week so far
const SC_LEAD = 3;                 // earlier weeks read only for the 4-week churn
const SC_ON_TRACK = 70;            // same green line as the score everywhere else
const SC_MIN_SHARE = 0.4;          // a saved roster under 40% of today's size is a bad save (wiped browser), not history
// "On track for their goal" (Omar 2026-12-04, from CoachVault's scorecard): results, not effort. A client is ASSESSED for a
// week when they have a goal direction (start and goal weight on the roster differ by 0.5 kg or more) and at least
// SC_TREND_MIN weigh-in days over SC_TREND_DAYS that span SC_TREND_SPAN days or more. Their trend is the least-squares
// slope of those weigh-ins in kg a week. ON TRACK = the trend moves toward the goal faster than the coach's own "stalled"
// rule (stallKg14 kg in 14 days, default 0.3), or their last 7 days already average at or past the goal weight.
const SC_TREND_DAYS = 28, SC_TREND_MIN = 4, SC_TREND_SPAN = 14, SC_STALL_KG14 = 0.3;
/** Pure. weighs: one client's weigh-ins [{ day, kg }] (any order, several a day allowed: the last of the day is used). */
function scTrend(weighs: { day: string; kg: number }[], end: string): { n: number; perWeek: number; last7: number | null } | null {
  const from = hbAddDays(end, -(SC_TREND_DAYS - 1)), by: Record<string, number> = {};
  for (const w of weighs ?? []) { const v = Number(w?.kg); if (w?.day && w.day >= from && w.day <= end && Number.isFinite(v) && v > 20 && v < 400) by[w.day] = v; }
  const dd = Object.keys(by).sort();
  if (dd.length < SC_TREND_MIN) return null;
  const t0 = Date.parse(dd[0] + 'T00:00:00Z'), xs = dd.map((d) => (Date.parse(d + 'T00:00:00Z') - t0) / 86400000), ys = dd.map((d) => by[d]);
  if (xs[xs.length - 1] < SC_TREND_SPAN) return null;
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0; for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  if (!(den > 0)) return null;
  const wk = dd.filter((d) => d >= hbAddDays(end, -6)).map((d) => by[d]);
  return { n, perWeek: Math.round(700 * num / den) / 100, last7: wk.length ? Math.round(10 * wk.reduce((a, b) => a + b, 0) / wk.length) / 10 : null };
}
/** Pure. 'lose' | 'gain' from the roster's start and goal weight; null when there is no real goal to judge against. */
function scGoal(c: any): 'lose' | 'gain' | null {
  const a = Number(c?.startWeight), b = Number(c?.goalWeight);
  if (!(a > 0) || !(b > 0) || Math.abs(b - a) < 0.5) return null;
  return b < a ? 'lose' : 'gain';
}
function scOnBooks(c: any): boolean {          // same rule as the dashboard's "Active clients" number
  if (!c || !c.storageKey) return false;
  if (c.accessStatus === 'revoked') return false;
  return c.programStatus !== 'archived' && c.programStatus !== 'completed';
}
function scWeeks(today: string): { start: string; end: string; partial: boolean; lead: boolean }[] {
  const mon = hbMonday(today), out = [];
  for (let i = SC_WEEKS + SC_LEAD - 1; i >= 0; i--) {
    const start = hbAddDays(mon, -7 * i), end = hbAddDays(start, 6);
    out.push({ start, end: i === 0 && end > today ? today : end, partial: i === 0, lead: i >= SC_WEEKS });
  }
  return out;
}
/** Pure (tests/scorecard.test.js). rosters[i] = the roster at the end of weeks[i] (null = no save that old);
 *  baseline = the roster at the end of the week before weeks[0]. */
function scBuild(weeks: { start: string; end: string; partial: boolean; lead: boolean }[], rosters: (any[] | null)[], baseline: any[] | null,
                 data: { days: Record<string, Record<string, HbDay>>; checkins: Record<string, string[]>; opts: Record<string, any>;
                         weights?: Record<string, { day: string; kg: number }[]>; stallKg14?: number },
                 hidden: Set<string>) {
  const index = (r: any[] | null) => {
    if (!Array.isArray(r)) return null;
    const m: Record<string, any> = {};
    for (const c of r) { const k = String(c?.storageKey ?? '').toLowerCase(); if (k && !hidden.has(k)) m[k] = c; }
    return m;
  };
  const maps = rosters.map(index), base = index(baseline);
  const name = (c: any, k: string) => String(c?.displayName || k);
  const byName = (a: any, b: any) => String(a.name ?? a).localeCompare(String(b.name ?? b));
  const lostN: (number | null)[] = [], out: any[] = [];
  weeks.forEach((w, i) => {
    const cur = maps[i], prev = i ? maps[i - 1] : base;
    const row: any = { start: w.start, end: w.end, partial: w.partial, known: !!cur, active: null, added: null, lost: null, churn4Pct: null,
      due: null, checkins: null, checkinPct: null, onTrack: null, onTrackPct: null, avgScore: null, quiet: null, results: null };
    if (!cur) { lostN.push(null); if (!w.lead) out.push(row); return; }
    const on = Object.keys(cur).filter((k) => scOnBooks(cur[k]));
    row.active = on.length;
    if (prev) {
      row.added = on.filter((k) => !prev[k] || !scOnBooks(prev[k])).map((k) => ({ name: name(cur[k], k), back: !!prev[k] })).sort(byName);
      row.lost = Object.keys(prev).filter((k) => scOnBooks(prev[k]) && !(cur[k] && scOnBooks(cur[k])))
        .map((k) => ({ name: name(prev[k], k), reason: String(cur[k]?.archiveReason || cur[k]?.accessRevokedReason || '').slice(0, 80) })).sort(byName);
      lostN.push(row.lost.length);
    } else lostN.push(null);
    // churn over this week and the three before it, against the clients on the books when those four weeks began
    if (i >= 3) {
      const four = lostN.slice(i - 3, i + 1), baseMap = i >= 4 ? maps[i - 4] : base;
      const baseN = baseMap ? Object.keys(baseMap).filter((k) => scOnBooks(baseMap[k])).length : 0;
      if (four.every((n) => n !== null) && baseN > 0) row.churn4Pct = Math.round(1000 * (four as number[]).reduce((a, b) => a + b, 0) / baseN) / 10;
    }
    if (w.lead) return;
    // engagement: clients who were coached for the whole week (not paused, not still onboarding, started on or before Monday)
    const due = on.filter((k) => {
      const c = cur[k];
      if (c.isPaused || c.programStatus === 'paused' || c.programStatus === 'onboarding') return false;
      const sd = String(c.startDate ?? '').slice(0, 10);
      return !HB_DATE_RE.test(sd) || sd <= w.start;
    });
    row.due = due.length;
    if (due.length) {
      const inWeek = (d: string) => d >= w.start && d <= w.end;
      row.checkins = due.filter((k) => (data.checkins[k] ?? []).some(inWeek)).length;
      row.checkinPct = Math.round(100 * row.checkins / due.length);
      const scores = due.map((k) => hbStats(data.days[k] ?? {}, w.end, { habits: data.opts[k]?.habits ?? HB_DEFAULT, planned: data.opts[k]?.planned ?? null,
        stepTarget: data.opts[k]?.stepTarget ?? null, lookback: 1 }).score);
      row.onTrack = scores.filter((s) => s >= SC_ON_TRACK).length;
      row.onTrackPct = Math.round(100 * row.onTrack / due.length);
      row.avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / due.length);
      row.quiet = due.filter((k) => {
        const dd = data.days[k] ?? {};
        for (let d = w.start; d <= w.end; d = hbAddDays(d, 1)) { const x = dd[d]; if (x && (x.weigh || x.meal || x.workout || (x.ticks ?? []).length)) return false; }
        return true;
      }).map((k) => name(cur[k], k)).sort(byName);
      // results: who is actually moving toward their goal (only when weigh-ins were read at all)
      if (data.weights) {
        const stall = (Number(data.stallKg14) > 0 ? Number(data.stallKg14) : SC_STALL_KG14) / 2;      // kg a week
        const on: any[] = [], off: any[] = [], noData: string[] = [], noGoal: string[] = [];
        for (const k of due) {
          const goal = scGoal(cur[k]), nm = name(cur[k], k);
          if (!goal) { noGoal.push(nm); continue; }
          const t = scTrend(data.weights[k] ?? [], w.end);
          if (!t) { noData.push(nm); continue; }
          const gw = Number(cur[k].goalWeight), there = t.last7 != null && (goal === 'lose' ? t.last7 <= gw : t.last7 >= gw);
          const moving = goal === 'lose' ? t.perWeek <= -stall : t.perWeek >= stall;
          (there || moving ? on : off).push({ name: nm, goal, perWeek: t.perWeek, atGoal: there });
        }
        const assessed = on.length + off.length;
        row.results = { on: on.length, assessed, pct: assessed ? Math.round(1000 * on.length / assessed) / 10 : null,
          onList: on.sort(byName), off: off.sort(byName), noData: noData.sort(), noGoal: noGoal.sort(), stallPerWeek: Math.round(stall * 100) / 100 };
      }
    }
    out.push(row);
  });
  return out;
}
/** The roster as it was saved at the end of each Sydney day in `ends` (null when there is no usable save that old). */
async function scRosters(ends: string[], today: string): Promise<(any[] | null)[]> {
  const { data: latest } = await admin.from('roster_snapshots').select('roster_json').order('snapshot_ts', { ascending: false }).limit(1).maybeSingle();
  const cur = Array.isArray(latest?.roster_json) ? latest.roster_json : null;
  if (!cur) return ends.map(() => null);
  const min = Math.max(1, Math.floor(cur.length * SC_MIN_SHARE));
  return Promise.all(ends.map(async (e) => {
    if (e >= today) return cur;
    // the end of a Sydney day is 13:00 or 14:00 UTC the same date, depending on daylight saving
    const { data } = await admin.from('roster_snapshots').select('roster_json').lte('snapshot_ts', e + 'T13:30:00.000Z').gte('client_count', min)
      .order('snapshot_ts', { ascending: false }).limit(1).maybeSingle();
    return Array.isArray(data?.roster_json) && data.roster_json.length >= min ? data.roster_json : null;
  }));
}
// Money rows (Omar 2026-12-04 "use Newie to improve the dash"): per shown week, what Newie reported. Cash = the amounts
// on "payment paid" events only (a purchase / renewal event for the same payment is not added again); payers = how many
// different clients those came from; failed = clients with an overdue / uncollectible / failed payment event that week.
// Weeks that ended before the first Newie event ever arrived are null (not zero): there is no history before the connect.
function scMoney(weeks: { start: string; end: string }[], events: { day: string; event: string | null; amount: number | null; who: string; name: string }[], firstDay: string | null) {
  return weeks.map((w) => {
    if (!firstDay || w.end < firstDay) return null;
    let cash = 0; const payers = new Set<string>(), failed: Record<string, string> = {};
    for (const e of events) {
      if (e.day < w.start || e.day > w.end) continue;
      const n = String(e.event ?? '').toLowerCase();
      if (/payment/.test(n) && /paid/.test(n)) { const a = Number(e.amount); if (Number.isFinite(a) && a > 0) cash += a; if (e.who) payers.add(e.who); }
      else if (/overdue|uncollect|fail/.test(n) && e.who) failed[e.who] = e.name;
    }
    return { cash: Math.round(cash * 100) / 100, payers: payers.size, failed: Object.values(failed).sort((a, b) => a.localeCompare(b)), since: firstDay > w.start ? firstDay : null };
  });
}
async function coachScorecard(body: any) {
  if (!verifyCoachToken(body?.coachToken)) return err('unauthorized');
  const today = sydneyDate(Date.now()), weeks = scWeeks(today), first = weeks.find((w) => !w.lead)!;
  const lookback = SC_WEEKS * 7 + 7, raw: Record<string, any> = {};
  const wSince = new Date(Date.parse(first.start + 'T00:00:00Z') - (SC_TREND_DAYS + 1) * 86400000).toISOString();
  const [rosters, , ci, cl, wl, wci, rules] = await Promise.all([
    scRosters([hbAddDays(weeks[0].start, -1), ...weeks.map((w) => w.end)], today),
    hbReport(null, today, lookback, raw),
    pagedRows(() => admin.from('check_ins').select('client_key, submitted_at').gte('submitted_at', new Date(Date.parse(first.start + 'T00:00:00Z') - 86400000).toISOString())
      .order('submitted_at', { ascending: true })),
    admin.from('clients').select('storage_key, is_internal'),
    pagedRows(() => admin.from('weight_logs').select('client_key, logged_at, weight_kg').gte('logged_at', wSince).order('logged_at', { ascending: true })),
    pagedRows(() => admin.from('check_ins').select('client_key, submitted_at, weight_kg').gte('submitted_at', wSince).order('submitted_at', { ascending: true })),
    admin.from('checkin_drafts').select('draft').eq('client_key', COACH_SETTINGS_KEY).eq('checkin_ts', COACH_SETTINGS_TS).maybeSingle(),
  ]);
  // weigh-ins per client (the weigh-in log and the weight typed into a check-in), oldest first so the last of a day wins
  const weights: Record<string, { day: string; kg: number }[]> = {};
  const wRows = [...((wl as any).data ?? []).map((r: any) => ({ k: r.client_key, t: r.logged_at, kg: r.weight_kg })), ...((wci as any).data ?? []).map((r: any) => ({ k: r.client_key, t: r.submitted_at, kg: r.weight_kg }))]
    .filter((r) => r.k && r.t && r.kg != null).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  for (const r of wRows) (weights[String(r.k).toLowerCase()] ??= []).push({ day: sydneyDate(Date.parse(r.t)), kg: Number(r.kg) });
  let stallKg14 = SC_STALL_KG14; try { const sv = Number(JSON.parse((rules as any).data?.draft || '{}')?.stallKg14); if (sv > 0) stallKg14 = sv; } catch (_) { /* default */ }
  const hidden = new Set<string>((cl.data ?? []).filter((c: any) => c.is_internal === true && c.storage_key).map((c: any) => String(c.storage_key).toLowerCase()));
  const checkins: Record<string, string[]> = {}, days: Record<string, Record<string, HbDay>> = {}, opts: Record<string, any> = {};
  for (const r of ci.data ?? []) (checkins[String(r.client_key).toLowerCase()] ??= []).push(sydneyDate(Date.parse(r.submitted_at)));
  for (const [k, v] of Object.entries(raw)) { days[k.toLowerCase()] = v.days; opts[k.toLowerCase()] = v; }
  const out = scBuild(weeks, rosters.slice(1), rosters[0], { days, checkins, opts, weights, stallKg14 }, hidden);
  // money from Newie: never allowed to break the rest of the scorecard
  let newieSince: string | null = null;
  try {
    const [{ data: firstEv }, ev] = await Promise.all([
      admin.from('newie_events').select('received_at').order('received_at', { ascending: true }).limit(1).maybeSingle(),
      pagedRows(() => admin.from('newie_events').select('received_at, event, amount, client_key, email')
        .gte('received_at', new Date(Date.parse(first.start + 'T00:00:00Z') - 86400000).toISOString()).order('received_at', { ascending: true }).order('id', { ascending: true })),
    ]);
    newieSince = firstEv?.received_at ? sydneyDate(Date.parse(firstEv.received_at)) : null;
    const names: Record<string, string> = {};
    for (const c of (Array.isArray(rosters[rosters.length - 1]) ? rosters[rosters.length - 1] as any[] : [])) { const k = String(c?.storageKey ?? '').toLowerCase(); if (k) names[k] = String(c?.displayName || k); }
    const events = ((ev as any).data ?? []).map((r: any) => {
      const k = String(r.client_key ?? '').toLowerCase(), who = k || String(r.email ?? '').toLowerCase();
      return { day: sydneyDate(Date.parse(r.received_at)), event: r.event ?? null, amount: r.amount == null ? null : Number(r.amount), who, name: k ? (names[k] || k) : (who || 'Unknown') };
    }).filter((e: any) => !hidden.has(e.who));
    const money = scMoney(out, events, newieSince);
    out.forEach((w: any, i: number) => { w.money = money[i]; });
  } catch (_) { out.forEach((w: any) => { w.money = null; }); }
  return ok({ today, onTrackAt: SC_ON_TRACK, newieSince, weeks: out });
}
