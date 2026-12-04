import assert from "node:assert/strict";
import { normalizeTeamName, teamNameKey, validateMemberName, validateNewLogin, validateTeamInput } from "./teams.ts";

assert.equal(normalizeTeamName("  Creator   Ops  "), "Creator Ops");
assert.equal(teamNameKey("  Creator   Ops  "), "creator ops");

const goodTeam = validateTeamInput("  Social   Media  ", "  Handles daily posts  ");
assert.ok(goodTeam.ok && goodTeam.name === "Social Media" && goodTeam.nameLower === "social media" && goodTeam.description === "Handles daily posts");
assert.equal(validateTeamInput("A").ok, false);
assert.equal(validateTeamInput("x".repeat(61)).ok, false);

const goodMember = validateMemberName("  Riya   Sharma ");
assert.ok(goodMember.ok && goodMember.name === "Riya Sharma");
assert.equal(validateMemberName(" ").ok, false);

const goodLogin = validateNewLogin({ username: "Riya.Ops", password: "strong-password-1", email: "RIYA@EXAMPLE.COM", role: "team" });
assert.ok(goodLogin.ok && goodLogin.username === "riya.ops" && goodLogin.email === "riya@example.com" && goodLogin.role === "team");
assert.equal(validateNewLogin({ username: "ab", password: "strong-password-1" }).ok, false);
assert.equal(validateNewLogin({ username: "riya", password: "short" }).ok, false);
assert.equal(validateNewLogin({ username: "riya", password: "strong-password-1", email: "bad-email" }).ok, false);
const fallbackRole = validateNewLogin({ username: "riya", password: "strong-password-1", role: "unknown" });
assert.ok(fallbackRole.ok && fallbackRole.role === "team");

console.log("teams ok");
