// B-026 (OD-53 I4-U4): every method that the API reference page of a global of the `platform` group
// of src/analyzer/data/server-globals.json documents is a row of the effect catalogue
// (src/analyzer/data/glide-api.json) with its effect, or a read without one; the list, with each
// page as its source, is src/analyzer/data/platform-methods.json. The `platform-internal` group's
// globals have no page: their entries list the catalogue's rows of theirs, so a new row, or a name
// added to the group, is listed too (the open point of B-026: they join, failing closed).
//
// The test fails when a global of either group has no entry, a listed method is neither a catalogue
// row of its effect nor a read that no row gives an effect, or a catalogued method of a global is not
// listed; and, as it cannot read the pages, when a platform global's list is empty, `documented:
// false` or not as long as pinned (outside a named allow-list). It does not cover a method no page
// documents and the catalogue lacks, a documented method listed as a read that has an effect, a
// rename that keeps the count, nor any other global (a scoped API such as `sn_ws` or `sn_atf`, a
// script include): SECURITY.md says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CATALOGUE,
  EFFECT_RULES,
  NAMESPACES,
  SERVER_GLOBALS,
  lookupGlobal,
  lookupMethod,
  nameTokens,
  namespaceEntry,
  namespaceTokenWordIn,
  namespaceWordIn,
  scopeNamespace,
} from "../../build/analyzer/api.js";
import { WRITE_TIER_RULES } from "../../build/analyzer/rules/write.js";

const LISTING = JSON.parse(readFileSync(new URL("../../src/analyzer/data/platform-methods.json", import.meta.url), "utf8"));
const GROUPS = ["platform", "platform-internal"];
const groupNames = (id) => SERVER_GLOBALS.groups.find((group) => group.id === id).names;

/** A source in words: the page's title, never a link or a host. */
const PAGE = /^ServiceNow API reference, [A-Za-z0-9_.]+ \(server, global\)$/;
const NO_PAGE = /^No ServiceNow API reference page/;
const LINK = /https?:|:\/\/|www\.|\.(?:com|net|org|do)\b/i;

/**
 * The platform globals whose entry may list no method of its own: no page lists GlideXMLUtil's
 * (its entry alone is `documented: false`), and GlideRecordSecure's page documents GlideRecord's,
 * which it extends. Any other empty list, or `documented: false`, of the platform group fails.
 */
const NO_METHODS = new Set(["GlideXMLUtil", "GlideRecordSecure"]);
const UNDOCUMENTED = new Set(["GlideXMLUtil"]);
/**
 * How many methods each platform global's entry lists, as its page documents them. The test cannot
 * read the pages, so this is what catches a list cut or grown: a method dropped, or one planted as a
 * read. A rename that keeps the count is not seen (SECURITY.md).
 */
const METHOD_COUNTS = {
  gs: 124,
  GlideRecord: 84,
  GlideRecordSecure: 0,
  GlideAggregate: 21,
  GlideQuery: 32,
  GlideElement: 61,
  GlideDateTime: 76,
  GlideDate: 10,
  GlideTime: 14,
  GlideDuration: 10,
  GlideSchedule: 8,
  GlideSysAttachment: 10,
  GlideSession: 20,
  GlideUser: 29,
  GlideFilter: 4,
  GlideTableHierarchy: 10,
  GlideStringUtil: 17,
  GlideSecureRandomUtil: 4,
  GlideDigest: 12,
  GlideEncrypter: 2,
  GlideCertificateEncryption: 4,
  GlideEmailOutbound: 8,
  GlideLocale: 3,
  GlideOAuthClient: 4,
  GlideScopedEvaluator: 3,
  GlidePluginManager: 2,
  GlideSecurityUtils: 4,
  GlideSysListControl: 4,
  GlideTextReader: 2,
  GlideScriptedProcessor: 3,
  GlideServletRequest: 8,
  GlideServletResponse: 3,
  GlideXMLUtil: 0,
  GlideappCalculationHelper: 2,
  XMLDocument2: 14,
  XMLNode: 12,
  XMLNodeIterator: 2,
  Optional: 11,
  Stream: 12,
  Workflow: 20,
  RESTMessageV2: 26,
  SOAPMessageV2: 20,
  JSUtil: 15,
  ArrayUtil: 9,
  Class: 1,
  AbstractAjaxProcessor: 10,
  GSLog: 23,
  TableUtils: 13,
  DateTimeUtils: 2,
};

/**
 * The problems of a listing against a catalogue, as sentences; none when the two agree.
 * - `names`: the globals each group names, by group;
 * - `listing`: platform-methods.json;
 * - `rows`: the catalogue's method rows;
 * - `lookup(global, method)`: the rows a call of the method on the global triggers (its class, the
 *   classes it extends, prefix rows), as the analyzer looks them up;
 * - `globalRows(name)`: the catalogue's global rows of a name.
 */
function completenessProblems({ names, listing, rows, lookup, globalRows }) {
  const problems = [];
  const entries = new Map();
  for (const entry of listing.globals) {
    if (entries.has(entry.name)) problems.push(`${entry.name}: listed twice`);
    entries.set(entry.name, entry);
  }
  for (const [group, list] of Object.entries(names)) {
    for (const name of list) {
      const entry = entries.get(name);
      if (!entry) problems.push(`${name}: a global of the ${group} group with no entry`);
      else if (entry.group !== group) problems.push(`${name}: listed in the ${entry.group} group, not ${group}`);
    }
  }
  const covered = new Set(Object.values(names).flat());
  for (const entry of listing.globals) {
    if (!covered.has(entry.name)) problems.push(`${entry.name}: listed, but no global of the covered groups`);
    if (typeof entry.source !== "string" || LINK.test(entry.source)) problems.push(`${entry.name}: its source is no page's title in words`);
    else if (entry.documented === false ? !NO_PAGE.test(entry.source) : !PAGE.test(entry.source)) problems.push(`${entry.name}: its source names no page`);
    if (entry.extends !== undefined && !entries.has(entry.extends)) problems.push(`${entry.name}: extends ${entry.extends}, which has no entry`);
    if (entry.group !== "platform") continue;
    // The listing follows pages the test cannot read: an emptied or cut list fails here.
    const count = (entry.methods ?? []).length;
    if (entry.documented === false && !UNDOCUMENTED.has(entry.name))
      problems.push(`${entry.name}: documented: false, but a page of the platform group documents it`);
    if (count === 0 && !NO_METHODS.has(entry.name)) problems.push(`${entry.name}: lists no method`);
    if (count !== METHOD_COUNTS[entry.name]) problems.push(`${entry.name}: lists ${count} methods, pinned at ${METHOD_COUNTS[entry.name] ?? "none"}`);
  }

  const methodsOf = (entry, depth = 0) => {
    const own = new Map((entry.methods ?? []).map((m) => [m.method, m]));
    const base = entry.extends !== undefined && depth < 8 ? entries.get(entry.extends) : undefined;
    if (base) for (const [name, m] of methodsOf(base, depth + 1)) if (!own.has(name)) own.set(name, m);
    return own;
  };

  for (const entry of listing.globals) {
    const seen = new Set();
    for (const m of entry.methods ?? []) {
      if (seen.has(m.method)) problems.push(`${entry.name}.${m.method}: listed twice`);
      seen.add(m.method);
    }
    for (const [name, m] of methodsOf(entry)) {
      const at = `${entry.name}.${name}`;
      if (m.effect !== "read" && !EFFECT_RULES.includes(m.effect)) {
        problems.push(`${at}: unclassified (effect ${JSON.stringify(m.effect)}), neither a catalogue rule nor read`);
        continue;
      }
      // A prefix row (`activate*`) is listed by its pattern: the catalogue must have that row.
      const found = name.endsWith("*") ? rows.filter((row) => row.class === entry.name && row.method === name) : lookup(entry.name, name);
      const effects = found.filter((row) => row.rule !== null);
      if (m.effect === "read") {
        if (effects.length > 0) problems.push(`${at}: listed as read, but the catalogue gives it ${effects.map((row) => row.rule).join(", ")}`);
        if (m.documented === false && found.length === 0) problems.push(`${at}: listed although no page documents it and the catalogue has no row`);
      } else if (!effects.some((row) => row.rule === m.effect)) {
        problems.push(`${at}: listed as ${m.effect}, but no catalogue row gives it that effect`);
      }
    }
    const rule = globalRows(entry.name).find((row) => row.rule !== null)?.rule;
    if ((entry.reference ?? undefined) !== rule) {
      problems.push(`${entry.name}: a reference to it is ${entry.reference ?? "no effect"} in the listing, ${rule ?? "no effect"} in the catalogue`);
    }
  }
  for (const row of rows) {
    const entry = entries.get(row.class);
    if (entry && !(entry.methods ?? []).some((m) => m.method === row.method))
      problems.push(`${row.class}.${row.method}: a catalogue row of a global, not listed`);
  }
  return problems;
}

const LIVE = {
  names: Object.fromEntries(GROUPS.map((group) => [group, groupNames(group)])),
  listing: LISTING,
  rows: CATALOGUE.methods,
  lookup: lookupMethod,
  globalRows: (name) => lookupGlobal(name).filter((row) => row.name === name),
};
const copy = (value) => JSON.parse(JSON.stringify(value));
/** What a mutated copy adds to the problems of the data as it is (none, once the two agree). */
const added = (problems) => {
  const baseline = new Set(completenessProblems(LIVE));
  return problems.filter((p) => !baseline.has(p));
};

test("every global of the platform group, and of the platform-internal group, has an entry; each documented method is a catalogue row of its effect or a read; each catalogued method of one is listed", (t) => {
  const platform = LISTING.globals.filter((entry) => entry.group === "platform");
  t.diagnostic(
    `${platform.length} platform globals, ${platform.reduce((n, entry) => n + entry.methods.length, 0)} methods; ` +
      `${LISTING.globals.length - platform.length} platform-internal globals`,
  );
  assert.equal(platform.length, groupNames("platform").length);
  assert.deepEqual(completenessProblems(LIVE), []);
});

test("the completeness test fails on a removed effect row", () => {
  for (const id of ["GlideRecord.deleteRecord", "gs.workflowFlush", "RESTMessageV2.execute"]) {
    const removed = (rows) => rows.filter((row) => row.id !== id);
    const problems = completenessProblems({ ...LIVE, rows: removed(CATALOGUE.methods), lookup: (global, method) => removed(lookupMethod(global, method)) });
    const [cls, method] = [id.slice(0, id.lastIndexOf(".")), id.slice(id.lastIndexOf(".") + 1)];
    assert.ok(
      problems.some((p) => p.startsWith(`${cls}.${method}: listed as `) && p.endsWith("but no catalogue row gives it that effect")),
      `${id}: ${problems.join("; ")}`,
    );
  }
});

test("the completeness test fails on an unclassified method, and on an effect listed as a read", () => {
  const listing = copy(LISTING);
  const gs = listing.globals.find((entry) => entry.name === "gs");
  gs.methods.push({ method: "kgfixPlanted", effect: "unknown" }, { method: "kgfixUnmarked" });
  gs.methods.find((m) => m.method === "setProperty").effect = "read";
  assert.deepEqual(added(completenessProblems({ ...LIVE, listing })), [
    "gs: lists 126 methods, pinned at 124",
    "gs.setProperty: listed as read, but the catalogue gives it WRITE-PROPERTY",
    'gs.kgfixPlanted: unclassified (effect "unknown"), neither a catalogue rule nor read',
    "gs.kgfixUnmarked: unclassified (effect undefined), neither a catalogue rule nor read",
  ]);
});

test("the completeness test fails on a platform global without an entry, a catalogued method not listed, a reference that disagrees and a source with a link", () => {
  const listing = copy(LISTING);
  listing.globals = listing.globals.filter((entry) => entry.name !== "Workflow");
  listing.globals.find((entry) => entry.name === "RESTMessageV2").reference = undefined;
  listing.globals.find((entry) => entry.name === "GlideDate").source = "https://example.service-now.com/docs";
  const planted = { kind: "method", id: "GlideUser.kgfixPlanted", class: "GlideUser", method: "kgfixPlanted", rule: "WRITE-PREFERENCE" };
  const problems = completenessProblems({ ...LIVE, listing, rows: [...CATALOGUE.methods, planted] });
  assert.deepEqual(added(problems), [
    "Workflow: a global of the platform group with no entry",
    "GlideDate: its source is no page's title in words",
    "RESTMessageV2: a reference to it is no effect in the listing, SIDE-OUTBOUND in the catalogue",
    "GlideUser.kgfixPlanted: a catalogue row of a global, not listed",
  ]);
});

test("the completeness test fails on an emptied global, a documented one marked documented: false, a documented method dropped and an uncatalogued one planted as a read", () => {
  const listing = copy(LISTING);
  const entryOf = (name) => listing.globals.find((entry) => entry.name === name);
  entryOf("GlideDate").methods = [];
  Object.assign(entryOf("GlideTime"), { documented: false, methods: [] });
  entryOf("GlideDuration").methods = entryOf("GlideDuration").methods.filter((m) => m.method !== "getValue");
  entryOf("GlideSchedule").methods.push({ method: "kgfixPlanted", effect: "read" });
  const problems = added(completenessProblems({ ...LIVE, listing }));
  for (const expected of [
    "GlideDate: lists no method",
    "GlideDate: lists 0 methods, pinned at 10",
    "GlideTime: documented: false, but a page of the platform group documents it",
    "GlideTime: lists no method",
    "GlideTime: lists 0 methods, pinned at 14",
    "GlideDuration: lists 9 methods, pinned at 10",
    "GlideSchedule: lists 9 methods, pinned at 8",
  ])
    assert.ok(problems.includes(expected), `${expected}: ${problems.join("; ")}`);
});

test("the listing's data: a version, sorted names under each global, and an effect for every method", () => {
  assert.equal(LISTING.version, 1);
  assert.ok(Array.isArray(LISTING.$comment) && LISTING.$comment.length > 0);
  for (const entry of LISTING.globals) {
    for (const m of entry.methods)
      assert.deepEqual(
        Object.keys(m).filter((key) => !["method", "effect", "note", "documented"].includes(key)),
        [],
        `${entry.name}.${m.method}`,
      );
    const names = entry.methods.map((m) => m.method);
    assert.deepEqual(names, [...names].sort(), `${entry.name}: methods in order`);
  }
});

// The catalogue's namespaces (B-026): a member of `sn_atf` the rows do not list is judged by its name.
test("the catalogue's namespaces: sn_atf, judged as EXEC-ATF, a tier-W rule the write rule reports, by lower-case words", () => {
  assert.deepEqual(
    NAMESPACES.map((entry) => [entry.prefix, entry.rule, entry.verified]),
    [["sn_atf", "EXEC-ATF", false]],
  );
  for (const entry of NAMESPACES) {
    assert.ok(scopeNamespace(entry.prefix), `${entry.prefix} is an application scope's namespace`);
    assert.equal(WRITE_TIER_RULES.find((rule) => rule.id === entry.rule)?.tier, "W", "the write rule reports it");
    assert.ok(entry.words.length > 0 && entry.words.every((word) => /^[a-z]+$/.test(word)));
    assert.equal(new Set(entry.words).size, entry.words.length);
    assert.match(entry.effect, /\w/);
  }
  assert.equal(namespaceEntry("global.sn_atf")?.prefix, "sn_atf");
  assert.equal(namespaceEntry("sn_atfx"), undefined);
  const atf = namespaceEntry("sn_atf");
  for (const name of ["ScheduledRunsExecutor", "ExecuteUserTest", "startAll", "RUNNER", "rerun", "scheduleSuite"]) assert.ok(namespaceWordIn(atf, name), name);
  for (const name of ["getResults", "TestHelper", "AutomatedTestingFramework", "isDebugEnabled"]) assert.ok(!namespaceWordIn(atf, name), name);
  // On a value the analyzer cannot type: a word at the start or the end of a token of the name.
  assert.deepEqual(nameTokens("ATFRunner_run2Now$x"), ["atf", "runner", "run", "now", "x"]);
  for (const name of ["start_time", "runAll", "ExecuteUserTest", "rerun", "restartAll", "requeued", "rescheduling", "testrun", "autoexecute", "jobRunner"])
    assert.ok(namespaceTokenWordIn(atf, name), name);
  for (const name of ["truncated", "trunkLine", "brunch", "getResults", "TestHelper", "isDebugEnabled"]) assert.ok(!namespaceTokenWordIn(atf, name), name);
});
