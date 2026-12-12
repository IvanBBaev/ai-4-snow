import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { analyzeScopes, isConstant } from "../../build/analyzer/scope.js";

const scopesOf = (script) => {
  const parsed = parseSource(createSource(script));
  assert.ok(parsed.ok, "the script must parse");
  return { program: parsed.program, scopes: analyzeScopes(parsed.program) };
};

// Every binding as `kind name@scope: definition kinds`, for compact assertions.
const table = (scopes) => scopes.bindings.map((b) => `${b.kind} ${b.name}@${b.scope.kind}: ${b.definitions.map((d) => d.kind).join(",")}`);

const bindingNamed = (scopes, name) => {
  const found = scopes.bindings.filter((b) => b.name === name);
  assert.equal(found.length, 1, `exactly one binding named ${name}`);
  return found[0];
};

test("binding table: var and function declarations hoist to the function scope", () => {
  const { scopes } = scopesOf(`
    x = 1;
    if (true) { var x; function f(a, b) { var y = a; } }
    for (var i = 0; i < 3; i++) {}
  `);
  assert.deepEqual(table(scopes), [
    "var x@program: assign",
    "function f@program: function",
    "param a@function: param",
    "param b@function: param",
    "var y@function: init",
    "var i@program: init,update",
  ]);
  // The read of `x` before its declaration resolves to the hoisted binding.
  assert.equal(bindingNamed(scopes, "x").references.length, 2);
});

test("binding table: let, const and class are block scoped and shadow outer names", () => {
  const { scopes } = scopesOf(`
    var t = 'a';
    { let t = 'b'; const u = t; class K {} }
    use(t);
  `);
  const ts = scopes.bindings.filter((b) => b.name === "t");
  assert.deepEqual(
    ts.map((b) => [b.kind, b.scope.kind]),
    [
      ["var", "program"],
      ["let", "block"],
    ],
  );
  // `u = t` reads the inner `t`; `use(t)` reads the outer one.
  assert.equal(ts[0].references.length, 2);
  assert.equal(ts[1].references.length, 2);
  assert.equal(bindingNamed(scopes, "K").kind, "class");
  assert.equal(bindingNamed(scopes, "u").scope.kind, "block");
});

test("binding table: catch parameters and named function expressions get their own scope", () => {
  const { scopes } = scopesOf(`
    try { risky(); } catch (e) { log(e); }
    var g = function inner() { return inner; };
  `);
  const e = bindingNamed(scopes, "e");
  assert.equal(e.kind, "catch");
  assert.equal(e.scope.kind, "catch");
  assert.deepEqual(
    e.definitions.map((d) => d.kind),
    ["catch"],
  );
  assert.equal(e.references.length, 2);
  const inner = bindingNamed(scopes, "inner");
  assert.equal(inner.scope.kind, "function");
  assert.equal(inner.references.length, 2);
});

test("binding table: undeclared writes become implicit globals; platform names stay unresolved", () => {
  const { scopes } = scopesOf(`
    function run() { counter.deleteMultiple(); }
    counter = new GlideRecord('incident');
    gs.info(counter);
  `);
  const counter = bindingNamed(scopes, "counter");
  assert.equal(counter.kind, "implicit");
  assert.equal(counter.scope, scopes.global);
  assert.equal(counter.references.length, 3, "the read before the write resolves too");
  assert.deepEqual(
    scopes.unresolved.map((id) => id.name),
    ["GlideRecord", "gs"],
  );
});

test("binding table: property keys and labels are not references", () => {
  const { scopes } = scopesOf(`
    var a = 1;
    var o = { a: a, b: 2 };
    o.a = 3;
    o['a'] = 4;
    outer: for (;;) { break outer; }
  `);
  assert.equal(bindingNamed(scopes, "a").references.length, 2);
  assert.deepEqual(
    scopes.unresolved.map((id) => id.name),
    [],
  );
});

test("binding table: definitions record every kind of write", () => {
  const { scopes } = scopesOf(`
    var s = 'a';
    s += 'b';
    s ||= 'c';
    s++;
    var p = {};
    for (var k in p) {}
    var { q } = p;
    [s] = [1];
  `);
  assert.deepEqual(
    bindingNamed(scopes, "s").definitions.map((d) => d.kind),
    ["init", "compound", "assign", "update", "pattern"],
  );
  assert.deepEqual(
    bindingNamed(scopes, "k").definitions.map((d) => d.kind),
    ["iterate"],
  );
  assert.deepEqual(
    bindingNamed(scopes, "q").definitions.map((d) => d.kind),
    ["pattern"],
  );
});

test("isConstant: one write by declaration or assignment", () => {
  const { scopes } = scopesOf(`
    var once = 'x';
    var later; later = 'y';
    var twice = 'a'; twice = 'b';
    var never;
  `);
  assert.equal(isConstant(bindingNamed(scopes, "once")), true);
  assert.equal(isConstant(bindingNamed(scopes, "later")), true);
  assert.equal(isConstant(bindingNamed(scopes, "twice")), false);
  assert.equal(isConstant(bindingNamed(scopes, "never")), false);
});

test("scopeOf maps each scope-creating node; function bodies share the function scope", () => {
  const { program, scopes } = scopesOf("function f() { { let x; } }");
  const fn = program.body[0];
  const fnScope = scopes.scopeOf(fn);
  assert.equal(fnScope.kind, "function");
  assert.equal(scopes.scopeOf(fn.body), undefined);
  assert.equal(fnScope.children.length, 1);
  assert.equal(fnScope.children[0].kind, "block");
  assert.equal(fnScope.parent, scopes.program);
  assert.equal(scopes.program.parent, scopes.global);
});
