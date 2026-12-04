# About Havstrategy Automation

Welcome to the **Havstrategy Automation** codebase! This document is a complete Knowledge Transfer (KT) guide designed to help a new intern understand what the platform does, how the pieces fit together, how to run it locally, and how to work safely without breaking production data or sending accidental messages.

---

## 1. What This Project Is

Havstrategy Automation is an internal **full-stack agency operations platform** built with **Next.js (App Router)** and **MongoDB**. It powers five connected workflows in one app with a single login:

1. **Influencer Outreach & Campaign Management** (`/`, `/campaigns`, `/creators`, `/clients`, `/outreach`, `/inbox`, `/report`)
   - Stores creator profiles, client briefs, campaign priorities (`high` / `normal` / `low`), Instagram DM queues, follow-ups, reply threads, and deal review batches.
   - Coordinates **Claude Code + Claude in Chrome** (running externally via scheduled Cowork prompts) to hunt creators, send Instagram DMs, sync replies, negotiate within tier budgets, and escalate deals.
   - Sends **M1** first-contact emails, **guidelines** emails, **script reminders**, and **deadline reminders** directly from the server via Nodemailer/Gmail, plus bulk barter outreach via **Hostinger Agentic Mail** (`scripts/send-hostinger-email.mjs`).
2. **Email Agent Dashboard** (`/mail`, `/mail/report`)
   - Tracks Hostinger webmail outreach/negotiation threads for `info@havstrategy.in` and `editorial@havstrategy.in` (`negotiating`, `follow_up`, `closed`, `founder_review`, `awaiting_sender`, `draft`, `forward_draft`, `no_action`, `lost`).
3. **Social Media Team Suite** (`/social`, `/social/reports`, `/social/planner`, `/social/bots`, `/social/orgs`)
   - **Reports**: Live analytics per client org pulled from **Buffer's GraphQL API** (supporting shared or per-client sealed Buffer API keys).
   - **Planner**: Month **Calendar** and drag-and-drop **Kanban** board synced with Buffer (`createPost`, `editPost`, `deletePost`) using UploadThing for media.
   - **Instagram Chat Bots**: Visual drag-and-drop flow builder (`components/FlowEditor.tsx`) connected via Meta Unified Login OAuth (`/api/meta/callback`, `/api/meta/webhook`).
4. **Client Onboarding Form & Editor** (`/onboarding`, `/onboarding-form`, `/onboarding-responses`)
   - Public multi-step intake form (`/onboarding`) with autosave in `localStorage`, file uploads via **UploadThing**, per-IP rate limiting in MongoDB, row export to **Google Sheets**, and brief creation in **Notion**.
   - Live question editor (`/onboarding-form`), locked exclusively to the `havstrategy` admin account.
5. **Access Hub** (`/access/*`, `/access/onboard/[token]`)
   - Self-serve client OAuth onboarding portal where agency clients grant access to **Meta Ads**, **Instagram**, **Google Ads** (MCC link), **Google Analytics 4**, **Google Tag Manager**, and **Shopify** via tokenized public links.

---

## 2. How the System Fits Together (Mental Model)

A critical thing to understand on Day 1: **there is no Anthropic API key inside this Next.js app.**

- **The Next.js App** is the **database, dashboard UI, rules engine, and REST API**. It enforces budgets, daily caps, allowlists, role-based access, and run locks.
- **Claude Code / Claude in Chrome** acts as the **external browser worker**. Scheduled Cowork tasks (whose prompts live in `lib/prompts.ts` and appear on `/automation`) call the app's `/api/*` endpoints with `Authorization: Bearer <API_KEY>` while driving Chrome for Instagram, Meta Business Suite, Looker Studio, and Hostinger webmail.

```mermaid
flowchart LR
  User["Agency Team / Intern\n(Browser Dashboard)"] --> NextApp["Next.js 16 App\n(UI + Server Actions + /api/*)"]
  Claude["Claude Code + Chrome\n(Cowork Scheduled Workers)"] -->|"Bearer API_KEY"| NextApp
  Public["Clients\n(/onboarding & /access/onboard)"] --> NextApp

  NextApp --> Mongo["MongoDB\n(Core + hub_* collections)"]
  NextApp --> Mail["Gmail SMTP / Hostinger Mail API"]
  NextApp --> Google["Google Sheets & Docs API\n+ Notion API"]
  NextApp --> BufferMeta["Buffer GraphQL API\n+ Meta Graph / Webhooks"]
  NextApp --> UT["UploadThing\n(File & Media Storage)"]

  Claude -->|"Drives Chrome"| IG["Instagram / Meta Suite / Hostinger Webmail"]
```

---

## 3. Prerequisites & Local Setup

### Prerequisites
- **Node.js 22+** (must support `node --env-file=.env.local --experimental-strip-types`, which is used by `npm test` and `scripts/*.mjs`)
- **npm** (comes with Node)
- **MongoDB** (either a local MongoDB instance via Docker/`docker-compose.yml` or a MongoDB Atlas connection string)
- **Git**

### Step 1: Install Dependencies
```powershell
git clone https://github.com/havstrategywork/havstrategyautomation.git
cd havstrategyautomation
npm install
```

### Step 2: Configure Environment Variables (`.env.local`)
Copy `.env.example` to `.env.local` and fill in your local values:

```powershell
Copy-Item .env.example .env.local
```

**Minimum required to boot locally:**
- `MONGODB_URI`: e.g. `mongodb://localhost:27017/havstrategy` (or standard `mongodb://` Atlas string; note `.env.local` comments if your PC DNS blocks `mongodb+srv://`).
- `API_KEY`: any secret string of **8+ characters** (used for Bearer auth on `/api/*` and fallback encryption).
- `APP_MODE=demo`: keep this set to `demo` locally so Access Hub OAuth flows use simulated screens instead of needing live Meta/Google/Shopify OAuth credentials.

**Critical Intern Safety Rails (DO NOT REMOVE during testing):**
- `IG_ALLOWLIST=_akshitmahajan` — When set, the server refuses to deliver queued Instagram DMs or replies to any handle not on this comma-separated list.
- `EMAIL_ALLOWLIST=none` — When set to `none` (or your own email), server-sent emails (M1, guidelines, script/deadline reminders) are blocked from reaching real creators.

**Optional integration keys** (only needed if testing those specific features):
- **Gmail SMTP** (`GMAIL_USER`, `GMAIL_APP_PASSWORD`) — M1 & guidelines emails via `lib/mailer.ts`
- **Hostinger Mail API** (`HOSTINGER_MAIL_TOKEN`, `HOSTINGER_MAIL_FROM`, `HOSTINGER_MAIL_DISPLAY_NAME`) — `scripts/send-hostinger-email.mjs`
- **Google Service Account** (`GOOGLE_SA_JSON`, single-line JSON) — Onboarding Sheet, client review Sheets, Terms PDF merge via Docs API
- **Notion** (`NOTION_API_KEY`, `NOTION_PARENT_PAGE_ID`) — Auto-generated onboarding brief pages
- **Buffer** (`BUFFER_API_KEY`, `SECRETS_KEY`) — `/social/reports` and `/social/planner`
- **Meta Chat Bots** (`META_APP_ID`, `META_APP_SECRET`, `META_CONFIG_ID`, `META_VERIFY_TOKEN`)
- **UploadThing** (`UPLOADTHING_TOKEN`) — File uploads on `/onboarding`, `/campaigns`, and `/social/planner`
- **Notifications** (`NOTIFY_URL`) — ntfy topic, Discord webhook, or Slack webhook
- **Access Hub Production** (`SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY_REFERENCE`, `CRON_SECRET`, Google/Meta/Shopify keys)

### Step 3: Create Your First Admin Login
The dashboard requires a DB-backed login (`proxy.ts`). Create your local admin account using `scripts/set-user.mjs` (use a password of at least 10 characters):

**PowerShell:**
```powershell
$env:HAV_PW = "your-long-passphrase-here"
node --env-file=.env.local --experimental-strip-types scripts/set-user.mjs admin
```

**macOS / Linux (bash/zsh):**
```bash
HAV_PW='your-long-passphrase-here' node --env-file=.env.local --experimental-strip-types scripts/set-user.mjs admin
```

*(Note: To test editing the public onboarding form at `/onboarding-form`, create the protected `havstrategy` user — see Section 4.)*

### Step 4: Start the Dev Server & Seed Demo Data
```powershell
npm run dev
```
Open `http://localhost:3000/login` and sign in.

With `npm run dev` running, you can optionally populate demo clients and creators (all fake `@example.com` / `demo_*` handles):
```powershell
npm run seed
```

To test the Instagram Chat Bot flow editor without a real Meta app:
```powershell
node --env-file=.env.local --experimental-strip-types scripts/test-connection.mjs "FitFuel (protein snacks)"
```

### Step 5: Verify Code Changes
Before committing or pushing any change, always run TypeScript checking and the unit test suite:

**PowerShell:**
```powershell
npx tsc --noEmit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm test
```

**Bash:**
```bash
npx tsc --noEmit && npm test
```

---

## 4. User Roles & Permissions (`lib/roles.ts`)

Every login in the `users` collection has one `role` (`admin` | `outreach` | `mail` | `social`). `proxy.ts` enforces access on every non-public route:

| Role | Dashboard Access | Access Hub (`/access/*`) | Special Restrictions |
|---|---|---|---|
| **`admin`** | Full access to all pages | `super_admin` | Cannot edit `/onboarding-form` unless username/email is `havstrategy` |
| **`outreach`** | Overview, Creators, Clients, Outreach, Inbox, Campaigns, Daily Report | `account_manager` | Blocked from `/users`, `/automation`, `/settings`, `/logs`, `/onboarding-responses`, `/onboarding-form`, `/mail/*`, `/social/*` |
| **`mail`** | `/mail` and `/mail/report` only | No access | Redirected to `/mail` for any other route; never receives `API_KEY` in `BriefChat` |
| **`social`** | `/social`, `/social/reports`, `/social/planner`, `/social/bots` | No access | Blocked from `/social/orgs` and `/social/connect` (admin-only); redirected to `/social/reports` |
| **`havstrategy` (`FORM_ADMIN`)** | Same as `admin` + `/onboarding-form` | `super_admin` | Protected account: cannot be deleted or have its role changed from the UI; only it can change its own password |

---

## 5. Page-by-Page Walkthrough

### Main Dashboard (`app/(main)/*`)
- **Overview**
  - `/` — Main agency KPI dashboard, funnel drill-downs (`QuickStats`), worker heartbeat & pause switch.
  - `/campaigns` & `/campaigns/[id]` — Manage campaign briefs, shortlist approvals, client review sheets/exports, **M1 first-email sender**, **Guidelines + Terms PDF sender**, script reminders, and deadline reminders.
  - `/inbox` — Review creator Instagram DM threads, escalations (`needsHuman`), and type `guidance` for Claude to follow on the next run.
  - `/report` — Daily outreach activity report.
- **Data**
  - `/creators` & `/creators/[id]` — Master creator directory with **Smart Query Search** (`lib/creatorQuery.ts`: supports multi-field keywords, follower bounds like `10k-50k`, tiers like `micro`, engagement like `>3%`, budget like `under 15k INR`, flags like `with email` / `not contacted`, negations like `-declined`, **Shuffle** random sampling, and filtered CSV export via `/creators/export`). Also supports CSV import and manual creator edits.
  - `/clients` — Saved client profiles, niches, follower ranges, `tierRates`/`maxRate` ceilings, message templates, and priority (`high`/`normal`/`low`).
  - `/outreach` — Queue and audit Instagram DM and email outreach logs.
  - `/onboarding-responses` — View onboarding form Notion brief sync status (plus link to open `/onboarding` or `/onboarding-form`).
  - `/onboarding-form` — Live editor for the public onboarding questionnaire (`FORM_ADMIN` `havstrategy` only).
- **Social**
  - `/social` — Social team overview across client orgs.
  - `/social/reports` & `/social/reports/export` — Buffer-powered cross-channel performance reports, CSV export, and print-to-PDF.
  - `/social/planner` — Month Calendar + 5-column Kanban (`Drafts`, `Needs approval`, `Scheduled`, `Sent`, `Failed`) + `New post` drawer (`PlannerComposer`) backed by Buffer.
  - `/social/bots` & `/social/bots/[id]` — Drag-and-drop Instagram DM automation flow builder (`FlowEditor`).
  - `/social/orgs` — Admin-only: manage client organizations, Meta Instagram bot connections, and per-client Buffer API keys/channels.
- **Email**
  - `/mail` & `/mail/report` — Email agent dashboard and daily summary for `info@havstrategy.in` & `editorial@havstrategy.in`.
- **System**
  - `/automation` — Copy-ready Cowork prompts (`briefs`, `outreach`, `guidelines`, `mail`, `reports`) with `APP_URL` and `API_KEY` pre-filled, setup checklist, and test notification trigger.
  - `/users` — Admin user management.
  - `/settings` — Configure Google Sheet link for onboarding answers, Notion parent page for onboarding briefs, and system settings.
  - `/logs` — Live viewer of API calls and server-sent emails (`local` vs `deployed`, 30-day retention).

### Access Hub (`app/(hub)/access/*`)
- `/access` — Hub overview KPIs.
- `/access/clients`, `/access/clients/new`, `/access/clients/[clientId]` — Manage Hub clients, send/regenerate/remind/revoke onboarding links, verify connection access.
- `/access/onboarding` — Track client onboarding invitation statuses.
- `/access/integrations` — Configure agency-level connections (e.g., Google Ads MCC connection).
- `/access/management`, `/access/notifications`, `/access/activity-logs`, `/access/team`, `/access/settings` — Access control, alerts, audit trail, team logins, and Hub settings.

### Public Routes (No Login Required)
- `/login` — Dashboard sign-in.
- `/onboarding` — Public client onboarding intake form (`OnboardingForm`).
- `/access/onboard/[token]` — Public client OAuth authorization link (plus `/access/privacy`, `/access/terms`, `/access/security`, `/access/contact`, `/access/data-deletion`).

---

## 6. Key Business Workflows

1. **Influencer Campaign Lifecycle**
   - Team submits a **New brief** via `BriefChat` -> creates/updates `clients` and a `new` brief in `briefs`.
   - **Briefs worker** claims the brief, runs `/api/search` (and hunts via Meta Creator Marketing Hub / web if strong matches < 15), and posts a shortlist. If `dmTemplate` exists and `AUTO_APPROVE != off`, DMs queue immediately; otherwise a human approves on `/campaigns`.
   - **Outreach worker** first reads watched IG chats (`view=watch`), logs new messages, negotiates within `tierRates`/`maxRate` (`view=pending`), captures emails, and escalates agreed deals -> then sends queued DMs and day 3 / day 6 follow-ups (capped at `IG_DAILY_CAP`, default 75/day).
   - **Direct M1 Email** (`lib/m1.ts`): From `/campaigns`, a human can select shortlisted creators with an email and click Send to send the client's `m1Template` via Gmail SMTP.
   - **Client Review & Guidelines**: Agreed creators are pushed to the client's review Google Sheet (or downloaded as `.xlsx`), reviewed by the client, re-uploaded as `.xlsx`/`.csv`, and emailed `guidelinesTemplate` + optional static deck PDF/PPTX + personalized Terms PDF (merged via Google Docs API).
2. **Client Onboarding Form (`/onboarding`)**
   - Visitors select services (`social`, `creator`, `google`, `meta`, `seo`) and answer dynamic steps loaded from `onboardingForm` (or `DEFAULT_STEPS` in `lib/onboarding.ts`).
   - Uploaded files go straight from the browser to UploadThing (`onboardingFile`), and the form stores only their URLs.
   - On submit (`POST /api/onboarding`), answers are validated, rate-limited (5/hour per hashed IP), written to the configured **Google Sheet**, and asynchronously turned into a **Notion** brief + team notification.
3. **Weekly & Monthly Client Reports**
   - Run via Claude Code + Chrome using card #5 on `/automation` (templates/instructions in `lib/prompts.ts`, `docs/report-prompt.md`, and `Monthly-report.md`).
   - Combines `/api/report` outreach numbers (IST) with Meta Business Suite insights (Pacific time) and Looker Studio (GA4 + Google Ads for monthly reports), exporting client-facing A4 PDFs via headless Edge/Chrome.

---

## 7. Repository Directory Map

```text
├── app/
│   ├── (main)/           # Main dashboard pages & plain CSS (globals.css)
│   ├── (hub)/access/     # Access Hub pages & Tailwind CSS (hub.css)
│   └── api/              # REST API routes (Bearer API_KEY, session, webhooks, public onboarding)
├── components/           # Shared React client components (OnboardingForm, PlannerComposer, FlowEditor, BriefChat, etc.)
│   ├── access/           # Access Hub UI components
│   └── mui/              # Material UI wrappers (Select, DateField, Providers)
├── lib/                  # Core server & pure logic modules + *.test.ts unit tests
│   └── access/           # Access Hub DB queries, OAuth adapters, crypto, validation
├── scripts/              # CLI utilities (seed, set-user, test-connection, add-connection, send-hostinger-email)
├── docs/                 # Report HTML/PDF templates and report prompts
├── prompts/              # Standalone task prompts (e.g., search-veda-luxe.md)
├── briefs/               # Client brief markdown files
├── AGENTS.md             # Next.js 16 breaking-changes rule (read local next docs before coding)
├── CLAUDE.md             # Full engineering & automation playbook
└── ABOUT.md              # This onboarding & KT guide
```

---

## 8. Helper Scripts Reference

All TypeScript/ESM scripts run from the project root with `--env-file=.env.local`:

| Script | Purpose | Example Command |
|---|---|---|
| `scripts/seed.mjs` | Seed demo clients & creators (needs `npm run dev` running) | `npm run seed` |
| `scripts/set-user.mjs` | Create/reset a dashboard login, clear lockouts, end sessions | `$env:HAV_PW="passphrase123"; node --env-file=.env.local --experimental-strip-types scripts/set-user.mjs <user>` |
| `scripts/test-connection.mjs` | Add/remove a fake `test:true` IG bot connection + 3 demo flows | `node --env-file=.env.local --experimental-strip-types scripts/test-connection.mjs "Org Name"` |
| `scripts/add-connection.mjs` | Manually connect a real Meta IG token to an org | `$env:IG_TOKEN="EAA..."; node --env-file=.env.local --experimental-strip-types scripts/add-connection.mjs "Org" <igId> <handle>` |
| `scripts/send-hostinger-email.mjs` | Bulk send creator barter emails via Hostinger Mail API (dry-run by default; pass `--send` to deliver) | `node --env-file=.env.local --experimental-strip-types scripts/send-hostinger-email.mjs --input scripts/veda-luxe-recipients.csv` |

---

## 9. Intern Rules & Common Pitfalls

1. **Read Next.js Local Docs First (`AGENTS.md`)**: This project runs **Next.js 16** (`next: ^16.4.6`) and **React 19**. Before editing Next.js routing/caching/middleware (`proxy.ts`) code, check `node_modules/next/dist/docs/`.
2. **Never Use Native `<select>` or `<input type="date">`**: Always use `components/mui/Select.tsx` and `components/mui/DateField.tsx` in the main dashboard.
3. **Keep CSS Isolated**: `app/(main)` uses plain CSS (`app/(main)/globals.css` and `components/onboarding.css`), while `app/(hub)/access` uses Tailwind (`app/(hub)/access/hub.css`). Never mix Tailwind classes into `(main)` or `(main)` global styles into `.mui-scope`.
4. **Never Bypass Safety Rails**: Keep `IG_ALLOWLIST` and `EMAIL_ALLOWLIST` set in `.env.local` whenever testing locally. Never test `send-hostinger-email.mjs --send` against real creator emails without explicit approval.
5. **PowerShell Syntax on Windows**: Windows PowerShell 5.1 does **not** support `&&` or `||` — use `;` and check `$LASTEXITCODE`.
6. **Never Commit Secrets**: `.env.local`, `scripts/hostinger-send.log`, and working `.txt` notes are gitignored — verify with `git status` before every commit.
