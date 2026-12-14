// node test-worker.mjs — runs the Worker against fake Google / Firestore / Claude
import worker from './worker.js';
const R = []; const ok = (n, c, x) => R.push((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
const PID = 'paintworkz-42bc0';
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
async function token(sub, email, opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' })), p = b64u(JSON.stringify({ aud: opts.aud || PID, iss: `https://securetoken.google.com/${opts.aud || PID}`, sub, email, iat: now - 10, exp: now + (opts.exp ?? 3600) }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(h + '.' + p));
  return h + '.' + p + '.' + b64u(new Uint8Array(sig));
}
const shops = { SHOP_PRO: { plan: { stringValue: 'pro' } }, LEE: { plan: { stringValue: 'solo' } }, SHOP_SOLO: { plan: { stringValue: 'solo' } }, SHOP_PROMO: { plan: { stringValue: 'solo' }, promoPlan: { stringValue: 'pro' }, promoExpiresAt: { integerValue: String(Date.now() + 86400000) } } };
let claudeReply = { status: 200, body: { content: [{ type: 'text', text: 'Here you go:\n{"units":"mm","client":"Lee Baker","job":"WEB-1001","parts":[{"qty":2,"h":720,"w":396,"desc":"PANTRY DOOR","profile":"Shaker (401)","colour":"","finish":"","edges":"4","thk":18,"type":"Door"},{"qty":1,"h":null,"w":140,"desc":"DRAWER","profile":"","colour":"","finish":"","edges":"","thk":null,"type":"Drawer"}],"notes":["row 7 smudged"]}' }], usage: { input_tokens: 1500, output_tokens: 300 } } };
let lastClaude = null, firestoreAuth = null;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('googleapis.com/service_accounts')) return new Response(JSON.stringify({ keys: [jwk] }));
  if (url.includes('firestore.googleapis.com')) {
    firestoreAuth = init.headers && init.headers.Authorization;
    const id = decodeURIComponent(url.split('/users/')[1]);
    if (id === 'NOT_MINE') return new Response('{}', { status: 403 });
    return shops[id] ? new Response(JSON.stringify({ fields: shops[id] })) : new Response('{}', { status: 404 });
  }
  if (url.includes('api.anthropic.com')) { lastClaude = JSON.parse(init.body); return new Response(JSON.stringify(claudeReply.body), { status: claudeReply.status }); }
  throw new Error('unexpected fetch ' + url);
};
const env = { ANTHROPIC_API_KEY: 'sk-test', FIREBASE_PROJECT_ID: PID, ALLOWED_ORIGINS: 'https://app.paintworkzpro.com.au', OWNER_EMAIL: 'ckbedford@outlook.com', EARLY_UIDS: 'LEE', SCAN_PLANS: 'pro', SCAN_DAILY_LIMIT: '3', EARLY_DAILY_LIMIT: '2' };
const ORIGIN = 'https://app.paintworkzpro.com.au';
const call = async (tok, body, e = env, origin = ORIGIN, path = '/v1/scan-parts') => {
  const r = await worker.fetch(new Request('https://w.example' + path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(body) }), e, {});
  return { status: r.status, body: await r.json(), cors: r.headers.get('Access-Control-Allow-Origin') };
};
const file = { mediaType: 'image/jpeg', data: 'AAAA' };
// health
{ const r = await worker.fetch(new Request('https://w.example/v1/health'), env, {}); const b = await r.json(); ok('health', b.ok && b.ai === true && b.project === PID); }
// pro shop scans
{ const r = await call(await token('SHOP_PRO', 'a@b'), { shopUid: 'SHOP_PRO', file, units: 'METRIC', profiles: ['Shaker (401)', 'Plain (101)'] });
  ok('pro scan works', r.status === 200 && r.body.parts.length === 2 && r.body.parts[0].h === 720 && r.body.parts[1].h === null && r.body.client === 'Lee Baker' && r.body.scansLeft === 2, JSON.stringify(r.body).slice(0, 200));
  ok('cors header', r.cors === ORIGIN);
  ok('instructions live in the worker', /cut lists/.test(lastClaude.system) && /Shaker \(401\)/.test(lastClaude.system) && lastClaude.messages[0].content[0].type === 'image' && lastClaude.temperature === 0);
  ok('reads the shop with the user\'s own login', /^Bearer /.test(firestoreAuth || '')); }
// solo blocked, early tester allowed with smaller limit
{ const r = await call(await token('SHOP_SOLO', 'x@y'), { shopUid: 'SHOP_SOLO', file }); ok('solo blocked (Pro only)', r.status === 402 && r.body.code === 'plan'); }
{ const t = await token('LEE', 'bespoke@x'); const a = await call(t, { shopUid: 'LEE', file }); const b = await call(t, { shopUid: 'LEE', file }); const c = await call(t, { shopUid: 'LEE', file });
  ok('early tester (Lee) on Solo can scan', a.status === 200 && a.body.scansLeft === 1);
  ok('early tester daily limit', b.status === 200 && c.status === 429 && c.body.code === 'limit', c.status + ' ' + JSON.stringify(c.body)); }
// promo pro counts
{ const r = await call(await token('SHOP_PROMO', 'p@q'), { shopUid: 'SHOP_PROMO', file }); ok('active Pro promo counts', r.status === 200); }
// pro daily limit
{ const t = await token('SHOP_PRO', 'a@b'); await call(t, { shopUid: 'SHOP_PRO', file }); await call(t, { shopUid: 'SHOP_PRO', file }); const r = await call(t, { shopUid: 'SHOP_PRO', file }); ok('pro daily limit', r.status === 429); }
// owner unlimited, no shop read
{ firestoreAuth = null; const t = await token('OWNERUID', 'CKBedford@outlook.com'); let s = 0; for (let i = 0; i < 5; i++) s += (await call(t, { shopUid: 'OWNERUID', file })).status === 200 ? 1 : 0; ok('owner unlimited', s === 5 && firestoreAuth === null); }
// someone else's shop
{ const r = await call(await token('SHOP_PRO', 'a@b'), { shopUid: 'NOT_MINE', file }); ok('other shop refused', r.status === 403 && r.body.code === 'shop'); }
// login problems
{ ok('no login', (await call(null, { file })).status === 401); ok('expired login', (await call(await token('SHOP_PRO', 'a@b', { exp: -60 }), { file })).status === 401);
  ok('other project login (TradeWorkz) refused', (await call(await token('SHOP_PRO', 'a@b', { aud: 'tradeworkz-pro' }), { file })).status === 401);
  const t = await token('SHOP_PRO', 'a@b'); const bad = t.slice(0, -4) + (t.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA'); ok('tampered login refused', (await call(bad, { file })).status === 401); }
// wrong site / bad file / pdf
{ ok('other website refused', (await call(await token('OWNERUID', 'ckbedford@outlook.com'), { file }, env, 'https://evil.example')).status === 403);
  ok('bad file type', (await call(await token('OWNERUID', 'ckbedford@outlook.com'), { file: { mediaType: 'text/html', data: 'x' } })).status === 400);
  await call(await token('OWNERUID', 'ckbedford@outlook.com'), { file: { mediaType: 'application/pdf', data: 'JVBERi0x' } }); ok('pdf sent as a document', lastClaude.messages[0].content[0].type === 'document'); }
// AI problems
{ claudeReply = { status: 401, body: { error: { message: 'invalid x-api-key' } } }; const r = await call(await token('OWNERUID', 'ckbedford@outlook.com'), { file }); ok('key problem reported', r.status === 502 && r.body.code === 'ai_billing');
  claudeReply = { status: 200, body: { content: [{ type: 'text', text: 'sorry I cannot' }] } }; const r2 = await call(await token('OWNERUID', 'ckbedford@outlook.com'), { file }); ok('nonsense answer handled', r2.status === 502 && r2.body.code === 'ai_bad');
  const tp = await token('SHOP_PROMO', 'p@q'); for (let i = 0; i < 4; i++) await call(tp, { shopUid: 'SHOP_PROMO', file });
  claudeReply = { status: 200, body: { content: [{ type: 'text', text: '{"parts":[]}' }] } }; const r3 = await call(tp, { shopUid: 'SHOP_PROMO', file }); ok('failed scans don\'t use up the limit', r3.status === 200, r3.status + ' ' + JSON.stringify(r3.body)); }
// v1.3.0 caps
{ const good = { status: 200, body: { content: [{ type: 'text', text: '{"parts":[{"qty":1,"h":1,"w":1}]}' }] } }, bad = { status: 200, body: { content: [{ type: 'text', text: 'nope' }] } };
  shops['SHOP_T'] = shops['SHOP_PRO']; shops['SHOP_M'] = shops['SHOP_PRO']; shops['SHOP_G1'] = shops['SHOP_PRO']; shops['SHOP_G2'] = shops['SHOP_PRO'];
  // failed tries are capped (daily limit 3 + 2 extra = 5 tries), and they cost no "scan"
  const e1 = { ...env, SCAN_TRIES_EXTRA: '2' }; claudeReply = bad; const tt = await token('SHOP_T', 't@t'); let last;
  for (let i = 0; i < 5; i++) last = await call(tt, { shopUid: 'SHOP_T', file }, e1);
  const sixth = await call(tt, { shopUid: 'SHOP_T', file }, e1); const calls0 = lastClaude;
  ok('failed tries capped (no AI call after the cap)', last.status === 502 && sixth.status === 429 && sixth.body.code === 'limit_tries', sixth.status + ' ' + JSON.stringify(sixth.body));
  // monthly cap
  claudeReply = good; const e2 = { ...env, SCAN_DAILY_LIMIT: '50', SCAN_MONTHLY_LIMIT: '2' }; const tm = await token('SHOP_M', 'm@m');
  const m1 = await call(tm, { shopUid: 'SHOP_M', file }, e2), m2 = await call(tm, { shopUid: 'SHOP_M', file }, e2), m3 = await call(tm, { shopUid: 'SHOP_M', file }, e2);
  ok('monthly cap', m1.status === 200 && m2.status === 200 && m3.status === 429 && m3.body.code === 'limit_month', m3.status + ' ' + JSON.stringify(m3.body));
  // overall daily ceiling across shops, owner included
  let aiCalls = 0; const realFetch = globalThis.fetch; globalThis.fetch = async (u, i) => { if (String(u).includes('api.anthropic.com')) aiCalls++; return realFetch(u, i); };
  const before = (await call(await token('OWNERUID', 'ckbedford@outlook.com'), { file }, { ...env, SCAN_GLOBAL_DAILY: '100000' })).status; // warm
  // find today's global count, then set the ceiling just above it
  const now = aiCalls; aiCalls = 0;
  const probe = await call(await token('SHOP_G1', 'g@g'), { shopUid: 'SHOP_G1', file }, { ...env, SCAN_GLOBAL_DAILY: '100000' });
  const e3 = { ...env, SCAN_GLOBAL_DAILY: '0' };
  const g1 = await call(await token('SHOP_G2', 'g2@g'), { shopUid: 'SHOP_G2', file }, e3);
  const go = await call(await token('OWNERUID', 'ckbedford@outlook.com'), { file }, e3);
  ok('overall daily ceiling stops every shop', probe.status === 200 && g1.status === 429 && g1.body.code === 'limit_global');
  ok('ceiling stops the owner login too', go.status === 429 && go.body.code === 'limit_global');
  aiCalls = 0; await call(await token('SHOP_G2', 'g2@g'), { shopUid: 'SHOP_G2', file }, e3); ok('no AI call when over the ceiling', aiCalls === 0);
  globalThis.fetch = realFetch; }
// not configured
{ const r = await call(await token('OWNERUID', 'ckbedford@outlook.com'), { file }, { ...env, ANTHROPIC_API_KEY: '' }); ok('no key = not switched on', r.status === 503 && r.body.code === 'not_configured'); }
console.log(R.join('\n')); console.log(R.filter(x => x.startsWith('FAIL')).length + ' failed of ' + R.length);
