import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { takenFlow } from "../../build/analyzer/invocations.js";
import { analyzeScopes } from "../../build/analyzer/scope.js";
import { createValues } from "../../build/analyzer/values.js";

// The walk's context copies its ancestors at each read, so a climb that read them at every step
// would cost the square of a chain's length at each member of it (FIX-106). The reads are counted
// for two sizes, not timed.
test("where a taken method goes is read with as many copies of the ancestors in a long chain as in a short one (FIX-106)", () => {
  const readsFor = (size, join) => {
    const parsed = parseSource(createSource(`(${Array(size).fill("gr.update").join(join)}).valueOf();`));
    assert.ok(parsed.ok, "the script must parse");
    const scopes = analyzeScopes(parsed.program);
    const call = parsed.program.body[0].expression;
    const ancestors = [parsed.program, parsed.program.body[0], call, call.callee];
    let member = call.callee.object;
    while (member.type !== "MemberExpression") {
      ancestors.push(member);
      member = member.type === "ConditionalExpression" ? member.alternate : member.left;
    }
    assert.ok(ancestors.length >= size, "the member is as deep as the chain is long");
    let reads = 0;
    const ctx = {
      scopes,
      values: createValues(scopes),
      get ancestors() {
        reads++;
        return ancestors.slice();
      },
    };
    assert.equal(takenFlow(member, ctx), "escaped");
    return reads;
  };
  for (const join of [" || ", " ? 1 : "]) assert.equal(readsFor(400, join), readsFor(10, join), join);
});
