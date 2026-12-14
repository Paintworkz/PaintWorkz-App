// node test-delete.mjs — "Delete my account" against a fake Firestore + Firebase Auth (no keys needed)
import worker from './worker.js';
const R = []; const ok = (n, c, x) => R.push((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
const PID = 'paintworkz-42bc0', ORIGIN = 'https://app.paintworkzpro.com.au', ROOT = `projects/${PID}/databases/(default)/documents`;
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const pem = async k => '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(await crypto.subtle.exportKey('pkcs8', k)).toString('base64') + '\n-----END PRIVATE KEY-----';
const fb = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', fb.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
async function login(sub, email, authAgeDays = 0) { const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' })), p = b64u(JSON.stringify({ aud: PID, iss: 'https://securetoken.google.com/' + PID, sub, email, auth_time: now - authAgeDays * 86400, iat: now - 10, exp: now + 3600 }));
  return h + '.' + p + '.' + b64u(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', fb.privateKey, new TextEncoder().encode(h + '.' + p)))); }
const sa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);

// ---- fake world: DB[path] = fields ; AUTH = set of login ids
let DB = {}, AUTH = new Set(), CALLS = 0;
const enc = v => typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) };
const kids = (parent) => Object.keys(DB).filter(p => p.startsWith(parent + '/'));
globalThis.fetch = async (url, init = {}) => {
  CALLS++; url = String(url); const method = init.method || 'GET';
  if (url.includes('service_accounts/v1/jwk')) return new Response(JSON.stringify({ keys: [jwk] }));
  if (url === 'https://oauth2.googleapis.com/token') { const a = decodeURIComponent(String(init.body).split('assertion=')[1]).split('.')[1]; const sc = JSON.parse(Buffer.from(a, 'base64url')).scope; return new Response(JSON.stringify({ access_token: sc.includes('identitytoolkit') ? 'gtok' : 'nope' })); }
  if ((init.headers || {}).Authorization !== 'Bearer gtok') return new Response('{}', { status: 403 });
  if (url.includes('identitytoolkit')) { const id = JSON.parse(init.body).localId; if (!AUTH.has(id)) return new Response('{"error":{"message":"USER_NOT_FOUND"}}', { status: 400 }); AUTH.delete(id); return new Response('{}'); }
  if (url.endsWith(':commit')) { for (const w of JSON.parse(init.body).writes) delete DB[decodeURIComponent(w.delete.split('/documents/')[1])]; return new Response('{}'); }
  if (url.endsWith(':runQuery')) { const q = JSON.parse(init.body).structuredQuery, c = q.from[0].collectionId, f = q.where.fieldFilter;
    return new Response(JSON.stringify(Object.keys(DB).filter(p => p.split('/').length === 2 && p.startsWith(c + '/') && DB[p][f.field.fieldPath] === f.value.stringValue).map(p => ({ document: { name: ROOT + '/' + p } })))); }
  const rest = url.split('/documents/')[1]; let [path, qs = ''] = rest.split('?'); path = decodeURIComponent(path);
  if (path.endsWith(':listCollectionIds')) { const d = path.replace(':listCollectionIds', ''); const ids = [...new Set(kids(d).map(p => p.slice(d.length + 1).split('/')[0]))]; return new Response(JSON.stringify({ collectionIds: ids })); }
  const segs = path.split('/').length;
  if (segs % 2 === 1) { // list a folder (pages of 300, "missing" docs too)
    const names = [...new Set(kids(path).map(p => path + '/' + p.slice(path.length + 1).split('/')[0]))].sort();
    const start = Number((qs.match(/pageToken=(\d+)/) || [])[1] || 0), page = names.slice(start, start + 300);
    return new Response(JSON.stringify({ documents: page.map(n => DB[n] ? { name: ROOT + '/' + n, createTime: 'x' } : { name: ROOT + '/' + n }), nextPageToken: start + 300 < names.length ? String(start + 300) : undefined }));
  }
  if (method === 'GET') { if (!DB[path]) return new Response('{}', { status: 404 }); const fields = {}; for (const [k, v] of Object.entries(DB[path])) fields[k] = enc(v); return new Response(JSON.stringify({ name: ROOT + '/' + path, fields })); }
  throw new Error('unexpected fetch ' + method + ' ' + url);
};
const KVS = new Map(); const KV = { get: async k => KVS.has(k) ? KVS.get(k) : null, put: async (k, v) => { KVS.set(k, String(v)); } };
const env = { FIREBASE_PROJECT_ID: PID, ALLOWED_ORIGINS: ORIGIN, OWNER_EMAIL: 'ckbedford@outlook.com', KV, FIREBASE_CLIENT_EMAIL: 'sa@x', FIREBASE_PRIVATE_KEY: (await pem(sa.privateKey)).replace(/\n/g, '\\n') };
const del = async (uid, email, body = { confirm: 'DELETE' }, opt = {}) => { const r = await worker.fetch(new Request('https://w/v1/account/delete', { method: 'POST', headers: { Origin: opt.origin ?? ORIGIN, 'content-type': 'application/json', Authorization: 'Bearer ' + await login(uid, email, opt.age || 0) }, body: JSON.stringify(body) }), env, {}); return { status: r.status, body: await r.json() }; };
const left = pre => Object.keys(DB).filter(p => p === pre || p.startsWith(pre + '/'));

function seed() {
  DB = {}; AUTH = new Set(['S1', 'ST1', 'ST2', 'OTHER', 'LEE', 'OWNERUID', 'APL']);
  DB['users/S1'] = { email: 's1@x', plan: 'free', myReferralCode: 'REF-AB12C' };
  for (let i = 0; i < 350; i++) DB[`users/S1/jobs/j${i}`] = { n: i };
  for (let i = 0; i < 20; i++) DB[`users/S1/jobPhotos/p${i}`] = { d: 'img' };
  for (const k of ['settings', 'clientDatabase', 'paintFormulas', 'masterMatrix']) DB['users/S1/appData/' + k] = { x: 1 };
  DB['users/S1/config/doorProfiles'] = { x: 1 }; DB['users/S1/loginHistory/a'] = { x: 1 };
  DB['users/S1/weird/ghost/deeper/y'] = { x: 1 };                                 // a "missing" document with data under it
  DB['users/S1/staffAccounts/ST1'] = { email: 'st1@x' }; DB['users/S1/staffAccounts/ST2'] = { email: 'st2@x' };
  DB['users/ST1'] = { isStaffAccount: true, parentUid: 'S1' }; DB['users/ST1/appData/x'] = { x: 1 };
  DB['users/ST2'] = { isStaffAccount: true, parentUid: 'OTHER' };                  // listed by S1 but belongs to another shop
  DB['publicDockets/t1'] = { ownerUid: 'S1' }; DB['publicDockets/t2'] = { ownerUid: 'OTHER' };
  DB['referralCodes/REF-AB12C'] = { ownerUid: 'S1' }; DB['referralCodes/REF-ZZZ99'] = { ownerUid: 'OTHER' };
  DB['users/OTHER'] = { plan: 'pro' }; DB['users/OTHER/jobs/j1'] = { x: 1 }; DB['users/OTHER/staffAccounts/ST2'] = { x: 1 };
  DB['users/LEE'] = { plan: 'solo', paddleSubscriptionId: 'sub_lee', email: 'lee@x' }; DB['users/LEE/jobs/j1'] = { x: 1 };
  DB['users/OWNERUID'] = { plan: 'owner', email: 'ckbedford@outlook.com' };
  DB['users/APL'] = { plan: 'pro', planSource: 'apple', email: 'apl@x' }; DB['users/APL/jobs/j1'] = { x: 1 };
}

// 1. normal shop
seed(); CALLS = 0;
{ const r = await del('S1', 's1@x');
  ok('shop deleted (ok)', r.status === 200 && r.body.ok, JSON.stringify(r.body));
  ok('every S1 document gone (incl. 350 jobs, photos, hidden folder)', left('users/S1').length === 0, left('users/S1').slice(0, 5).join(','));
  ok('S1 login removed', !AUTH.has('S1'));
  ok('own staff ST1 data + login removed', left('users/ST1').length === 0 && !AUTH.has('ST1'));
  ok('ST2 (other shop\'s staff) untouched', !!DB['users/ST2'] && AUTH.has('ST2'));
  ok('own docket link removed, other kept', !DB['publicDockets/t1'] && !!DB['publicDockets/t2']);
  ok('own referral code removed, other kept', !DB['referralCodes/REF-AB12C'] && !!DB['referralCodes/REF-ZZZ99']);
  ok('other shops untouched', left('users/OTHER').length === 3 && left('users/LEE').length === 2 && !!DB['users/OWNERUID'] && left('users/APL').length === 2 && AUTH.has('OTHER') && AUTH.has('LEE'));
  ok('requests used (350 jobs) stay under Cloudflare free limit 50', CALLS < 50, 'calls=' + CALLS); }
// 2. running it again (e.g. a retry) is harmless
{ const r = await del('S1', 's1@x'); ok('second run harmless', r.status === 200 && r.body.ok, JSON.stringify(r.body)); }
// 3. refusals — nothing deleted
seed();
const snap = () => JSON.stringify(DB) + [...AUTH].join();
{ const b = snap(); const r = await del('OWNERUID', 'ckbedford@outlook.com'); ok('owner login refused', r.status === 403 && snap() === b); }
{ const b = snap(); const r = await del('OWNERUID', 'someone@x'); ok('plan "owner" refused even with other email', r.status === 403 && snap() === b); }
{ const b = snap(); const r = await del('ANY', 'CKBedford@Outlook.com'); ok('owner email refused (any case)', r.status === 403 && snap() === b); }
{ const b = snap(); const r = await del('ST1', 'st1@x'); ok('staff login refused', r.status === 403 && r.body.code === 'staff' && snap() === b); }
{ const b = snap(); const r = await del('LEE', 'lee@x'); ok('LEE (website Paddle plan) refused, nothing touched', r.status === 409 && r.body.code === 'paddle' && snap() === b); }
{ const b = snap(); const r = await del('S1', 's1@x', {}); ok('no DELETE confirm refused', r.status === 400 && snap() === b); }
{ const b = snap(); const r = await del('S1', 's1@x', { confirm: 'delete' }); ok('lowercase confirm refused (app sends DELETE)', r.status === 400 && snap() === b); }
{ const b = snap(); const r = await del('S1', 's1@x', undefined, { origin: 'https://evil.example' }); ok('other website refused', r.status === 403 && snap() === b); }
{ const b = snap(); const r = await del('S1', 's1@x', undefined, { age: 40 }); ok('very old sign-in must sign in again', r.status === 401 && r.body.code === 'recent_login' && snap() === b); }
{ const b = snap(); const r = await worker.fetch(new Request('https://w/v1/account/delete', { method: 'POST', headers: { Origin: ORIGIN }, body: '{"confirm":"DELETE"}' }), env, {}); ok('no login refused', r.status === 401 && snap() === b); }
KVS.clear();
// dry run: allowed, nothing deleted; refusals still refuse
{ const b = snap(); const r = await del('S1', 's1@x', { confirm: 'DELETE', dryRun: true }); ok('dry run says allowed, deletes nothing', r.status === 200 && r.body.allowed === true && snap() === b); }
{ const b = snap(); const r = await del('LEE', 'lee@x', { confirm: 'DELETE', dryRun: true }); ok('dry run for Lee refused', r.status === 409 && snap() === b); }
// 4. Apple subscriber can delete (they were told to cancel in Settings)
{ const r = await del('APL', 'apl@x'); ok('Apple-plan shop deletes', r.status === 200 && left('users/APL').length === 0 && !AUTH.has('APL')); }
// 5. not set up → clear message, nothing deleted
seed(); { const b = snap(); const r = await worker.fetch(new Request('https://w/v1/account/delete', { method: 'POST', headers: { Origin: ORIGIN, Authorization: 'Bearer ' + await login('S1', 's1@x') }, body: '{"confirm":"DELETE"}' }), { ...env, FIREBASE_PRIVATE_KEY: '' }, {}); ok('not set up = 503, nothing deleted', r.status === 503 && snap() === b); }
// 6. rate limit
seed(); KVS.clear(); { let last; for (let i = 0; i < 11; i++) last = await del('OTHER2', 'o2@x'); ok('rate limited after 10 tries an hour', last.status === 429); }

console.log(R.join('\n')); const f = R.filter(x => x.startsWith('FAIL')).length; console.log(f + ' failed of ' + R.length); process.exit(f ? 1 : 0);
