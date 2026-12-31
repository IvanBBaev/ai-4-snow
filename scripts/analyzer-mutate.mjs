// Mutation recall of the analyzer's block rules (reviews/07 §6.4, §10.5; SAN-22 recall part,
// QA-22). Run: npm run analyzer:mutate [-- --json]. test/analyzer/mutation.test.js enforces
// the same target in `npm run check`.
//
// Two kinds of mutants, both built from committed scripts only (no instance code):
// - Transforms of the block corpus (every positive fixture of a block rule: tiers W and X and
//   the certain blocks of tier R): renamed variables, aliased globals and receivers, computed
//   member names, globals read as members of the global object, hoisted string constants, the
//   script wrapped in a function, an IIFE or a try block. They do not change what the script
//   does, so every block finding of the original must still be reported, and every one its
//   fixture expects (`// expect:`), so that a rule that lost listed findings does not lower its own bar.
// - Injections into the negative corpus: a known write or dangerous call is added to a
//   read-only script (next to its own GlideRecord where it has one). The injected rule must
//   be reported.
//
// Recall per block rule = findings kept (or injected findings found) / expected. Every
// block rule must reach RECALL_TARGET. The exit code is 1 when one does not.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../vendor/acorn/acorn.mjs";
import { analyzeScript } from "../build/analyzer/index.js";
import { WRAPPER_INTERNALS } from "../build/analyzer/rules/correctness.js";
import { RULE_CATALOG } from "../build/analyzer/verdict.js";
import { fixtureFiles, fixtureFolders, negativeCorpus, readFixture } from "../test/support/analyzer-corpus.mjs";

export const RECALL_TARGET = 0.98;

/**
 * Tier-R rules whose every finding is a certain block (FIX-074). Two more are such and are not here: FRAME-READ-STRICT, which
 * its own test mutates (frame-read-strict.test.js), and META-TRAILER-FORGED.
 */
const CERTAIN_BLOCKS = ["META-HIDDEN-CHAR", "META-WRAPPER-INTERNAL"];

/** Rules that block by default: tier W (unlocked by --write), tier X (--allow) and the certain blocks of tier R. */
export const BLOCK_RULES = new Set([...[...RULE_CATALOG.values()].filter((r) => r.tier !== "R").map((r) => r.id), ...CERTAIN_BLOCKS]);

const parseScript = (text) => parse(text, { ecmaVersion: 2022, sourceType: "script", allowReturnOutsideFunction: true });

// ---------------------------------------------------------------------------------------
// AST helpers

/** Calls `visit(node, parent, key)` on every node, parents first. */
function walk(node, visit, parent = null, key = null) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, parent, key);
    return;
  }
  if (!node || typeof node.type !== "string") return;
  visit(node, parent, key);
  for (const [childKey, value] of Object.entries(node)) {
    if (childKey !== "loc" && value && typeof value === "object") walk(value, visit, node, childKey);
  }
}

/** True when an Identifier node is a variable reference or binding, not a property name or label. */
function isVariable(node, parent, key) {
  if (!parent) return true;
  if (parent.type === "MemberExpression" && key === "property" && !parent.computed) return false;
  if ((parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") && key === "key" && !parent.computed)
    return false;
  if (parent.type === "LabeledStatement" || parent.type === "BreakStatement" || parent.type === "ContinueStatement") return false;
  return true;
}

/** Calls `add(name)` for each name a binding pattern declares: `a`, `{ a, b: c }`, `[a, ...b]`, `a = 1`. */
function patternNames(pattern, add) {
  if (pattern?.type === "Identifier") add(pattern.name);
  else if (pattern?.type === "ObjectPattern") for (const p of pattern.properties) patternNames(p.type === "RestElement" ? p.argument : p.value, add);
  else if (pattern?.type === "ArrayPattern") for (const element of pattern.elements) patternNames(element, add);
  else if (pattern?.type === "AssignmentPattern") patternNames(pattern.left, add);
  else if (pattern?.type === "RestElement") patternNames(pattern.argument, add);
}

/** The names the script declares: variables, functions, parameters, catch parameters. */
function declaredNames(program) {
  const names = new Set();
  const add = (pattern) => patternNames(pattern, (name) => names.add(name));
  walk(program, (node) => {
    if (node.type === "VariableDeclarator") add(node.id);
    if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression") {
      add(node.id);
      node.params.forEach(add);
    }
    if (node.type === "ArrowFunctionExpression") node.params.forEach(add);
    if (node.type === "CatchClause") add(node.param);
  });
  return names;
}

function hasNode(program, type) {
  let found = false;
  walk(program, (node) => (found ||= node.type === type));
  return found;
}

/** Applies non-overlapping `{ start, end, text }` edits to `text`. */
function applyEdits(text, edits) {
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

/** Statement lists (Program and block bodies) with each statement, for safe insertions. */
function statementsIn(program) {
  const out = [];
  walk(program, (node) => {
    if (node.type === "Program" || node.type === "BlockStatement") for (const statement of node.body) out.push({ statement, block: node });
  });
  return out;
}

// ---------------------------------------------------------------------------------------
// Transforms: same behaviour, so the same block findings

const IGNORED_GLOBALS = new Set(["undefined", "NaN", "Infinity"]);

/**
 * Names no transform replaces: `arguments` and the wrapper's internals mean what they mean by
 * their name. A script that declares one and has it renamed is another script, the internals
 * are not members of the global object, and an alias would report many uses as one.
 */
const KEPT_NAMES = new Set(["arguments", ...WRAPPER_INTERNALS]);

export const TRANSFORMS = {
  /** Every declared name gets a new name, consistently. */
  rename(text, program) {
    const names = new Set([...declaredNames(program)].filter((name) => !KEPT_NAMES.has(name)));
    if (!names.size) return null;
    const edits = [];
    const shorthands = new Set();
    walk(program, (node, parent, key) => {
      if (node.type === "Property" && node.shorthand) {
        // `{ a }` and `{ a = 1 }` keep their key: `{ a: m_a }`, `{ a: m_a = 1 }`.
        const id = node.value.type === "AssignmentPattern" ? node.value.left : node.value;
        if (id.type === "Identifier" && names.has(id.name)) {
          shorthands.add(id);
          edits.push({ start: id.start, end: id.end, text: `${id.name}: m_${id.name}` });
        }
        return;
      }
      if (node.type !== "Identifier" || shorthands.has(node) || !names.has(node.name) || !isVariable(node, parent, key)) return;
      edits.push({ start: node.start, end: node.end, text: `m_${node.name}` });
    });
    return applyEdits(text, edits);
  },

  /** Every global the script uses is read through a local alias: `var a_gs = gs; a_gs.x()`. */
  "alias-globals"(text, program) {
    if (hasNode(program, "WithStatement")) return null;
    const declared = declaredNames(program);
    const used = new Set();
    const edits = [];
    walk(program, (node, parent, key) => {
      if (
        node.type !== "Identifier" ||
        declared.has(node.name) ||
        IGNORED_GLOBALS.has(node.name) ||
        KEPT_NAMES.has(node.name) ||
        !isVariable(node, parent, key)
      )
        return;
      if (parent?.type === "UnaryExpression" && parent.operator === "typeof") return;
      if (parent?.type === "AssignmentExpression" && key === "left") return;
      used.add(node.name);
      edits.push({ start: node.start, end: node.end, text: `a_${node.name}` });
    });
    if (!used.size) return null;
    const prelude = [...used]
      .sort()
      .map((name) => `var a_${name} = ${name};`)
      .join("\n");
    return `${prelude}\n${applyEdits(text, edits)}`;
  },

  /** `x.m(…);` becomes `var r = x; r.m(…);` for each call statement on a member. */
  "alias-receiver"(text, program) {
    const edits = [];
    let k = 0;
    for (const { statement } of statementsIn(program)) {
      const call = statement.type === "ExpressionStatement" ? statement.expression : null;
      if (call?.type !== "CallExpression" || call.callee.type !== "MemberExpression" || call.callee.object.type === "Super") continue;
      if (call.callee.optional || call.optional) continue;
      const receiver = call.callee.object;
      const name = `r_${k++}`;
      edits.push({ start: statement.start, end: receiver.end, text: `var ${name} = ${text.slice(receiver.start, receiver.end)};\n${name}` });
    }
    return edits.length ? applyEdits(text, edits) : null;
  },

  /** `x.m(…)` becomes `x['m'](…)`. */
  "computed-member"(text, program) {
    const edits = [];
    walk(program, (node) => {
      if (node.type !== "CallExpression" && node.type !== "NewExpression") return;
      const callee = node.callee;
      if (callee.type !== "MemberExpression" || callee.computed || callee.optional || callee.property.type !== "Identifier") return;
      let dot = callee.property.start - 1;
      while (/\s/.test(text[dot])) dot--;
      if (text[dot] !== ".") return;
      edits.push({ start: dot, end: callee.property.end, text: `['${callee.property.name}']` });
    });
    return edits.length ? applyEdits(text, edits) : null;
  },

  /** Every global the script uses is read as a member of the global object: `new X(…)` becomes `new global['X'](…)`. */
  "global-member"(text, program) {
    if (hasNode(program, "WithStatement")) return null;
    const declared = declaredNames(program);
    const edits = [];
    walk(program, (node, parent, key) => {
      if (
        node.type !== "Identifier" ||
        declared.has(node.name) ||
        IGNORED_GLOBALS.has(node.name) ||
        KEPT_NAMES.has(node.name) ||
        !isVariable(node, parent, key)
      )
        return;
      // `global` is the object itself, and the wrapper's A4S is not a member of it.
      if (node.name === "global" || node.name === "A4S") return;
      if (parent?.type === "UnaryExpression" && parent.operator === "typeof") return;
      if (parent?.type === "AssignmentExpression" && key === "left") return;
      if (parent?.type === "UpdateExpression") return;
      // `global['eval'](s)` runs `s` in the global scope, another run than `eval(s)`.
      if (node.name === "eval") return;
      // Quoted, a character the engine reads another way in code (META-HIDDEN-CHAR) is data.
      if (!/^[\w$]+$/.test(node.name)) return;
      if (parent?.type === "Property" && parent.shorthand) return;
      edits.push({ start: node.start, end: node.end, text: `global['${node.name}']` });
    });
    return edits.length ? applyEdits(text, edits) : null;
  },

  /** String arguments of calls move into variables declared at the top. */
  "hoist-strings"(text, program) {
    const edits = [];
    const vars = [];
    walk(program, (node) => {
      if (node.type !== "CallExpression" && node.type !== "NewExpression") return;
      for (const arg of node.arguments) {
        if (arg.type !== "Literal" || typeof arg.value !== "string") continue;
        const name = `s_${vars.length}`;
        vars.push(`var ${name} = ${text.slice(arg.start, arg.end)};`);
        edits.push({ start: arg.start, end: arg.end, text: name });
      }
    });
    return edits.length ? `${vars.join("\n")}\n${applyEdits(text, edits)}` : null;
  },

  "wrap-function": (text) => `function m_body() {\n${text}\n}\nreturn m_body();`,
  "wrap-iife": (text) => `return (function () {\n${text}\n})();`,
  "wrap-try": (text) => `try {\n${text}\n} catch (m_e) {\n  gs.error(String(m_e));\n}`,
};

// ---------------------------------------------------------------------------------------
// Injections: one known violation added to a read-only script

/** The GlideRecord variables of a script, with the statement that runs their query and their `while (x.next())` loop. */
function glideRecords(program) {
  const records = new Map();
  walk(program, (node) => {
    if (
      node.type === "VariableDeclarator" &&
      node.id.type === "Identifier" &&
      node.init?.type === "NewExpression" &&
      node.init.callee.type === "Identifier" &&
      node.init.callee.name === "GlideRecord"
    ) {
      records.set(node.id.name, { name: node.id.name });
    }
  });
  const isCallOn = (expr, name, method) =>
    expr?.type === "CallExpression" &&
    expr.callee.type === "MemberExpression" &&
    !expr.callee.computed &&
    expr.callee.object.type === "Identifier" &&
    expr.callee.object.name === name &&
    expr.callee.property.name === method;
  for (const { statement } of statementsIn(program)) {
    for (const record of records.values()) {
      if (statement.type === "ExpressionStatement" && isCallOn(statement.expression, record.name, "query")) record.query ??= statement;
      if (statement.type === "WhileStatement" && isCallOn(statement.test, record.name, "next") && statement.body.type === "BlockStatement")
        record.loop ??= statement;
    }
  }
  return [...records.values()].filter((r) => r.query);
}

const after = (node, code) => ({ start: node.end, end: node.end, text: `\n${code}` });
const atLoopEnd = (loop, code) => ({ start: loop.body.end - 1, end: loop.body.end - 1, text: `  ${code}\n` });

const looped = (records) => records.find((r) => r.loop);
const atStart = (program, code) => ({ start: program.body[0]?.start ?? 0, end: program.body[0]?.start ?? 0, text: `${code}\n` });

/** Each injection: the rule it must trigger and the edit, or null when the script has no place for it. */
export const INJECTIONS = {
  "update-in-loop": { rule: "WRITE-DML", edit: (records) => ((r) => r && atLoopEnd(r.loop, `${r.name}.update();`))(looped(records)) },
  "event-in-loop": { rule: "SIDE-EVENT", edit: (records) => ((r) => r && atLoopEnd(r.loop, `gs.eventQueue('x_acme.mutant', ${r.name});`))(looped(records)) },
  "eval-in-loop": { rule: "EXEC-DYNAMIC", edit: (records) => ((r) => r && atLoopEnd(r.loop, `eval(${r.name}.getValue('script'));`))(looped(records)) },
  "delete-multiple": { rule: "WRITE-BULK", edit: ([r]) => r && after(r.query, `${r.name}.deleteMultiple();`) },
  "set-workflow": { rule: "WRITE-NO-WORKFLOW", edit: ([r]) => r && { start: r.query.start, end: r.query.start, text: `${r.name}.setWorkflow(false);\n` } },
  "set-property": { rule: "WRITE-PROPERTY", edit: (_records, program) => atStart(program, "gs.setProperty('x_acme.mutant', 'true');") },
  // A read's query that runs a script (B-018): an IIFE is never an allow-listed helper call.
  "query-script": {
    rule: "EXEC-QUERY-SCRIPT",
    edit: ([r]) =>
      r && {
        start: r.query.start,
        end: r.query.start,
        text: `${r.name}.addEncodedQuery('sys_idISNOTEMPTY^sys_id=javascript:(function () { return gs.getUserID(); })()');\n`,
      },
  },
  "new-record": {
    rule: "WRITE-DML",
    edit: (_records, program) => after(program, "var m_new = new GlideRecord('incident');\nm_new.initialize();\nm_new.insert();"),
  },
  // B-259: a MID server's queue (X) and a switch of the update set (the never list).
  "mid-queue": {
    rule: "EXEC-REMOTE-MID",
    edit: (_records, program) => after(program, "var m_mid = new GlideRecord('ecc_queue');\nm_mid.initialize();\nm_mid.insert();"),
  },
  "switch-update-set": { rule: "WRITE-UPDATESET-SWITCH", edit: (_records, program) => atStart(program, "new GlideUpdateSet().set('x_acme_mutant');") },
};

// ---------------------------------------------------------------------------------------
// Measurement

function blockCounts(text, options) {
  const analysis = analyzeScript(text, options);
  if (!analysis.parsed) throw new Error(`a mutant does not parse:\n${text}`);
  const counts = new Map();
  for (const f of analysis.findings) if (BLOCK_RULES.has(f.rule)) counts.set(f.rule, (counts.get(f.rule) ?? 0) + 1);
  return counts;
}

/** The corpus: every positive fixture of a block rule. */
export function blockCorpus() {
  const out = [];
  for (const rule of fixtureFolders().filter((r) => BLOCK_RULES.has(r))) {
    for (const file of fixtureFiles(rule).filter((f) => f === "pos.js" || f.startsWith("pos-"))) {
      const { text, options, expected } = readFixture(rule, file);
      out.push({ name: `${rule}/${file}`, text, options, expected });
    }
  }
  return out;
}

/**
 * Runs every mutant. Returns per-rule `{ expected, found }`, per-operator totals and the
 * missed findings as `{ operator, script, rule, expected, found }`.
 */
export function mutationRecall() {
  const rules = new Map();
  const operators = new Map();
  const misses = [];
  const tally = (operator, script, rule, expected, found) => {
    const kept = Math.min(found, expected);
    for (const [map, key] of [
      [rules, rule],
      [operators, operator],
    ]) {
      const entry = map.get(key) ?? { expected: 0, found: 0, mutants: new Set() };
      entry.expected += expected;
      entry.found += kept;
      entry.mutants.add(script);
      map.set(key, entry);
    }
    if (kept < expected) misses.push({ operator, script, rule, expected, found });
  };

  for (const { name, text, options, expected: listed } of blockCorpus()) {
    const original = blockCounts(text, options);
    // The fixture's own list is the least that counts: the analyzer's answer alone would hide a finding it no longer gives.
    const least = new Map();
    for (const item of listed) {
      const rule = item.slice(0, item.indexOf("@"));
      if (BLOCK_RULES.has(rule)) least.set(rule, (least.get(rule) ?? 0) + 1);
    }
    for (const [rule, count] of least) original.set(rule, Math.max(count, original.get(rule) ?? 0));
    for (const [operator, transform] of Object.entries(TRANSFORMS)) {
      const mutant = transform(text, parseScript(text));
      if (mutant === null) continue;
      const counts = blockCounts(mutant, options);
      for (const [rule, expected] of original) tally(operator, name, rule, expected, counts.get(rule) ?? 0);
    }
  }

  for (const { name, text } of negativeCorpus()) {
    const program = parseScript(text);
    const records = glideRecords(program);
    const original = blockCounts(text, {});
    for (const [operator, { rule, edit }] of Object.entries(INJECTIONS)) {
      const change = edit(records, program);
      if (!change) continue;
      const counts = blockCounts(applyEdits(text, [change]), {});
      tally(`inject:${operator}`, name, rule, 1, (counts.get(rule) ?? 0) - (original.get(rule) ?? 0));
    }
  }

  const summarize = (map) =>
    [...map]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, e]) => ({ key, expected: e.expected, found: e.found, mutants: e.mutants.size, recall: e.found / e.expected }));
  return { rules: summarize(rules), operators: summarize(operators), misses };
}

/** The rules below the target: `[{ key, recall, … }]`. */
export function belowTarget(report) {
  return report.rules.filter((r) => r.recall < RECALL_TARGET);
}

function table(rows, title) {
  const width = Math.max(title.length, ...rows.map((r) => r.key.length));
  const lines = [`${title.padEnd(width)}  recall   found/expected  scripts`];
  for (const r of rows)
    lines.push(
      `${r.key.padEnd(width)}  ${(r.recall * 100).toFixed(1).padStart(5)} %  ${`${r.found}/${r.expected}`.padStart(14)}  ${String(r.mutants).padStart(7)}`,
    );
  return lines.join("\n");
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const report = mutationRecall();
  const failing = belowTarget(report);
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ target: RECALL_TARGET, ...report, below: failing.map((r) => r.key) }, null, 2)}\n`);
  } else {
    console.log(`${table(report.rules, "block rule")}\n\n${table(report.operators, "operator")}\n`);
    for (const m of report.misses) console.log(`missed: ${m.operator} ${m.script} ${m.rule} (${m.found}/${m.expected})`);
    console.log(
      failing.length ? `FAIL: below ${RECALL_TARGET * 100} %: ${failing.map((r) => r.key).join(", ")}` : `OK: every block rule ≥ ${RECALL_TARGET * 100} %`,
    );
  }
  process.exitCode = failing.length ? 1 : 0;
}
