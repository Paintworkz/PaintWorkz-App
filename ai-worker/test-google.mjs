// node test-google.mjs — the Google Play purchase routes against fake Google Play / Google / Firestore (no keys needed)
import worker from './worker.js';
const R = []; const ok = (n, c, x) => R.push((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
const PID = 'paintworkz-42bc0', PKG = 'au.com.paintworkzpro.app', ORIGIN = 'https://app.paintworkzpro.com.au';
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const pem = async (k) => '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(await crypto.subtle.exportKey('pkcs8', k)).toString('base64') + '\n-----END PRIVATE KEY-----';
const fb = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', fb.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
async function login(sub) { const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' })), p = b64u(JSON.stringify({ aud: PID, iss: 'https://securetoken.google.com/' + PID, sub, iat: now - 10, exp: now + 3600 }));
  return h + '.' + p + '.' + b64u(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', fb.privateKey, new TextEncoder().encode(h + '.' + p)))); }
const sa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
async function acctFor(uid) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('paintworkz:' + uid))).slice(0, 16); h[6] = (h[6] & 0x0f) | 0x40; h[8] = (h[8] & 0x3f) | 0x80; const x = [...h].map(b => b.toString(16).padStart(2, '0')).join(''); return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`; }
let DB = {}, PLAY = {}, ACKS = [], scopes = [], playDown = false;
const KVS = new Map(); const KV = { get: async k => KVS.has(k) ? KVS.get(k) : null, put: async (k, v) => { KVS.set(k, String(v)); } };
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('service_accounts/v1/jwk')) return new Response(JSON.stringify({ keys: [jwk] }));
  if (url === 'https://oauth2.googleapis.com/token') { const a = new URLSearchParams(init.body).get('assertion'); const sc = JSON.parse(Buffer.from(a.split('.')[1], 'base64url')).scope; scopes.push(sc); return new Response(JSON.stringify({ access_token: sc.includes('androidpublisher') ? 'ptok' : 'gtok' })); }
  if (url.includes('firestore.googleapis.com')) {
    if ((init.headers || {}).Authorization !== 'Bearer gtok') return new Response('{}', { status: 403 });
    const path = decodeURIComponent(url.split('/documents/')[1].split('?')[0]);
    if ((init.method || 'GET') === 'PATCH') { const f = JSON.parse(init.body).fields; DB[path] = { ...(DB[path] || {}) }; for (const [k, v] of Object.entries(f)) DB[path][k] = v.stringValue; return new Response('{}'); }
    if (!DB[path]) return new Response('{}', { status: 404 });
    const fields = {}; for (const [k, v] of Object.entries(DB[path])) fields[k] = { stringValue: v }; return new Response(JSON.stringify({ fields }));
  }
  if (url.includes('androidpublisher')) {
    if ((init.headers || {}).Authorization !== 'Bearer ptok') return new Response('{}', { status: 401 });
    if (!url.includes('/applications/' + PKG + '/')) return new Response('{}', { status: 404 });
    if (playDown) return new Response('oops', { status: 503 });
    if (url.endsWith(':acknowledge')) { const t = decodeURIComponent(url.split('/tokens/')[1].replace(':acknowledge', '')); ACKS.push(t); PLAY[t].acknowledgementState = 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED'; return new Response('{}'); }
    const t = decodeURIComponent(url.split('/tokens/')[1]); if (!PLAY[t]) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(PLAY[t]));
  }
  throw new Error('unexpected fetch ' + url);
};
const env = { FIREBASE_PROJECT_ID: PID, ALLOWED_ORIGINS: ORIGIN, KV, FIREBASE_CLIENT_EMAIL: 'sa@x', FIREBASE_PRIVATE_KEY: (await pem(sa.privateKey)).replace(/\n/g, '\\n'), GOOGLE_PLAY_ON: '1', GOOGLE_RTDN_KEY: 'secret-key-123' };
const post = async (path, body, uid, e = env, origin = ORIGIN) => { const r = await worker.fetch(new Request('https://w' + path, { method: 'POST', headers: { ...(origin ? { Origin: origin } : {}), 'content-type': 'application/json', ...(uid ? { Authorization: 'Bearer ' + await login(uid) } : {}) }, body: JSON.stringify(body) }), e, {}); return { status: r.status, body: await r.json() }; };
const tok = id => 'tok_' + id + '_abcdefghijklmnopqrstuvwxyz';
const buy = async (id, uid, plan, state = 'SUBSCRIPTION_STATE_ACTIVE', extra = {}) => { PLAY[tok(id)] = { subscriptionState: state, acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING', externalAccountIdentifiers: { obfuscatedExternalAccountId: await acctFor(uid) }, lineItems: [{ productId: `${PKG}.${plan}.monthly`, expiryTime: new Date(Date.now() + 30 * 864e5).toISOString() }], ...extra }; return tok(id); };
const notify = async (t, key = 'secret-key-123', extra = {}) => { const data = Buffer.from(JSON.stringify({ version: '1.0', packageName: PKG, subscriptionNotification: { notificationType: 2, purchaseToken: t, subscriptionId: PKG + '.pro.monthly' }, ...extra })).toString('base64');
  const r = await worker.fetch(new Request('https://w/v1/google/notify?key=' + encodeURIComponent(key), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: { data, messageId: '1' }, subscription: 'projects/x/subscriptions/y' }) }), env, {}); return { status: r.status, body: await r.json() }; };

// off until switched on
{ const r = await worker.fetch(new Request('https://w/v1/health'), { ...env, GOOGLE_PLAY_ON: '' }, {}); ok('health says google off by default', (await r.json()).google === false); }
{ const r = await post('/v1/google/verify', { purchaseToken: tok('x') }, 'SHOP_A', { ...env, GOOGLE_PLAY_ON: '' }); ok('verify refused while off', r.status === 503 && r.body.code === 'not_configured'); }
{ const r = await worker.fetch(new Request('https://w/v1/health'), env, {}); ok('health says google on', (await r.json()).google === true); }
// buy Pro
DB['users/SHOP_A'] = { plan: 'free', email: 'a@b' };
const tA = await buy('A', 'SHOP_A', 'pro');
{ const r = await post('/v1/google/verify', { purchaseToken: tA }, 'SHOP_A');
  ok('buy Pro switches plan on', r.status === 200 && r.body.plan === 'pro' && DB['users/SHOP_A'].plan === 'pro' && DB['users/SHOP_A'].planSource === 'google' && DB['users/SHOP_A/appData/settings'].plan === 'pro', JSON.stringify(r.body));
  ok('other fields untouched', DB['users/SHOP_A'].email === 'a@b');
  ok('purchase acknowledged with Google', ACKS.includes(tA));
  ok('Play API token uses androidpublisher scope', scopes.some(s => s.includes('androidpublisher')) && scopes.some(s => s.includes('datastore')));
  ok('login remembered for notifications', KVS.get('gpacct:' + await acctFor('SHOP_A')) === 'SHOP_A'); }
{ const n = ACKS.length; await post('/v1/google/verify', { purchaseToken: tA }, 'SHOP_A'); ok('not acknowledged twice', ACKS.length === n); }
// someone else's purchase
{ const r = await post('/v1/google/verify', { purchaseToken: tA }, 'SHOP_B'); ok('another login can\'t use the purchase', r.status === 400 && r.body.code === 'not_yours' && !DB['users/SHOP_B']); }
// no account id on the purchase
{ const t = await buy('N', 'SHOP_N', 'pro', 'SUBSCRIPTION_STATE_ACTIVE', { externalAccountIdentifiers: {} }); const r = await post('/v1/google/verify', { purchaseToken: t }, 'SHOP_N'); ok('purchase without account id refused', r.status === 400 && !DB['users/SHOP_N']); }
// other app's product
{ const t = await buy('T', 'SHOP_T', 'pro'); PLAY[t].lineItems[0].productId = 'au.com.tradeworkzpro.app.pro.monthly'; const r = await post('/v1/google/verify', { purchaseToken: t }, 'SHOP_T'); ok('TradeWorkz product ignored', r.status === 400 && r.body.code === 'not_ours' && !DB['users/SHOP_T']); }
// unknown / junk tokens
{ const r = await post('/v1/google/verify', { purchaseToken: 'tok_nothere_abcdefghijklmnopqrstuvwxyz' }, 'SHOP_A'); ok('unknown purchase → 404', r.status === 404 && DB['users/SHOP_A'].plan === 'pro'); }
{ const r = await post('/v1/google/verify', { purchaseToken: '../../x' }, 'SHOP_A'); ok('junk token refused', r.status === 400); }
{ const r = await post('/v1/google/verify', { purchaseToken: tA }, null); ok('no login refused', r.status === 401); }
{ const r = await post('/v1/google/verify', { purchaseToken: tA }, 'SHOP_A', env, 'https://evil.example'); ok('other website refused', r.status === 403); }
// Google down
{ playDown = true; const r = await post('/v1/google/verify', { purchaseToken: tA }, 'SHOP_A'); playDown = false; ok('Google down → 502, plan kept', r.status === 502 && DB['users/SHOP_A'].plan === 'pro'); }
// short Play product ids ("pro", base plan monthly) like TradeWorkz
DB['users/SHORT'] = { plan: 'free' };
{ const t = await buy('SH', 'SHORT', 'pro'); PLAY[t].lineItems[0].productId = 'pro'; const r = await post('/v1/google/verify', { purchaseToken: t }, 'SHORT');
  ok('short product id "pro" works', r.body.plan === 'pro' && DB['users/SHORT'].plan === 'pro' && ACKS.includes(t), JSON.stringify(r.body)); }
{ const t = await buy('SX', 'SHORT2', 'pro'); PLAY[t].lineItems[0].productId = 'crew'; const r = await post('/v1/google/verify', { purchaseToken: t }, 'SHORT2'); ok('other short id refused', r.status === 400 && r.body.code === 'not_ours'); }
// Solo + upgrade
DB['users/SHOP_S'] = { plan: 'free' };
{ const t = await buy('S', 'SHOP_S', 'solo'); const r = await post('/v1/google/verify', { purchaseToken: t }, 'SHOP_S'); ok('buy Solo', r.body.plan === 'solo' && DB['users/SHOP_S'].plan === 'solo'); }
{ const t = await buy('S2', 'SHOP_S', 'pro', 'SUBSCRIPTION_STATE_ACTIVE', { linkedPurchaseToken: tok('S') }); PLAY[tok('S')].subscriptionState = 'SUBSCRIPTION_STATE_EXPIRED';
  const r = await post('/v1/google/verify', { purchaseToken: t }, 'SHOP_S'); ok('upgrade to Pro (new token)', r.body.plan === 'pro' && DB['users/SHOP_S'].googleToken === t); }
{ const r = await notify(tok('S')); ok('old Solo token expiring doesn\'t drop the new Pro', r.status === 200 && DB['users/SHOP_S'].plan === 'pro', JSON.stringify(r.body)); }
// cancelled but still paid up → keeps plan; then expired → free
PLAY[tA].subscriptionState = 'SUBSCRIPTION_STATE_CANCELED';
{ const r = await post('/v1/google/refresh', {}, 'SHOP_A'); ok('cancelled but paid up keeps Pro', r.body.plan === 'pro' && DB['users/SHOP_A'].googleStatus === 'cancelled'); }
PLAY[tA].subscriptionState = 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD';
{ const r = await notify(tA); ok('notify: grace period keeps Pro', r.status === 200 && DB['users/SHOP_A'].plan === 'pro' && DB['users/SHOP_A'].googleStatus === 'grace'); }
PLAY[tA].subscriptionState = 'SUBSCRIPTION_STATE_ON_HOLD';
{ const r = await notify(tA); ok('notify: on hold → Free', r.status === 200 && DB['users/SHOP_A'].plan === 'free' && DB['users/SHOP_A/appData/settings'].plan === 'free'); }
PLAY[tA].subscriptionState = 'SUBSCRIPTION_STATE_ACTIVE';
{ const r = await notify(tA); ok('notify: recovered → Pro again', DB['users/SHOP_A'].plan === 'pro'); }
{ const r = await notify(tA, 'wrong'); ok('notify with wrong key refused', r.status === 403); }
{ const r = await notify(tA, 'secret-key-123', { packageName: 'au.com.tradeworkzpro.app' }); ok('notify for other app ignored', r.body.ignored === 'other app'); }
{ const r = await notify('tok_unknown_abcdefghijklmnopqrstuvwxyz'); ok('notify for unknown purchase is fine', r.status === 200); }
// protected shops
DB['users/OWNER'] = { plan: 'owner' };
{ const t = await buy('O', 'OWNER', 'solo'); const r = await post('/v1/google/verify', { purchaseToken: t }, 'OWNER'); ok('owner login untouched', DB['users/OWNER'].plan === 'owner' && r.body.kept === 'owner'); }
DB['users/LEE'] = { plan: 'solo', paddleSubscriptionId: 'sub_123' };
{ const t = await buy('L', 'LEE', 'pro'); const r = await post('/v1/google/verify', { purchaseToken: t }, 'LEE'); ok('website (Paddle) plan untouched', DB['users/LEE'].plan === 'solo' && !DB['users/LEE'].planSource && r.body.kept === 'paddle'); }
DB['users/IOS'] = { plan: 'pro', planSource: 'apple', appleOtid: '1' };
{ const t = await buy('I', 'IOS', 'solo'); const r = await post('/v1/google/verify', { purchaseToken: t }, 'IOS'); ok('running Apple plan untouched', DB['users/IOS'].plan === 'pro' && DB['users/IOS'].planSource === 'apple' && r.body.kept === 'apple'); }
// refresh for non-Google shop
{ const r = await post('/v1/google/refresh', {}, 'LEE'); ok('refresh on Paddle shop does nothing', r.body.google === false && DB['users/LEE'].plan === 'solo'); }

console.log(R.join('\n')); const f = R.filter(r => r.startsWith('FAIL')).length; console.log(`\n${R.length - f}/${R.length} passed`); process.exit(f ? 1 : 0);
