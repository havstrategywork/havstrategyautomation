// Pure validation and normalization helpers for team management & login assignment.
// Kept free of DB/Next imports so unit tests can run directly with `node --experimental-strip-types`.
import { ROLES, type Role } from "./roles.ts";

export const TEAM_NAME_MAX = 60;
export const TEAM_DESC_MAX = 200;
export const MEMBER_NAME_MAX = 80;

export const normalizeTeamName = (raw: string) => raw.trim().replace(/\s+/g, " ");
export const teamNameKey = (raw: string) => normalizeTeamName(raw).toLowerCase();

export function validateTeamInput(nameRaw: unknown, descRaw?: unknown): { ok: true; name: string; nameLower: string; description?: string } | { ok: false; error: string } {
  const name = normalizeTeamName(String(nameRaw ?? ""));
  if (name.length < 2 || name.length > TEAM_NAME_MAX) {
    return { ok: false, error: `Team name must be 2–${TEAM_NAME_MAX} characters.` };
  }
  const description = String(descRaw ?? "").trim().slice(0, TEAM_DESC_MAX) || undefined;
  return { ok: true, name, nameLower: name.toLowerCase(), description };
}

export function validateMemberName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > MEMBER_NAME_MAX) {
    return { ok: false, error: `Member name must be 2–${MEMBER_NAME_MAX} characters.` };
  }
  return { ok: true, name };
}

export function validateNewLogin(input: { username: unknown; password: unknown; email?: unknown; role?: unknown }): {
  ok: true;
  username: string;
  password: string;
  email?: string;
  role: Role;
} | { ok: false; error: string } {
  const username = String(input.username ?? "").trim().toLowerCase();
  const password = String(input.password ?? "");
  const emailRaw = String(input.email ?? "").trim().toLowerCase();
  const roleRaw = String(input.role ?? "team");

  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    return { ok: false, error: "Username: 3-32 letters, numbers, . _ -" };
  }
  if (password.length < 10 || password.length > 200) {
    return { ok: false, error: "Password needs at least 10 characters." };
  }
  if (emailRaw && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
    return { ok: false, error: "Enter a valid email address or leave email blank." };
  }
  const role: Role = (ROLES as readonly string[]).includes(roleRaw) ? (roleRaw as Role) : "team";
  return { ok: true, username, password, ...(emailRaw && { email: emailRaw }), role };
}
