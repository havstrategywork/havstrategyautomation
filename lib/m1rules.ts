// Pure M1 (first email) rules: placeholders, validation, plain-text/HTML. No database, so it can be tested alone.
import { firstName, render } from "./template.ts";

/** Placeholders an M1 can use. */
export const M1_VARS = ["name", "full_name", "handle", "brand", "product_name", "followers", "niche"] as const;
const SAMPLE = Object.fromEntries(M1_VARS.map((k) => [k, "x"]));

/** {{name}} = first name, {{handle}} = handle WITHOUT the @ (write "@{{handle}}" in the text). */
export const m1Vars = (c: { name: string; igHandle?: string; followers?: number; niches?: string[] }, brand: string, product: string) => ({
  name: firstName(c.name), full_name: c.name.trim(), handle: c.igHandle ?? "", brand, product_name: product,
  followers: c.followers ? c.followers.toLocaleString("en-US") : "", niche: c.niches?.[0] ?? "",
});

/** Creators who have answered us. An earlier DM does not block emailing THEM (the "already contacted" guard is for cold, unanswered contacts). */
export const isEngaged = (status?: string) => ["Replied", "Negotiating", "Agreed"].includes(status ?? "");

/** Throws a readable error if the template can't be sent: unknown placeholder, or no "Subject: ..." first line. */
export function checkM1(tpl: string) {
  if (!/^\s*Subject:[ \t]*\S/i.test(tpl)) throw new Error("the first line must be Subject: your subject");
  try { render(tpl, SAMPLE); } catch (e) { throw new Error(`${(e as Error).message}. Usable: ${M1_VARS.map((k) => `{{${k}}}`).join(" ")}`); }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** The message is written with **bold** and "- " bullets (indent = sub-bullet); Gmail gets real HTML, the plain-text part loses the asterisks. */
export const toHtml = (s: string) => esc(s.replace(/\r/g, ""))
  .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
  .replace(/^( *)- /gm, (_, sp: string) => "&nbsp;".repeat(sp.length * 2) + "• ")
  .replace(/\n/g, "<br>");
export const toText = (s: string) => s.replace(/\r/g, "").replace(/\*\*/g, "");
