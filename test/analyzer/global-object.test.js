// Which expressions are judged as the global object (FIX-049), and what finding them costs. What the
// rules make of it is in bypass.test.js and the fixtures of EXEC-DYNAMIC-MEMBER.
import { test } from "node:test";
import assert from "node:assert/strict";
import { staticPropertyName } from "../../build/analyzer/ast.js";
import { globalAliases } from "../../build/analyzer/global-object.js";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { analyzeScopes } from "../../build/analyzer/scope.js";

const GLOBAL_OBJECTS = new Set(["global", "globalThis"]);

/** The aliases of a script, its scopes, and how many names were looked up to find them. */
function read(script) {
  const { program } = parseSource(createSource(script));
  const scopes = analyzeScopes(program);
  let lookups = 0;
  const counted = {
    ...scopes,
    resolve: (id) => {
      lookups++;
      return scopes.resolve(id);
    },
  };
  const aliases = globalAliases(program, counted, GLOBAL_OBJECTS, (member) => {
    lookups++;
    return staticPropertyName(member);
  });
  return { program, scopes, aliases, lookups: () => lookups };
}

/** The expression the script ends with is the global object. */
function holds(script) {
  const { program, aliases } = read(script);
  return aliases.holds(program.body.at(-1).expression);
}

const HELD = [
  "global",
  "globalThis",
  "this",
  "global.globalThis",
  "(0, global)",
  "(global || {})",
  "({}) || global",
  "x && global",
  "x ? global : {}",
  "x ? {} : global",
  "g = global",
  "var g = global; g",
  "var g; g ||= global; g",
  "var g = x ? {} : global; g",
  "var g = (0, global); g",
  "var g = global; g = g || {}; g",
  "var g = global; g = x ? g : {}; g",
  "var g = global; g = g; g",
  "var g = global; g = g.globalThis; g",
  "var g = global; g = g.global.global || {}; g",
  "var g = global; g = this.g; g",
  "g = this; g = global.g || {}; g",
  "var a, b; a = b = global; a",
  "var g; var f = () => { g = this; }; g",
  "this.o = this; o",
  "this.o = this; this.o",
  "var o = {}; this.o = this; o",
  "this.o = this; this.p = o; this.p",
  "var o = {}; global.o = global; var p = o; p",
  // A variable of the top level may be a property of the global object.
  "g = global; global.g",
  "var g = this; this.g",
  "g = global; var h = global.g; h",
  // Nothing but the global object's property gives such a name a value, so any `this` counts.
  "function F() { this.o = this; } F(); o",
  "var o; function F() { this.o = this; } F(); o",
];

const NOT_HELD = [
  "x",
  "({})",
  "global.x",
  "global && {}",
  "(global, {})",
  "var g = global && {}; g",
  "var g = global; g = null; g",
  "var g = global; g += 1; g",
  "var g = global; g++; g",
  "var g = null; g = global; g",
  "function global() {} global",
  "var global = {}; global",
  "var g = g || {}; g",
  "var g = g; g",
  "var g = g.global; g",
  "var g = this.g || {}; g",
  "var g = global; g = g.x; g",
  "var g = global; g = g.globalThis; g = null; g",
  "var g = global, p = {}; g = p.g; g",
  "var g = global; g = this.x; g",
  "var global = {}; var g = globalThis; g = global.g; g",
  "var g = global; function F() { g = this.g; } g",
  "var a = b, b = a; a",
  // An unrelated object, and a name that another scope declares.
  "var p = {}; var o = {}; p.o = global; o",
  "var p = {}; p.o = global; global.o",
  "var p = {}; p.o = global; p.o",
  "this.o = this; var p = {}; p.o",
  "x += global",
  "this.o += this; o",
  "this.x = 1; this.x",
  "function f(g) { g = global; } var g = {}; g",
  // The `this` of a function or a class is not the top level's.
  "var g; function F() { g = this; } g",
  "var g; class A { f = (g = this); } g",
  "var g; class A { m() { g = this; } } g",
  "var o = {}; function F() { this.o = this; } new F(); o",
];

for (const script of HELD) test(`the global object: ${script}`, () => assert.equal(holds(script), true));
for (const script of NOT_HELD) test(`not the global object: ${script}`, () => assert.equal(holds(script), false));

test("a variable of a function is not the global object's property of its name", () => {
  const { program, aliases } = read("this.o = this; function f() { var o = {}; o; var g = global; g = global.g; g; } global.g;");
  assert.equal(aliases.holds(program.body[1].body.body[1].expression), false);
  assert.equal(aliases.holds(program.body[1].body.body.at(-1).expression), false);
  assert.equal(aliases.holds(program.body.at(-1).expression), false);
});

test("the global object may replace only a variable of the top level, and the this of any function counts", () => {
  const { scopes, aliases } = read("var o = {}, p = {}; function F() { this.o = this; var q = {}; } function G() { var o = {}; } q = {}; this.p = {};");
  const replaced = scopes.bindings.filter((binding) => aliases.mayReplace(binding));
  assert.deepEqual(
    replaced.map((binding) => [binding.name, binding.scope.kind]),
    [["o", "program"]],
  );
});

test("the global object is found in linear time, whatever the order and the size of the writes", () => {
  const list = (n, item) => Array.from({ length: n }, (_, i) => item(i));
  const properties = (n) => `${list(n, (i) => `this.x${i} = this;`).join("\n")}\nvar u = {};\n`;
  const balanced = (items, operator) => {
    if (items.length === 1) return items[0];
    const half = items.length >> 1;
    return `(${balanced(items.slice(0, half), operator)} ${operator} ${balanced(items.slice(half), operator)})`;
  };
  const shapes = {
    "a chain written backwards": (n) => `${list(n, (i) => `var g${n - i} = g${n - i - 1};`).join("\n")}\nvar g0 = this;\ng${n};`,
    "a chain of properties": (n) => `${list(n, (i) => `g${n - i - 1}.g${n - i} = g${n - i - 1};`).join("\n")}\nthis.g0 = this;\ng${n};`,
    "many writes of one alias": (n) => `var a = b;\nvar b = this;\nvar g = a;\n${"g = a;\n".repeat(n)}g;`,
    "many writes of an alias to itself": (n) => `${"g = g || {};\n".repeat(n)}var g = this;\ng;`,
    "many names in one write": (n) =>
      `${properties(n)}var z = ${balanced(
        list(n, (i) => `u.x${i}`),
        "||",
      )} || this;\nz;`,
    "many names in one long condition": (n) => `${properties(n)}var z = ${list(Math.floor(n / 10), (i) => `c ? u.x${i} :`).join(" ")} this;\nz;`,
    "many names in one chain of members": (n) => `${properties(n)}var z = this${list(Math.floor(n / 10), (i) => `.x${i}`).join("")};\nz;`,
    "many writes through its own names": (n) => `var g = this;\n${"g = g.global.global || this.g;\n".repeat(n)}g;`,
    "nested assignments": (n) => `var ${list(n / 10, (i) => `a${i}`).join(", ")};\n${list(n / 10, (i) => `a${i} = `).join("")}this;\na0;`,
  };
  for (const [name, script] of Object.entries(shapes)) {
    const [small, large] = [1000, 2000].map((n) => {
      const { program, aliases, lookups } = read(script(n));
      assert.equal(aliases.holds(program.body.at(-1).expression), true, name);
      return lookups();
    });
    assert.ok(large <= small * 2.1, `${name}: ${small} lookups at 1000, ${large} at 2000`);
  }
});

test("each member of a long chain is judged without reading the rest of it again", () => {
  const lookups = [200, 400].map((n) => {
    const { program, aliases, lookups: count } = read(`var g = this;\ng${".global".repeat(n)};`);
    for (let node = program.body.at(-1).expression; node; node = node.object) assert.equal(aliases.holds(node), true);
    return count();
  });
  assert.ok(lookups[1] <= lookups[0] * 2.1, lookups.join(" and "));
});
