// M1 = the first email to a creator, sent straight from the server (nodemailer/Gmail) when a human clicks Send on a campaign's page.
// Same safety rails as the other emails in deals.ts: EMAIL_ALLOWLIST (test mode), EMAIL_DAILY_CAP, and the creator is claimed before sending so a double click can't mail twice.
import { ObjectId } from "mongodb";
import { logEvent } from "./logs";
import { mailer } from "./mailer";
import { db, sentToday } from "./db";
import { emailAllowed, splitSubject } from "./dealrules";
import { checkM1, isEngaged, m1Vars, toHtml, toText } from "./m1rules";
import { notify } from "./notify";
import { firstName, render } from "./template";

export async function sendM1(briefId: ObjectId, picked: ObjectId[], product: string) {
  const { briefs, clients, creators, outreach } = await db();
  const b = await briefs.findOne({ _id: briefId });
  const cl = b?.clientId ? await clients.findOne({ _id: b.clientId }) : null;
  if (!b || !cl) throw new Error("campaign not found");
  const tpl = cl.m1Template?.trim();
  if (!tpl) throw new Error("save the M1 message first");
  if (!b.products.some((p) => p.name === product)) throw new Error("pick a product"); // {{product_name}} is never left empty
  checkM1(tpl);
  const { user, mail } = mailer();
  const cap = Number(process.env.EMAIL_DAILY_CAP ?? 100);
  const onList = new Set(b.shortlist.map((s) => String(s.creatorId)));
  const res = { sent: 0, skipped: [] as string[], blocked: 0, failed: 0, capped: false };
  const done: string[] = [];
  for (const id of picked) {
    const c = onList.has(String(id)) ? await creators.findOne({ _id: id }) : null;
    if (!c) continue;
    const tag = c.igHandle ? `@${c.igHandle}` : c.name;
    if (!c.email || !c.igHandle) { res.skipped.push(`${tag} (no email or handle)`); continue; }
    // never double-contact: anyone we already emailed or DM'd (any client) is skipped, as are Declined creators
    // (a creator who already replied may still be emailed: the DM guard is for cold, unanswered contacts)
    if (c.status === "Declined" || c.m1EmailAt || (!isEngaged(c.status) && await outreach.findOne({ creatorId: id, kind: { $ne: "followup" }, status: { $in: ["queued", "sent"] } }))) { res.skipped.push(`${tag} (already contacted)`); continue; }
    if (!emailAllowed(c.email, process.env.EMAIL_ALLOWLIST)) { res.blocked++; continue; }
    if ((await sentToday("email")) >= cap) { res.capped = true; break; }
    if (!(await creators.findOneAndUpdate({ _id: id, m1EmailAt: { $exists: false } }, { $set: { m1EmailAt: new Date() } }))) continue; // claimed by a double click
    const { subject, body } = splitSubject(render(tpl, m1Vars(c, cl.name, product)));
    try {
      // a named sender and an unsubscribe address are what Gmail looks for in first-contact mail
      await mail.sendMail({ from: { name: `Team ${cl.name}`, address: user }, replyTo: user, to: c.email, subject, text: toText(body), html: toHtml(body), headers: { "List-Unsubscribe": `<mailto:${user}?subject=unsubscribe>` } });
      await outreach.insertOne({ creatorId: id, clientId: cl._id, channel: "email", kind: "first", greet: firstName(c.name), subject, message: body, status: "sent", createdAt: new Date(), sentAt: new Date() });
      await creators.updateOne({ _id: id }, { $addToSet: { suggestedVia: cl._id! } });
      done.push(String(id)); res.sent++;
      await logEvent({ kind: "email", method: "SMTP", path: "M1", status: 200, note: `M1 sent to ${tag} (${cl.name})` });
    } catch (e) {
      await logEvent({ kind: "email", method: "SMTP", path: "M1", status: 500, note: `M1 to ${tag} failed: ${(e as Error).message.slice(0, 150)}` });
      await creators.updateOne({ _id: id }, { $unset: { m1EmailAt: "" } }); // release the claim so it can be retried
      await outreach.insertOne({ creatorId: id, clientId: cl._id, channel: "email", kind: "first", subject, message: body, status: "failed", error: (e as Error).message.slice(0, 200), createdAt: new Date() });
      res.failed++;
    }
  }
  if (done.length) await briefs.updateOne({ _id: briefId }, { $set: { shortlist: b.shortlist.map((s) => (done.includes(String(s.creatorId)) ? { ...s, decision: "approved" as const } : s)), updatedAt: new Date() } });
  if (res.sent) await notify(`M1 emailed: ${cl.name}`, `${res.sent} sent${res.failed ? `, ${res.failed} failed` : ""}.`);
  return res;
}
