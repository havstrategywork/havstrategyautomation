import assert from "node:assert";
import { parseTeam } from "./mail.ts";

assert.equal(parseTeam("bd", "forward_draft"), "bd");
assert.equal(parseTeam("HR", "forward_draft"), "hr");
assert.equal(parseTeam(undefined, "forward_draft"), undefined); // old agent prompt: still saved
assert.equal(parseTeam(undefined, "closed"), undefined);
assert.equal(parseTeam("hr", "closed"), null); // a team only goes with a forward
assert.equal(parseTeam("sales", "forward_draft"), null);
assert.equal(parseTeam(5, "forward_draft"), null);
console.log("mail.test ok");
