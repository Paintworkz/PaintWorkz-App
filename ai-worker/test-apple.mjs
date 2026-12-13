// node test-apple.mjs — the Apple purchase routes against fake Apple / Google / Firestore (no keys needed)
import worker from './worker.js';
const R = []; const ok = (n, c, x) => R.push((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
const PID = 'paintworkz-42bc0', BUNDLE = 'au.com.paintworkzpro.app', ORIGIN = 'https://app.paintworkzpro.com.au';
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const pem = async (k) => '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(await crypto.subtle.exportKey('pkcs8', k)).toString('base64') + '\n-----END PRIVATE KEY-----';
// Firebase login keys
const fb = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', fb.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
async function login(sub) { const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' })), p = b64u(JSON.stringify({ aud: PID, iss: 'https://securetoken.google.com/' + PID, sub, iat: now - 10, exp: now + 3600 }));
  return h + '.' + p + '.' + b64u(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', fb.privateKey, new TextEncoder().encode(h + '.' + p)))); }
const sa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const ap = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
async function tokFor(uid) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('paintworkz:' + uid))).slice(0, 16); h[6] = (h[6] & 0x0f) | 0x40; h[8] = (h[8] & 0x3f) | 0x80; const x = [...h].map(b => b.toString(16).padStart(2, '0')).join(''); return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`; }
const jws = o => 'x.' + b64u(JSON.stringify(o)) + '.y';
// fake world
let DB = {}, APPLE = {}, prodStatus = 401, appleCalls = [], appleAuthOk = true;
const KVS = new Map(); const KV = { get: async k => KVS.has(k) ? KVS.get(k) : null, put: async (k, v) => { KVS.set(k, String(v)); } };
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('service_accounts/v1/jwk')) return new Response(JSON.stringify({ keys: [jwk] }));
  if (url === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'gtok' }));
  if (url.includes('firestore.googleapis.com')) {
    if ((init.headers || {}).Authorization !== 'Bearer gtok') return new Response('{}', { status: 403 });
    const path = decodeURIComponent(url.split('/documents/')[1].split('?')[0]);
    if ((init.method || 'GET') === 'PATCH') { const f = JSON.parse(init.body).fields; DB[path] = { ...(DB[path] || {}) }; for (const [k, v] of Object.entries(f)) DB[path][k] = v.stringValue; return new Response('{}'); }
    if (!DB[path]) return new Response('{}', { status: 404 });
    const fields = {}; for (const [k, v] of Object.entries(DB[path])) fields[k] = { stringValue: v }; return new Response(JSON.stringify({ fields }));
  }
  if (url.includes('storekit')) {
    appleCalls.push(url);
    if (url.includes('api.storekit.itunes') && prodStatus) return new Response('{}', { status: prodStatus });
    const tid = decodeURIComponent(url.split('/').pop()); const t = APPLE[tid] || Object.values(APPLE).find(a => a.tx.originalTransactionId === tid); // Apple accepts the original purchase id too if (!t) return new Response('{}', { status: 404 });
    if (url.includes('/transactions/')) return new Response(JSON.stringify({ signedTransactionInfo: jws(t.tx) }));
    return new Response(JSON.stringify({ data: [{ lastTransactions: [{ status: t.status, originalTransactionId: t.tx.originalTransactionId, signedTransactionInfo: jws(t.tx), signedRenewalInfo: jws({}) }] }] }));
  }
  throw new Error('unexpected fetch ' + url);
};
const env = { FIREBASE_PROJECT_ID: PID, ALLOWED_ORIGINS: ORIGIN, KV, APPLE_IAP_KEY: await pem(ap.privateKey), APPLE_IAP_KEY_ID: 'ABC123DEFG', APPLE_ISSUER_ID: 'iss', FIREBASE_CLIENT_EMAIL: 'sa@x', FIREBASE_PRIVATE_KEY: (await pem(sa.privateKey)).replace(/\n/g, '\\n') };
const post = async (path, body, uid, e = env, origin = ORIGIN) => { const r = await worker.fetch(new Request('https://w' + path, { method: 'POST', headers: { ...(origin ? { Origin: origin } : {}), 'content-type': 'application/json', ...(uid ? { Authorization: 'Bearer ' + await login(uid) } : {}) }, body: JSON.stringify(body) }), e, {}); return { status: r.status, body: await r.json() }; };
const buy = async (tid, uid, plan, status = 1, extra = {}) => { APPLE[tid] = { status, tx: { transactionId: tid, originalTransactionId: 'OT' + uid, productId: `${BUNDLE}.${plan}.monthly`, bundleId: BUNDLE, appAccountToken: await tokFor(uid), expiresDate: Date.now() + 30 * 864e5, ...extra } }; };

// health shows apple on
{ const r = await worker.fetch(new Request('https://w/v1/health'), env, {}); ok('health says apple on', (await r.json()).apple === true); }
// new shop buys Pro on iPhone
DB['users/SHOP_A'] = { plan: 'free', email: 'a@b' };
await buy('1001', 'SHOP_A', 'pro');
{ const r = await post('/v1/apple/verify', { transactionIds: ['1001'] }, 'SHOP_A');
  ok('buy Pro switches plan on', r.status === 200 && r.body.plan === 'pro' && DB['users/SHOP_A'].plan === 'pro' && DB['users/SHOP_A'].planSource === 'apple' && DB['users/SHOP_A/appData/settings'].plan === 'pro', JSON.stringify(r.body));
  ok('other fields untouched', DB['users/SHOP_A'].email === 'a@b');
  ok('sandbox used when production says 401', appleCalls.some(u => u.includes('sandbox')));
  ok('purchase remembered for Apple notices', KVS.get('aplot:OTSHOP_A') === 'SHOP_A'); }
// someone else's purchase can't be used
{ const r = await post('/v1/apple/verify', { transactionIds: ['1001'] }, 'SHOP_B'); ok('another login can\'t use the purchase', r.status === 400 && !DB['users/SHOP_B'], JSON.stringify(r.body)); }
// other app's / unknown product ignored
await buy('1002', 'SHOP_C', 'pro', 1, { bundleId: 'au.com.tradeworkzpro.app' });
{ const r = await post('/v1/apple/verify', { transactionIds: ['1002'] }, 'SHOP_C'); ok('TradeWorkz purchase ignored', r.status === 400 && !DB['users/SHOP_C']); }
// refunded purchase ignored
await buy('1003', 'SHOP_D', 'pro', 1, { revocationDate: Date.now() });
{ const r = await post('/v1/apple/verify', { transactionIds: ['1003'] }, 'SHOP_D'); ok('refunded purchase ignored', r.status === 400 && !DB['users/SHOP_D']); }
// LEE: website plan running — never touched
DB['users/LEE'] = { plan: 'solo', paddleSubscriptionId: 'sub_lee', email: 'lee@x' };
await buy('1004', 'LEE', 'pro');
{ const before = JSON.stringify(DB['users/LEE']); const r = await post('/v1/apple/verify', { transactionIds: ['1004'] }, 'LEE');
  ok('website (Paddle) plan never touched', r.status === 200 && r.body.kept === 'paddle' && JSON.stringify(DB['users/LEE']) === before && !DB['users/LEE/appData/settings'], JSON.stringify(r.body));
  const r2 = await post('/v1/apple/refresh', {}, 'LEE'); ok('refresh leaves Paddle shop alone', r2.status === 200 && JSON.stringify(DB['users/LEE']) === before && r2.body.apple === false); }
// owner login untouched
DB['users/OWNER'] = { plan: 'owner' }; await buy('1005', 'OWNER', 'solo');
{ const r = await post('/v1/apple/verify', { transactionIds: ['1005'] }, 'OWNER'); ok('owner login untouched', r.body.kept === 'owner' && DB['users/OWNER'].plan === 'owner'); }
// cancelled website plan (plan free) can buy on iPhone
DB['users/EX'] = { plan: 'free', paddleSubscriptionId: 'sub_old' }; await buy('1006', 'EX', 'solo');
{ const r = await post('/v1/apple/verify', { transactionIds: ['1006'] }, 'EX'); ok('ex-website shop can buy on iPhone', r.body.plan === 'solo' && DB['users/EX'].planSource === 'apple'); }
// refresh: still active → stays; billing retry → keeps plan; expired → free
{ const r = await post('/v1/apple/refresh', {}, 'SHOP_A'); ok('refresh while active keeps Pro', r.body.plan === 'pro' && DB['users/SHOP_A'].plan === 'pro'); }
APPLE['1001'].status = 3;
{ const r = await post('/v1/apple/refresh', {}, 'SHOP_A'); ok('billing retry keeps the plan (your Paddle policy)', r.body.plan === 'pro' && DB['users/SHOP_A'].appleStatus === 'billing_retry'); }
APPLE['1001'].status = 2;
{ const r = await post('/v1/apple/refresh', {}, 'SHOP_A'); ok('expired → Free', r.body.plan === 'free' && DB['users/SHOP_A'].plan === 'free' && DB['users/SHOP_A/appData/settings'].plan === 'free', JSON.stringify(r.body)); }
// Apple notice: renewed → back on (no login, no origin)
APPLE['1001'].status = 1;
{ const r = await post('/v1/apple/notify', { signedPayload: jws({ notificationType: 'DID_RENEW', data: { bundleId: BUNDLE, signedTransactionInfo: jws({ transactionId: '1001', originalTransactionId: 'OTSHOP_A' }) } }) }, null, env, null);
  ok('Apple renewal notice switches it back on', r.status === 200 && DB['users/SHOP_A'].plan === 'pro', JSON.stringify(r.body)); }
{ const r = await post('/v1/apple/notify', { signedPayload: jws({ notificationType: 'DID_RENEW', data: { bundleId: BUNDLE, signedTransactionInfo: jws({ transactionId: '999', originalTransactionId: 'NOPE' }) } }) }, null, env, null);
  ok('unknown purchase notice ignored', r.status === 200 && r.body.ignored === 'unknown purchase'); }
{ const r = await post('/v1/apple/notify', { signedPayload: jws({ notificationType: 'DID_RENEW', data: { bundleId: 'au.com.tradeworkzpro.app' } }) }, null, env, null);
  ok('TradeWorkz notice ignored', r.status === 200 && r.body.ignored === 'other app'); }
// forged notice can't switch a plan on: server asks Apple, Apple says expired
APPLE['1001'].status = 2;
{ await post('/v1/apple/notify', { signedPayload: jws({ notificationType: 'SUBSCRIBED', data: { bundleId: BUNDLE, signedTransactionInfo: jws({ transactionId: '1001', originalTransactionId: 'OTSHOP_A' }) } }) }, null, env, null);
  ok('forged notice can\'t give a free plan', DB['users/SHOP_A'].plan === 'free'); }
// production answers directly once live
prodStatus = 0; APPLE['1001'].status = 1; appleCalls = [];
{ const r = await post('/v1/apple/refresh', {}, 'SHOP_A'); ok('production used once live', r.body.plan === 'pro' && !appleCalls.some(u => u.includes('sandbox'))); }
// guards
{ const r = await post('/v1/apple/verify', { transactionIds: ['1001'] }, null); ok('no login refused', r.status === 401); }
{ const r = await post('/v1/apple/verify', { transactionIds: ['1001'] }, 'SHOP_A', env, 'https://evil.example'); ok('other website refused', r.status === 403); }
{ const r = await post('/v1/apple/verify', { transactionIds: ['abc'] }, 'SHOP_A'); ok('junk transaction id refused', r.status === 400); }
{ const e2 = { ...env, APPLE_IAP_KEY: '' }; const r = await post('/v1/apple/verify', { transactionIds: ['1001'] }, 'SHOP_A', e2); ok('not set up = clear message', r.status === 503); }
{ const r = await post('/v1/apple/verify', { transactionIds: ['1001'] }, 'SHOP_A', { ...env }); ok('repeat verify is harmless', r.body.plan === 'pro'); }
console.log(R.join('\n')); const f = R.filter(x => x.startsWith('FAIL')).length; console.log(f + ' failed of ' + R.length); process.exit(f ? 1 : 0);
