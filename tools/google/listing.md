# PaintWorkz Pro — Google Play listing (ready to paste, 17 Dec 2026)

Package: `au.com.paintworkzpro.app` · App or game: App · Free (with in-app subscriptions) · Category: **Business**
Contact email: support@paintworkzpro.com.au · Website: https://paintworkzpro.com.au · Privacy policy: https://paintworkzpro.com.au/privacy.html

Graphics in this folder: `icon-512.png` (app icon), `feature-graphic.png` (1024×500), `shots/01–06` (phone screenshots, 1080×1920, demo data only).

## App name (max 30)
PaintWorkz Pro

## Short description (max 80)
Measure, quote and run your spray painting and cabinet finishing shop.

## Full description (max 4000)
PaintWorkz Pro is job management software built for spray painting and cabinet finishing shops. It was made in a working 2pac spray shop to measure, price and run every job, from the first measure to the final invoice.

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

Subscriptions renew automatically each month until cancelled. Payment is charged to your Google Play account. Manage or cancel any time in the Google Play Store → Profile → Payments & subscriptions → Subscriptions.

## Subscriptions (Play Console → Monetize → Subscriptions) — same ids as Apple
| Product ID | Name | Base plan | Price |
|---|---|---|---|
| `au.com.paintworkzpro.app.solo.monthly` | Solo | monthly, auto-renewing | A$59.99 |
| `au.com.paintworkzpro.app.pro.monthly` | Pro | monthly, auto-renewing | A$119.99 |
Other countries: let Google convert from AUD. No free trial (same as Apple).

## App content answers
- Privacy policy: https://paintworkzpro.com.au/privacy.html
- Ads: **No ads**
- App access: **All or some functionality is restricted** → login: appreview@paintworkzpro.com.au + the demo password (Colin types it), note: "Free plan demo account. Solo and Pro can be bought in-app with a licence tester account."
- Target audience: **18 and over** (business software). Not designed for children.
- Content rating questionnaire: category **Utility, productivity, communication or other** → all answers No (no violence, sexual content, gambling, drugs, user-to-user chat, location sharing). Users can share PDFs they make (quotes/invoices) — that's not public user content.
- News app: No · COVID-19 app: No · Government app: No · Financial features: **None** (it makes invoices, it doesn't move money) · Health: No
- Data deletion: in-app (Admin → General Settings → Subscription → Delete my account) and web link https://paintworkzpro.com.au/privacy.html (Google wants a web page that says how to ask for deletion without the app — check the privacy page says "email support@paintworkzpro.com.au to delete your account")

## Data safety (matches the App Store privacy answers)
Collects data: **Yes** · Shared with third parties: **No** · Encrypted in transit: **Yes** · Users can ask for deletion: **Yes**

| Data type (Play name) | Collected | Purpose | Optional? |
|---|---|---|---|
| Personal info → Name | Yes | App functionality, Account management | Required |
| Personal info → Email address | Yes | App functionality, Account management | Required |
| Personal info → Phone number | Yes | App functionality | Optional |
| Personal info → Address | Yes | App functionality | Optional |
| Personal info → User IDs | Yes | App functionality, Account management | Required |
| Financial info → Purchase history | Yes | App functionality (which plan you're on) | Required |
| Financial info → Other financial info | Yes | App functionality (prices, quotes, invoices) | Optional |
| Photos and videos → Photos | Yes | App functionality (job photos, cut-list scans) | Optional |
| App activity → Other user-generated content | Yes | App functionality (jobs, clients, formulas) | Required |
| App info and performance → Crash logs | Yes | Analytics (fixing bugs) | Required |
| App info and performance → Diagnostics | Yes | Analytics (fixing bugs) | Required |
Not collected: location, contacts, messages, audio, health, web history, device IDs for ads. Processed ephemerally: cut-list photos sent to the AI scanner are not kept.

## Before publishing (not done yet)
1. DUNS → Play developer account as an **organisation**.
2. Create the app, accept **Play App Signing**, upload `app-release.aab` from Actions → Android build (signed once the `ANDROID_UPLOAD_KEY` GitHub secret is added).
3. Subscriptions above; invite the worker's service account (see ai-worker/SETUP.md, Google Play section).
4. Google Play billing in the app (main-file change, after Apple approval) — until then the Android app shows the Apple plan buttons.
