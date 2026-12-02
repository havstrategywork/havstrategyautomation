// Server call log. Every worker API call (and each email the server sends) becomes one row in the `logs` collection, tagged with where it ran:
// "local" (npm run dev on a laptop) or "deployed" (Vercel). Both write to the same MongoDB, so the /logs page can show either side. Rows expire after 30 days.
// Never stored: request bodies, the Authorization header, or email addresses (an email is logged by handle only).
import { after } from "next/server";
import { db } from "./db";

export const LOG_ENV: "local" | "deployed" = process.env.VERCEL ? "deployed" : "local";

export type LogInput = { kind: "api" | "email"; method?: string; path?: string; query?: string; status?: number; ms?: number; note?: string; ua?: string };

/** Fire-and-forget: a logging failure must never break the call it describes. */
export async function logEvent(e: LogInput) {
  try { await (await db()).logs.insertOne({ at: new Date(), env: LOG_ENV, ...e }); } catch { /* ignore */ }
}
const later = (e: LogInput) => { try { after(() => logEvent(e)); } catch { void logEvent(e); } }; // after() keeps the write alive on Vercel; outside a request it falls back

/** Wrap a route handler: `export const GET = logged(async function GET(req) {...})`. Keeps the handler's own argument types (e.g. { params }). */
export const logged = <A extends unknown[]>(h: (req: Request, ...a: A) => Promise<Response>) => async (req: Request, ...a: A): Promise<Response> => {
  const t = Date.now(), u = new URL(req.url);
  const base = { kind: "api" as const, method: req.method, path: u.pathname, query: u.search.slice(1, 200) || undefined, ua: (req.headers.get("user-agent") ?? "").slice(0, 80) || undefined };
  try {
    const res = await h(req, ...a);
    const note = res.status >= 400 ? String((await res.clone().json().catch(() => null))?.error ?? "").slice(0, 200) || undefined : undefined;
    later({ ...base, status: res.status, ms: Date.now() - t, note });
    return res;
  } catch (e) {
    later({ ...base, status: 500, ms: Date.now() - t, note: (e as Error).message.slice(0, 200) });
    throw e;
  }
};
