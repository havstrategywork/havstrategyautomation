# Havstrategy Automation — Engineering & Agent Playbook (`CLAUDE.md`)

Next.js 16 + React 19 + TypeScript + MongoDB internal agency platform. The web app serves as the **database, dashboard UI, rules engine, and REST API**; **Claude Code + Claude in Chrome** (via scheduled Cowork tasks) performs creator hunting, Instagram DM sending/replying, Hostinger webmail triage, and client report generation (**there is no Anthropic API key inside the Next.js app**).

> **Important (`AGENTS.md`):** This project uses Next.js 16 (`proxy.ts`, async `searchParams`/`params`, `after()`). Read `node_modules/next/dist/docs/` before modifying Next.js framework APIs.

---

## 1. Environment, Local Commands & Hosting

- **Base URLs:** `http://localhost:3000` locally, `APP_URL` in production (Vercel).
- **Auth for `/api/*`:** Every worker API call requires `Authorization: Bearer <API_KEY>` (8+ chars from `.env.local`; server refuses requests if unset).
- **Hosting & Speed:** Vercel functions run in `bom1` (Mumbai, `vercel.json`) alongside the AWS `ap-south-1` MongoDB cluster. Pages and API responses send `Cache-Control: no-store`; only `_next/static/` assets and `/havstrategy-logo.png` are cached (`next.config.ts`).

### Common Commands
```bash
npm run dev                  # Start Next.js dev server (http://localhost:3000)
npm run build                # Production build
npm run start                # Run production server
npm run seed                 # Seed demo clients & creators (dev server must be running)
npx tsc --noEmit             # Typecheck all TypeScript files
npm test                     # Run all 20 node --experimental-strip-types test suites
```

**Helper CLI Scripts** (run from repo root with `--env-file=.env.local --experimental-strip-types`):
- `scripts/set-user.mjs <username>` — Create/reset dashboard user (supports `HAV_PW`, `HAV_EMAIL`, `HAV_ROLE=admin|outreach|mail|social`). Clears lockouts and ends active sessions.
- `scripts/test-connection.mjs "<org>" [remove]` — Add/remove a `test:true` IG bot connection + 3 sample flows for trying `/social/bots` without Meta.
- `scripts/add-connection.mjs "<org>" <igId> <username>` — Attach a manually generated Meta token (`$env:IG_TOKEN`) to an org's `botConnections`.
- `scripts/send-hostinger-email.mjs` — Bulk send creator emails via Hostinger Agentic Mail API (`https://api.mail.hostinger.com/api/v1`) from CSV/XLSX/`--to`. Defaults to dry-run; requires `--send` to deliver. Logs to `scripts/hostinger-send.log`.

---

## 2. Architecture & Directory Structure

| Path | Purpose |
|---|---|
| `app/(main)/**` | Core agency dashboard & public `/onboarding` page (plain CSS via `globals.css`) |
| `app/(hub)/access/**` | Access Hub client OAuth portal (isolated Tailwind layout via `hub.css`) |
| `app/api/**` | Worker REST APIs, `/api/onboarding`, `/api/meta/*`, `/api/uploadthing/*`, `/api/access/*` |
| `components/**` | Client UI (`BriefChat`, `OnboardingForm`, `OnboardingEditor`, `FlowEditor`, `PlannerBoard`, `PlannerComposer`, `QuickStats`, `Funnel`, `DrillPanel`) |
| `components/mui/**` | Material UI 9 wrappers (`Select`, `DateField`, `Providers`) — **never use native `<select>` or `<input type="date">`** |
| `lib/db.ts` | MongoDB connection singleton, index setup, 22 core collections, `IG_CAP`, `igAllowed()` |
| `lib/roles.ts` | RBAC (`admin`, `outreach`, `mail`, `social`), `FORM_ADMIN` (`havstrategy`), `hubRoleOf()` |
| `lib/nav.ts` | Unified sidebar navigation (`MAIN_NAV` + `HUB_NAV`) shared across `(main)` and `(hub)` |
| `lib/prompts.ts` | Source of truth for all 5 Cowork scheduled prompts rendered on `/automation` |
| `lib/access/**` | Access Hub DB (`hub_*` collections), AES token crypto, OAuth adapters, verification sweep |
| `docs/**` | Weekly/monthly HTML & PDF report templates (`report-templates.html`, `report-prompt.md`) |

---

## 3. MongoDB Collections (`lib/db.ts` & `lib/access/db/index.ts`)

### Core Collections (`lib/db.ts`)
- `creators` — Master creator directory (unique partial indexes on `igHandle` and `email`). Tracks outreach timestamps (`dmSentAt`, `followUpSentAt`, `watchedAt`, `agreedAt`, `declinedAt`), deal review fields (`dealClientId`, `batchId`, `clientDecision`), email tracking (`m1EmailAt`, `guidelinesSentAt`, `scriptReminderSentAt`, `deadlineEmailAt`), and flags (`undeliverable`, `needsHuman`, `guidance`).
- `clients` — Brand requirements (`niches`, `related`, `locations`, `tierRates`, `maxRate`, `minFollowers`, `maxFollowers`, `weights`, `priority`, `offer`, `notes`), message templates (`dmTemplate`, `m1Template`, `followUpTemplate`, `guidelinesTemplate`, `scriptReminderTemplate`, `deadlineTemplate`), `contentDeadline`, `sheetUrl`, `guidelinesFileUrl`, `termsDocId`.
- `outreach` — Queued/sent/failed IG DMs and server-sent emails (`channel: "ig" | "email"`, `kind: "first" | "followup" | "guidelines" | "terms" | "script" | "deadline"`).
- `messages` — Synced Instagram conversation turns (`direction: "in" | "out"`, `by: "claude" | "human"`, `price`, `status`).
- `control` — Singleton `_id: "state"` holding `paused`, active `run` lock (20m TTL, 60m for `briefs`), and `lastRun`.
- `runs` — Finished worker run history for `/report`.
- `briefs` — Campaign briefs from `BriefChat` (`new` → `shortlisting` → `awaiting_approval` → `approved` / `failed` / `archived`).
- `dealBatches` — Client review sheets (`sheetId` or local `.xlsx` batch).
- `users`, `sessions` (TTL on `expiresAt`), `loginAttempts` (TTL on `resetAt`) — Auth & lockouts.
- `mailThreads`, `mailRuns` — Email agent tracking (`info@` / `editorial@`).
- `orgs`, `botConnections`, `botFlows`, `botSessions` (24h TTL), `botSeen` (48h TTL) — Social orgs & IG chat bots.
- `onboardingHits` (1h TTL rate limiter), `onboardingForm` (`_id: "form"` live question schema), `settings` (`onboardingSheet`, `onboardingNotion`), `logs` (30d TTL via `lib/logs.ts`).

### Access Hub Collections (`lib/access/db/index.ts`)
Stored in the **same MongoDB** (`hub_*` prefix, auto-indexed on first use):
`hub_organizations`, `hub_clients`, `hub_invitations`, `hub_connections`, `hub_assets`, `hub_access_requests`, `hub_credentials` (encrypted OAuth tokens), `hub_agency_credentials` (Google Ads MCC refresh token), `hub_audit_logs`, `hub_notifications`, `hub_analytics`.

---

## 4. API Endpoints (All `/api/*` Require `Authorization: Bearer $API_KEY` Unless Noted)

All worker endpoints are wrapped with `logged()` (`lib/logs.ts`) to record status/latency/errors into `logs` (excluding bodies, tokens, and emails).

- `GET /api/meta` — Real DB vocabulary: `niches`, `igCategories`, `locations`, `tiers`, `statuses` with counts, and existing `clients`. **Always read before translating a requirement.**
- `POST /api/search` — Requirement → ranked creators with per-factor `fit`, `shortfall`, `nearMisses`, `strong.count` (`score > 80`).
- `GET/POST /api/clients` — Upserts by `name` (updates only sent fields: `niches, related[], locations[], maxRate, tierRates{Nano|Micro|Mid-tier|Macro|Mega}, minFollowers, maxFollowers, weights, priority, notes, offer, dmTemplate, followUpTemplate, ...`).
- `GET /api/creators?clientId=&niche=&q=&minScore=&sort=&random=true&seed=` — Creators, filtered via `lib/creatorQuery.ts`, scored/sorted for that client (or shuffled).
- `GET/POST /api/creators/query` — Ad-hoc / random creator query across all fields (`{ q, clientId?, niche?, status?, tier?, minScore?, matchMode?:"all"|"any", sort?:"relevance"|"score"|"followers"|"engagement"|"recent"|"random", random?:boolean, seed?, page?, limit? }`). Supports free-form tokens (`mumbai skincare`), follower ranges/bounds (`10k-50k`, `>20k`, `micro`), engagement (`>3%`, `er>=4`), budget (`under 15k INR`), contact/outreach flags (`with email`, `not contacted`), negations (`-declined`), and seeded random sampling; returns `{ total, page, limit, totalPages, sort, seed, parsed, results }` with `relevance` and `matchedIn[]`.
- `POST /api/creators` — Upsert one creator or an array (dedupes on `igHandle`/`email`).
- `PATCH /api/creators/:id` — Update creator fields (`status`, `response`, `quotedRate`, `agreedRate`, `email`, `contactSource`, etc.).
- `POST /api/outreach` `{creatorId, clientId?, igMessage?, useTemplate?, name?}` — Queues an IG DM. Never double-contacts.
- `GET /api/outreach/next` — Returns queued IG DMs + due follow-ups (`followUp:true`) within `IG_DAILY_CAP` (default `75`), ordered by campaign `priority` (`high` > `normal` > `low`), then follow-ups before first DMs.
- `POST /api/outreach/:id/sent` `{ok:true}` or `{ok:false,error}` — Records send result; returns `429` if cap is hit (stop immediately).
- `GET /api/conversations?view=watch|pending&limit=15` — `watch`: rotates up to 15 threads (live first, then oldest `watchedAt`); `pending`: threads where the creator spoke last (high-priority first).
- `POST /api/conversations/:creatorId/undelivered` `{reason}` — Undoes `"sent"` DM, resets status to `"New"`, cancels queued follow-ups.
- `POST /api/conversations/:creatorId/escalate` `{reason}` — Sets `needsHuman` so Claude stops replying until a human resolves it on `/inbox`.
- `POST /api/messages` `{direction:"in"|"out", igHandle, text, by?, price?}` — Logs incoming/human messages or queues Claude replies (enforces `tierRates`/`maxRate` ceiling; returns `422` if violated).
- `GET /api/messages/next` & `POST /api/messages/:id/sent` — Fetches/confirms queued replies.
- `GET /api/briefs?status=new`, `POST /api/briefs/:id/claim` (`409` if taken), `POST /api/briefs/:id/shortlist`, `PATCH /api/briefs/:id`.
- `POST /api/deals/run` — Pushes agreed deals to clients' Google Sheets (`sheetUrl`) and sends `guidelinesTemplate` emails (+ attachments/merged Terms PDF) to client-approved (`Yes`) creators.
- `GET /api/report?client=<name>&from=YYYY-MM-DD&to=YYYY-MM-DD` — Outreach metrics (`week`, `previous`, `days[]`, `totals`, `replied[]`, `deals[]`, `loggingGap`) for weekly/monthly PDF reports.
- `POST /api/run/start {kind}` (`423` = paused, `409` = locked), `POST /api/run/end {runId, ok, note}`, `POST /api/pause {reason}`.
- `GET/POST /api/mail/threads` — Email agent upsert/read (`mailbox`, `email`, `subject`, `status`, `team?: "bd"|"hr"`).
- `GET /api/cron/ads-verdicts` (`CRON_SECRET`) — Per-ad verdicts for our live Meta Sales ads (scale / stop / change / leave), no AI. Daily 10:00 IST + Monday full list; `?job=hourly` urgent checks; `?dry=1` previews without saving. All rules and per-brand settings (`RULES`: break-even ROAS, muted campaigns) are in `lib/adVerdict.ts`; run `scripts/ads-backtest.mjs` before changing a threshold. Nothing is posted until `ADS_VERDICTS_LIVE=true`. State: `adVerdicts`.
- **Public / Webhook Routes (no Bearer `API_KEY`):**
  - `POST /api/onboarding` — Public client intake form (honeypot, 200KB cap, 5/hr per hashed IP).
  - `GET /api/meta/callback`, `GET/POST /api/meta/webhook` — Meta Unified Login OAuth & signature-verified DM bot webhook.
  - `/api/uploadthing` — UploadThing file router (`guidelinesDeck`, `socialMedia`, `onboardingFile`).
  - `/api/access/*` — Session-guarded Access Hub APIs, public `/api/access/public/onboard/[token]/*`, OAuth callbacks `/api/access/oauth/[platform]/callback`, and `CRON_SECRET`-guarded `/api/access/cron/*`.

---

## 5. Creator Hunting, Outreach & Conversation Rules

### Hunting New Creators
1. `GET /api/clients` to inspect active requirements and `notes`.
2. **Prefer Meta's Creator Marketing Hub** (`business.facebook.com/creator_marketing_hub/creator_discovery`, via Claude in Chrome, logged into the brand's Meta Business account) when open: followers, views, and Interactions % come straight from Meta. Switch the business selector (top right) first; filter by category, follower range, and country. Never use the Hub's own "Contact" button — creators still go through our queue.
3. Fall back to web search / Chrome for niches not surfaced. Collect verified **IG handle, follower count, engagement rate, niches, and public email** (bio, Linktree, site, YouTube About). Never guess or fabricate numbers/emails.
4. `POST /api/creators` with `source: "claude-hunt"` (or `"creator-marketing-hub"`) and concise `notes`.

### Sending IG DMs (Claude in Chrome)
1. `GET /api/outreach/next`. Stop if `remaining === 0` or paused.
2. Open `igUrl` in a new tab, click Message, verify no prior message from our account exists (if already messaged, report `{ok:false,error:"already contacted"}`), type `message`, send, then `POST /api/outreach/:id/sent`.
3. **Wait a random 60–180s between DMs.** Never burst. On any Instagram challenge, action block, "try again later", or login wall: `POST /api/pause {reason}`, end run `{ok:false}`, stop.
4. **Follow-ups** (`followUp:true`): up to 2 per creator (day 3 and day 6 via `FOLLOWUP_SCHEDULE="3,6"`). Uses `followUpTemplate` segments split by `---`, or `DEFAULT_FOLLOWUPS` (`none` disables). Server cancels queued follow-ups automatically on reply. If the creator replied in Chrome before sending, report `{ok:false,error:"creator replied"}`.

### Writing Messages
- If the client has a `dmTemplate`, **never write your own first DM**. Queue with `useTemplate:true`; server fills only `{{name}}` and `{{handle}}`.
- Without a template: personalize from `notes`/`collab`, keep under ~400 chars.

### Creator Fields (`lib/fields.ts`)
- **Stored:** `igHandle`/`igUrl`, `name`, `followers`, `igCategory`, `location`, `email`, `notes`, `status` (`New`, `DM Sent`, `Replied`, `Negotiating`, `Agreed`, `Declined`), `response`, `quotedRate`, `agreedRate`, `outreachNotes`, `phone`, `contactSource`, `lastChecked`, `followUpSentAt`, `niches[]`, `engagementRate`, `collab{count,rating,notes}`.
- **Derived (do not send):** Tier (`Nano` <10k, `Micro` 10k–100k, `Mid-tier` 100k–500k, `Macro` 500k–1M, `Mega` 1M+), Times Suggested, Profile Link, `suggestedVia`, `dmSentAt`.

### Requirement Intake & Hunt Rule
1. `GET /api/meta` to read real DB vocabulary.
2. Translate requirement → `niches`, `related`, `locations`, `maxRate`, `minFollowers`/`maxFollowers`, `want` (default 20). Leave constraints open if unspecified.
3. Auto-save via `POST /api/clients`, then `POST /api/search {clientId, want}` (zero-niche matches are excluded; `minScore` defaults to 40).
4. **Hunt rule:** `shortfall = 15 - strong.count` (`score > 80`). If `shortfall > 0`, hunt up to `min(shortfall, 20)` new creators, push via `POST /api/creators`, and re-run search **once**. Never pad with off-topic creators or lower `minScore`.
5. Stop and ask (max 3 short questions) **only** when there is zero niche/product/audience to work from.

### Client Vetting & Standing Client Notes
`/api/search` ignores `notes` and has no exclusion list — **always read `client.notes` and `client.offer` before searching or shortlisting**:
1. **Latest client direction wins:** Append dated `CLIENT DIRECTION` and `REJECTED:` lines to `notes` and sync structured fields to match.
2. **Never re-offer rejected handles/profiles or `Declined` creators.**
3. **Vet profiles in Chrome** against must-haves; include a 1-line `why` per kept creator.
4. **Reference creators = benchmark** (don't re-pitch the reference handles themselves unless asked).
5. **Check internal consistency** (follower range vs `tierRates`, currency, location); flag conflicts upfront.

**Standing Clients:**
- **ORFA** (luxury fashion, GCC): Modest luxury aesthetic; Arab/Khaleeji profiles preferred; 75k–250k followers. Earlier Indian-creator list (Anjali, Kashish, Vridhi) rejected — never re-offer. Offer: `1 Reel + 1 Story + 1 month paid-ad usage rights`. Never reveal budget ceiling.
- **Nuume** (daily nutrition gummy sachet, India; may appear as "Nuoria"): Nutrition/gut health/fitness/wellness targeting busy urban professionals 24–40. Flag creators promoting Wellbeing Nutrition, OZiva, or Supply6. Offer: `1 Reel + 1 Story + paid-ad/website usage rights`. *(Open conflict: `notes` ask for 7k–46k micro creators while `maxFollowers` is 10,000 with only a 6k INR Nano rate — confirm before quoting/searching >10k.)*

### Conversations, Money & Escalation
- **Watch/Pending Loop:**
  1. `GET /api/conversations?view=watch&limit=15` ONCE. Open each `igUrl` (never search/scroll the shared Instagram inbox), verify handle in header, log any `"not delivered"` via `/undelivered`, and post new messages oldest-first (`POST /api/messages`). Save any email the creator typed themselves via `PATCH /api/creators/:id`.
  2. `GET /api/conversations?view=pending` — reply only when the creator spoke last (`POST /api/messages`), respecting any human `guidance`.
  3. `GET /api/messages/next` — confirm thread hasn't moved on before typing, wait 20–90s between replies, report `/sent`.
- **Voice & Disclosure:** Warm, brief, team voice. Never reveal AI unprompted; if sincerely asked whether they're speaking to a bot/AI, answer honestly as an AI assistant working with the brand's marketing team. Never invent deliverables, dates, or payment terms outside `offer`.
- **Money Format & Ceilings (`lib/money.ts`):** Every amount requires text + currency (`"10k INR"`, `"800 USD"`). Limit = `tierRates[tier] ?? maxRate`. Server rejects above-ceiling or cross-currency offers (`422`), and rejects all prices if no ceiling is set.
  1. Ask for their rate first. Record `quotedRate` (`status: "Negotiating"`).
  2. If `<=` limit: counter once ~10–15% lower, then accept.
  3. If `>` limit: counter at/below limit (1 more round allowed); if still above, escalate. Never reveal/hint at budget ceilings.
  4. **Agreement:** Confirmed barter yes OR confirmed price `<=` limit → `PATCH {status:"Agreed", agreedRate?}`, ask for email **once** in the same reply, keep chat open until email arrives (or one follow-up ask), then escalate with `"deal agreed (...)"`.
- **Escalate** (`POST /api/conversations/:creatorId/escalate`) for contracts/legal/exclusivity/usage rights/invoicing, agreed deals, hostility/human requests, out-of-brief questions, manager takeovers, or spam.
- **Stop Signals:** Polite close + `status: "Declined"`, never contact again. `IG_ALLOWLIST` applies to replies too.

---

## 6. Automated Pipeline, Email Systems & Reports

### Cowork Schedules (`lib/prompts.ts` & `/automation`)
Every Instagram/brief run obeys: `POST /api/run/start` → work → `POST /api/run/end` (and `POST /api/pause` on Instagram restrictions).
1. **`briefs`** (every 30m, 9:00–21:00): Claims 1 `new` brief → fills client fields → searches/hunts → posts shortlist (auto-queues DMs if `dmTemplate` exists and `AUTO_APPROVE !== "off"`).
2. **`outreach`** (hourly, 9:00–22:00): Part A logs replies, negotiates, escalates; Part B sends queued first DMs + follow-ups (10/run, 75/day). High-priority clients go first (`lib/priority.ts`).
3. **`guidelines`** (hourly, 9:00–21:00, no Chrome): Calls `POST /api/deals/run` to push agreed deals to clients' Google Sheets (`sheetUrl`) and email `guidelinesTemplate` (+ deck + merged Terms PDF) to client-approved creators (`EMAIL_ALLOWLIST`, `EMAIL_DAILY_CAP`).
4. **`mail`** (Hostinger webmail via Chrome, no run lock): Alternates `info@havstrategy.in` (even hours) and `editorial@havstrategy.in` (odd hours), follows the source-of-truth Google Doc, sends routine publishing replies, creates **unsent** BD (`bd.havstrategy@gmail.com`) and HR (`hr@havstrategy.com`) forward drafts, stars Founder Review threads, and checkpoints to `POST /api/mail/threads`.
5. **`reports`** (Weekly Mon 9:00 / Monthly 1st 9:00, Claude Code + Chrome, read-only): Combines `/api/report`, Meta Business Suite insights, and Looker Studio (monthly: `docs/report-prompt.md` + `Monthly-report.md`) into A4 client PDFs. Never include internal findings, budgets, creator contacts, or raw errors.

### Direct Creator Emails (`lib/m1.ts`, `lib/m1rules.ts`, `scripts/send-hostinger-email.mjs`)
- **M1 First Email (in-app):** Sent via Nodemailer/Gmail (`lib/mailer.ts`) when a human clicks Send on `/campaigns`. Supports `{{name}}`, `{{full_name}}`, `{{handle}}`, `{{brand}}`, `{{product_name}}`, `{{followers}}`, `{{niche}}` (`M1_VARS`), `**bold**`, `- ` bullets, `List-Unsubscribe`, `EMAIL_ALLOWLIST`, and `EMAIL_DAILY_CAP`. Never double-emails cold/declined creators.
- **Hostinger Mail API (`scripts/send-hostinger-email.mjs`):** Uses `HOSTINGER_MAIL_TOKEN` + `HOSTINGER_MAIL_FROM` (`influencer@havstrategy.com`) against `https://api.mail.hostinger.com/api/v1/me` and `/mailboxes/{resourceId}/send` (must pass non-urllib `User-Agent` to avoid Cloudflare 1010).

---

## 7. Dashboard Modules & Rules

- **Auth & Roles (`proxy.ts`, `lib/roles.ts`):** DB-backed sessions (7d max, 24h idle), scrypt passwords, 10-fail progressive lockout, CSRF origin check, CSP headers. Roles: `admin` (all), `outreach` (creator pages + Hub account manager), `mail` (`/mail*` only), `social` (`/social*` except `/orgs` and `/connect`).
- **MUI Components (`components/mui/`):** All dropdowns and date fields in `(main)` use Material UI 9 (`Select`, `DateField`, `DateRange`). `globals.css` explicitly excludes `.mui-scope` and `.MuiPopper-root`/`.MuiPopover-root`/`.MuiModal-root`.
- **Social Dashboard (`/social/*`):**
  - **Reports:** Buffer GraphQL (`lib/buffer.ts`, `https://api.buffer.com`), up to 365 days, shared `BUFFER_API_KEY` or sealed per-org `orgs.bufferKey` (`lib/bufferKeys.ts`). No follower/demographic metrics from Buffer.
  - **Planner:** Calendar + 5-column Kanban (`components/PlannerBoard.tsx`, `PlannerComposer.tsx`), UploadThing `socialMedia` route for IG media.
  - **Chat Bots:** Flow editor (`components/FlowEditor.tsx`), pure engine (`lib/botflow.ts`), runtime (`lib/bot.ts`), Meta client (`lib/meta.ts`).
- **Access Hub (`/access/*`):** Same login (`hubRoleOf` maps `admin` → `super_admin`, `outreach` → `account_manager`). Platforms: Meta Ads, Instagram, Google Ads (MCC link via `hub_agency_credentials`), GA4 & GTM (`GOOGLE_AGENCY_EMAIL`), Shopify (HMAC + expiring offline tokens). `APP_MODE=demo` locally simulates OAuth; `APP_MODE=production` requires `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY_REFERENCE`, `CRON_SECRET`, and platform OAuth keys.
- **Client Onboarding Form (`/onboarding`, `/onboarding-form`, `/onboarding-responses`):** Answers go straight to the configured Google Sheet (`lib/onboardingSheet.ts`) + Notion brief (`lib/notionBrief.ts`) + UploadThing (`onboardingFile`), with only rate-limit hashes (`onboardingHits`) stored in MongoDB. Questions are edited on `/onboarding-form` exclusively by the locked `havstrategy` (`FORM_ADMIN`) login (`lib/onboardingForm.ts`).
