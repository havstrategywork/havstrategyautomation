import assert from "node:assert";
import { checkM1, isEngaged, m1Vars, toHtml, toText } from "./m1rules.ts";
import { splitSubject } from "./dealrules.ts";
import { render } from "./template.ts";

const tpl = "Subject: Gifted collab with {{brand}}\n\nHi {{name}},\nWe follow @{{handle}}.\n- **Product:** {{product_name}}";
checkM1(tpl);
assert.throws(() => checkM1("Hi {{name}}"), /Subject/);
assert.throws(() => checkM1("Subject: x\n\n{{nmae}}"), /unfilled/); // typo never sent
assert.throws(() => checkM1("Subject: x\n\nHi {{rate}}"), /unfilled/); // no {{rate}} in M1

const v = m1Vars({ name: "Sara Khan", igHandle: "sara", followers: 12500, niches: ["skincare"] }, "Veda Luxe", "Glow Serum");
const { subject, body } = splitSubject(render(tpl, v));
assert.equal(subject, "Gifted collab with Veda Luxe");
assert.equal(body, "Hi Sara,\nWe follow @sara.\n- **Product:** Glow Serum");
assert.equal(toText(body).includes("**"), false);
assert.equal(toHtml("a <b>\n- **x**"), "a &lt;b&gt;<br>• <b>x</b>");
assert.ok(isEngaged("Agreed") && isEngaged("Replied") && !isEngaged("DM Sent") && !isEngaged(undefined)); // a reply unlocks the email, a bare DM does not
console.log("m1 ok");
