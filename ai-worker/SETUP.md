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
