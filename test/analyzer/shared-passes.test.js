// FIX-317: the passes that read a script's whole tree once and share it (ast.ts `treeNodes`), and the walk that says
// which values a run-time value reaches (reach.ts): what they give, and that their cost grows with the script's size.
import { test } from "node:test";
import assert from "node:assert/strict";
import { childrenOf, parentMap, treeNodes } from "../../build/analyzer/ast.js";
import { analyzeScript, createSource, parseSource } from "../../build/analyzer/index.js";
import { recordStores, scriptCalls, scriptWrites } from "../../build/analyzer/invocations.js";
import { programReach } from "../../build/analyzer/reach.js";
import { analyzeScopes } from "../../build/analyzer/scope.js";
import { createValues } from "../../build/analyzer/values.js";
import { syntheticScript } from "../support/analyzer-synthetic.mjs";
import { assertLinear } from "../support/timing.mjs";

const parse = (script) => {
  const parsed = parseSource(createSource(script));
  assert.ok(parsed.ok, "the script must parse");
  return parsed.program;
};

test("the shared pass gives every node once, in a stack's order, with its parent and its key", () => {
  const script = `${syntheticScript(200)}
with (kgfixO) { kgfixA = \`a\${kgfixB}b\${kgfixC}\`; }
class KgfixK extends KgfixL { static s = this; static { kgfixF(); } m({ a, ...b }, [c, , d] = []) { return super.m(...b); } }
try { kgfixF(); } catch (e) { throw e; } finally { kgfixG?.(kgfixH?.[1]); }
for (var kgfixI of (kgfixJ, kgfixO)) { kgfixO[kgfixI]++; }`;
  const program = parse(script);
  const [nodes, parents, keys, above] = [[], [], [], new Map()];
  const stack = [{ node: program, parent: -1, key: "" }];
  while (stack.length > 0) {
    const { node, parent, key } = stack.pop();
    const at = nodes.push(node) - 1;
    parents.push(parent);
    keys.push(key);
    for (const child of childrenOf(node)) {
      above.set(child.node, node);
      stack.push({ node: child.node, parent: at, key: child.key });
    }
  }
  const tree = treeNodes(program);
  assert.ok(nodes.length > 1_000 && tree.nodes.length === nodes.length);
  assert.ok(tree.nodes.every((node, i) => node === nodes[i] && tree.types[i] === node.type));
  assert.deepEqual(tree.parents, parents);
  assert.deepEqual(tree.keys, keys);
  // A pass may depend on the order in which the map gives the nodes.
  const map = [...parentMap(program)];
  assert.ok(map.length === above.size && [...above].every(([node, parent], i) => map[i][0] === node && map[i][1] === parent));
  assert.equal(treeNodes(program), tree, "one pass for a tree");
});

/** The walk over a script: `kgfixRead` gives a run-time value, no other name is known. */
const reachOf = (program) => {
  const scopes = analyzeScopes(program);
  const reach = programReach({
    program,
    scopes,
    parents: parentMap(program),
    memberName: (member) => (member.computed ? undefined : member.property.name),
    globalKind: (name) => (name === "kgfixRead" ? "foreign" : "language"),
  });
  const variable = (name) => scopes.bindings.find((binding) => binding.name === name);
  return { reaches: (name) => reach.reaches(variable(name)), origins: (name) => reach.origins(variable(name))?.map((node) => node.value) };
};

test("a run-time value reaches each catch around it, a class's member and what an exposed object holds; the script's own values keep to themselves", () => {
  const { reaches, origins } = reachOf(
    parse(`var own = 'a' + 'b';
var caught, after, field, plain, exposed, kept = { m: 'x' };
try { throw kgfixRead(); } catch (e) { caught = e; }
try { after = 'c'; } finally { after = 'd'; }
class K { static f = kgfixRead(); static g() { return this.f; } }
field = K.g();
class L { static f = 'y'; static g() { return this.f; } }
plain = L.g();
var first = kgfixRead(), second = { m: 'z' };
var both = own ? first : second;
exposed = second.m;
var outer, inner, given, once = 'q';
try { try { throw kgfixRead(); } catch (e) { own; } } catch (e) { outer = e; }
class M { a = kgfixRead(); static b = this.a; }
inner = M.b;
var called = function (p) { given = p; };
called('r');
var box = { f: called };
var any = own ? kgfixRead() : box;`),
  );
  const names = ["own", "caught", "after", "field", "plain", "both", "exposed", "kept", "outer", "inner", "given", "once"];
  assert.deepEqual(
    names.filter((name) => reaches(name)),
    ["caught", "field", "both", "exposed", "outer", "given"],
  );
  assert.deepEqual(origins("once"), ["q"]);
  assert.deepEqual(origins("after").sort(), ["c", "d"]);
});

test("a name in a with statement's body, however deep, may be a member of its object; one before it, after it or in the object is not", () => {
  const { reaches } = reachOf(
    parse(`var a = 'x', before, inObject, deep, nested, after;
before = a;
with (inObject = a) { if (a) { deep = a; } with ({}) nested = function () { return a; }(); }
after = a;`),
  );
  assert.deepEqual(
    ["before", "inObject", "deep", "nested", "after"].filter((name) => reaches(name)),
    ["deep", "nested"],
  );
});

const contextOf = (script) => {
  const scopes = analyzeScopes(parse(script));
  return { scopes, values: createValues(scopes) };
};

test("what the script writes is read from each type of node that writes, by a script in which only that type shows it", () => {
  const none = { withs: false, evals: false, globalHanded: false, unnamed: false, anyUnnamed: false, writers: false, names: [], members: [], on: [] };
  const m1 = { names: ["m1"], members: ["m1"], on: ["o"] };
  for (const [type, script, writes] of [
    ["none", "o.m1; f(o);", {}],
    ["WithStatement", "with (o) {}", { withs: true }],
    ["AssignmentExpression", "o.m1 = 1;", m1],
    ["UpdateExpression", "o.m1++;", m1],
    ["UnaryExpression", "delete o.m1;", m1],
    ["ForInStatement", "for (o.m1 in p) {}", m1],
    ["ForOfStatement", "for (o.m1 of p) {}", m1],
    ["ArrayPattern", "[o.m1] = p;", m1],
    ["ObjectPattern", "({ k: o.m1 } = p);", m1],
    ["AssignmentPattern", "[o.m1 = 1] = p;", m1],
    ["RestElement", "[...o.m1] = p;", m1],
    ["Property", "({ m1: 1 });", { names: ["m1"], members: ["m1"] }],
    ["Literal", "f('m1');", { names: ["m1"] }],
    ["TemplateLiteral", "f(`m1`);", { names: ["m1"] }],
    ["ThisExpression", "f(this);", { globalHanded: true }],
    ["Identifier", "eval(o);", { evals: true }],
    ["Identifier", "f(global);", { globalHanded: true }],
    ["MemberExpression", "f(o.global);", { globalHanded: true }],
    ["CallExpression", "Object.assign(o, p);", { writers: true, on: ["o"] }],
  ]) {
    const { names, members, on, ...flags } = scriptWrites(contextOf(script));
    assert.deepEqual({ ...flags, names: [...names], members: [...members], on: [...on] }, { ...none, ...writes }, `${type}: ${script}`);
  }
});

test("the calls and the members' stores of a script are read below its first statements", () => {
  const deep = (line) => `function f(o, r) { if (o) { ${line} } }`;
  assert.deepEqual([...scriptCalls(contextOf(deep("o.kgfixM();"))).names.keys()], ["kgfixM"]);
  assert.deepEqual([...scriptCalls(contextOf(deep("o.kgfixM;"))).names.keys()], []);
  const stored = (line) => [...recordStores(contextOf(deep(`var gr = new GlideRecord('x_kg_t'); ${line}`))).names];
  assert.deepEqual(stored("gr.kgfixM = function () {};"), ["kgfixM"]);
  assert.deepEqual(stored("for (gr.kgfixM of r) {}"), ["kgfixM"]);
  assert.deepEqual(stored("gr.kgfixM = 'a';"), []);
});

test("a value's script counts the classes the script around it names, in its text and in names it joins", () => {
  const rules = (around) =>
    analyzeScript(`${around}\nvar gr = new GlideRecord('x_kg_t');\ngr.addQuery('x_kg_a', "javascript:kgfixU.dropAll()");\ngr.query();`).findings.map(
      (f) => f.rule,
    );
  assert.ok(!rules("// Utils").includes("NEVER-CONTROL"));
  assert.ok(rules("// TableUtils").includes("NEVER-CONTROL"), "a comment names it");
  assert.ok(rules("var kgfixJ = 'Table' + 'Utils';").includes("NEVER-CONTROL"), "a joined text names it");
});

test("the walk of a run-time value is linear in a chain, in unions with exposed objects and in the values that reach one variable", () => {
  const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
  const shapes = [
    ["a chain of variables", (n) => `var v0 = kgfixRead();\n${lines(n, (i) => `var v${i + 1} = [v${i}];`)}\nvar last = v${n};`],
    [
      "objects joined to a run-time value",
      (n) => `var last = kgfixRead();\n${lines(n, (i) => `var o${i} = { a: 'x', f: function (p) { return p; } };\nlast = o${i};`)}`,
    ],
    ["blocks that catch", (n) => `var last = '';\n${lines(n, (i) => `try { throw kgfixRead(${i}); } catch (e) { last = e; }`)}`],
    ["one variable's values, read back", (n) => `var last = kgfixRead();\n${lines(n, (i) => `var w${i} = last;\nlast = w${i} || 'x${i}';`)}`],
  ];
  for (const [what, shape] of shapes) {
    const run = (program) => {
      const { reaches, origins } = reachOf(program);
      origins("last");
      return reaches("last");
    };
    assert.equal(
      assertLinear(run, (n) => parse(shape(n)), [250, 2_000], 3, what),
      true,
      what,
    );
  }
});

test("the readings of the whole script are linear: its words and names, its writes and the global object's names", () => {
  const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
  const shapes = [
    ["texts in one sum", (n) => `var kgfixT = '' + ${Array.from({ length: n }, (_, i) => `('a${i}')`).join(" + ")};\nthis.kgfixT = kgfixT;`],
    ["members written on the global object by its names", (n) => lines(n, (i) => `var g${i} = this;\ng${i}.kgfixN${i} = 'a' + ${i};`)],
    [
      "queries of encoded texts without a script in them",
      (n) => `var kgfixR = new GlideRecord('x_kg_t');\n${lines(n, (i) => `kgfixR.addEncodedQuery('x_kg_a=${i}^x_kg_b=' + kgfixT${i});`)}`,
    ],
  ];
  for (const [what, shape] of shapes) {
    const { findings } = assertLinear(analyzeScript, shape, [150, 1_200], 3, what);
    assert.equal(findings.filter((f) => f.rule === "ANALYZER-INTERNAL").length, 0, what);
  }
});
