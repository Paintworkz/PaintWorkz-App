// PaintWorkz Pro — AI Worker (cut list scanning)
// Copyright (c) 2026 Colin Bedford. All rights reserved.
// ---------------------------------------------------------------
// One job: read a photo or PDF of a cut list / board order and send back the parts.
// The Claude API key never leaves this Worker, and the instructions to the AI live here too,
// so the key can't be used as a general chatbot.
//
//   GET  /v1/health      → is it set up? (no login)
//   POST /v1/scan-parts  → { shopUid, file: { mediaType, data(base64) }, units?, profiles? }
//                          → { ok, units, client, job, parts:[…], notes:[…], scansLeft }
//   POST /v1/apple/verify  → iPhone app: { transactionIds:[…] } checks the purchase WITH APPLE, then sets the plan
//   POST /v1/apple/refresh → iPhone app: re-checks the shop's Apple plan with Apple (renewed / ended)
//   POST /v1/apple/notify  → App Store Server Notifications V2 (renewals, cancels, refunds; no login, re-checked with Apple)
//   POST /v1/google/verify  → Android app: { purchaseToken, productId } checks the purchase WITH GOOGLE PLAY, then sets the plan
//   POST /v1/google/refresh → Android app: re-checks the shop's Google Play plan (renewed / ended)
//   POST /v1/google/notify?key=…  → Google Play Real-time developer notifications (Pub/Sub push; re-checked with Google)
//   POST /v1/account/delete → { confirm:'DELETE', dryRun? } deletes the signed-in shop's login and ALL its data (App Store rule 5.1.1(v)).
//                            Never the owner login, a staff login, or a shop with a running website (Paddle) plan.
//
// Apple payments (iPhone app only; website sign-ups stay on Paddle). Extra settings:
//   Secret  APPLE_IAP_KEY          the In-App Purchase key's .p8 text (App Store Connect → Users and Access → Integrations → In-App Purchase)
//   Vars    APPLE_IAP_KEY_ID       that key's ID
//           APPLE_ISSUER_ID        Issuer ID (same page)
//           APPLE_BUNDLE_ID        au.com.paintworkzpro.app (default)
//   Secret  FIREBASE_PRIVATE_KEY   service account key (same values as the paddle-webhook worker)
//   Vars    FIREBASE_CLIENT_EMAIL  service account email
//
// Google Play payments (Android app only). Uses the SAME service account: invite FIREBASE_CLIENT_EMAIL in
// Play Console → Users and permissions (View financial data + Manage orders and subscriptions). Then:
//   Vars    GOOGLE_PLAY_ON         1   (off until Play is set up — the routes answer "not switched on yet")
//           GOOGLE_PACKAGE         au.com.paintworkzpro.app (default)
//   Secret  GOOGLE_RTDN_KEY        long random text; the Pub/Sub push URL ends ?key=<it>
//
// Who can scan (checked here, not in the app):
//   - the owner login (OWNER_EMAIL)
//   - early testers: their login or shop id in EARLY_UIDS (EARLY_DAILY_LIMIT scans a day)
//   - shops on a plan listed in SCAN_PLANS (default "pro"), SCAN_DAILY_LIMIT scans a day
//
// Cloudflare dashboard → paintworkz-ai → Settings → Variables and secrets:
//   Secret  ANTHROPIC_API_KEY   the "PaintWorkz" key from console.anthropic.com
//   Vars    FIREBASE_PROJECT_ID paintworkz-42bc0
//           ALLOWED_ORIGINS     https://app.paintworkzpro.com.au
//           OWNER_EMAIL         ckbedford@outlook.com
//           EARLY_UIDS          comma list of Firebase uids (early testers)
//           SCAN_PLANS          pro            (e.g. "solo,pro" to open it to Solo)
//           SCAN_DAILY_LIMIT    20
//           EARLY_DAILY_LIMIT   5
//           SCAN_MONTHLY_LIMIT  150  scans that worked, per shop per calendar month
//           SCAN_TRIES_EXTRA    10   failed tries allowed on top of the daily limit (every try costs an AI call)
//           SCAN_GLOBAL_DAILY   300  AI calls a day across ALL shops (the owner login included) — the cost ceiling
//           MODEL               claude-sonnet-5-5 (optional)
// KV binding (optional but recommended so limits hold across Cloudflare's servers): KV

const VERSION = '1.4.1';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const MEDIA = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsFor(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      if (req.method === 'GET' && url.pathname === '/v1/health')
        return json({ ok: true, version: VERSION, ai: !!env.ANTHROPIC_API_KEY, kv: !!env.KV, apple: appleLive(env), google: googleLive(env), project: env.FIREBASE_PROJECT_ID || 'NOT SET' }, 200, cors);
      if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
      if (url.pathname === '/v1/apple/notify') return await handleAppleNotify(req, env); // Apple's servers: no browser origin
      if (url.pathname === '/v1/google/notify') return await handleGoogleNotify(req, env, url); // Google's servers: no browser origin
      if (!cors['Access-Control-Allow-Origin']) throw httpError(403, 'Origin not allowed');
      if (url.pathname === '/v1/scan-parts') return await handleScan(req, env, cors);
      if (url.pathname === '/v1/apple/verify') return await handleAppleVerify(req, env, cors);
      if (url.pathname === '/v1/apple/refresh') return await handleAppleRefresh(req, env, cors);
      if (url.pathname === '/v1/google/verify') return await handleGoogleVerify(req, env, cors);
      if (url.pathname === '/v1/google/refresh') return await handleGoogleRefresh(req, env, cors);
      if (url.pathname === '/v1/account/delete') return await handleAccountDelete(req, env, cors);
      throw httpError(404, 'Not found');
    } catch (e) {
      const status = e.status || 500;
      return json({ ok: false, error: status >= 500 && !e.expose ? 'Something went wrong on the server' : e.message, code: e.code || '' }, status, cors);
    }
  },
};

async function handleScan(req, env, cors) {
  if (!env.ANTHROPIC_API_KEY) throw httpError(503, 'Scanning isn\'t switched on yet', 'not_configured');
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/, '');
  if (!token) throw httpError(401, 'Please sign in again', 'auth');
  const claims = await verifyFirebaseToken(token, env.FIREBASE_PROJECT_ID);
  const body = await readJson(req, 12_000_000);
  const shopUid = typeof body.shopUid === 'string' && /^[A-Za-z0-9_-]{6,128}$/.test(body.shopUid) ? body.shopUid : claims.sub;
  const f = body.file || {};
  if (!MEDIA.includes(f.mediaType) || typeof f.data !== 'string' || !f.data || f.data.length > 11_000_000) throw httpError(400, 'Send a photo (JPG/PNG) or a PDF under 8 MB', 'bad_file');

  // Who is this, and what are they allowed?
  const list = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
  const isOwner = !!claims.email && claims.email.toLowerCase() === String(env.OWNER_EMAIL || '').toLowerCase();
  const early = list(env.EARLY_UIDS).some(u => u === claims.sub || u === shopUid);
  let limit = parseInt(env.SCAN_DAILY_LIMIT || '20', 10);
  if (!isOwner) {
    // Reading the shop's account with the user's own login: Firestore only allows it for the owner or their staff
    const shop = await readShop(env, shopUid, token);
    const plan = effectivePlan(shop);
    const allowed = list(env.SCAN_PLANS || 'pro').map(x => x.toLowerCase()).includes(plan);
    if (!allowed && !early) throw httpError(402, 'Scanning cut lists is on the Pro plan', 'plan');
    if (!allowed && early) limit = parseInt(env.EARLY_DAILY_LIMIT || '5', 10);
  }
  const day = new Date().toISOString().slice(0, 10), countKey = `scan:${shopUid}:${day}`;
  if (!isOwner && (await peek(env, countKey)) >= limit) throw httpError(429, `That's all ${limit} scans for today — it resets tomorrow`, 'limit');
  // v1.3.0 caps so the AI is never open-ended (Colin, 14 Dec 2026):
  const month = day.slice(0, 7), monthKey = `scanm:${shopUid}:${month}`, triesKey = `scant:${shopUid}:${day}`, globalKey = `scang:${day}`;
  const monthly = parseInt(env.SCAN_MONTHLY_LIMIT || '150', 10), tries = limit + parseInt(env.SCAN_TRIES_EXTRA || '10', 10), globalCap = parseInt(env.SCAN_GLOBAL_DAILY || '300', 10);
  if (!isOwner && (await peek(env, monthKey)) >= monthly) throw httpError(429, `That's all ${monthly} scans for this month — it resets on the 1st`, 'limit_month');
  if (!isOwner && (await peek(env, triesKey)) >= tries) throw httpError(429, 'Too many scan tries today — it resets tomorrow', 'limit_tries');
  if ((await peek(env, globalKey)) >= globalCap) throw httpError(429, 'Scanning is busy today — try again tomorrow', 'limit_global');

  const units = body.units === 'IMPERIAL' ? 'inches' : 'mm';
  const profiles = Array.isArray(body.profiles) ? body.profiles.filter(p => typeof p === 'string').slice(0, 80).map(p => p.slice(0, 60)) : [];
  const system = `You read cut lists, board orders and parts lists for a cabinet painting shop (2 pac painted doors, drawer fronts and panels).
Return ONLY JSON, no other text:
{"units":"mm|in","client":"string","job":"string","parts":[{"qty":number,"h":number,"w":number,"desc":"string","profile":"string","colour":"string","finish":"string","edges":"string","thk":number|null,"type":"Door|Drawer|Panel|Custom|"}],"notes":["string"]}
Rules:
- One entry per part line. Skip headings, totals, material summaries, prices and anything that isn't a part.
- h = the first size as written (length/height), w = the second (width). Copy numbers exactly as written; do not convert units or round.
- units: the units the sizes are in. The shop normally works in ${units}.
- qty: the quantity for that line (1 if none is shown).
- desc: the part name as written (e.g. "PANTRY DOOR", "DRAWER FRONT", "END PANEL"); empty if there isn't one.
- profile / colour / finish / edges / thk: only if written on the list; otherwise empty or null. Edges as written (e.g. "4", "all", "2L 1S").${profiles.length ? `\n- The shop's door profiles are: ${profiles.join('; ')}. If a profile on the list clearly matches one, use that exact name.` : ''}
- client / job: the customer name and order or job reference if shown, else empty.
- If you can't read a number, use null — never guess. Put anything unclear in notes (at most 5, short).`;
  const block = f.mediaType === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } }
    : { type: 'image', source: { type: 'base64', media_type: f.mediaType, data: f.data } };
  const messages = [{ role: 'user', content: [block, { type: 'text', text: 'Read every part from this cut list.' }] }];

  let temp = true, r, data;
  if (!isOwner) await bump(env, triesKey, 86400);   // every try counts, worked or not
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0 && (await peek(env, globalKey)) >= globalCap) break;
    await bump(env, globalKey, 86400);               // every AI call counts toward the daily ceiling
    const reqBody = { model: env.MODEL || 'claude-sonnet-5-5', max_tokens: 8000, system, messages };
    if (temp) reqBody.temperature = 0;
    r = await fetch(ANTHROPIC_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(reqBody) });
    data = await r.json().catch(() => ({}));
    if (r.status === 400 && temp && /temperature/i.test(data?.error?.message || '')) { temp = false; continue; }
    if ((r.status === 429 || r.status === 529 || r.status >= 500) && attempt < 2) { await new Promise(s => setTimeout(s, 900 * (attempt + 1))); continue; }
    break;
  }
  if (!r.ok) {
    const msg = data?.error?.message || `Claude API error ${r.status}`;
    if (r.status === 401 || r.status === 403 || /credit|billing/i.test(msg)) throw httpError(502, 'AI key or credit problem: ' + msg, 'ai_billing');
    if (r.status === 400) throw httpError(400, 'The AI couldn\'t read that file — try a clearer photo or the PDF', 'ai_rejected');
    throw httpError(502, 'The AI is busy — try again in a moment', 'ai_busy');
  }
  const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('').trim();
  const out = extractJSON(text);
  if (!out || !Array.isArray(out.parts)) throw httpError(502, 'The AI\'s answer didn\'t make sense — try again', 'ai_bad');
  const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
  const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const parts = out.parts.slice(0, 400).map(p => ({
    qty: num(p.qty), h: num(p.h), w: num(p.w), desc: str(p.desc, 80), profile: str(p.profile, 60), colour: str(p.colour ?? p.color, 60),
    finish: str(p.finish, 30), edges: str(p.edges, 20), thk: num(p.thk), type: str(p.type, 12),
  }));
  const used = await bump(env, countKey, 86400); // only scans that worked count
  if (!isOwner) await bump(env, monthKey, 32 * 86400);
  return json({
    ok: true, units: out.units === 'in' ? 'in' : 'mm', client: str(out.client, 80), job: str(out.job, 80), parts,
    notes: (Array.isArray(out.notes) ? out.notes : []).slice(0, 5).map(n => str(n, 160)),
    scansLeft: isOwner ? null : Math.max(0, limit - used), usage: data.usage ? { in: data.usage.input_tokens, out: data.usage.output_tokens } : null,
  }, 200, cors);
}

// plan + any active promo (a promo can only raise the plan, never lower it)
function effectivePlan(d) {
  const rank = { free: 0, solo: 1, pro: 2 };
  let plan = String(d.plan || 'free').toLowerCase();
  const promo = String(d.promoPlan || '').toLowerCase();
  if (promo && Number(d.promoExpiresAt) > Date.now() && (rank[promo] || 0) > (rank[plan] || 0)) plan = promo;
  return plan;
}
async function readShop(env, shopUid, token) {
  const u = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/users/${encodeURIComponent(shopUid)}`;
  const r = await fetch(u, { headers: { Authorization: 'Bearer ' + token } });
  if (r.status === 403 || r.status === 404) throw httpError(403, 'That shop account isn\'t yours', 'shop');
  if (!r.ok) throw httpError(502, 'Couldn\'t check your plan — try again', 'plan_check');
  const doc = await r.json(); const out = {};
  for (const [k, v] of Object.entries(doc.fields || {})) out[k] = v.stringValue ?? (v.integerValue != null ? Number(v.integerValue) : v.doubleValue ?? v.booleanValue ?? null);
  return out;
}
function extractJSON(t) {
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}

// ---------------- login check (Firebase ID token) ----------------
let JWKS = null, JWKS_AT = 0;
async function getJwks() {
  if (JWKS && Date.now() - JWKS_AT < 3600e3) return JWKS;
  const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
  if (!r.ok) throw new Error('Could not fetch Google signing keys');
  JWKS = (await r.json()).keys; JWKS_AT = Date.now(); return JWKS;
}
async function verifyFirebaseToken(token, projectId) {
  if (!projectId) throw httpError(503, 'Scanning isn\'t switched on yet', 'not_configured');
  const parts = token.split('.');
  if (parts.length !== 3) throw httpError(401, 'Please sign in again', 'auth');
  const [h, p, sig] = parts;
  let header, payload;
  try { header = JSON.parse(b64urlText(h)); payload = JSON.parse(b64urlText(p)); } catch { throw httpError(401, 'Please sign in again', 'auth'); }
  const now = Math.floor(Date.now() / 1000);
  if (header.alg !== 'RS256') throw httpError(401, 'Please sign in again', 'auth');
  if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) throw httpError(401, 'Please sign in again', 'auth');
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128 || payload.exp < now || payload.iat > now + 300) throw httpError(401, 'Session expired — sign in again', 'auth');
  const jwk = (await getJwks()).find(k => k.kid === header.kid);
  if (!jwk) { JWKS = null; throw httpError(401, 'Please try again', 'auth'); }
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(sig), new TextEncoder().encode(h + '.' + p));
  if (!ok) throw httpError(401, 'Please sign in again', 'auth');
  return payload;
}
function b64urlBytes(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
function b64urlText(s) { return new TextDecoder().decode(b64urlBytes(s)); }

// ---------------- Apple in-app purchase (iPhone app) ----------------
// Same method as TradeWorkz (13 Dec 2026). The phone is never trusted: the server looks every purchase up with
// Apple's App Store Server API and decides the plan from Apple's answer. Every purchase carries
// appAccountToken = appleToken(uid), so a purchase can only switch on the login that bought it.
// Plans live where the app already reads them: Firestore users/{uid}.plan (+ appData/settings.plan),
// written with the service account. A website (Paddle) plan that is running is never touched.
const APPLE_PROD = 'https://api.storekit.itunes.apple.com', APPLE_SANDBOX = 'https://api.storekit-sandbox.itunes.apple.com';
function appleLive(env) { return !!(env.APPLE_IAP_KEY && env.APPLE_IAP_KEY_ID && env.APPLE_ISSUER_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && env.FIREBASE_PROJECT_ID); }
const appleBundle = env => env.APPLE_BUNDLE_ID || 'au.com.paintworkzpro.app';
function applePlanOf(env, productId) { // au.com.paintworkzpro.app.pro.monthly → 'pro'
  const pre = appleBundle(env) + '.', id = String(productId || '');
  if (!id.startsWith(pre)) return null;
  const m = id.slice(pre.length).match(/^(solo|pro)\.monthly$/);
  return m ? m[1] : null;
}
async function appleToken(uid) { // same as the app's PWApple.token(): a UUID made from the login id
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('paintworkz:' + uid))).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x40; h[8] = (h[8] & 0x3f) | 0x80;
  const x = [...h].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
function b64urlFrom(buf) { const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); }
const b64urlJson = o => b64urlFrom(new TextEncoder().encode(JSON.stringify(o)));
function pemBytes(pem) { const b = String(pem).replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''); return Uint8Array.from(atob(b), c => c.charCodeAt(0)); }
async function appleJwt(env) {
  const key = await crypto.subtle.importKey('pkcs8', pemBytes(env.APPLE_IAP_KEY), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const head = b64urlJson({ alg: 'ES256', kid: String(env.APPLE_IAP_KEY_ID).trim(), typ: 'JWT' });
  const body = b64urlJson({ iss: String(env.APPLE_ISSUER_ID).trim(), iat: now, exp: now + 1200, aud: 'appstoreconnect-v1', bid: appleBundle(env) });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(head + '.' + body));
  return head + '.' + body + '.' + b64urlFrom(sig);
}
const jwsPayload = jws => { try { return JSON.parse(b64urlText(String(jws).split('.')[1] || '')); } catch { return null; } };
// Production first, then the sandbox (TestFlight and App Review buy in the sandbox; before release production answers 401).
async function appleGet(env, path) {
  const jwt = await appleJwt(env);
  for (const base of [APPLE_PROD, APPLE_SANDBOX]) {
    const r = await fetch(base + path, { headers: { Authorization: 'Bearer ' + jwt } });
    if (r.ok) return { ...(await r.json()), env: base === APPLE_PROD ? 'Production' : 'Sandbox' };
    if (base === APPLE_PROD && (r.status === 404 || r.status === 401)) continue;
    if (r.status !== 404) { const t = await r.text().catch(() => ''); const e = httpError(502, 'Apple didn\'t answer properly — try again', 'apple'); e.detail = r.status + ' ' + t.slice(0, 120); throw e; }
  }
  throw httpError(404, 'Apple doesn\'t know that purchase', 'apple_unknown');
}
// The login's current Apple plan, from Apple's own list of this customer's subscriptions.
async function appleState(env, uid, transactionId) {
  const token = await appleToken(uid), r = await appleGet(env, `/inApps/v1/subscriptions/${encodeURIComponent(transactionId)}`);
  let best = null, otid = '';
  for (const g of r.data || []) for (const lt of g.lastTransactions || []) {
    const tx = jwsPayload(lt.signedTransactionInfo) || {}, plan = applePlanOf(env, tx.productId);
    if (!plan || tx.bundleId !== appleBundle(env) || String(tx.appAccountToken || '').toLowerCase() !== token) continue;
    otid = otid || String(lt.originalTransactionId || tx.originalTransactionId || '');
    const live = [1, 3, 4].includes(lt.status); // 1 active, 3 billing retry, 4 grace period (2 expired, 5 revoked)
    if (!live) continue;
    if (!best || plan === 'pro') best = { plan, status: lt.status === 3 ? 'billing_retry' : 'active', expiresAt: tx.expiresDate ? new Date(tx.expiresDate).toISOString() : '', otid: String(lt.originalTransactionId || tx.originalTransactionId || '') };
  }
  return { best, otid: best ? best.otid : otid, env: r.env };
}
// ---- Firestore with the service account ----
const GTOK = new Map(); // scope → { tok, at }
const FS_SCOPE = 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit';
async function googleToken(env, scope = FS_SCOPE) {
  const c = GTOK.get(scope); if (c && Date.now() - c.at < 45 * 60e3) return c.tok;
  const key = await crypto.subtle.importKey('pkcs8', pemBytes(env.FIREBASE_PRIVATE_KEY), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const head = b64urlJson({ alg: 'RS256', typ: 'JWT' });
  const body = b64urlJson({ iss: String(env.FIREBASE_CLIENT_EMAIL).trim(), scope, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(head + '.' + body));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + head + '.' + body + '.' + b64urlFrom(sig) });
  if (!r.ok) throw httpError(502, 'Couldn\'t reach the plan database — try again', 'db');
  const tok = (await r.json()).access_token; GTOK.set(scope, { tok, at: Date.now() }); return tok;
}
const fsDoc = (env, path) => `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`;
async function fsGet(env, path) {
  const r = await fetch(fsDoc(env, path), { headers: { Authorization: 'Bearer ' + await googleToken(env) } });
  if (r.status === 404) return {};
  if (!r.ok) throw httpError(502, 'Couldn\'t read your plan — try again', 'db');
  const out = {}; for (const [k, v] of Object.entries((await r.json()).fields || {})) out[k] = v.stringValue ?? (v.integerValue != null ? Number(v.integerValue) : v.doubleValue ?? v.booleanValue ?? null);
  return out;
}
async function fsSet(env, path, obj) { // merge: only the listed fields change
  const mask = Object.keys(obj).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  const fields = {}; for (const [k, v] of Object.entries(obj)) fields[k] = { stringValue: String(v) };
  const r = await fetch(fsDoc(env, path) + '?' + mask, { method: 'PATCH', headers: { Authorization: 'Bearer ' + await googleToken(env), 'content-type': 'application/json' }, body: JSON.stringify({ fields }) });
  if (!r.ok) throw httpError(502, 'Couldn\'t save your plan — try again', 'db');
}
// Put Apple's answer into the login's plan. Never touches a running website (Paddle) plan or the owner login.
async function applyApple(env, uid, st) {
  const doc = await fsGet(env, 'users/' + encodeURIComponent(uid));
  if (st.otid && env.KV) await env.KV.put('aplot:' + st.otid, uid);
  if (doc.plan === 'owner') return { plan: doc.plan, kept: 'owner' };
  const paddleRunning = doc.planSource !== 'apple' && (doc.plan === 'solo' || doc.plan === 'pro') && !!doc.paddleSubscriptionId;
  if (paddleRunning) return { plan: doc.plan, kept: 'paddle' };
  const now = new Date().toISOString();
  if (st.best) {
    await fsSet(env, 'users/' + encodeURIComponent(uid), { plan: st.best.plan, planSource: 'apple', planUpdatedAt: now, appleOtid: st.best.otid, appleStatus: st.best.status, appleExpiresAt: st.best.expiresAt, appleEnv: st.env || '' });
    await fsSet(env, 'users/' + encodeURIComponent(uid) + '/appData/settings', { plan: st.best.plan, planUpdatedAt: now });
    return { plan: st.best.plan, status: st.best.status };
  }
  if (doc.planSource === 'apple' && doc.plan !== 'free') {
    await fsSet(env, 'users/' + encodeURIComponent(uid), { plan: 'free', planUpdatedAt: now, appleStatus: 'ended' });
    await fsSet(env, 'users/' + encodeURIComponent(uid) + '/appData/settings', { plan: 'free', planUpdatedAt: now });
    return { plan: 'free', status: 'ended' };
  }
  return { plan: doc.plan || 'free' };
}
async function appleLogin(req, env) {
  if (!appleLive(env)) throw httpError(503, 'iPhone payments aren\'t switched on yet', 'not_configured');
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/, '');
  if (!token) throw httpError(401, 'Please sign in again', 'auth');
  return verifyFirebaseToken(token, env.FIREBASE_PROJECT_ID);
}
async function handleAppleVerify(req, env, cors) {
  const claims = await appleLogin(req, env), uid = claims.sub;
  if (await bump(env, `aplv:${uid}:${new Date().toISOString().slice(0, 13)}`, 3600) > 40) throw httpError(429, 'Too many tries — wait a bit', 'rate');
  const b = await readJson(req, 20000);
  const ids = (Array.isArray(b.transactionIds) ? b.transactionIds : [b.transactionId]).map(x => String(x || '')).filter(x => /^\d{1,32}$/.test(x)).slice(0, 20);
  if (!ids.length) throw httpError(400, 'No purchase to check', 'bad_request');
  const token = await appleToken(uid);
  for (const id of ids) {
    const r = await appleGet(env, `/inApps/v1/transactions/${id}`), tx = jwsPayload(r.signedTransactionInfo) || {};
    if (!applePlanOf(env, tx.productId) || tx.bundleId !== appleBundle(env) || String(tx.appAccountToken || '').toLowerCase() !== token || tx.revocationDate) continue;
    return json({ ok: true, ...(await applyApple(env, uid, await appleState(env, uid, tx.transactionId))) }, 200, cors);
  }
  throw httpError(400, 'That purchase isn\'t for this PaintWorkz login', 'not_yours');
}
async function handleAppleRefresh(req, env, cors) {
  const claims = await appleLogin(req, env), uid = claims.sub;
  if (await bump(env, `aplr:${uid}:${new Date().toISOString().slice(0, 13)}`, 3600) > 20) throw httpError(429, 'Too many tries — wait a bit', 'rate');
  const doc = await fsGet(env, 'users/' + encodeURIComponent(uid));
  if (doc.planSource !== 'apple' || !doc.appleOtid) return json({ ok: true, plan: doc.plan || 'free', apple: false }, 200, cors);
  return json({ ok: true, ...(await applyApple(env, uid, await appleState(env, uid, doc.appleOtid))) }, 200, cors);
}
// App Store Server Notifications V2: only read WHICH purchase it is about, then ask Apple ourselves (a forged message changes nothing).
async function handleAppleNotify(req, env) {
  if (!appleLive(env)) return json({ error: 'Not set up' }, 503);
  const raw = await req.text(); if (raw.length > 200000) return json({ error: 'Too large' }, 413);
  let body; try { body = JSON.parse(raw); } catch { return json({ error: 'Bad JSON' }, 400); }
  const n = jwsPayload(body.signedPayload) || {}, d = n.data || {}, tx = jwsPayload(d.signedTransactionInfo) || {};
  if (d.bundleId && d.bundleId !== appleBundle(env)) return json({ ok: true, ignored: 'other app' });
  const uid = tx.originalTransactionId && env.KV ? await env.KV.get('aplot:' + tx.originalTransactionId) : null;
  if (!uid || !tx.transactionId) return json({ ok: true, ignored: 'unknown purchase' });
  try { return json({ ok: true, type: n.notificationType || '', ...(await applyApple(env, uid, await appleState(env, uid, String(tx.transactionId)))) }); }
  catch (e) { return json({ ok: false, error: e.message }, 500); } // 500 → Apple retries later
}

// ---------------- Google Play payments (Android app) ----------------
// The app buys with obfuscatedAccountId = appleToken(uid) (same UUID as Apple's appAccountToken), so a purchase
// can only switch on the login that bought it. Every answer comes from Google's own Play Developer API.
const PLAY_API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/';
const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
function googleLive(env) { return String(env.GOOGLE_PLAY_ON || '') === '1' && !!(env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && env.FIREBASE_PROJECT_ID); }
const playPackage = env => env.GOOGLE_PACKAGE || 'au.com.paintworkzpro.app';
function playPlanOf(env, productId) { // Play subscriptions "solo"/"pro" (base plan "monthly", like TradeWorkz); the long Apple-style id also works
  const id = String(productId || '');
  if (id === 'solo' || id === 'pro') return id;
  const m = id.match(/^(.+)\.(solo|pro)\.monthly$/);
  return m && m[1] === playPackage(env) ? m[2] : null;
}
const goodPlayToken = t => typeof t === 'string' && t.length >= 20 && t.length <= 1000 && /^[A-Za-z0-9._:\-]+$/.test(t);
async function playGet(env, purchaseToken) {
  const r = await fetch(PLAY_API + encodeURIComponent(playPackage(env)) + '/purchases/subscriptionsv2/tokens/' + encodeURIComponent(purchaseToken), { headers: { Authorization: 'Bearer ' + await googleToken(env, PLAY_SCOPE) } });
  if (r.ok) return r.json();
  if (r.status === 404 || r.status === 410 || r.status === 400) throw httpError(404, 'Google Play doesn\'t know that purchase', 'google_unknown');
  const t = await r.text().catch(() => ''); const e = httpError(502, 'Google Play didn\'t answer properly — try again', 'google'); e.detail = r.status + ' ' + t.slice(0, 120); throw e;
}
// Google's answer → { best, acct, token }. Live = active, grace period, or cancelled but still paid up.
async function playState(env, purchaseToken) {
  const s = await playGet(env, purchaseToken), now = Date.now();
  const acct = String((s.externalAccountIdentifiers || {}).obfuscatedExternalAccountId || '').toLowerCase();
  let best = null;
  for (const li of s.lineItems || []) {
    const plan = playPlanOf(env, li.productId), exp = li.expiryTime ? Date.parse(li.expiryTime) : 0;
    if (!plan) continue;
    const st = s.subscriptionState;
    const live = st === 'SUBSCRIPTION_STATE_ACTIVE' || st === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD' || (st === 'SUBSCRIPTION_STATE_CANCELED' && exp > now);
    if (!live) continue;
    if (!best || plan === 'pro') best = { plan, status: st === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD' ? 'grace' : st === 'SUBSCRIPTION_STATE_CANCELED' ? 'cancelled' : 'active', expiresAt: exp ? new Date(exp).toISOString() : '', productId: li.productId };
  }
  return { best, acct, token: purchaseToken, test: !!s.testPurchase, ack: s.acknowledgementState, productIds: (s.lineItems || []).map(l => l.productId) };
}
// Google refunds a purchase that isn't acknowledged within 3 days — the server does it, so the app can't forget.
async function playAcknowledge(env, st) {
  if (st.ack !== 'ACKNOWLEDGEMENT_STATE_PENDING' || !st.best) return;
  const r = await fetch(PLAY_API + encodeURIComponent(playPackage(env)) + '/purchases/subscriptions/' + encodeURIComponent(st.best.productId) + '/tokens/' + encodeURIComponent(st.token) + ':acknowledge',
    { method: 'POST', headers: { Authorization: 'Bearer ' + await googleToken(env, PLAY_SCOPE), 'content-type': 'application/json' }, body: '{}' });
  if (!r.ok) throw httpError(502, 'Couldn\'t confirm the purchase with Google Play — try again', 'google_ack');
}
// Put Google's answer into the login's plan. Never touches the owner login, a running website (Paddle) plan or a running Apple plan.
async function applyGoogle(env, uid, st) {
  const doc = await fsGet(env, 'users/' + encodeURIComponent(uid));
  if (doc.plan === 'owner') return { plan: doc.plan, kept: 'owner' };
  const paidElsewhere = doc.planSource !== 'google' && (doc.plan === 'solo' || doc.plan === 'pro') && (!!doc.paddleSubscriptionId || doc.planSource === 'apple');
  if (paidElsewhere) return { plan: doc.plan, kept: doc.planSource === 'apple' ? 'apple' : 'paddle' };
  const now = new Date().toISOString(), u = 'users/' + encodeURIComponent(uid);
  if (st.best) {
    await fsSet(env, u, { plan: st.best.plan, planSource: 'google', planUpdatedAt: now, googleToken: st.token, googleStatus: st.best.status, googleExpiresAt: st.best.expiresAt, googleEnv: st.test ? 'Test' : 'Production' });
    await fsSet(env, u + '/appData/settings', { plan: st.best.plan, planUpdatedAt: now });
    return { plan: st.best.plan, status: st.best.status };
  }
  if (doc.planSource === 'google' && doc.plan !== 'free' && (!doc.googleToken || doc.googleToken === st.token)) {
    await fsSet(env, u, { plan: 'free', planUpdatedAt: now, googleStatus: 'ended' });
    await fsSet(env, u + '/appData/settings', { plan: 'free', planUpdatedAt: now });
    return { plan: 'free', status: 'ended' };
  }
  return { plan: doc.plan || 'free' };
}
async function googleLogin(req, env) {
  if (!googleLive(env)) throw httpError(503, 'Google Play payments aren\'t switched on yet', 'not_configured');
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/, '');
  if (!token) throw httpError(401, 'Please sign in again', 'auth');
  return verifyFirebaseToken(token, env.FIREBASE_PROJECT_ID);
}
async function handleGoogleVerify(req, env, cors) {
  const claims = await googleLogin(req, env), uid = claims.sub;
  if (await bump(env, `gplv:${uid}:${new Date().toISOString().slice(0, 13)}`, 3600) > 40) throw httpError(429, 'Too many tries — wait a bit', 'rate');
  const b = await readJson(req, 20000), pt = b.purchaseToken;
  if (!goodPlayToken(pt)) throw httpError(400, 'No purchase to check', 'bad_request');
  const st = await playState(env, pt), mine = await appleToken(uid);
  if (st.acct !== mine) throw httpError(400, 'That purchase isn\'t for this PaintWorkz login', 'not_yours');
  if (!st.productIds.some(p => playPlanOf(env, p))) throw httpError(400, 'That purchase isn\'t a PaintWorkz plan', 'not_ours');
  if (env.KV) await env.KV.put('gpacct:' + st.acct, uid);
  await playAcknowledge(env, st);
  return json({ ok: true, ...(await applyGoogle(env, uid, st)) }, 200, cors);
}
async function handleGoogleRefresh(req, env, cors) {
  const claims = await googleLogin(req, env), uid = claims.sub;
  if (await bump(env, `gplr:${uid}:${new Date().toISOString().slice(0, 13)}`, 3600) > 20) throw httpError(429, 'Too many tries — wait a bit', 'rate');
  const doc = await fsGet(env, 'users/' + encodeURIComponent(uid));
  if (doc.planSource !== 'google' || !doc.googleToken) return json({ ok: true, plan: doc.plan || 'free', google: false }, 200, cors);
  let st; try { st = await playState(env, doc.googleToken); } catch (e) { if (e.code !== 'google_unknown') throw e; st = { best: null, token: doc.googleToken }; }
  if (st.acct && st.acct !== await appleToken(uid)) throw httpError(400, 'That purchase isn\'t for this PaintWorkz login', 'not_yours');
  return json({ ok: true, ...(await applyGoogle(env, uid, st)) }, 200, cors);
}
// Real-time developer notifications (Pub/Sub push). Only read WHICH purchase it is about, then ask Google ourselves.
async function handleGoogleNotify(req, env, url) {
  if (!googleLive(env) || !env.GOOGLE_RTDN_KEY) return json({ error: 'Not set up' }, 503);
  if ((url.searchParams.get('key') || '') !== String(env.GOOGLE_RTDN_KEY)) return json({ error: 'Forbidden' }, 403);
  const raw = await req.text(); if (raw.length > 100000) return json({ error: 'Too large' }, 413);
  let msg; try { msg = JSON.parse(b64urlText(String(JSON.parse(raw).message.data || '').replace(/\+/g, '-').replace(/\//g, '_'))); } catch { return json({ ok: true, ignored: 'bad message' }); }
  if (msg.packageName && msg.packageName !== playPackage(env)) return json({ ok: true, ignored: 'other app' });
  const pt = (msg.subscriptionNotification || {}).purchaseToken;
  if (!goodPlayToken(pt)) return json({ ok: true, ignored: msg.testNotification ? 'test' : 'not a subscription' });
  try {
    const st = await playState(env, pt), uid = st.acct && env.KV ? await env.KV.get('gpacct:' + st.acct) : null;
    if (!uid) return json({ ok: true, ignored: 'unknown purchase' });
    return json({ ok: true, ...(await applyGoogle(env, uid, st)) });
  } catch (e) { return json({ ok: false, error: e.message }, e.code === 'google_unknown' ? 200 : 500); } // 500 → Pub/Sub retries later
}

// ---------------- Delete my account (App Store rule 5.1.1(v)) ----------------
// Deletes everything the shop has: users/{uid} and every folder under it, its staff logins (only ones whose
// own record says they belong to this shop), its shared docket links and referral code, then the login itself.
// Refuses: owner login, staff logins, a running website (Paddle) plan — those stay a manual request.
const FS_DOCS = env => `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
async function fsRaw(env, method, url, body) {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + await googleToken(env), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 404) return null;
  if (!r.ok) throw httpError(502, 'Couldn\'t delete everything — try again', 'db');
  return r.json();
}
const fsVal = v => v == null ? null : v.stringValue ?? (v.integerValue != null ? Number(v.integerValue) : v.doubleValue ?? v.booleanValue ?? null);
async function fsDocFull(env, path) { const d = await fsRaw(env, 'GET', fsDoc(env, path)); const out = {}; for (const [k, v] of Object.entries((d && d.fields) || {})) out[k] = fsVal(v); return d ? out : null; }
async function fsCollections(env, docPath) { // names of the folders under a document
  const out = []; let pageToken = '';
  do { const j = await fsRaw(env, 'POST', fsDoc(env, docPath) + ':listCollectionIds', { pageSize: 100, pageToken: pageToken || undefined }) || {}; out.push(...(j.collectionIds || [])); pageToken = j.nextPageToken; } while (pageToken);
  return out;
}
async function fsListNames(env, collPath, missingOut) { // full names of every document in a folder; "missing" ones (only folders under them) go to missingOut too
  const out = []; let pageToken = '';
  do { const j = await fsRaw(env, 'GET', fsDoc(env, collPath) + '?pageSize=300&mask.fieldPaths=__name__&showMissing=true' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '')) || {};
    for (const d of j.documents || []) { out.push(d.name); if (missingOut && !d.createTime) missingOut.push(d.name); } pageToken = j.nextPageToken; } while (pageToken);
  return out;
}
async function fsDeleteNames(env, names) { // 400 at a time in one request
  for (let i = 0; i < names.length; i += 400)
    await fsRaw(env, 'POST', `https://firestore.googleapis.com/v1/${FS_DOCS(env)}:commit`, { writes: names.slice(i, i + 400).map(n => ({ delete: n })) });
}
async function fsDeleteTree(env, docPath, depth = 0) { // the document and everything under it. The app only keeps users/{uid}/{folder}/{doc},
  let count = 0;                                     // so it only looks deeper under "missing" documents (a folder with no document above it)
  for (const c of await fsCollections(env, docPath)) {
    const missing = [], names = await fsListNames(env, docPath + '/' + c, missing);
    if (depth < 3) for (const n of missing) count += await fsDeleteTree(env, n.split('/documents/')[1], depth + 1);
    await fsDeleteNames(env, names); count += names.length;
  }
  await fsDeleteNames(env, [`${FS_DOCS(env)}/${docPath}`]);
  return count + 1;
}
async function fsQueryNames(env, collection, field, value) {
  const j = await fsRaw(env, 'POST', `https://firestore.googleapis.com/v1/${FS_DOCS(env)}:runQuery`, { structuredQuery: { from: [{ collectionId: collection }], where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } }, limit: 500 } }) || [];
  return j.map(x => x.document && x.document.name).filter(Boolean);
}
async function authDelete(env, uid) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/accounts:delete`, { method: 'POST', headers: { Authorization: 'Bearer ' + await googleToken(env), 'content-type': 'application/json' }, body: JSON.stringify({ localId: uid }) });
  if (!r.ok && r.status !== 404) { const t = await r.text(); if (!/USER_NOT_FOUND/.test(t)) throw httpError(502, 'Your data is deleted but the login couldn\'t be removed — try again', 'auth_delete'); }
}
async function handleAccountDelete(req, env, cors) {
  if (!(env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && env.FIREBASE_PROJECT_ID)) throw httpError(503, 'Not switched on yet', 'not_configured');
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/, '');
  if (!token) throw httpError(401, 'Please sign in again', 'auth');
  const claims = await verifyFirebaseToken(token, env.FIREBASE_PROJECT_ID), uid = claims.sub;
  if (await bump(env, `adel:${uid}:${new Date().toISOString().slice(0, 13)}`, 3600) > 10) throw httpError(429, 'Too many tries — wait a bit', 'rate');
  const b = await readJson(req, 2000);
  if (String(b.confirm || '') !== 'DELETE') throw httpError(400, 'Not confirmed', 'bad_request');
  if (claims.auth_time && Date.now() / 1000 - claims.auth_time > 30 * 24 * 3600) throw httpError(401, 'Please sign out and in again, then delete', 'recent_login');
  const owner = String(env.OWNER_EMAIL || '').trim().toLowerCase();
  if (owner && String(claims.email || '').toLowerCase() === owner) throw httpError(403, 'The owner login can\'t be deleted from the app', 'owner');
  const me = await fsDocFull(env, 'users/' + encodeURIComponent(uid)) || {};
  if (me.plan === 'owner') throw httpError(403, 'The owner login can\'t be deleted from the app', 'owner');
  if (me.isStaffAccount === true || me.parentUid) throw httpError(403, 'Staff logins are removed by the shop owner (Admin → Staff)', 'staff');
  if (me.planSource !== 'apple' && (me.plan === 'solo' || me.plan === 'pro') && me.paddleSubscriptionId) throw httpError(409, 'This shop pays through the website — email support@paintworkzpro.com.au to close it', 'paddle');
  if (b.dryRun === true) return json({ ok: true, allowed: true }, 200, cors); // the app checks first, then signs out, then deletes
  const u = 'users/' + encodeURIComponent(uid), done = { staff: 0, dockets: 0, docs: 0 };
  // 1. staff logins of this shop (each checked: its own record must name this shop)
  for (const n of await fsListNames(env, u + '/staffAccounts')) {
    const sid = n.split('/').pop(); if (!sid || sid === uid) continue;
    const s = await fsDocFull(env, 'users/' + encodeURIComponent(sid));
    if (s && s.parentUid === uid && s.isStaffAccount === true) { await fsDeleteTree(env, 'users/' + encodeURIComponent(sid)); await authDelete(env, sid); done.staff++; }
  }
  // 2. shared docket links and the referral code
  const dockets = await fsQueryNames(env, 'publicDockets', 'ownerUid', uid); await fsDeleteNames(env, dockets); done.dockets = dockets.length;
  if (me.myReferralCode && /^REF-[A-Z0-9]{3,12}$/.test(me.myReferralCode)) {
    const rc = await fsDocFull(env, 'referralCodes/' + me.myReferralCode);
    if (rc && rc.ownerUid === uid) await fsDeleteNames(env, [`${FS_DOCS(env)}/referralCodes/${me.myReferralCode}`]);
  }
  // 3. the shop's own data, then the login
  done.docs = await fsDeleteTree(env, u);
  await authDelete(env, uid);
  return json({ ok: true, deleted: done }, 200, cors);
}

// ---------------- helpers ----------------
const MEM = new Map();
async function peek(env, key) {
  if (env.KV) return parseInt(await env.KV.get(key), 10) || 0;
  const e = MEM.get(key); return e && e.exp > Date.now() ? e.n : 0;
}
async function bump(env, key, ttl) {
  if (env.KV) { const n = (parseInt(await env.KV.get(key), 10) || 0) + 1; await env.KV.put(key, String(n), { expirationTtl: Math.max(60, ttl) }); return n; }
  const now = Date.now(), e = MEM.get(key); const n = e && e.exp > now ? e.n + 1 : 1; MEM.set(key, { n, exp: now + ttl * 1000 }); return n;
}
function corsFor(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || 'https://app.paintworkzpro.com.au').split(',').map(s => s.trim()).filter(Boolean);
  const h = { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
  if (allowed.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}
async function readJson(req, max) {
  const len = parseInt(req.headers.get('content-length') || '0', 10);
  if (len > max) throw httpError(413, 'That file is too big — try a smaller photo', 'too_big');
  const t = await req.text();
  if (t.length > max) throw httpError(413, 'That file is too big — try a smaller photo', 'too_big');
  try { return JSON.parse(t || '{}'); } catch { throw httpError(400, 'Bad request', 'bad_json'); }
}
function httpError(status, message, code) { const e = new Error(message); e.status = status; e.code = code || ''; e.expose = true; return e; }
function json(o, status, headers) { return new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...headers } }); }
