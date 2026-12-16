# PaintWorkz AI Worker (cut list scanning)

Reads a photo or PDF of a cut list and sends the parts back to the app's **Import parts** check screen.
The Claude API key and the AI instructions live here, never in the app.

## One-time setup (about 10 minutes)

1. **Anthropic Console** (console.anthropic.com, same account as TradeWorkz)
   API keys → Create key → name it `PaintWorkz` → copy it (it only shows once).
2. **Cloudflare** → Workers & Pages → Create → **Import a repository** → `Paintworkz/PaintWorkz-App`
   - Project name: `paintworkz-ai`
   - Root directory: `ai-worker`
   - Deploy. (From then on it updates itself whenever `ai-worker/` changes on main.)
3. paintworkz-ai → **Settings → Variables and secrets**
   - Secret `ANTHROPIC_API_KEY` = the key from step 1
   - `FIREBASE_PROJECT_ID` = `paintworkz-42bc0`
   - `ALLOWED_ORIGINS` = `https://app.paintworkzpro.com.au`
   - `OWNER_EMAIL` = `ckbedford@outlook.com`
   - `EARLY_UIDS` = early testers' Firebase uids, comma separated
   - `SCAN_PLANS` = `pro` (change to `solo,pro` to open it to Solo)
   - `SCAN_DAILY_LIMIT` = `20`, `EARLY_DAILY_LIMIT` = `5`
4. (Recommended) Storage & Databases → KV → Create `paintworkz-ai`, then paintworkz-ai → Settings → Bindings → Add → KV namespace, variable name `KV`. Makes the daily limits exact.
5. Check: open `https://paintworkz-ai.cjbed.workers.dev/v1/health` → should show `"ai":true` and the project id.

## Tests
`node test-worker.mjs` (fakes Google, Firestore and Claude; no key needed).

## iPhone app payments (Apple) — added 14 Dec 2026
The iPhone app sells Solo and Pro through Apple; this worker checks every purchase with Apple and sets
the plan in Firestore (`users/{uid}.plan`, `planSource: apple`). Website (Paddle) plans are never touched.

paintworkz-ai → **Settings → Variables and secrets**, add:
- Secret `APPLE_IAP_KEY` = the In-App Purchase key's .p8 text (App Store Connect → Users and Access → Integrations → **In-App Purchase**)
- `APPLE_IAP_KEY_ID` = that key's ID
- `APPLE_ISSUER_ID` = `4f028787-11a8-4742-9f4d-927b3bd6e253`
- `APPLE_BUNDLE_ID` = `au.com.paintworkzpro.app` (optional, that's the default)
- Secret `FIREBASE_PRIVATE_KEY` and `FIREBASE_CLIENT_EMAIL` = the same service account values as the `paddle-webhook` worker

App Store Connect → PaintWorkz Pro → App Information → **App Store Server Notifications** (Production and Sandbox):
`https://paintworkz-ai.cjbed.workers.dev/v1/apple/notify`, Version 2.

Check: `https://paintworkz-ai.cjbed.workers.dev/v1/health` → `"apple":true`.
Products: `au.com.paintworkzpro.app.solo.monthly` (A$59.99) and `au.com.paintworkzpro.app.pro.monthly` (A$119.99), one subscription group.
Tests: `node test-apple.mjs` (fake Apple/Google/Firestore, no keys needed).

## Delete my account (iPhone app, v1.2.0 / app v1.16.512)
`POST /v1/account/delete` deletes the signed-in shop straight away: `users/{uid}` and every folder under it, its staff logins
(only ones whose own record has `parentUid` = this shop), its shared docket links (`publicDockets` with `ownerUid`), its referral
code, then the Firebase login. Uses the same service account as Apple payments (scopes: datastore + identitytoolkit).
Refused (nothing deleted): the owner login, staff logins, a shop with a running website (Paddle) plan, a sign-in older than 30 days.
The app checks first (`dryRun`), signs out so nothing on the phone can save the shop back, then deletes (3 tries).
If the server can't finish, Colin gets an email "Account delete did not finish" and finishes it by hand.
Referral records (`referrals/…`) are kept: they are the other shop's reward history.
Tests: `node test-delete.mjs`.

## AI scan caps (worker 1.3.0)
Every limit is checked before the AI is called, so a blocked scan costs nothing.
- Pro shops: `SCAN_DAILY_LIMIT` (20) scans that worked per day, `SCAN_MONTHLY_LIMIT` (150) per month.
- Failed tries: `SCAN_DAILY_LIMIT` + `SCAN_TRIES_EXTRA` (10) AI tries per shop per day, worked or not.
- Whole app: `SCAN_GLOBAL_DAILY` (300) AI calls a day across all shops, the owner login included.
- Hard stop on the bill: set a monthly spend limit at console.anthropic.com → Settings → Limits.

## Android app payments (Google Play) — worker 1.4.0, added 17 Dec 2026, OFF until Play is set up
Same idea as Apple: the Android app buys Solo/Pro through Google Play, this worker checks every purchase with
Google's Play Developer API, acknowledges it (Google refunds unacknowledged purchases after 3 days) and sets the plan
(`planSource: google`, `googleToken`, `googleStatus`, `googleExpiresAt`). Never touches the owner login, a website (Paddle)
plan or a running Apple plan. The app must buy with `obfuscatedAccountId` = the same UUID as Apple's appAccountToken
(`PWApple.token()`), otherwise the purchase is refused as "not for this login".

Product ids in Play Console (subscriptions, same as Apple): `au.com.paintworkzpro.app.solo.monthly`, `au.com.paintworkzpro.app.pro.monthly`.

To switch on (after the Play developer account exists):
1. Play Console → **Users and permissions** → Invite new user → the `FIREBASE_CLIENT_EMAIL` service account email →
   app permissions for PaintWorkz Pro: *View financial data* and *Manage orders and subscriptions*.
   Google Cloud (project of that service account) → enable **Google Play Android Developer API**.
2. paintworkz-ai → Settings → Variables and secrets: `GOOGLE_PLAY_ON` = `1`, Secret `GOOGLE_RTDN_KEY` = long random text.
   (`GOOGLE_PACKAGE` only if the package isn't `au.com.paintworkzpro.app`.)
3. Google Cloud → Pub/Sub → topic `play-rtdn`, grant `google-play-developer-notifications@system.gserviceaccount.com`
   the *Pub/Sub Publisher* role; push subscription to
   `https://paintworkz-ai.cjbed.workers.dev/v1/google/notify?key=<GOOGLE_RTDN_KEY>`.
   Play Console → Monetization setup → Real-time developer notifications → that topic → Send test notification.
4. Check: `/v1/health` → `"google":true`.
Routes: `POST /v1/google/verify` `{ purchaseToken }`, `POST /v1/google/refresh`, `POST /v1/google/notify?key=…`.
Tests: `node test-google.mjs` (fake Google Play/Firestore, no keys needed).
