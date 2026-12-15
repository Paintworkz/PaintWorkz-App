// Copyright (c) 2026 Colin Bedford. All rights reserved. Copied from TradeWorkz (14 Dec 2026) and set up for PaintWorkz Pro.
// Fills in the App Store listing for version 1.0 through the App Store Connect API, and (with --submit) sends it for review.
//   ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_P8="…" node tools/apple/listing.mjs [--steps=text,age,price,shots,iapshots,build] [--submit]
// Safe to run again: text is overwritten, screenshots are only uploaded when the set is empty.
// Never touches the reviewer's demo password (Colin types that in App Store Connect).
import { createPrivateKey, sign, createHash } from 'node:crypto';
import fs from 'node:fs';
const BUNDLE = 'au.com.paintworkzpro.app', API = 'https://api.appstoreconnect.apple.com', LOCALE = 'en-AU', TERR = 'AUS';
const arg = k => (process.argv.find(a => a.startsWith(`--${k}=`)) || '').split('=')[1];
const STEPS = (arg('steps') || 'text,age,price,shots,iapshots,build').split(','), SUBMIT = process.argv.includes('--submit');
const SHOTS = ['01-measure', '02-parts', '03-quote', '04-schedule', '05-forms', '06-history'].map(n => `tools/apple/shots/${n}.png`), IAPSHOT = 'tools/apple/shots/iap-plans.png';

const T = {
  name: 'PaintWorkz Pro', subtitle: 'Spray shop jobs & quotes',
  promo: 'Measure, price and run your spray painting and cabinet finishing shop from your phone: quotes, invoices, mixing cards, labels and the production schedule.',
  keywords: 'spray,painting,2pac,cabinet,joinery,door,panel,quote,invoice,mixing,formula,tinting,schedule',
  support: 'https://paintworkzpro.com.au/', marketing: 'https://paintworkzpro.com.au', privacy: 'https://paintworkzpro.com.au/privacy.html',
  copyright: '2026 Colin Bedford',
  description: `PaintWorkz Pro is job management software built for spray painting and cabinet finishing shops. It was made in a working 2pac spray shop to measure, price and run every job, from the first measure to the final invoice.

MEASURE EVERY PART
• Doors, panels, drawers and custom parts with height, width and thickness
• Door profiles, flat or moulded, single or double sided, sealed edges, glass doors and cut-to-size
• Square metres (or square feet) and part counts worked out as you go
• Import parts from a spreadsheet, or scan a cut list (Pro)

PRICE AND PAPERWORK
• Your own price matrix by profile: per square metre, per lineal metre or per part
• Estimates, quotes, invoices and credit notes as PDFs, with your logo and details
• Extra charges, delivery and freight

PAINT AND THE SPRAY BOOTH
• Paint formula library with base and tinter amounts for each tin size
• Mixing cards for the booth, shop labels with QR codes, part labels and job labels
• Supply dockets and paint orders

RUN THE SHOP
• Production schedule from measuring through sanding, undercoat, topcoat and inspection
• A3 schedule print-out, shop closures and non-working days
• Job history, reports and workload figures
• Staff logins with a PIN, so staff see the work but not your pricing
• Cloud sync across phone, tablet and computer, and one-tap backups

PLANS
Free: try it with up to 3 jobs. Solo: unlimited jobs, full measure sheet and paint formulas. Pro: everything in Solo plus estimates, quotes, invoices, the pricing matrix, reports and staff logins.

Subscriptions renew automatically each month unless cancelled at least 24 hours before the end of the period. Payment is charged to your Apple ID. Manage or cancel in your iPhone's Settings → your name → Subscriptions.
Terms of Use: https://www.apple.com/legal/internet-services/itunes/dev/stdeula/ · Privacy: https://paintworkzpro.com.au/privacy.html`,
  notes: `Business software for spray shops in Australia. Prices are set in AUD and are intended: Solo A$59.99 and Pro A$119.99 per month (monthly plans only). Prices in other countries are Apple's automatic equivalents.

PaintWorkz Pro is a job management app for spray painting and cabinet finishing shops: measuring doors and panels, paint formulas and mixing cards, quotes, invoices, job labels and a production schedule.

- Demo login (above) is on the Free plan, which has no end date. It has sample clients and jobs.
- Plans: Admin → General Settings → PaintWorkz Pro — Subscription. Solo and Pro are Apple in-app purchases. Restore purchases and Manage subscription are on the same screen.
- Delete my account: at the bottom of that same Subscription section (Admin → General Settings).
- Camera/photos: job photos of doors and parts, and photographing a cut list to add parts. No location, microphone or contacts.
- Content is the shop's own jobs and clients.`,
};

function jwt() {
  const { ASC_KEY_ID: kid, ASC_ISSUER_ID: iss, ASC_KEY_P8: p8 } = process.env;
  if (!kid || !iss || !p8) throw new Error('Set ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8');
  const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const data = enc({ alg: 'ES256', kid, typ: 'JWT' }) + '.' + enc({ iss, iat: now, exp: now + 1100, aud: 'appstoreconnect-v1' });
  return data + '.' + sign('sha256', Buffer.from(data), { key: createPrivateKey(p8), dsaEncoding: 'ieee-p1363' }).toString('base64url');
}
let token = null, tokenAt = 0;
async function api(method, path, body) {
  if (!token || Date.now() - tokenAt > 15 * 60e3) { token = jwt(); tokenAt = Date.now(); }
  let r; for (let t = 0; ; t++) { // Apple's rate limit (about an hour's worth of calls): wait and try again rather than fail
    r = await fetch(path.startsWith('http') ? path : API + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status !== 429 || t >= 12) break; await new Promise(z => setTimeout(z, 60e3));
  }
  const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j.errors || j).slice(0, 600)}`);
  return j;
}
const rel = (type, id) => ({ data: { type, id } });
const all = async path => { let out = [], next = path; while (next) { const j = await api('GET', next); out = out.concat(j.data || []); next = j.links && j.links.next || null; } return out; };
const problems = [];
const step = async (name, fn) => { if (!STEPS.includes(name)) return; console.log(`\n== ${name}`); try { await fn(); } catch (e) { console.log('  PROBLEM:', e.message); problems.push(name + ': ' + e.message); } };

async function upload(createType, relName, relType, relId, file) { // Apple's 3-step upload: reserve, PUT the parts, commit with checksum
  const buf = fs.readFileSync(file), name = file.split('/').pop();
  const r = await api('POST', `/v1/${createType}`, { data: { type: createType, attributes: { fileName: name, fileSize: buf.length }, relationships: { [relName]: rel(relType, relId) } } });
  for (const op of r.data.attributes.uploadOperations || []) {
    const h = {}; (op.requestHeaders || []).forEach(x => { h[x.name] = x.value; });
    const u = await fetch(op.url, { method: op.method, headers: h, body: buf.subarray(op.offset, op.offset + op.length) });
    if (!u.ok) throw new Error(`upload part ${op.offset} → ${u.status}`);
  }
  await api('PATCH', `/v1/${createType}/${r.data.id}`, { data: { type: createType, id: r.data.id, attributes: { uploaded: true, sourceFileChecksum: createHash('md5').update(buf).digest('hex') } } });
  return r.data.id;
}

async function main() {
  const app = ((await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE}`)).data || [])[0]; if (!app) throw new Error('No app record');
  console.log('App', app.attributes.name, app.id);
  const vers = (await api('GET', `/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=10`)).data || [];
  const ver = vers.find(v => ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED'].includes(v.attributes.appStoreState || v.attributes.appVersionState)) || vers[0];
  console.log('Version', ver.attributes.versionString, ver.attributes.appStoreState || ver.attributes.appVersionState, ver.id);
  const infos = (await api('GET', `/v1/apps/${app.id}/appInfos`)).data || [];
  const info = infos.find(i => !['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE'].includes(i.attributes.appStoreState || i.attributes.state)) || infos[0];
  const vlocs = (await api('GET', `/v1/appStoreVersions/${ver.id}/appStoreVersionLocalizations`)).data || [];
  let vloc = vlocs.find(l => l.attributes.locale === LOCALE) || vlocs[0];

  await step('text', async () => {
    await api('PATCH', `/v1/appStoreVersions/${ver.id}`, { data: { type: 'appStoreVersions', id: ver.id, attributes: { copyright: T.copyright, releaseType: 'AFTER_APPROVAL' } } });
    await api('PATCH', `/v1/appStoreVersionLocalizations/${vloc.id}`, { data: { type: 'appStoreVersionLocalizations', id: vloc.id, attributes: { description: T.description, keywords: T.keywords, promotionalText: T.promo, supportUrl: T.support, marketingUrl: T.marketing } } });
    console.log('  version text + release after approval');
    const ilocs = (await api('GET', `/v1/appInfos/${info.id}/appInfoLocalizations`)).data || [];
    const il = ilocs.find(l => l.attributes.locale === LOCALE) || ilocs[0];
    await api('PATCH', `/v1/appInfoLocalizations/${il.id}`, { data: { type: 'appInfoLocalizations', id: il.id, attributes: { name: T.name, subtitle: T.subtitle, privacyPolicyUrl: T.privacy } } });
    await api('PATCH', `/v1/appInfos/${info.id}`, { data: { type: 'appInfos', id: info.id, relationships: { primaryCategory: rel('appCategories', 'BUSINESS'), secondaryCategory: rel('appCategories', 'PRODUCTIVITY') } } });
    await api('PATCH', `/v1/apps/${app.id}`, { data: { type: 'apps', id: app.id, attributes: { contentRightsDeclaration: 'DOES_NOT_USE_THIRD_PARTY_CONTENT' } } });
    console.log('  name, subtitle, privacy URL, categories, content rights');
    // App Review contact + notes. The demo password is left alone (Colin's).
    const rd = await api('GET', `/v1/appStoreVersions/${ver.id}/appStoreReviewDetail`).catch(() => ({ data: null }));
    const a = { contactFirstName: 'Colin', contactLastName: 'Bedford', contactEmail: 'support@paintworkzpro.com.au', demoAccountRequired: true }; // notes are kept on the website (they hold the exact prices per country)
    if (process.env.REVIEW_PHONE) a.contactPhone = process.env.REVIEW_PHONE;
    if (rd.data) { const ra = rd.data.attributes; console.log('  review detail: demo login', ra.demoAccountName || '(none)', '· password set:', !!ra.demoAccountPassword, '· phone set:', !!ra.contactPhone);
      if (SUBMIT && (!ra.demoAccountName || !ra.demoAccountPassword || !ra.contactPhone)) problems.push('App Review sign-in or phone missing (Colin fills these in)');
      await api('PATCH', `/v1/appStoreReviewDetails/${rd.data.id}`, { data: { type: 'appStoreReviewDetails', id: rd.data.id, attributes: a } }); }
    else { await api('POST', '/v1/appStoreReviewDetails', { data: { type: 'appStoreReviewDetails', attributes: { ...a, demoAccountName: 'appreview@paintworkzpro.com.au' }, relationships: { appStoreVersion: rel('appStoreVersions', ver.id) } } }); console.log('  review detail made (password still needed)'); }
  });

  await step('age', async () => { // every content question "none"; team messages are the only yes
    const d = (await api('GET', `/v1/appInfos/${info.id}/ageRatingDeclaration`)).data;
    const at = {}; for (const [k, v] of Object.entries(d.attributes || {})) {
      if (typeof v === 'boolean' || ['gambling', 'unrestrictedWebAccess', 'lootBox', 'userGeneratedContent', 'advertising', 'ageAssurance', 'parentalControls', 'healthOrWellnessTopics', 'kidsAgeBand', 'seventeenPlus', 'gamblingAndContests'].includes(k)) { if (k !== 'kidsAgeBand' && k !== 'ageRatingOverride' && k !== 'koreaAgeRatingOverride') at[k] = false; }
      else if (v == null || typeof v === 'string') { if (!/Override|kidsAgeBand|developerAgeRatingInfoUrl|gracRating|ClassificationNumber|Url$/.test(k)) at[k] = 'NONE'; }
    }
    // Apple adds new questions now and then (null until answered): learn their type from its errors and answer "no"/"none".
    const yes = new Set(); // PaintWorkz: no chat, no location, no user content shared with others
    for (let i = 0; i < 6; i++) {
      for (const k of yes) if (k in at || k in (d.attributes || {})) at[k] = true;
      try { await api('PATCH', `/v1/ageRatingDeclarations/${d.id}`, { data: { type: 'ageRatingDeclarations', id: d.id, attributes: at } }); console.log('  age rating answered (' + Object.keys(at).length + ')'); return; }
      catch (e) {
        const m = [...e.message.matchAll(/attribute '([A-Za-z]+)'\. Expected a (BOOLEAN|STRING)/g)]; if (!m.length) throw e;
        for (const [, k, t] of m) at[k] = t === 'BOOLEAN' ? yes.has(k) : 'NONE';
        const ptr = [...e.message.matchAll(/"pointer":"\/data\/attributes\/([A-Za-z]+)"/g)].map(x => x[1]);
        for (const k of ptr) if (!m.some(x => x[1] === k)) at[k] = typeof at[k] === 'boolean' ? 'NONE' : false;
        console.log('  retry with', m.map(x => x[1] + '=' + at[x[1]]).join(', '));
      }
    }
    throw new Error('age rating: too many unknown questions');
  });

  await step('price', async () => { // free to download; plans are in-app purchases
    const pts = await all(`/v1/apps/${app.id}/appPricePoints?filter[territory]=${TERR}&limit=200`);
    const free = pts.find(p => +p.attributes.customerPrice === 0); if (!free) throw new Error('no free price point');
    await api('POST', '/v1/appPriceSchedules', { data: { type: 'appPriceSchedules', relationships: { app: rel('apps', app.id), baseTerritory: rel('territories', TERR), manualPrices: { data: [{ type: 'appPrices', id: '${p0}' }] } } },
      included: [{ type: 'appPrices', id: '${p0}', attributes: { startDate: null }, relationships: { appPricePoint: rel('appPricePoints', free.id) } }] });
    console.log('  free');
    try { // PaintWorkz sells in Australia, the US, UK & Ireland, NZ and Canada: available everywhere except China mainland
      const terrs = (await all('/v1/territories?limit=200')).map(t => t.id).filter(t => t !== 'CHN'); // not China mainland: it needs a security assessment + AI declaration
      await api('POST', '/v2/appAvailabilities', { data: { type: 'appAvailabilities', attributes: { availableInNewTerritories: false }, relationships: { app: rel('apps', app.id), territoryAvailabilities: { data: terrs.map((t, n) => ({ type: 'territoryAvailabilities', id: '${t' + n + '}' })) } } },
        included: terrs.map((t, n) => ({ type: 'territoryAvailabilities', id: '${t' + n + '}', attributes: { available: true }, relationships: { territory: rel('territories', t) } })) });
      console.log('  available in', terrs.length, 'countries');
    } catch (e) { console.log('  availability:', e.message.slice(0, 300)); problems.push('availability: set countries in Pricing and Availability by hand'); }
  });

  await step('shots', async () => {
    const sets = (await api('GET', `/v1/appStoreVersionLocalizations/${vloc.id}/appScreenshotSets`)).data || [];
    let set = sets.find(s => ['APP_IPHONE_67', 'APP_IPHONE_69'].includes(s.attributes.screenshotDisplayType));
    if (!set) { for (const t of ['APP_IPHONE_67', 'APP_IPHONE_69']) { try { set = (await api('POST', '/v1/appScreenshotSets', { data: { type: 'appScreenshotSets', attributes: { screenshotDisplayType: t }, relationships: { appStoreVersionLocalization: rel('appStoreVersionLocalizations', vloc.id) } } })).data; console.log('  set', t); break; } catch (e) { console.log('  ', t, e.message.slice(0, 200)); } } }
    if (!set) throw new Error('no screenshot set');
    const have = (await api('GET', `/v1/appScreenshotSets/${set.id}/appScreenshots`)).data || [];
    if (have.length) { console.log('  already has', have.length, 'screenshots'); return; }
    for (const f of SHOTS) { await upload('appScreenshots', 'appScreenshotSet', 'appScreenshotSets', set.id, f); console.log('  uploaded', f); }
  });

  await step('iapshots', async () => {
    const groups = await all(`/v1/apps/${app.id}/subscriptionGroups?limit=50`);
    for (const g of groups) for (const s of await all(`/v1/subscriptionGroups/${g.id}/subscriptions?limit=50`)) {
      const ex = await api('GET', `/v1/subscriptions/${s.id}/appStoreReviewScreenshot`).catch(() => ({ data: null }));
      if (ex.data) { console.log('  has screenshot:', s.attributes.productId); continue; }
      await upload('subscriptionAppStoreReviewScreenshots', 'subscription', 'subscriptions', s.id, IAPSHOT); console.log('  screenshot:', s.attributes.productId);
    }
    for (const p of await all(`/v1/apps/${app.id}/inAppPurchasesV2?limit=50`)) {
      const ex = await api('GET', `/v2/inAppPurchases/${p.id}/appStoreReviewScreenshot`).catch(() => ({ data: null }));
      if (ex.data) { console.log('  has screenshot:', p.attributes.productId); continue; }
      await upload('inAppPurchaseAppStoreReviewScreenshots', 'inAppPurchaseV2', 'inAppPurchases', p.id, IAPSHOT); console.log('  screenshot:', p.attributes.productId);
    }
  });

  await step('status', async () => { // read-only: everything Apple needs before Submit
    const vers = await all(`/v1/apps/${app.id}/appStoreVersions?limit=10`);
    vers.forEach(v => console.log('  version', v.attributes.versionString, v.attributes.appStoreState || v.attributes.appVersionState, 'release:', v.attributes.releaseType));
    const v = vers.find(x => x.attributes.versionString === '1.0'); if (!v) return;
    const b = await api('GET', `/v1/appStoreVersions/${v.id}/build`).catch(() => ({})); console.log('  build:', b.data ? b.data.attributes.version + ' ' + b.data.attributes.processingState : 'NONE');
    const locs = await all(`/v1/appStoreVersions/${v.id}/appStoreVersionLocalizations`);
    for (const l of locs) {
      const a = l.attributes; console.log('  listing language:', a.locale, '| desc', (a.description||'').length, 'chars | keywords', (a.keywords||'').length, '| support', !!a.supportUrl, '| promo', !!a.promotionalText);
      const sets = await all(`/v1/appStoreVersionLocalizations/${l.id}/appScreenshotSets`);
      for (const ss of sets) { const shots = await all(`/v1/appScreenshotSets/${ss.id}/appScreenshots`); console.log('    screenshots', ss.attributes.screenshotDisplayType, shots.length, shots.map(x => (x.attributes.assetDeliveryState||{}).state).join(',')); }
    }
    const info = (await all(`/v1/apps/${app.id}/appInfos`))[0];
    const il = await all(`/v1/appInfos/${info.id}/appInfoLocalizations`); il.forEach(x => console.log('  app name/subtitle:', x.attributes.locale, '|', x.attributes.name, '|', x.attributes.subtitle, '| privacy URL', !!x.attributes.privacyPolicyUrl));
    console.log('  age rating / category state:', info.attributes.state || info.attributes.appStoreState);
    const rd = await api('GET', `/v1/appStoreVersions/${v.id}/appStoreReviewDetail`).catch(() => ({}));
    if (rd.data) { const r = rd.data.attributes; console.log('  review: contact', r.contactFirstName, r.contactLastName, '| phone', !!r.contactPhone, '| email', r.contactEmail, '| demo user', r.demoAccountName, '| demo password set', !!r.demoAccountPassword, '| notes', (r.notes||'').length, 'chars, prices in notes', /US\$79\.99/.test(r.notes||'')); } else console.log('  review: NONE');
    const subs = await all(`/v1/apps/${app.id}/subscriptionGroups?include=subscriptions&limit=10`).catch(() => []);
    for (const g of subs) { const ss = await all(`/v1/subscriptionGroups/${g.id}/subscriptions`); ss.forEach(x => console.log('  plan:', x.attributes.productId, x.attributes.state)); }
    const rs = await all(`/v1/reviewSubmissions?filter[app]=${app.id}&limit=10`).catch(() => []);
    for (const r of rs) { const items = await all(`/v1/reviewSubmissions/${r.id}/items?limit=50`).catch(() => []); console.log('  submission:', r.attributes.state, '| items', items.length, items.map(i => i.attributes.state).join(',')); }
  });

  await step('avail', async () => { // read-only: where the app can be sold, and why not (e.g. EU trader status)
    const av = await api('GET', `/v1/apps/${app.id}/appAvailabilityV2`).catch(e => ({ error: e.message }));
    if (!av.data) { console.log('  availability:', av.error || 'none'); return; }
    const ta = await all(`/v2/appAvailabilities/${av.data.id}/territoryAvailabilities?include=territory&limit=200`);
    const EU = ['AUT','BEL','BGR','HRV','CYP','CZE','DNK','EST','FIN','FRA','DEU','GRC','HUN','IRL','ITA','LVA','LTU','LUX','MLT','NLD','POL','PRT','ROU','SVK','SVN','ESP','SWE'];
    const tid = t => t.relationships && t.relationships.territory && t.relationships.territory.data && t.relationships.territory.data.id;
    const sum = {}; ta.forEach(t => { const k = (t.attributes.available ? 'on' : 'off') + ' | ' + (t.attributes.contentStatuses || []).join(','); (sum[k] = sum[k] || []).push(tid(t)); });
    Object.entries(sum).forEach(([k, v]) => console.log('  ' + k + ' : ' + v.length + ' — ' + v.slice(0, 40).join(' ')));
    console.log('  EU countries:'); ta.filter(t => EU.includes(tid(t))).forEach(t => console.log('    ' + tid(t) + ' available=' + t.attributes.available + ' status=' + (t.attributes.contentStatuses || []).join(',')));
  });

  await step('build', async () => {
    const builds = (await api('GET', `/v1/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=5`)).data || [];
    const b = builds.find(x => x.attributes.processingState === 'VALID' && !x.attributes.expired);
    if (!b) throw new Error('no processed build yet: ' + builds.map(x => x.attributes.version + ' ' + x.attributes.processingState).join(', '));
    await api('PATCH', `/v1/appStoreVersions/${ver.id}/relationships/build`, { data: { type: 'builds', id: b.id } });
    console.log('  build', b.attributes.version, 'attached');
  });

  // Apple won't take a subscription for review unless it has a price in every country (12 Dec: "You must add a subscription
  // price" with only Australia set). Fill the rest from the Australian price using Apple's own equalized prices.
  await step('eqprices', async () => {
    const subs = []; for (const g of await all(`/v1/apps/${app.id}/subscriptionGroups?limit=50`)) subs.push(...await all(`/v1/subscriptionGroups/${g.id}/subscriptions?limit=50`));
    for (const s4 of subs) {
      const pr = await api('GET', `/v1/subscriptions/${s4.id}/prices?include=subscriptionPricePoint,territory&limit=200`);
      const have = new Set((pr.data || []).map(x => x.relationships && x.relationships.territory && x.relationships.territory.data && x.relationships.territory.data.id));
      const ausPrice = (pr.data || []).find(x => x.relationships.territory.data.id === 'AUS'); if (!ausPrice) { console.log('  no AUS price', s4.attributes.productId); continue; }
      const ppId = ausPrice.relationships.subscriptionPricePoint.data.id;
      const eq = await all(`/v1/subscriptionPricePoints/${ppId}/equalizations?include=territory&limit=200`);
      const todo = eq.filter(e => { const t = e.relationships && e.relationships.territory && e.relationships.territory.data && e.relationships.territory.data.id; return t && !have.has(t); });
      let ok = 0, bad = 0;
      for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map(async e => {
        try { await api('POST', '/v1/subscriptionPrices', { data: { type: 'subscriptionPrices', attributes: { preserveCurrentPrice: false }, relationships: { subscription: rel('subscriptions', s4.id), subscriptionPricePoint: rel('subscriptionPricePoints', e.id), territory: rel('territories', e.relationships.territory.data.id) } } }); ok++; }
        catch (x) { bad++; if (bad < 3) console.log('   ', e.relationships.territory.data.id, x.message.slice(0, 200)); }
      }));
      console.log('  ', s4.attributes.productId, 'had', have.size, '· added', ok, bad ? '· failed ' + bad : '');
    }
  });

  await step('diag', async () => { // why is a purchase MISSING_METADATA? (read only)
    for (const g of await all(`/v1/apps/${app.id}/subscriptionGroups?limit=50`)) {
      const gl = (await api('GET', `/v1/subscriptionGroups/${g.id}/subscriptionGroupLocalizations`)).data || [];
      console.log('  group', g.attributes.referenceName, 'localizations:', gl.map(x => x.attributes.locale + ' ' + x.attributes.name + ' ' + (x.attributes.state || '')).join(', ') || 'NONE');
      for (const s2 of (await all(`/v1/subscriptionGroups/${g.id}/subscriptions?limit=50`)).slice(0, 2)) {
        const id = s2.id, A = s2.attributes;
        const loc = (await api('GET', `/v1/subscriptions/${id}/subscriptionLocalizations`)).data || [];
        const pr = (await api('GET', `/v1/subscriptions/${id}/prices?limit=5`)).data || [];
        const av = await api('GET', `/v1/subscriptions/${id}/subscriptionAvailability`).catch(e => ({ err: e.message.slice(0, 100) }));
        const sh = await api('GET', `/v1/subscriptions/${id}/appStoreReviewScreenshot`).catch(e => ({ err: e.message.slice(0, 100) }));
        console.log('   ', A.productId, A.state, '| period', A.subscriptionPeriod, '| review note', !!A.reviewNote, '| loc', loc.map(x => x.attributes.locale + ':' + (x.attributes.state || '') + ':' + (x.attributes.description || '').length).join(','), '| prices', pr.length,
          '| avail', av.data ? 'yes' : av.err || 'none', '| shot', sh.data ? JSON.stringify(sh.data.attributes.assetDeliveryState) : sh.err || 'none');
      }
    }
    for (const p of await all(`/v1/apps/${app.id}/inAppPurchasesV2?limit=50`)) console.log('  iap', p.attributes.productId, p.attributes.state);
    for (const r of (await api('GET', `/v1/reviewSubmissions?filter[app]=${app.id}&filter[platform]=IOS`)).data || []) console.log('  review submission', r.id, r.attributes.state);
  });

  if (process.argv.includes('--add-plans')) { // add every plan to the open draft submission (does NOT submit)
    console.log('\n== add plans to the draft');
    for (const g of await all(`/v1/apps/${app.id}/subscriptionGroups?limit=50`)) for (const s3 of await all(`/v1/subscriptionGroups/${g.id}/subscriptions?limit=50`)) {
      try { await api('POST', '/v1/subscriptionSubmissions', { data: { type: 'subscriptionSubmissions', relationships: { subscription: rel('subscriptions', s3.id) } } }); console.log('  added', s3.attributes.productId); }
      catch (e) { console.log('  FAILED', s3.attributes.productId, s3.attributes.state, e.message.slice(0, 250)); }
    }
  }
  if (SUBMIT) { // the version, every plan and the top-up go in ONE submission; anything not ready = stop, submit nothing
    console.log('\n== submit');
    if (problems.length) { console.log('Not submitting, problems above.'); process.exit(1); }
    const subs = []; for (const g of await all(`/v1/apps/${app.id}/subscriptionGroups?limit=50`)) subs.push(...await all(`/v1/subscriptionGroups/${g.id}/subscriptions?limit=50`));
    const iaps = await all(`/v1/apps/${app.id}/inAppPurchasesV2?limit=50`);
    const notReady = [...subs, ...iaps].filter(x => !['READY_TO_SUBMIT', 'WAITING_FOR_REVIEW', 'IN_REVIEW'].includes(x.attributes.state)).map(x => x.attributes.productId + ' ' + x.attributes.state);
    if (notReady.length) { console.log('Not submitting, purchases not ready:\n  ' + notReady.join('\n  ')); process.exit(1); }
    const open = ((await api('GET', `/v1/reviewSubmissions?filter[app]=${app.id}&filter[platform]=IOS`)).data || []).find(r => r.attributes.state === 'READY_FOR_REVIEW');
    const rs = open || (await api('POST', '/v1/reviewSubmissions', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: rel('apps', app.id) } } })).data;
    console.log('  submission', rs.id, open ? '(reused)' : '(new)');
    const items = (await api('GET', `/v1/reviewSubmissions/${rs.id}/items?include=appStoreVersion`).catch(() => ({ data: [] }))).data || [];
    if (!items.some(it => it.relationships && it.relationships.appStoreVersion && it.relationships.appStoreVersion.data)) { await api('POST', '/v1/reviewSubmissionItems', { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: rel('reviewSubmissions', rs.id), appStoreVersion: rel('appStoreVersions', ver.id) } } }); console.log('  app version added'); }
    let bad = 0;
    for (const s3 of subs) { if (s3.attributes.state !== 'READY_TO_SUBMIT') continue;
      try { await api('POST', '/v1/subscriptionSubmissions', { data: { type: 'subscriptionSubmissions', relationships: { subscription: rel('subscriptions', s3.id) } } }); console.log('  plan added:', s3.attributes.productId); } catch (e) { if (/→ 409 .*STATE_ERROR/.test(e.message)) { console.log('  plan already in the draft:', s3.attributes.productId); continue; } bad++; console.log('  PLAN FAILED', s3.attributes.productId, e.message.slice(0, 300)); } }
    for (const p of iaps) { if (p.attributes.state !== 'READY_TO_SUBMIT') continue;
      try { await api('POST', '/v1/inAppPurchaseSubmissions', { data: { type: 'inAppPurchaseSubmissions', relationships: { inAppPurchaseV2: rel('inAppPurchases', p.id) } } }); console.log('  top-up added'); } catch (e) { bad++; console.log('  TOP-UP FAILED', e.message.slice(0, 300)); } }
    if (bad) { console.log(`Not submitting: ${bad} purchase(s) couldn't be added. The draft submission is left open.`); process.exit(1); }
    await api('PATCH', `/v1/reviewSubmissions/${rs.id}`, { data: { type: 'reviewSubmissions', id: rs.id, attributes: { submitted: true } } });
    console.log('SUBMITTED for review: app + ' + subs.length + ' plans + ' + iaps.length + ' top-up');
  }
  console.log('\nDone.' + (problems.length ? ' Problems:\n- ' + problems.join('\n- ') : ''));
  if (problems.length) process.exit(1);
}
main().catch(e => { console.error(e.message); process.exit(1); });
