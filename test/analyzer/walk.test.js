import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { walk } from "../../build/analyzer/walk.js";
import { describeValue } from "../../build/analyzer/values.js";

const parse = (script) => {
  const source = createSource(script);
  const parsed = parseSource(source);
  assert.ok(parsed.ok, "the script must parse");
  return { source, program: parsed.program };
};

const run = (script, rules) => {
  const { source, program } = parse(script);
  return walk(program, rules, { source });
};

// A call `name(...)` or `x.name(...)`, by its method name.
const calleeName = (call) => (call.callee.type === "Identifier" ? call.callee.name : call.callee.property && call.callee.property.name);

// Collects, for every call to `name`, what the walk context says at that call.
const probe = (script, name, read) => {
  const seen = [];
  run(script, [
    {
      name: "probe",
      enter: {
        CallExpression(node, ctx) {
          if (calleeName(node) === name) seen.push(read(node, ctx));
        },
      },
    },
  ]);
  return seen;
};

test("one walk serves every rule, in source order, with enter before leave", () => {
  const events = [];
  const rule = (tag) => ({
    name: tag,
    enter: { Identifier: (node) => events.push(`${tag}>${node.name}`) },
    leave: { CallExpression: (node, ctx) => events.push(`${tag}<${calleeName(node)}:${ctx.key}`) },
  });
  run("a(b, `${c}`); d.e(f)", [rule("1"), rule("2")]);
  assert.deepEqual(events, [
    "1>a",
    "2>a",
    "1>b",
    "2>b",
    "1>c",
    "2>c",
    "1<a:expression",
    "2<a:expression",
    "1>d",
    "2>d",
    "1>e",
    "2>e",
    "1>f",
    "2>f",
    "1<e:expression",
    "2<e:expression",
  ]);
});

test("the context exposes scope, parent, ancestors and bindings", () => {
  const [info] = probe("function f(gr) { if (x) { let y = 1; target(gr, y); } }", "target", (node, ctx) => ({
    scope: ctx.scope.kind,
    fnScope: ctx.fn.scope.kind,
    parent: ctx.parent.type,
    ancestors: ctx.ancestors.map((n) => n.type),
    args: node.arguments.map((arg) => ctx.binding(arg)?.kind),
  }));
  assert.deepEqual(info, {
    scope: "block",
    fnScope: "function",
    parent: "ExpressionStatement",
    ancestors: ["Program", "FunctionDeclaration", "BlockStatement", "IfStatement", "BlockStatement", "ExpressionStatement"],
    args: ["param", "let"],
  });
});

test("valueOf in a rule gives the receiver's abstract value", () => {
  const receivers = probe(
    "var gr = new GlideRecord('incident'); gr.deleteMultiple(); var o = {}; o.deleteMultiple(); x.deleteMultiple();",
    "deleteMultiple",
    (node, ctx) => ctx.valueOf(node.callee.object).map(describeValue).join("|"),
  );
  assert.deepEqual(receivers, ["GR{GlideRecord,incident}", "Plain", "?"]);
});

test("loop stack: a for counter with literal bounds", () => {
  const [loops] = probe("for (var i = 0; i < 10; i++) { target(); }", "target", (_, ctx) => ctx.loops);
  assert.equal(loops.length, 1);
  const [loop] = loops;
  assert.equal(loop.kind, "for");
  assert.equal(loop.driverRole, "counter");
  assert.equal(loop.driver.name, "i");
  assert.deepEqual(loop.bounds, { start: 0, end: 10, inclusive: false, step: 1, iterations: 10 });
});

test("loop stack: bounds for inclusive, reversed and stepped counters", () => {
  const bounds = (head) => probe(`for (${head}) { target(); }`, "target", (_, ctx) => ctx.loop.bounds)[0];
  assert.equal(bounds("var i = 1; i <= 5; i++").iterations, 5);
  assert.equal(bounds("var i = 10; i > 0; i--").iterations, 10);
  assert.equal(bounds("var i = 0; 100 > i; i += 25").iterations, 4);
  assert.equal(bounds("var i = 0; i < n; i++"), undefined, "a non-literal end has no bounds");
  assert.equal(bounds("var i = 0; i < 10; i--"), undefined, "a loop that never reaches its end has no bounds");
  assert.equal(probe("for (var i = 0; i < 10; i++) { i = 0; target(); }", "target", (_, ctx) => ctx.loop.bounds)[0], undefined, "the body writes the counter");
  assert.equal(
    probe("for (var i = 0; i < 3; i++) {} for (i = 0; i < 3; i++) { target(); }", "target", (_, ctx) => ctx.loop.bounds.iterations)[0],
    3,
    "a counter reused by another loop keeps this loop's bounds",
  );
});

test("loop stack: iterator and element drivers", () => {
  const drivers = (script) =>
    probe(script, "target", (_, ctx) => ctx.loops.map((l) => `${l.kind}:${l.driverRole}:${l.driver?.name}:${l.driverMethod ?? ""}`))[0];
  assert.deepEqual(drivers("var gr = new GlideRecord('incident'); gr.query(); while (gr.next()) { target(); }"), ["while:iterator:gr:next"]);
  assert.deepEqual(drivers("var it = list.iterator(); do { target(); } while (it.hasNext());"), ["do-while:iterator:it:hasNext"]);
  assert.deepEqual(drivers("for (var k in obj) { target(); }"), ["for-in:element:k:"]);
  assert.deepEqual(drivers("for (const v of arr) { target(); }"), ["for-of:element:v:"]);
  assert.deepEqual(drivers("var n = 0; while (n < 5) { n++; target(); }"), ["while:counter:n:"]);
  assert.deepEqual(drivers("while (true) { target(); }"), ["while:undefined:undefined:"]);
});

test("loop stack: nesting, containment and the once-only parts of a loop head", () => {
  const depth = (script) => probe(script, "target", (_, ctx) => ctx.loops.length);
  assert.deepEqual(
    depth(`
      var a = new GlideRecord('task'); a.query();
      while (a.next()) {
        target();
        for (var i = 0; i < 3; i++) target();
      }
      target();
    `),
    [1, 2, 0],
    "a call after the loop is not in it",
  );
  assert.deepEqual(depth("for (var i = target(); i < target(); target()) {}"), [0, 1, 1], "init runs once");
  assert.deepEqual(depth("for (var k in target()) { target(); }"), [0, 1], "the iterated object is evaluated once");
  assert.deepEqual(depth("for (var i = 0; i < 2; i++) { arr.forEach(function (x) { target(); }); }"), [1], "a callback written in the loop is contained by it");
  const [fnNode] = probe("function f() { for (;;) target(); }", "target", (_, ctx) => ctx.loop.fn.node.type);
  assert.equal(fnNode, "FunctionDeclaration");
});

test("current function and the returned-expression context", () => {
  const states = probe(
    `
      target();
      function f() {
        target();
        return wrap(target(), function () { target(); return target(); });
      }
      return target();
    `,
    "target",
    (_, ctx) => `${ctx.fn.node.type}:${ctx.inReturn}`,
  );
  assert.deepEqual(states, [
    "Program:false",
    "FunctionDeclaration:false",
    "FunctionDeclaration:true",
    "FunctionExpression:false",
    "FunctionExpression:true",
    "Program:true",
  ]);
});

test("finish hook: facts collected per binding during the walk are evaluated after it", () => {
  // A two-phase rule: a GlideRecord queried without setLimit anywhere on the binding.
  const unbounded = {
    name: "unbounded",
    enter: {
      CallExpression(node, ctx) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier") return;
        const binding = ctx.binding(callee.object);
        if (!binding || !ctx.valueOf(callee.object).some((v) => v.kind === "GR")) return;
        ctx.addFact(binding, "calls", { method: callee.property.name, line: node.loc.start.line });
      },
    },
    finish(ctx) {
      for (const binding of ctx.bindingsWithFacts("calls")) {
        const calls = ctx.facts(binding, "calls");
        const query = calls.find((c) => c.method === "query");
        if (!query || calls.some((c) => c.method === "setLimit")) continue;
        ctx.report({
          rule: "PERF-UNBOUNDED",
          action: "warn",
          resolve: "fix",
          line: query.line,
          column: 1,
          snippet: ctx.source.snippet(query.line),
          message: `${binding.name} is queried without setLimit.`,
        });
      }
    },
  };
  const result = run(
    `
      var a = new GlideRecord('incident');
      a.query();
      var b = new GlideRecord('task');
      b.query();
      b.setLimit(10); // after the query in the text: the binding still has it
    `,
    [unbounded],
  );
  assert.deepEqual(
    result.findings.map((f) => [f.rule, f.line, f.snippet, f.message]),
    [["PERF-UNBOUNDED", 3, "a.query();", "a is queried without setLimit."]],
  );
});

test("finish hooks run once, after the whole walk, in rule order", () => {
  const order = [];
  run("a(); b();", [
    { name: "x", enter: { CallExpression: () => order.push("call") }, finish: () => order.push("finish x") },
    { name: "y", finish: () => order.push("finish y") },
  ]);
  assert.deepEqual(order, ["call", "call", "finish x", "finish y"]);
});
