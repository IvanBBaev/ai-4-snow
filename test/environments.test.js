// The kinds each environment role allows (B-965, OD-45 D15): the table over every kind of kinds.v1, the role of a profile,
// and the source scan that keeps src/environments.ts the only module with such a table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { CLASS_FILE, writeClassRecord } from "../build/class-record.js";
import { dataHome } from "../build/config.js";
import { kindsFor, roleOf } from "../build/environments.js";
import { ENV_ROLES } from "../build/story/types.js";
import { writeInstance } from "./support/cli.mjs";
import { tempDir } from "./support/tmp.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const KINDS = JSON.parse(readFileSync(path.join(ROOT, "src/story/data/kinds.v1.json"), "utf8")).kinds.map((row) => row.kind);
const NONE = { kinds: [], requires: [] };

/** What OD-45 says, written apart from the module: the kinds of a role that are not refused, and what it requires. */
const EXPECTED = {
  pdi: { allowed: KINDS, frame: true, requires: [] },
  dev: { allowed: KINDS, frame: true, requires: [] },
  test: { allowed: ["data"], frame: false, requires: ["notifications-off", "authorisation-record"] },
  uat: { allowed: [], frame: false, requires: [] },
  staging: { allowed: [], frame: false, requires: [] },
  clone: { allowed: [], frame: false, requires: [] },
};

test("AC1: every role against every kind of kinds.v1: test allows exactly data with both requirements, protected roles none, pdi and dev the frame's", () => {
  assert.deepEqual(Object.keys(EXPECTED).sort(), [...ENV_ROLES].sort(), "a role without a row here");
  assert.ok(KINDS.length > 1 && KINDS.includes("data"), "kinds.v1 names its kinds");
  for (const role of ENV_ROLES) {
    const { allowed, frame, requires } = EXPECTED[role];
    const answer = kindsFor(role);
    assert.equal(answer.kinds === "frame", frame, role);
    assert.deepEqual(answer.requires, requires, role);
    for (const kind of KINDS) assert.equal(answer.kinds === "frame" || answer.kinds.includes(kind), allowed.includes(kind), `${role} × ${kind}`);
    if (!frame) assert.deepEqual(answer.kinds, allowed, `${role} names only kinds of kinds.v1`);
  }
});

test("no role, an unknown one, a name every object has and a value that is not a name allow no kind", () => {
  const names = [undefined, null, "", "undeclared", "production", "prod", "DEV", " dev", "frame", 0, true, {}, ["dev"]];
  for (const role of [...names, "constructor", "__proto__", "toString", "hasOwnProperty"]) assert.deepEqual(kindsFor(role), NONE, String(role));
});

test("an instance that says it is production allows no kind, whatever its role", () => {
  for (const role of ENV_ROLES) {
    assert.deepEqual(kindsFor(role, { production: true }), NONE, role);
    for (const production of [false, "unknown", undefined]) assert.deepEqual(kindsFor(role, { production }), kindsFor(role), `${role} ${production}`);
  }
});

test("a caller that changes an answer does not change the table", () => {
  for (const role of [...ENV_ROLES, "unknown"]) {
    const before = structuredClone(kindsFor(role));
    const answer = kindsFor(role);
    if (answer.kinds !== "frame") answer.kinds.push("config");
    answer.requires.length = 0;
    answer.requires.push("changed");
    answer.kinds = "frame";
    assert.deepEqual(kindsFor(role), before, role);
  }
});

test("roleOf: the declared role, `pdi` for a PDI host that declares none, else none", () => {
  const env = { AI4SNOW_HOME: tempDir() };
  const pdi = "dev00000.service-now.com";
  assert.equal(roleOf("none", env), null, "no folder of profiles yet");
  for (const role of ENV_ROLES.filter((name) => name !== "pdi")) {
    writeInstance(env, `on-${role}`, { role });
    assert.equal(roleOf(`on-${role}`, env), role);
  }
  writeInstance(env, "personal", { host: pdi });
  writeInstance(env, "personal-as-test", { host: pdi, role: "test" });
  writeInstance(env, "silent");
  assert.equal(roleOf("personal", env), "pdi");
  assert.equal(roleOf("personal-as-test", env), "test", "a declared role counts over the host");
  assert.equal(roleOf("silent", env), null);
  assert.equal(roleOf("../instances/personal", env), null, "a path is no profile");
});

test("roleOf: a role a person confirmed counts over the profile's, and a profile that does not read is an error", () => {
  const env = { AI4SNOW_HOME: tempDir() };
  writeInstance(env, "acme", { role: "dev" });
  const confirmed = { v: 1, dataClass: "synthetic", role: "uat", confirmedAt: "2026-12-01T00:00:00.000Z", confirmedBy: "profile", applied: "synthetic" };
  writeClassRecord(dataHome(env), "acme", confirmed);
  assert.equal(roleOf("acme", env), "uat");
  const file = writeInstance(env, "broken", { host: "dev00000.service-now.com" });
  writeFileSync(file, `${readFileSync(file, "utf8")}SN_ENVIRONMENT=nowhere\n`);
  assert.throws(() => roleOf("broken", env), /SN_ENVIRONMENT/);
});

test("roleOf: a confirmed role that cannot be used gives no role, not the profile's or the host's", () => {
  const env = { AI4SNOW_HOME: tempDir() };
  const record = { v: 1, dataClass: "synthetic", role: "uat", confirmedAt: "2026-12-01T00:00:00.000Z", confirmedBy: "profile", applied: "synthetic" };
  writeInstance(env, "acme", { role: "dev" });
  writeInstance(env, "personal", { host: "dev00000.service-now.com" });
  for (const name of ["acme", "personal"]) {
    writeClassRecord(dataHome(env), name, record);
    assert.equal(roleOf(name, env), "uat");
    writeFileSync(path.join(dataHome(env), "state", name, CLASS_FILE), "{broken");
    assert.equal(roleOf(name, env), null, name);
    assert.deepEqual(kindsFor(roleOf(name, env)), NONE, name);
  }
});

const ROLE_NAMES = new Set(ENV_ROLES);
const KIND_ANSWERS = new Set([...KINDS, "frame"]);

/**
 * The places of a source (or a JSON file) that map a role to kinds, or a kind to roles: an entry of an object, a pair (a Map's
 * entry, the arguments of a call), a row with one of each, an assignment to a member, a member of a class or an enum, a `case`
 * (an empty one with the next that has statements), and a condition with either of its branches. For the review: names that are
 * not written at that place (a constant as a key, a computed member name, a Set asked with `has`, a split string), a getter, an
 * assignment other than `=`, and what follows an early return or a `case` that has statements but does not end.
 */
function roleTables(file, text) {
  const json = file.endsWith(".json");
  const source = ts.createSourceFile(json ? `${file}.ts` : file, json ? `(${text})` : text, ts.ScriptTarget.Latest, true);
  const nameOf = (node) => {
    if (ts.isStringLiteralLike(node)) return node.text;
    return ts.isIdentifier(node) && ts.isPropertyAssignment(node.parent) && node.parent.name === node ? node.text : undefined;
  };
  const has = (node, names) => names.has(nameOf(node)) || Boolean(ts.forEachChild(node, (child) => has(child, names) || undefined));
  const leads = (from, to) => (has(from, ROLE_NAMES) && has(to, KIND_ANSWERS)) || (has(from, KIND_ANSWERS) && has(to, ROLE_NAMES));
  const pair = (nodes) => nodes.length > 1 && nameOf(nodes[0]) !== undefined && nodes.slice(1).some((node) => leads(nodes[0], node));
  const row = (node) => {
    const values = node.properties.filter(ts.isPropertyAssignment).map((property) => property.initializer);
    return values.some((value) => ROLE_NAMES.has(nameOf(value)) && values.some((other) => other !== value && has(other, KIND_ANSWERS)));
  };
  // `x.test = …` and `x["test"] = …`: only the member that is set, since `.test(…)` of a pattern is no role.
  const member = (node) =>
    ts.isPropertyAccessExpression(node) ? node.name.text : ts.isElementAccessExpression(node) ? nameOf(node.argumentExpression) : undefined;
  const named = (name, to) => to !== undefined && ((ROLE_NAMES.has(name) && has(to, KIND_ANSWERS)) || (KIND_ANSWERS.has(name) && has(to, ROLE_NAMES)));
  const { AmpersandAmpersandToken: AND, BarBarToken: OR, EqualsToken: SET } = ts.SyntaxKind;
  const isTable = (node) => {
    if (ts.isPropertyAssignment(node)) return leads(node.name, node.initializer);
    if (ts.isArrayLiteralExpression(node)) return pair(node.elements);
    if (ts.isCallExpression(node)) return pair(node.arguments);
    if (ts.isObjectLiteralExpression(node)) return row(node);
    if (ts.isPropertyDeclaration(node) || ts.isEnumMember(node)) return named(node.name.text, node.initializer);
    if (ts.isMethodDeclaration(node)) return named(node.name.text, node.body);
    if (ts.isCaseClause(node)) {
      const { clauses } = node.parent;
      const reached = clauses.slice(clauses.indexOf(node)).find((clause) => clause.statements.length > 0);
      return Boolean(reached?.statements.some((statement) => leads(node.expression, statement)));
    }
    if (ts.isIfStatement(node)) return [node.thenStatement, node.elseStatement].some((branch) => branch && leads(node.expression, branch));
    if (ts.isConditionalExpression(node)) return leads(node.condition, node.whenTrue) || leads(node.condition, node.whenFalse);
    if (!ts.isBinaryExpression(node)) return false;
    if (node.operatorToken.kind === SET) return named(member(node.left), node.right);
    return [AND, OR].includes(node.operatorToken.kind) && leads(node.left, node.right);
  };
  const found = [];
  const visit = (node) => {
    if (isTable(node)) found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("AC2: no other module of src/ holds a role-to-kind table", () => {
  const files = globSync("src/**/*.{ts,json}", { cwd: ROOT }).map((file) => file.split(path.sep).join("/"));
  const found = files.flatMap((file) => roleTables(file, readFileSync(path.join(ROOT, file), "utf8")));
  const own = found.filter((place) => place.startsWith("src/environments.ts:"));
  assert.ok(own.length > 0, "the scan sees the table itself");
  assert.deepEqual(
    found.filter((place) => !own.includes(place)),
    [],
    "read kindsFor of src/environments.ts instead",
  );
});

test("AC2: the scan finds a planted second table in each form, and leaves lists and lone names alone", () => {
  const planted = {
    "an object": `const ALLOWED = { pdi: "frame", test: ["data"] };`,
    "an object of flags": `const ALLOWED = { "test": { "schema:add-field": false } };`,
    "a table by kind": `const ROLES = { logic: ["pdi", "dev"] };`,
    "a Map": `const ALLOWED = new Map([["test", ["data"]]]);`,
    "a Map that is filled": `allowed.set("dev", "frame");`,
    rows: `const ROWS = [{ role: "test", kinds: ["data"] }];`,
    "a switch": `switch (role) { case "pdi": case "dev": return "frame"; }`,
    "an if": `if (role === "test") { return ["data"]; }`,
    "a conditional": `const kinds = role === "dev" ? "frame" : [];`,
    "a comparison": `const ok = role === "test" && kind === "data";`,
    "a refusing comparison": `const refused = role !== "test" || kind !== "data";`,
    "an else": `if (role !== "test") { return []; } else { return ["data"]; }`,
    "the other branch of a conditional": `const kinds = role !== "test" ? [] : ["data"];`,
    "an assignment": `ALLOWED.test = ["data"];`,
    "an assignment by name": `ALLOWED["test"] = ["data"];`,
    "a case that falls through to the default": `switch (role) { case "test": default: return ["data"]; }`,
    "a member of a class": `class Allowed { test = ["data"]; }`,
    "an enum": `enum Allowed { test = "data" }`,
    "a method": `const allowed = { test() { return ["data"]; } };`,
  };
  for (const [form, text] of Object.entries(planted)) assert.notDeepEqual(roleTables("src/planted.ts", text), [], form);
  assert.notDeepEqual(roleTables("src/planted.json", `{ "test": { "kinds": ["data"] } }`), [], "a JSON file");
  const other = [
    `const ENV_ROLES = ["pdi", "dev", "test"]; const KIND_NAMES = ["data", "config"];`,
    `type Row = { role: "test"; kind: "data" };`,
    `if (role === "test") return requires; if (kinds === "frame") return true;`,
    `if (/x/.test(name)) return ["data"];`,
  ];
  for (const text of other) assert.deepEqual(roleTables("src/other.ts", text), [], text);
});
