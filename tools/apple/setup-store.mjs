// Copyright (c) 2026 Colin Bedford. All rights reserved.
// Creates the PaintWorkz Pro iPhone plans in App Store Connect (copied from TradeWorkz' script, 14 Dec 2026).
// Prices: halfway between the website price + GST and covering Apple's 15% (Colin, 14 Dec 2026):
//   Solo A$59.99 / month, Pro A$119.99 / month. Every other country gets Apple's matching (equalised) price.
// Safe to run again: anything already there is skipped.
//
//   ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_P8="$(cat AuthKey_XXXX.p8)" node tools/apple/setup-store.mjs [--dry]
import { createPrivateKey, sign } from 'node:crypto';

const BUNDLE = 'au.com.paintworkzpro.app', API = 'https://api.appstoreconnect.apple.com', DRY = process.argv.includes('--dry');
const TERR = 'AUS', LOCALE = 'en-AU';
// [suffix, name, description (max 55 chars), monthly A$, groupLevel (1 = highest)]
const PLANS = [
  ['pro', 'Pro', 'Quotes, invoices, pricing matrix, reports, staff', 119.99, 1],
  ['solo', 'Solo', 'Unlimited jobs, measure sheets, cloud sync', 59.99, 2],
];
const REVIEW_NOTE = 'Solo unlocks unlimited jobs; Pro adds quotes, invoices, pricing and reports. Use the demo login in the App Review notes (it has a free plan with no end date).';

function jwt() {
  const kid = String(process.env.ASC_KEY_ID || '').trim(), iss = String(process.env.ASC_ISSUER_ID || '').trim(), p8 = String(process.env.ASC_KEY_P8 || '').trim();
  if (!kid || !iss || !p8) throw new Error('Set ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8');
  const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const data = enc({ alg: 'ES256', kid, typ: 'JWT' }) + '.' + enc({ iss, iat: now, exp: now + 1100, aud: 'appstoreconnect-v1' });
  return data + '.' + sign('sha256', Buffer.from(data), { key: createPrivateKey(p8), dsaEncoding: 'ieee-p1363' }).toString('base64url');
}
let token = null, tokenAt = 0;
async function api(method, path, body) {
  if (!token || Date.now() - tokenAt > 15 * 60e3) { token = jwt(); tokenAt = Date.now(); }
  if (DRY && method !== 'GET') { console.log('  (dry)', method, path); return { data: { id: 'DRY' } }; }
  const r = await fetch(API + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j.errors || j).slice(0, 400)}`);
  return j;
}
async function all(path) { let out = [], next = path; while (next) { const j = await api('GET', next); out = out.concat(j.data || []); next = j.links && j.links.next ? j.links.next.replace(API, '') : null; } return out; }
const rel = (type, id) => ({ data: { type, id } });
const money = n => Number(n).toFixed(2);

async function main() {
  const app = ((await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE}`)).data || [])[0];
  if (!app) throw new Error(`No app with bundle ${BUNDLE} in App Store Connect`);
  console.log('App:', app.attributes.name, app.id);
  const territories = (await all('/v1/territories?limit=200')).map(t => t.id);
  console.log('Countries:', territories.length);

  // subscription group
  const groups = await api('GET', `/v1/apps/${app.id}/subscriptionGroups?include=subscriptions&limit=50`);
  let g = (groups.data || []).find(x => x.attributes.referenceName === 'PaintWorkz Pro plan'), gid = g && g.id;
  if (!gid) {
    gid = (await api('POST', '/v1/subscriptionGroups', { data: { type: 'subscriptionGroups', attributes: { referenceName: 'PaintWorkz Pro plan' }, relationships: { app: rel('apps', app.id) } } })).data.id;
    await api('POST', '/v1/subscriptionGroupLocalizations', { data: { type: 'subscriptionGroupLocalizations', attributes: { name: 'PaintWorkz Pro plan', locale: LOCALE }, relationships: { subscriptionGroup: rel('subscriptionGroups', gid) } } });
    console.log('Group made');
  } else console.log('Group exists');
  const haveSub = pid => (groups.included || []).find(x => x.type === 'subscriptions' && x.attributes.productId === pid);

  for (const [k, name, desc, price, level] of PLANS) {
    const pid = `${BUNDLE}.${k}.monthly`, had = haveSub(pid);
    let id = had && had.id;
    if (!id) id = (await api('POST', '/v1/subscriptions', { data: { type: 'subscriptions', attributes: { name, productId: pid, subscriptionPeriod: 'ONE_MONTH', groupLevel: level, familySharable: false, reviewNote: REVIEW_NOTE }, relationships: { group: rel('subscriptionGroups', gid) } } })).data.id;
    console.log(had ? 'Plan exists:' : 'Plan made:', pid);
    if (DRY && id === 'DRY') continue;
    if (!((await api('GET', `/v1/subscriptions/${id}/subscriptionLocalizations`)).data || []).length)
      await api('POST', '/v1/subscriptionLocalizations', { data: { type: 'subscriptionLocalizations', attributes: { name, description: desc.slice(0, 55), locale: LOCALE }, relationships: { subscription: rel('subscriptions', id) } } });
    let av = null; try { av = (await api('GET', `/v1/subscriptions/${id}/subscriptionAvailability`)).data; } catch {}
    if (!av) await api('POST', '/v1/subscriptionAvailabilities', { data: { type: 'subscriptionAvailabilities', attributes: { availableInNewTerritories: true }, relationships: { subscription: rel('subscriptions', id), availableTerritories: { data: territories.map(t => ({ type: 'territories', id: t })) } } } });
    // Australian price
    const prices = await all(`/v1/subscriptions/${id}/prices?include=subscriptionPricePoint,territory&limit=200`);
    const have = new Set(prices.map(x => x.relationships && x.relationships.territory && x.relationships.territory.data && x.relationships.territory.data.id));
    let ausPP = (prices.find(x => x.relationships.territory.data.id === TERR) || {}).relationships;
    ausPP = ausPP && ausPP.subscriptionPricePoint.data.id;
    if (!ausPP) {
      const pts = await all(`/v1/subscriptions/${id}/pricePoints?filter[territory]=${TERR}&limit=200`);
      const pp = pts.find(p => money(p.attributes.customerPrice) === money(price));
      if (!pp) throw new Error(`Apple has no A$${money(price)} price point`);
      await api('POST', '/v1/subscriptionPrices', { data: { type: 'subscriptionPrices', attributes: { preserveCurrentPrice: false }, relationships: { subscription: rel('subscriptions', id), subscriptionPricePoint: rel('subscriptionPricePoints', pp.id), territory: rel('territories', TERR) } } });
      ausPP = pp.id; have.add(TERR); console.log('  Australia: A$' + money(price));
    } else console.log('  Australia price already set');
    // every other country: Apple's equalised price
    const eq = await all(`/v1/subscriptionPricePoints/${ausPP}/equalizations?include=territory&limit=200`);
    const todo = eq.filter(e => { const t = e.relationships && e.relationships.territory && e.relationships.territory.data && e.relationships.territory.data.id; return t && !have.has(t); });
    let ok = 0, bad = 0;
    for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map(async e => {
      try { await api('POST', '/v1/subscriptionPrices', { data: { type: 'subscriptionPrices', attributes: { preserveCurrentPrice: false }, relationships: { subscription: rel('subscriptions', id), subscriptionPricePoint: rel('subscriptionPricePoints', e.id), territory: rel('territories', e.relationships.territory.data.id) } } }); ok++; }
      catch (x) { bad++; if (bad < 4) console.log('   ', e.relationships.territory.data.id, x.message.slice(0, 200)); }
    }));
    console.log(`  other countries: had ${have.size - 1}, added ${ok}${bad ? ', FAILED ' + bad : ''}`);
  }
  console.log('\nDone. Still needed by hand before submitting: a review screenshot for each plan (the iPhone plans screen), then add both plans to the first app version on the App Store Connect website.');
}
main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
