// FIX-266: a write in the script of a `javascript:` value takes the tier and the needs of the same
// write in the script itself, on the parsed path and on the text scan's; `--allow EXEC-QUERY-SCRIPT`
// lifts only that the query runs a script.
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { approvalsFor } from "../support/approve.mjs";

const SCAN = "\nfor each (var x in []) {}";
const PATHS = { parsed: "", scan: SCAN };
const query = (value, before = "") =>
  `${before}var gr = new GlideRecord('incident'); gr.addQuery('caller_id', ${value}); gr.setLimit(5); gr.query(); return gr.next();`;
const inValue = (body) => query(JSON.stringify(`javascript:${body}`));
const flags = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
const judge = (script, over, rest = {}) => judgeScript(script, { flags: flags(over), context: { protected: false }, all: true, ...rest });
const blocking = (verdict) => new Set(verdict.findings.filter((f) => f.action === "block").map((f) => f.rule));
/** The flags that approve the query's script and what the scan asks, and nothing of the write. */
const queryAllowed = (script, rest) => {
  const { findings } = judge(script, {}, rest);
  return { reason: "x", allow: approvalsFor(findings, "EXEC-QUERY-SCRIPT", "ES-RHINO-EXT") };
};

const WRITES = {
  "WRITE-BULK": "var g = new GlideRecord('x_acme_t'); g.addQuery('active', false); g.deleteMultiple();",
  "WRITE-DML": "var g = new GlideRecord('x_acme_t'); g.initialize(); g.insert();",
  "WRITE-PREFERENCE": "gs.getUser().savePreference('x_acme_p', '1');",
  "SIDE-EVENT": "gs.eventQueue('x_acme.e', null, '', '');",
};
const X_WRITES = {
  "WRITE-UNFILTERED-BULK": "var g = new GlideRecord('x_acme_t'); g.deleteMultiple();",
  "WRITE-SECURITY-TABLE":
    "var g = new GlideRecord('sys_security_acl'); g.addQuery('active', false); g.query(); while (g.next()) gs.info(g.name); g.deleteRecord();",
  "EXEC-DYNAMIC": "eval(gs.getProperty('x_acme.p'));",
};

test("a write in a value's script needs --write, on both paths; --allow EXEC-QUERY-SCRIPT, --force and a comment do not lift it", () => {
  for (const [path, tail] of Object.entries(PATHS)) {
    for (const [rule, body] of Object.entries(WRITES)) {
      const script = inValue(body) + tail;
      const at = `${path} ${rule}`;
      const allowed = queryAllowed(script);
      const without = judge(script, allowed);
      assert.equal(without.decision, "block", at);
      assert.ok(blocking(without).has(rule), at);
      assert.ok(!blocking(without).has("EXEC-QUERY-SCRIPT"), at);
      const finding = without.findings.find((f) => f.rule === rule);
      assert.deepEqual([finding.unlock, finding.resolve], ["--write", judge(body).findings.find((f) => f.rule === rule).resolve], at);
      assert.match(finding.message, /^In the script of the javascript: value/, at);
      assert.ok(blocking(judge(script, { ...allowed, force: true })).has(rule), at);
      assert.ok(blocking(judge(`// ai4snow-disable-file ${rule} -- approved\n${script}`, allowed)).has(rule), at);
      assert.ok(!blocking(judge(script, { ...allowed, write: true, force: true })).has(rule), at);
    }
  }
});

test("a tier X finding in a value's script needs its own --allow, on both paths", () => {
  for (const [path, tail] of Object.entries(PATHS)) {
    for (const [rule, body] of Object.entries(X_WRITES)) {
      const script = inValue(body) + tail;
      const allowed = { ...queryAllowed(script), write: true, force: true };
      assert.ok(blocking(judge(script, allowed)).has(rule), `${path} ${rule}`);
      const own = approvalsFor(judge(script).findings, rule);
      assert.ok(!blocking(judge(script, { ...allowed, allow: [...allowed.allow, ...own] })).has(rule), `${path} ${rule}`);
    }
  }
});

test("each table a value's script empties needs its own approval, on one line too", () => {
  const script = inValue("var g = new GlideRecord('x_acme_t'); g.deleteMultiple(); var h = new GlideRecord('x_acme_u'); h.deleteMultiple();");
  for (const tail of Object.values(PATHS)) {
    const tables = judge(script + tail)
      .findings.filter((f) => f.rule === "WRITE-UNFILTERED-BULK")
      .map((f) => f.table);
    assert.deepEqual(tables.sort(), ["x_acme_t", "x_acme_u"]);
  }
});

test("a value's script that only reads, or calls a Script Include, asks for no more than before", () => {
  for (const tail of Object.values(PATHS)) {
    for (const body of ["new x_acme.Ids().list()", "var g = new GlideRecord('x_acme_t'); g.setLimit(1); g.query(); g.next(); g.getUniqueValue()", "java"]) {
      const script = inValue(body) + tail;
      const rules = [...blocking(judge(script, { ...queryAllowed(script), force: true }))].filter((rule) => !rule.startsWith("ES-"));
      assert.deepEqual(rules, [], body);
    }
  }
});

test("a value inside a value's script is judged by its writes too; one past the bound or that does not parse is refused", () => {
  const nest = (depth, body) => {
    let text = body;
    for (let i = 0; i < depth; i++) text = `var a = new GlideRecord('x_acme_t'); a.addQuery('u_a', ${JSON.stringify(`javascript:${text}`)}); a.query();`;
    return inValue(text);
  };
  for (const tail of Object.values(PATHS)) {
    for (const depth of [1, 3]) {
      const script = nest(depth, WRITES["WRITE-BULK"]) + tail;
      assert.ok(blocking(judge(script, queryAllowed(script))).has("WRITE-BULK"), `depth ${depth}`);
    }
    for (const script of [nest(6, WRITES["WRITE-BULK"]), nest(1, "var = ;")]) {
      const verdict = judge(script + tail, { ...queryAllowed(script + tail), write: true, force: true });
      assert.ok(blocking(verdict).has("ANALYZER-INTERNAL"));
    }
    // Joined from constant strings.
    const joined =
      inValue(`var a = new GlideRecord('x_acme_t'); a.addQuery('u_a', 'java' + 'script:gs.eventQueue("x_acme.e", null, "", "")'); a.query();`) + tail;
    assert.ok(blocking(judge(joined, queryAllowed(joined))).has("SIDE-EVENT"));
  }
});

test("a value's script with text built at run time in it is judged by its known writes and by a method name it does not know", () => {
  const before = "var t = gs.getProperty('x_acme.p'); ";
  const table = query(`"javascript:var g = new GlideRecord('" + t + "'); g.addQuery('a', 1); g.deleteMultiple();"`, before);
  assert.ok(blocking(judge(table, queryAllowed(table))).has("WRITE-BULK"));
  // The table is not known: neither the text's stand-in name nor its known part is one.
  for (const name of ["'\" + t + \"'", "'x_acme_\" + t + \"'"]) {
    const script = query(`"javascript:var g = new GlideRecord(${name}); g.addQuery('a', 1); g.deleteMultiple();"`, before);
    for (const tail of Object.values(PATHS)) {
      const found = judge(script + tail).findings.find((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
      assert.equal(found?.resolve, "none", script + tail);
    }
  }
  const member = query(`"javascript:var g = new GlideRecord('x_acme_t'); g." + t + "();"`, before);
  assert.ok(blocking(judge(member, { ...queryAllowed(member), write: true, force: true })).has("EXEC-DYNAMIC-MEMBER"));
});

test("a value that a value's script joins, builds or decodes is judged as the script's own is", () => {
  const event = "gs.eventQueue(1,2,3,4)";
  const inner = {
    "text built at run time": `'sys_id=javascript:gs.eventQueue(1,2,3,' + gs.getUserID() + ')'`,
    "an array's join": `['sys_id=java', 'script:${event}'].join('')`,
    "a character code": `'sys_id=' + String.fromCharCode(106) + 'avascript:${event}'`,
    "a decoded text": `decodeURIComponent('sys_id=%6aavascript:${event}')`,
    "a replaced text": `'sys_id=Xavascript:${event}'.replace('X', 'j')`,
  };
  for (const tail of Object.values(PATHS)) {
    for (const [name, value] of Object.entries(inner)) {
      const script = inValue(`var a = new GlideRecord('x_acme_t'); a.addEncodedQuery(${value}); a.query();`) + tail;
      assert.ok(blocking(judge(script, queryAllowed(script))).has("SIDE-EVENT"), name);
    }
    const grown = inValue(`var z = 'javascript:gs.eventQ'; z += 'ueue(1,2,3,4)'; var a = new GlideRecord('x_acme_t'); a.addQuery('u_a', z); a.query();`) + tail;
    assert.ok(blocking(judge(grown, queryAllowed(grown))).has("SIDE-EVENT"), "+=");
  }
});

test("a method name that text built at run time is part of is EXEC-DYNAMIC-MEMBER", () => {
  const before = "var t = gs.getProperty('x_acme.p'); ";
  const record = "var g = new GlideRecord('x_acme_t'); g.addQuery('a', 1); ";
  for (const body of [`gs." + t + "Property('a', 'b')`, `${record}g.delete" + t + "()`, `${record}g." + t + "Multiple()`, `${record}g['delete" + t + "']()`]) {
    for (const tail of Object.values(PATHS)) {
      const script = query(`"javascript:${body}"`, before) + tail;
      assert.ok(blocking(judge(script, { ...queryAllowed(script), write: true, force: true })).has("EXEC-DYNAMIC-MEMBER"), script);
    }
  }
});

test("text built at run time in a template of a value's script leaves the table or the key it is part of unknown, as in a string", () => {
  const before = "var t = gs.getProperty('x_acme.p'); ";
  const built = '" + t + "';
  const forms = {
    "WRITE-UNRESOLVED-TABLE": ["`x_acme_#`", "`x_#_acme`", "`#`", "`x_${a}_#`", "`#_${a}`", "String.raw`x_acme_#`"].map(
      (table) => `var a = 1, g = new GlideRecord(${table}); g.addQuery('a', 1); g.deleteMultiple();`,
    ),
    "EXEC-DYNAMIC-MEMBER": ["g[`delete#`]();", "g[`#Multiple`]();"].map((call) => `var g = new GlideRecord('x_acme_t'); g.addQuery('a', 1); ${call}`),
  };
  for (const [rule, bodies] of Object.entries(forms)) {
    for (const body of bodies) {
      for (const tail of Object.values(PATHS)) {
        const script = query(`"javascript:${body.replace("#", () => built)}"`, before) + tail;
        assert.ok(blocking(judge(script, { ...queryAllowed(script), write: true, force: true })).has(rule), script);
      }
    }
  }
  // A template with no such text in it, beside one that has it, gives the table it names.
  const known = query(`"javascript:var g = new GlideRecord(\`x_acme_t\`); g.addQuery('a', 1); g.deleteMultiple(); gs.info(\`${built}\`);"`, before);
  const { findings } = judge(known, queryAllowed(known));
  assert.match(findings.find((f) => f.rule === "WRITE-BULK")?.message ?? "", / in x_acme_t\.$/);
  assert.ok(!findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE"));
});

test("text built at run time in a template that is itself a value may complete its javascript: keyword, a tagged template too", () => {
  const before = "var t = gs.getProperty('x_acme.p'); ";
  const built = '" + t + "';
  const writes = "var g = new GlideRecord('x_acme_t'); g.deleteMultiple();";
  for (const tag of ["", "String.raw"]) {
    for (const keyword of ["#script:", "java#script:", "javascript#:"]) {
      for (const [call, field] of [
        ["addEncodedQuery(", "a="],
        ["addQuery('caller_id', ", ""],
      ]) {
        const body = `var h = new GlideRecord('incident'); h.${call}${tag}\`${field}${keyword.replace("#", () => built)}${writes}\`); h.query();`;
        for (const tail of Object.values(PATHS)) {
          const script = query(`"javascript:${body}"`, before) + tail;
          assert.ok(blocking(judge(script, queryAllowed(script))).has("WRITE-BULK"), script);
        }
      }
    }
  }
  // The template's own expressions stay: the table is the one they give.
  const own = query(
    `"javascript:var a = 't', g = new GlideRecord(\`x_acme_${"${a}"}\`); g.addQuery('a', 1); g.deleteMultiple(); gs.info('${built}');"`,
    before,
  );
  assert.match(judge(own, queryAllowed(own)).findings.find((f) => f.rule === "WRITE-BULK")?.message ?? "", / in x_acme_t\.$/);
});

/** Calls whose name the text does not hold as one word. */
const SPELLED = [
  "g['delete' + 'Multiple']()",
  "var m = 'upd' + 'ate'; g[m]()",
  "gs.setPropert\\\\u0079('a', 'b')",
  "(function () {}).constructor('return 1')()",
];

test("a write before text built at run time counts where the script does not parse without that text; a read asks for nothing", () => {
  const before = "var t = gs.getProperty('x_acme.p'); ";
  const write = "var g = new GlideRecord('x_acme_t'); g.addQuery('a', 1); g.deleteMultiple(); ";
  for (const body of [
    `${write}if (" + t`,
    `gs.setProperty('a', 'b'); gs.info(" + t`,
    `gs.setProperty('a', 'b'); gs.info('" + t`,
    ...SPELLED.map((call) => `${call}; if (" + t`),
  ]) {
    for (const tail of Object.values(PATHS)) {
      const script = query(`"javascript:${body}`, before) + tail;
      const verdict = judge(script, { ...queryAllowed(script), write: true, force: true });
      const refused = verdict.findings.find((f) => f.rule === "ANALYZER-INTERNAL");
      assert.equal(refused?.resolve, "none", script);
    }
  }
  for (const body of [`gs.daysAgoStart(" + t + ")"`, `gs.daysAgo(1" + t + ")"`, `gs.dateGenerate('" + t + "', '00:00:00')"`, `gs.daysAgo(" + t`]) {
    const script = query(`"javascript:${body}`, before);
    assert.deepEqual([...blocking(judge(script, queryAllowed(script)))], [], script);
  }
});

test("a Java root a value's script keeps in a name is EXEC-JAVA; the word java alone is not", () => {
  for (const tail of Object.values(PATHS)) {
    for (const body of ["x = java", "x = Packages", "var x = java"]) {
      const script = inValue(body) + tail;
      assert.ok(blocking(judge(script, queryAllowed(script))).has("EXEC-JAVA"), body);
    }
  }
});

test("a rollback record is asked for once: a value's write warns as the script's own does", () => {
  const script = inValue(WRITES["WRITE-DML"]);
  const has = (rollback) => judge(script, {}, rollback ? { rollback: true } : {}).findings.some((f) => f.rule === "WRITE-NO-ROLLBACK");
  assert.deepEqual([has(false), has(true)], [true, false]);
});
