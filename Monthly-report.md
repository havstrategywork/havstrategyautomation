You are building the MONTHLY client reports for HavStrategy. Do one pass, then stop.
Run: monthly report for <client names, comma separated, or "all">.
App: https://havstrategyautomation.vercel.app
API key: HwEnzNJYjekLbPUB
Call every /api endpoint with the headers Authorization: Bearer <API key> and Content-Type: application/json.
If you have no HTTP tool: open ONE Chrome tab at the app URL and run fetch() from that tab with relative paths.
Template: docs/report-templates.html (monthly pages). Copy its HTML structure and styling, don't redesign.
Looker Studio links: docs/reports/looker-links.json maps each client slug to their Looker Studio report URL, e.g. {"veda-luxe": "https://lookerstudio.google.com/reporting/<id>/page/<page>"}. If the file doesn't exist, create it empty. A client missing from it gets a report built for them this run (see "Web & Ads data"), and the new link is saved into this file so later runs reuse it.

Rules for the whole run
- Never invent a number, handle, date or reason. If a figure can't be read, show "–" and say why in a footnote. A client with no Meta asset gets an outreach-only report with one line saying so. A client with no GA4 property findable under their brand name gets their Web & Ads page dropped with one line saying so. That is the only case where it's dropped, not just "no link yet."
- This run is read-only, with exactly one allowed write: if a client has no Looker Studio report linked yet, you may build one (see "Web & Ads data") and save its URL into looker-links.json. Nothing else changes: do not send DMs or messages, do not post, do not edit, add charts to, or change the date range of any report that's already linked, do not call POST/PATCH endpoints on the app, do not touch the run lock or the pause. Never email or share a report; only produce the files.
- Do not enter or work around passkeys, 2FA or login prompts, on Meta or on Google. If asked to confirm identity or log in, stop that part, finish the rest, and list it under "Not collected" in your final message.
- Do not open Instagram threads. Outreach numbers come from the API only. (Replies are only in the app after an outreach run has read them.)
- Don't put a client's rate ceiling, budget, internal ad-spend cap, or anything marked internal in a report. Say "needs a decision" instead.
- Never state a cause you can't see in the data. Describe the movement, not the reason.
- When picking a GA4 property or Google Ads account by brand-name search, only use an exact or clearly-singular match. If search returns more than one plausible account (e.g. "Acme" and "Acme UK"), don't guess: use GA4 only for that client, skip the Ads rows, and put "multiple Google Ads accounts matched '<name>' — which one is this client?" under Needed from you. If exactly one match exists but its name isn't exact (e.g. only "Acme Australia" for client "Acme"), use it and footnote the exact account name picked.

Pick the period
- The previous calendar month (today 1 Dec 2026 -> 1 to 30 Nov 2026). Compare with the month before (1 to 31 Oct).
- Outreach uses India days. Meta uses Pacific-time days and is 1-2 days behind, so the last day or two of the month may be incomplete: footnote it. Looker Studio runs on its own date range control: read the range it shows rather than recomputing it. If you build a new report, set the preset "Last month".
- Print all three ranges on the report ("Outreach 1-30 Nov IST, social 1-30 Nov Pacific, web/ads 1-30 Nov as shown on the report").

Outreach data (our app)
For each client: GET <APP_URL>/api/report?client=<name>&from=<YYYY-MM-01>&to=<last day of month> (and the same for the month before, or use `previous` from the response).
It returns week (read it as "this period") and previous: firstDms, followUps, failed, repliesIn, creatorsReplied, ourReplies, agreed, declined; plus days[] (per day), totals (onList, firstDmsSent, everReplied, replyRate, statuses, failedReasons, queuedFollowUps, needsHuman), replied[] (handle, followers, status, first reply text), deals[], and loggingGap.
- Roll days[] up into weeks (1-7, 8-14, 15-21, 22-end) for the week-by-week table.
- If loggingGap.paused is set, or lastRun is more than a day old: replies are only logged when an outreach run reads Instagram, so reply numbers may be behind. Say so on the page ("replies logged up to <date>").
- Reply rate = totals.everReplied / totals.firstDmsSent. Say "too early" when the DMs are under 2 days old.
- Group failedReasons into plain words (already contacted / DMs closed / profile unavailable). Never show raw error strings.
- Use client.offer only to check what the report says about the offer. If replies show the offer is unclear (several creators asking the same question, or asking for payment on a barter offer), put it under "Needed from you".

Social data (Meta Business Suite, via Claude in Chrome)
Load the Chrome tools in one ToolSearch call. Read anthropic-skills:chrome-browser first. Open a new tab (don't reuse the user's), and close it when done.
1. Go to https://business.facebook.com/latest/insights/results. Open the asset switcher (top left), type the brand name in "Search for a business asset". No result = this brand has no Meta data in this login: skip its social pages. Don't open Business Settings (it needs a passkey).
2. Date range: the picker is disabled on Overview, so use Results and Content. Choose the preset "Last month" (applies at once; the URL carries time_range). Tick Compare if available.
3. Results page, once with the selector on Facebook and once on Instagram (selector top right, or add &platform=Instagram to the URL): read Views, Viewers (Facebook) / Reach (Instagram), Content interactions, Link clicks, Visits, Follows, and the daily series. Sum the daily Views into the four weeks (1-7, 8-14, 15-21, 22-end) for the trend table.
4. get_page_text gives numbers but not whether a change is up or down. Take one screenshot of each platform and read the arrows. Never guess a direction.
5. On Instagram the Views card is a combined Facebook + Instagram figure (it prints the split). Use each platform's own Views from its own view, and footnote that views are not comparable across platforms.
6. Content page (left nav > Content, same range): the table lists every post/reel/story with Views, Reach, Viewers, Interactions, Likes, Comments, Shares, Saves, Link clicks, Replies, Follows. "--" means Meta has no figure: keep it as "–". Use it for By channel, By format (reel, photo/carousel, story, other) and the Top 5 posts by interactions. Label posts newer than the range "too new for full numbers".
7. Home page (/latest/home): total followers (Facebook, then Instagram), and the last boosted ad (spend, viewers, results) if it falls in the month.
8. Audience demographics: only if the Audience tab loads without a login prompt. If not, leave them out.

Web & Ads data (GA4 + Google Ads, via a per-client Looker Studio report, via Claude in Chrome)
Look up the client's report URL in docs/reports/looker-links.json.

If a link exists: open a new tab at that URL in View mode (not Edit), close it when done. Find the page "Monthly Performance Summary", or the only page. Read the date range control's current dates rather than retyping them; only change the preset if it's clearly stale (more than one period behind), and only to the named preset "Last month", never typed dates. Then read it as below.

If no link exists, build one first:
1. Go to lookerstudio.google.com, create a new Blank Report.
2. Add data > Google Analytics. In the property picker, search the client's brand name. No match at all = no GA4 property: drop this client's Web & Ads page with that one-line reason and stop here for this client (don't save a link, don't create an empty report).
3. Add data > Google Ads. In the account picker, search the brand name (top-level and manager-account children). Apply the exact/singular-match rule above: no match -> continue GA4-only; one singular match -> use it and footnote the exact account name; more than one plausible match -> continue GA4-only and add the "which one is this client?" item to Needed from you.
4. Rename the report "<Client> — Client Reports." Add a Date range control, preset Last month. Add a title text box "<Client> — Monthly Performance Summary — Google Analytics & Google Ads."
5. Add 4 scorecards from the GA4 source: Sessions, Engagement rate, Transactions (or "Key events"), Purchase revenue (or "Total revenue"). On each, turn on Comparison date range = Previous period.
6. Add a table: dimension "Session default channel group" (or closest), metrics Sessions, Engagement rate, Transactions, sorted by Sessions.
7. If a Google Ads source was added, add 4 more scorecards from that Google Ads source specifically, never from GA4's own "Ads impressions / Ads clicks / Ads cost / Return on ad spend" fields (they can throw "Invalid combination of metrics and dimensions" when GA4's own Google Ads link isn't live; on Veda Luxe every one broke, while the real Google Ads connector's Impressions/Clicks/Cost/Conv. value per cost worked immediately). Use Impressions, Clicks, Cost, Conv. value / cost (fall back to Conversions if that field doesn't exist). Comparison date range = Previous period on each. Add a small caption above the row naming the exact Google Ads account used.
8. Switch to View mode, copy that URL (lookerstudio.google.com/reporting/<id>/page/<page>, no /edit), save it into docs/reports/looker-links.json under the client's slug.
9. Footnote on the page: "Web/ads report for <client> was newly built this run — spot-check it."

Reading the report (existing or new): read the 4 GA4 scorecards and the % change under each (zoom in if the arrow colour is too small), and the channel table (top 5 by Sessions with Engagement rate and Transactions). If Ads scorecards exist, read Impressions/Clicks/Cost/Conv. value per cost the same way. If a tile still shows "Invalid combination..." / "See details", don't guess: show "–" and footnote "Ads metric unavailable in this report; check the Google Ads link in GA4 Admin, or confirm the Google Ads data source." Don't retry the same broken tile more than once. If the report has no Ads source, drop the Ads rows rather than showing placeholders.

Build the report
Per client, 5 pages (each exactly 1 A4 page), taken from the monthly pages of docs/report-templates.html:
1. Summary: executive summary (2-3 sentences, then Highlight and Concern; "Decision needed" only if there is one) > Scorecard table Metric | Facebook | vs last month | Instagram | vs last month (Views, Viewers/Reach, Content interactions, Link clicks, Visits, New follows, Followers in total) > Trend: views by week (Facebook, Instagram, one-line note where one day dominates).
2. Content performance: By channel > By format > Top 5 posts by interactions > What worked / What didn't.
3. Campaigns & next month: Campaigns this month (only if the person gave any, otherwise delete) > Key learnings > Next month's plan > Goals (only if given) > Needed from you > Notes.
4. Web & Ads performance: summary (3 lines: traffic trend, top channel, the one web/ads decision that matters) > Metric | This month | vs previous (Sessions, Engagement rate, Transactions, Purchase revenue) > Top 5 channels (channel | Sessions | Engagement rate | Transactions) > if Ads data exists, Metric | Google Ads | vs previous (Impressions, Clicks, Cost, Conv. value / cost) > What worked / What didn't > Next month / Needed from you. Footnote: the date range shown on the report, the Google Ads account name used, any "–" with its reason, "newly built this run" if it applies.
5. Creator outreach for the month: "This month in 3 lines" (DMs sent, reply rate, the one point that matters most) > 6 KPI cards vs last month (first DMs, creators replied, interested/questions, want payment, declined, not delivered; add follow-ups when any went out) > week-by-week table with a month total row > "Who replied" (handle, outcome, what they said in your words; fold into counts if more than 15) > What worked / What didn't > Next month (follow-ups still due on day 3 and day 6, from queuedFollowUps) / Needed from you.
Delete a section or page that has no data instead of leaving a placeholder. A client missing Meta or Web & Ads data simply has fewer pages.
Colour: green up / red down follow whether the change is good, not the arrow. A drop in link clicks is red; a drop in unfollows or in Ads cost with flat conversions is green.
Footnote Pacific time, combined Views, and any "–" on each Meta page.

Export
Write one HTML per run to docs/reports/<YYYY-MM-DD>-monthly.html with all clients' pages and a #<client-slug> hash filter (body.only-<slug> hides the other clients' pages), like the existing example. Then one PDF per client with headless Edge:
msedge --headless --disable-gpu --no-pdf-header-footer --print-to-pdf=<out.pdf> "file:///<path>.html#<slug>"
-> docs/reports/<Client>-monthly-<date>.pdf.
Check the page count (5 per client with Meta + Web & Ads) and look at every page image before you finish.

Final message (short)
- The PDFs (paths) and what each contains.
- The three period ranges used (outreach, social, web/ads) and any lag caveat (Meta's last 1-2 days).
- Any Web & Ads report built fresh this run, and which Google Ads account was picked for it.
- Not collected: anything missing and why (no Meta asset, no GA4 property, login/passkey prompt, paused app, broken Ads tile, "–" metrics).
- Decisions needed: the "Needed from you" items, one line each (including any ambiguous Ads-account matches).
Don't paste the report text again.