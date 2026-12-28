// Dashboard roles. Pure (no imports) so the proxy, the layout, the pages and the tests share one rule.
// admin = everything (a user with no role saved is admin: the logins that existed before roles). outreach = the creator pages.
// mail = the Email dashboard only. social = the social-media team: /social/* only (reports, chat bots), no org management.
export const ROLES = ["admin", "outreach", "mail", "social", "team"] as const;
export type Role = (typeof ROLES)[number];
export const roleOf = (r?: string): Role => (ROLES as readonly string[]).includes(r ?? "") ? (r as Role) : "admin";

const under = (p: string, base: string) => p === base || p.startsWith(`${base}/`);
const ADMIN_ONLY = ["/users", "/teams", "/automation", "/social/orgs", "/social/connect", "/onboarding-responses", "/onboarding-form", "/settings", "/logs", "/competitors"];

// The onboarding form's questions are editable by ONE login only (not every admin). It is reached from the "Admin" tab on the public form.
export const FORM_ADMIN = "havstrategy"; // the team's one login
export const FORM_EDITOR = "/onboarding-form";
export const isFormAdminAccount = (u: { username: string; email?: string | null }) => u.username === FORM_ADMIN || u.email === FORM_ADMIN;
export const isFormAdmin = (u: { username: string; email?: string | null; role: Role }) => u.role === "admin" && isFormAdminAccount(u);
// That account is locked against other admins, or "only this login edits the form" would be one password reset away from untrue: nobody can delete it or
// change its role in the app, and only the account itself can change its password. (scripts/set-user.mjs, which needs the database credentials, still can.)
export const FORM_ADMIN_LOCKED = `${FORM_ADMIN} is a protected account: it can't be deleted or given another role, and only that account can change its password.`;
/** Where a sign-in may send someone besides their home page. A fixed list, so `?next=` can never be used to redirect elsewhere. */
export const safeNext = (next: unknown) => (next === FORM_EDITOR ? FORM_EDITOR : null);

/** May this role open this dashboard path? (/login/* is always allowed: logout must work for everyone.) */
export function canView(role: Role, p: string) {
  if (under(p, "/login")) return true;
  if (role === "admin") return true;
  if (ADMIN_ONLY.some((b) => under(p, b))) return false;
  if (under(p, "/my-team")) return true; // any signed-in user belonging to a team can view their team's assigned submissions
  if (role === "team") return false;
  if (role === "mail") return under(p, "/mail");
  if (role === "social") return under(p, "/social");
  return !under(p, "/mail") && !under(p, "/social"); // outreach
}
/** Where a role lands after login, or when it opens a page it can't see. */
export const homeFor = (role: Role) => (role === "mail" ? "/mail" : role === "social" ? "/social/reports" : role === "team" ? "/my-team" : "/");
/** Roles that may hold the outreach API key in the page (the brief chat carries it). */
export const hasApiKey = (role: Role) => role === "admin" || role === "outreach";

// Access Hub (/access): the dashboard login is its only login. admin = Hub super admin, outreach = Hub account manager; mail and social
// users never see the Hub (canView already refuses /access to them, because it is neither /mail nor /social).
export type HubRole = "super_admin" | "account_manager";
export const hubRoleOf = (r: Role): HubRole | null => (r === "admin" ? "super_admin" : r === "outreach" ? "account_manager" : null);
export const roleOfHub = (r: string): Role => (r === "super_admin" ? "admin" : "outreach");
