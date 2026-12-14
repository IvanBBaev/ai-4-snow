// The platform-facts register (B-990; OD-28 Q7, F1; OD-39 C17; OD-58 I4-Q29, I4-Q30; OD-61 E1-SF-4;
// OD-63 E3-Q1): docs/verification/platform-facts.md holds one row per fact, written by hand in
// register form, and docs/verification/README.md holds its rules. The format test passes on the
// register and fails on each planted case: a row without an id, a fact, a family, a date, a status
// or a source; a status outside the four; a source other than validation, employer or pdi; `none`
// in a row that is not provisional; and the README's other rules: an id PF-<a–d>-<n> given once, a
// date YYYY-MM-DD, the register form, a provisional row that gates something, a sys_id, a hash or a
// commit of another form, a row with the wrong number of cells, a header without a column, and a
// table that a blank line splits, that lacks its delimiter row or that has a row without its leading
// pipe, so that no row escapes the checks. B-153 (OD-63 E3-Q1; OD-58 I4-Q30): one window line above
// the table, `D6 ended <date>` and nothing else, and a row seen only on employer instances stays
// provisional until a PDI observes it. FIX-096: an assumption nobody has observed has its own form: its
// result is `not observed: assumed by <item>` and nothing else, every field of a probe is `none`, and
// it is provisional, so an observed fact cannot take it.
//
// B-137 (OD-28 Q7, F1): the fact kit. An observed or later row
// rests on scripts that scripts/fact-script.mjs generates from the shipped code, with their hashes,
// an oracle and a control; every marker in src/ names its row or the item that observes the fact;
// fact-script's output is byte-stable and its sha256 is check's scriptHash; and the identifier gate
// passes on the register and fails on a host planted in it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";
import { ENTRIES, main as factScript } from "../scripts/fact-script.mjs";
import { runGate } from "../scripts/identifier-gate.mjs";
import { denyListMatcher } from "./support/fixture-guard.mjs";
import { tempDir } from "./support/tmp.mjs";

const register = readFileSync(new URL("../docs/verification/platform-facts.md", import.meta.url), "utf8");

const COLUMNS = [
  "id",
  "fact",
  "generator",
  "script sha256",
  "CLI commit",
  "oracle",
  "control",
  "result",
  "family",
  "patch",
  "domain separation",
  "session zone",
  "date",
  "status",
  "source",
  "gates",
];
const STATUSES = ["provisional", "observed", "verified-family", "contradicted"];
const SOURCES = ["validation", "employer", "pdi"];
const SYS_ID = /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/i;
/** The day OD-63 (E3-Q1) ended the validation window; only a decision epoch changes it. */
const D6_ENDED = "2026-12-13";
/** The whole result of an assumption: a fact a check rests on that nobody has observed (FIX-096). */
const ASSUMED = /^not observed: assumed by ([A-Z]+-\d+)$/;
/** The fields an assumption has none of: what a probe or an instance would fill. */
const PROBED = ["generator", "script sha256", "CLI commit", "oracle", "control", "family", "patch", "domain separation", "session zone", "source"];
const isItem = (id) => id !== undefined && existsSync(new URL(`../docs/backlog/${id}.md`, import.meta.url));
const WINDOW_LINE = (date) => `Employer instances are no longer used: D6 ended ${date}; their facts stay \`provisional\` until a PDI observes them.`;
/** A line that speaks of the window: it must be the one window line. */
const WINDOWISH = /D6|no longer used|window/i;

/** A table line's cells, trimmed; an escaped pipe stays inside its cell. */
function cells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

/** A value without the code span around it: `none` reads none. */
const bare = (cell) => cell.replace(/^`([^`]*)`$/, "$1");

const isDate = (value) => {
  const day = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
};

/**
 * The fact table: its header and the header's line number, whether the delimiter row follows it,
 * per row its line number, its cells and a reader by column, and the table lines after its end.
 */
function factTable(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => /^\|\s*id\s*\|/.test(line));
  if (start === -1) return { header: [], rows: [], strays: [] };
  const header = cells(lines[start]);
  const next = lines[start + 1] ?? "";
  const delimiter = cells(next);
  const delimited = next.trimStart().startsWith("|") && delimiter.length === header.length && delimiter.every((cell) => /^:?-{3,}:?$/.test(cell));
  const rows = [];
  let end = start + 2;
  // A table ends at a blank line: a later line without a leading pipe still renders as a row.
  for (; end < lines.length && lines[end].trim() !== ""; end++) {
    const values = cells(lines[end]);
    rows.push({ line: end + 1, values, get: (column) => bare(values[header.indexOf(column)] ?? "") });
  }
  const strays = lines.flatMap((line, k) => (k > end && line.trimStart().startsWith("|") ? [k + 1] : []));
  return { header, headerLine: start + 1, delimited, rows, strays };
}

/** The window line's problems: exactly one, above the table, the exact text with OD-63's date. */
function windowProblems(text, headerLine) {
  const lines = text.split("\n");
  // Any prose line that speaks of the window, above or below the table; table rows and headings aside.
  const found = lines.flatMap((line, k) => (WINDOWISH.test(line) && !/^\s*[|#]/.test(line) ? [{ line, number: k + 1 }] : []));
  if (found.length === 0) return ["no window line above the fact table"];
  const out = [];
  if (found.length > 1) out.push(`${found.length} window lines: one only`);
  for (const { line, number } of found) {
    const date = /D6 ended (\S+?);/.exec(line)?.[1];
    if (number > headerLine) out.push(`line ${number}: a window line below the fact table`);
    else if (!date) out.push(`line ${number}: the window line has no date`);
    else if (line !== WINDOW_LINE(date)) out.push(`line ${number}: the window line says more or other than "${WINDOW_LINE("<date>")}"`);
    else if (date !== D6_ENDED) out.push(`line ${number}: the window line's date ${date} is not OD-63's ${D6_ENDED}`);
  }
  return out;
}

/** Every way the text breaks the register's format; [] when it holds. */
function problems(text) {
  const { header, headerLine, delimited, rows, strays } = factTable(text);
  if (!header.length) return ["no fact table: no header row that starts with `| id |`"];
  const windowed = windowProblems(text, headerLine);
  const missing = COLUMNS.filter((column) => !header.includes(column));
  if (missing.length) return missing.map((column) => `the header lacks the column "${column}"`);
  const found = [...windowed];
  if (!delimited) found.push(`line ${headerLine + 1}: not the delimiter row the header needs`);
  for (const line of strays) found.push(`line ${line}: a table line after the fact table ends`);
  if (!rows.length) return [...found, "the fact table has no rows"];
  const ids = new Set();
  for (const row of rows) {
    const id = row.get("id");
    const fail = (message) => found.push(`line ${row.line} (${id || "no id"}): ${message}`);
    if (row.values.length !== header.length) {
      fail(`${row.values.length} cells where the header has ${header.length}`);
      continue;
    }
    for (const column of header) if (!row.get(column)) fail(`no ${column}`);
    if (id && !/^PF-[a-d]-[1-9]\d*$/.test(id)) fail(`the id ${id} is not PF-<a–d>-<n>`);
    if (id && ids.has(id)) fail(`the id ${id} is given twice`);
    ids.add(id);
    const date = row.get("date");
    if (date && !isDate(date)) fail(`the date ${date} is not YYYY-MM-DD`);
    const status = row.get("status");
    if (status && !STATUSES.includes(status)) fail(`the status ${status} is not one of ${STATUSES.join(", ")}`);
    const source = row.get("source");
    const sources = source.split(",").map((entry) => entry.trim());
    const assumed = row.get("result").startsWith("not observed");
    if (assumed) {
      if (!isItem(ASSUMED.exec(row.get("result"))?.[1])) fail('the result is not "not observed: assumed by <item>" with an item of the backlog');
      if (status !== "provisional") fail("an assumption nobody has observed is provisional");
      for (const column of PROBED) if (row.get(column) !== "none") fail(`an assumption has no ${column}: none`);
    }
    if (!assumed && source && (sources.some((entry) => !SOURCES.includes(entry)) || new Set(sources).size !== sources.length)) {
      fail(`the source ${source} is not ${SOURCES.join(", ")} or a list of them`);
    }
    if (STATUSES.includes(status) && status !== "provisional") {
      for (const column of header) if (row.get(column) === "none") fail(`none in ${column}, which only a provisional row may hold`);
    }
    if (status === "provisional" && row.get("gates") !== "nothing") fail("a provisional row gates nothing");
    if (STATUSES.includes(status) && status !== "provisional" && source && !sources.includes("pdi")) {
      fail("a fact seen only on an employer instance stays provisional until a PDI observes it");
    }
    const family = row.get("family");
    if (!assumed && family && !row.get("result").startsWith(`observed on one instance of family ${family}`)) {
      fail(`the result does not open with "observed on one instance of family ${family}"`);
    }
    const hashes = row.get("script sha256");
    if (hashes && hashes !== "none" && !hashes.split(",").every((hash) => /^[0-9a-f]{64}$/.test(bare(hash.trim())))) {
      fail("the script sha256 is not one or more sha256 values");
    }
    const commit = row.get("CLI commit");
    if (commit && commit !== "none" && !/^[0-9a-f]{7,40}$/.test(commit)) fail("the CLI commit is not a commit");
    if (row.values.some((cell) => SYS_ID.test(cell))) fail("a sys_id: a result holds counts, booleans and formats only");
  }
  return found;
}

/** A fact row's line with its cells changed, by column. */
const rowLine = (header, row, changes = {}) => `| ${header.map((column, k) => (column in changes ? changes[column] : row.values[k])).join(" | ")} |`;

/** The register with its first fact row's cells changed, by column. */
function plant(changes, text = register) {
  const { header, rows } = factTable(text);
  const lines = text.split("\n");
  lines[rows[0].line - 1] = rowLine(header, rows[0], changes);
  return lines.join("\n");
}

const problemsOf = (changes) => problems(plant(changes)).join("\n");

/** The first row as an observed fact from a PDI, every field filled. */
const FILLED = {
  generator: "a planted generator",
  "script sha256": `\`${"0".repeat(64)}\``,
  "CLI commit": "`0000000`",
  oracle: "a planted oracle",
  control: "a planted control",
  "domain separation": "property false",
  "session zone": "UTC",
  status: "observed",
  source: "pdi",
  gates: "a planted switch",
};

test("the register passes the format test", () => {
  const { header, rows } = factTable(register);
  assert.deepEqual(header, COLUMNS);
  assert.ok(rows.length > 0);
  assert.deepEqual(problems(register), []);
  assert.deepEqual(problems(plant(FILLED)), []);
});

test("a row without an id, a fact, a family, a date, a status or a source fails", () => {
  for (const column of ["id", "fact", "family", "date", "status", "source"]) {
    assert.match(problemsOf({ [column]: "" }), new RegExp(`: no ${column}$`, "m"), column);
  }
});

test("a status outside the four fails", () => {
  for (const status of ["done", "verified", "Provisional", "provisional, observed"]) {
    assert.match(problemsOf({ status }), /: the status .+ is not one of provisional, observed, verified-family, contradicted$/m, status);
  }
  for (const status of STATUSES) assert.doesNotMatch(problemsOf({ ...FILLED, status }), /the status/, status);
});

test("a source other than validation, employer or pdi fails", () => {
  for (const source of ["customer", "the validation instance", "validation, lab", "pdi, pdi"]) {
    assert.match(problemsOf({ source }), /: the source .+ is not validation, employer, pdi or a list of them$/m, source);
  }
  for (const source of [...SOURCES, "validation, pdi"]) {
    assert.deepEqual(problems(plant({ source, status: "provisional", gates: "nothing" })), [], source);
  }
});

test("an assumption nobody has observed: its item and nothing else, no field of a probe, provisional (FIX-096)", () => {
  const none = Object.fromEntries(PROBED.map((column) => [column, "none"]));
  const assumption = { ...none, result: "not observed: assumed by FIX-096", status: "provisional", gates: "nothing" };
  assert.deepEqual(problems(plant(assumption)), []);
  const form = /the result is not "not observed: assumed by <item>" with an item of the backlog$/m;
  const cases = [
    ...[
      "not observed",
      "not observed on one instance of family Zurich: yes",
      "not observed: assumed by FIX-99999",
      "not observed: assumed by FIX-096; seen on one employer instance of family Zurich: yes",
      "not observed: assumed by FIX-096, observed on one instance of family Zurich: yes",
    ].map((result) => [{ result }, form]),
    [{ status: "observed" }, /an assumption nobody has observed is provisional$/m],
    ...PROBED.map((column) => [{ [column]: FILLED[column] ?? "5" }, new RegExp(`an assumption has no ${column}: none$`, "m")]),
    [{ gates: "a planted switch" }, /a provisional row gates nothing$/m],
    // Without the assumption's result, a row still needs a source and the register form.
    [{ result: "observed on one instance of family none: yes" }, /the source none is not validation, employer, pdi or a list of them$/m],
    [{ result: "assumed by FIX-096" }, /the result does not open with "observed on one instance of family none"/],
  ];
  for (const [changes, expected] of cases) assert.match(problemsOf({ ...assumption, ...changes }), expected, JSON.stringify(changes));
});

test("`none` in a row that is not provisional fails; a provisional row may hold it", () => {
  for (const status of ["observed", "verified-family", "contradicted"]) {
    const found = problemsOf({ ...FILLED, status, oracle: "none" });
    assert.match(found, /: none in oracle, which only a provisional row may hold$/m, status);
    assert.doesNotMatch(found, /none in (?!oracle)/, status);
    const planted = { status, generator: "none", gates: "a planted switch" };
    assert.match(problemsOf(planted), /: none in generator, which only a provisional row may hold$/m, status);
  }
  assert.deepEqual(problems(plant({ ...FILLED, status: "provisional", oracle: "none", gates: "nothing" })), []);
});

test("the README's other rules: the id, the date, the register form, the gates, no sys_id, the hash and commit forms, the cells and the columns", () => {
  const second = factTable(register).rows[1].get("id");
  const cases = [
    [{ id: "PF-e-1" }, /the id PF-e-1 is not PF-<a–d>-<n>/],
    [{ id: "PF-a-0" }, /the id PF-a-0 is not/],
    [{ id: "pf-a-1" }, /the id pf-a-1 is not/],
    [{ id: second }, new RegExp(`the id ${second} is given twice`)],
    [{ date: "2026-12-32" }, /the date 2026-12-32 is not YYYY-MM-DD/],
    [{ date: "12/12/2026" }, /the date 12\/12\/2026 is not/],
    [{ result: "seen on one instance: 3" }, /the result does not open with "observed on one instance of family/],
    [{ family: "Zurich" }, /the result does not open with "observed on one instance of family Zurich"/],
    [{ status: "provisional", gates: "a planted switch" }, /: a provisional row gates nothing$/m],
    [{ fact: `the row ${"0123456789abcdef".repeat(2)}` }, /: a sys_id: a result holds counts, booleans and formats only$/m],
    [{ "script sha256": "`abc`" }, /the script sha256 is not one or more sha256 values/],
    [{ "script sha256": `\`${"a".repeat(64)}\`, none` }, /the script sha256 is not/],
    [{ "CLI commit": "`main`" }, /the CLI commit is not a commit/],
    [{ oracle: "" }, /: no oracle$/m],
  ];
  for (const [changes, expected] of cases) assert.match(problemsOf(changes), expected, JSON.stringify(changes));
  assert.deepEqual(problems(plant({ "script sha256": `\`${"a".repeat(64)}\`, \`${"b".repeat(64)}\`` })), []);
  const [first] = factTable(register).rows;
  const short = register
    .split("\n")
    .map((line, k) => (k === first.line - 1 ? `| ${first.get("id")} | a planted fact |` : line))
    .join("\n");
  assert.match(problems(short).join("\n"), new RegExp(`\\(${first.get("id")}\\): 2 cells where the header has ${COLUMNS.length}`));
  assert.deepEqual(problems(register.replace("| source | gates |", "| source | gate |")), ['the header lacks the column "gates"']);
  assert.deepEqual(problems("# Platform facts\n"), ["no fact table: no header row that starts with `| id |`"]);
});

test("a blank line that splits the table, a missing delimiter row or a row without its leading pipe fails: no row escapes the checks", () => {
  const { header, headerLine, rows } = factTable(register);
  const last = rows.at(-1);
  const lines = register.split("\n");
  const split = [...lines.slice(0, last.line - 1), "", ...lines.slice(last.line - 1)].join("\n");
  assert.match(problems(split).join("\n"), /^line \d+: a table line after the fact table ends$/m);
  const undelimited = lines.filter((_, k) => k !== headerLine).join("\n");
  assert.match(problems(undelimited).join("\n"), /^line \d+: not the delimiter row the header needs$/m);
  const raised = { status: "observed", generator: "none", gates: "a planted switch" };
  const fresh = `PF-a-${rows.length + 1}`;
  const appended = [...lines.slice(0, last.line), rowLine(header, last, { ...raised, id: fresh }).slice(2), ...lines.slice(last.line)];
  const stripped = lines.map((line, k) => (k === last.line - 1 ? rowLine(header, last, raised).slice(2) : line));
  for (const [text, id] of [
    [appended, fresh],
    [stripped, last.get("id")],
  ]) {
    assert.match(problems(text.join("\n")).join("\n"), new RegExp(`\\(${id}\\): none in generator, which only a provisional row may hold$`, "m"), id);
  }
});

test("the window line: one, above the fact table, `D6 ended <date>` with OD-63's date and nothing else (B-153)", () => {
  const line = WINDOW_LINE(D6_ENDED);
  assert.ok(register.split("\n").includes(line), "the register holds the window line");
  assert.deepEqual(windowProblems(register, factTable(register).headerLine), []);
  const swapped = (replacement) => problems(register.replace(line, replacement)).join("\n");
  assert.match(swapped(line.replace("Employer instances", "Employer instances of one customer")), /: the window line says more or other than /);
  assert.match(swapped(`${line} The profiles were removed.`), /: the window line says more or other than /);
  assert.match(swapped(line.replace(`D6 ended ${D6_ENDED};`, "D6 ended;")), /: the window line has no date$/m);
  assert.match(swapped(line.replace(D6_ENDED, "2026-12-14")), /: the window line's date 2026-12-14 is not OD-63's 2026-12-13$/m);
  assert.match(swapped(`${line}\n\n${line}`), /^2 window lines: one only$/m);
  assert.match(problems(`${register.trimEnd()}\n\n${line}\n`).join("\n"), /: a window line below the fact table$/m);
  assert.match(swapped(""), /^no window line above the fact table$/m);
});

test("a row seen only on employer instances that is not provisional fails; the same row with a PDI observation passes (B-153)", () => {
  for (const source of ["validation", "employer", "validation, employer"]) {
    assert.match(problemsOf({ ...FILLED, source }), /: a fact seen only on an employer instance stays provisional until a PDI observes it$/m, source);
    assert.deepEqual(problems(plant({ ...FILLED, source: `${source}, pdi` })), [], source);
  }
  assert.deepEqual(problems(plant({ source: "validation", status: "provisional", gates: "nothing" })), []);
});

// B-137: the fact kit (OD-28 Q7, F1). The generator columns, the markers in src/, fact-script and
// the identifier gate on the register.

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const README = readFileSync(path.join(ROOT, "docs", "verification", "README.md"), "utf8");
const FACT_SCRIPT = path.join(ROOT, "scripts", "fact-script.mjs");
const FETCH_GUARD = new URL("./support/fetch-guard.mjs", import.meta.url).href;
const SINCE = "2026-01-02 03:04:05";
const execFileAsync = promisify(execFile);

/** The register with row `id`'s cells changed, by column. */
function plantRow(id, changes, text = register) {
  const { header, rows } = factTable(text);
  const row = rows.find((candidate) => candidate.get("id") === id);
  const lines = text.split("\n");
  lines[row.line - 1] = rowLine(header, row, changes);
  return lines.join("\n");
}

/**
 * An observed or later row rests on scripts fact-script generates: every generator a `fact` entry
 * whose rows hold the row's id (a hand-written probe has no entry), a sha256 for each script, an
 * oracle and a control. [] when every such row holds.
 */
function generatorProblems(text, entries = ENTRIES) {
  const found = [];
  for (const row of factTable(text).rows) {
    const status = row.get("status");
    if (!STATUSES.includes(status) || status === "provisional") continue;
    const id = row.get("id");
    const fail = (message) => found.push(`line ${row.line} (${id}): ${message}`);
    const filled = (column) => !["", "none"].includes(row.get(column));
    const listed = (column) =>
      filled(column)
        ? row
            .get(column)
            .split(",")
            .map((cell) => bare(cell.trim()))
        : [];
    const generators = listed("generator");
    if (!generators.length) fail("no generated script: name its fact-script entry in generator");
    for (const name of generators) {
      const entry = entries.find((candidate) => candidate.id === name);
      if (!entry) fail(`the generator ${name} is no entry of scripts/fact-script.mjs: a hand-written probe makes no finding`);
      else if (entry.kind !== "fact") fail(`the generator ${name} is a ${entry.kind} entry, never a row's generator`);
      else if (!entry.rows.includes(id)) fail(`the generator ${name} does not observe ${id}: its entry's rows lack the id`);
    }
    if (listed("script sha256").length < Math.max(1, generators.length)) fail("no script sha256 for each generated script");
    for (const column of ["oracle", "control"]) if (!filled(column)) fail(`no ${column}`);
  }
  return found;
}

/** An observed row from a PDI, generated by page-after, every field filled. */
const KIT = { ...FILLED, generator: "`page-after`", control: "page-first" };

test("an observed or later row without a generated script, its hash, an oracle or a control probe fails (B-137)", () => {
  assert.deepEqual(generatorProblems(register), []);
  for (const status of ["observed", "verified-family", "contradicted"]) {
    const planted = plantRow("PF-c-37", { ...KIT, status });
    assert.deepEqual([problems(planted), generatorProblems(planted)], [[], []], status);
    const kit = (changes) => generatorProblems(plantRow("PF-c-37", { ...KIT, status, ...changes })).join("\n");
    const cases = [
      [{ generator: "a hand-written probe" }, /the generator a hand-written probe is no entry of scripts\/fact-script\.mjs/],
      [{ generator: "none" }, /: no generated script: name its fact-script entry in generator$/m],
      [{ generator: "`page-first-grouped`" }, /the generator page-first-grouped is a control entry, never a row's generator/],
      [{ generator: "`instance-info`" }, /the generator instance-info does not observe PF-c-37/],
      [{ "script sha256": "none" }, /: no script sha256 for each generated script$/m],
      [{ generator: "`page-first`, `page-after`" }, /: no script sha256 for each generated script$/m],
      [{ oracle: "none" }, /: no oracle$/m],
      [{ control: "none" }, /: no control$/m],
    ];
    for (const [changes, expected] of cases) assert.match(kit(changes), expected, `${status}: ${JSON.stringify(changes)}`);
  }
  const two = plantRow("PF-c-37", { ...KIT, generator: "`page-first`, `page-after`", "script sha256": `\`${"a".repeat(64)}\`, \`${"b".repeat(64)}\`` });
  assert.deepEqual(generatorProblems(two), []);
  assert.deepEqual(generatorProblems(plantRow("PF-c-37", { generator: "a hand-written probe" })), [], "a provisional row may rest on anything");
});

test("every row a fact entry observes is in the register, and every control entry controls a fact entry (B-137)", () => {
  const ids = new Set(factTable(register).rows.map((row) => row.get("id")));
  assert.ok(ENTRIES.some((entry) => entry.kind === "fact" && entry.rows.length > 0));
  for (const entry of ENTRIES) {
    assert.match(entry.id, /^[a-z][a-z0-9-]*$/, entry.id);
    assert.ok(entry.oracle && entry.control && entry.from, entry.id);
    if (entry.kind === "fact") {
      // A new fact's entry comes before its row: the row's id joins its rows once a PDI observed it.
      for (const id of entry.rows) assert.ok(ids.has(id), `${entry.id}: ${id} is in the register`);
    } else {
      assert.equal(entry.kind, "control", entry.id);
      assert.deepEqual(entry.rows, [], entry.id);
      assert.equal(ENTRIES.find((other) => other.id === entry.controls)?.kind, "fact", entry.id);
    }
  }
});

test("instance-info's oracle names the keys the shipped script returns, each once and in order (B-137)", async () => {
  const { stdout } = await factScriptOutput(["instance-info", "--script"]);
  const script = stdout.toString("utf8");
  const returned = [...script.slice(script.lastIndexOf("\nreturn {\n")).matchAll(/^ {2}(\w+): /gm)].map((match) => match[1]);
  assert.ok(returned.length > 0, "the script ends in the object it returns");
  const named = /one object with exactly ([\w, ]+) \(PF-b-1\)/.exec(ENTRIES.find((entry) => entry.id === "instance-info").oracle)?.[1];
  assert.deepEqual(named?.split(/, | and /), returned, "review the oracle against the script before a PDI run");
});

// The markers: a comment that says the code rests on a platform fact.
const MARKER = /(?<![\w-])(provisional|unverified|unobserved|verified: false)(?![\w-])/gi;
const FACT_TOKEN = /(?<![\w-])PF-[\w-]*/g;
const VERIFY = /\bverify: PF-[a-d]-[1-9]\d*(?:, PF-[a-d]-[1-9]\d*)*/;
const UNOBSERVED = /(?<![\w-])unobserved(?![\w-])(?::\s*((?:B|FIX)-\d{3})(?![\w-]))?/gi;
const ITEM = /(?<![\w-])(?:B|FIX)-\d{3}(?![\w-])/g;

/** The backlog's items and their status, from docs/backlog/<id>.md. */
function backlogItems() {
  const dir = path.join(ROOT, "docs", "backlog");
  const items = new Map();
  for (const name of readdirSync(dir)) {
    const id = /^((?:B|FIX)-\d{3})\.md$/.exec(name)?.[1];
    if (id) items.set(id, /^status: (.*)$/m.exec(readFileSync(path.join(dir, name), "utf8"))?.[1] ?? "");
  }
  return items;
}

/** A TypeScript text's comments, [{ line, text }], their syntax removed; consecutive line comments form one. */
function commentsOf(source, file = "planted.ts") {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
  const ranges = new Map();
  const add = (found) => {
    for (const range of found ?? []) ranges.set(range.pos, range);
  };
  const visit = (node) => {
    add(ts.getLeadingCommentRanges(source, node.getFullStart()));
    add(ts.getTrailingCommentRanges(source, node.getEnd()));
    for (const child of node.getChildren(sourceFile)) visit(child);
  };
  visit(sourceFile);
  const blocks = [];
  for (const range of [...ranges.values()].sort((a, b) => a.pos - b.pos)) {
    const raw = source.slice(range.pos, range.end);
    const single = range.kind === ts.SyntaxKind.SingleLineCommentTrivia;
    const text = single ? raw.slice(2) : raw.replace(/^\/\*+|\*+\/$/g, "").replace(/^\s*\*+ ?/gm, "");
    const previous = blocks.at(-1);
    if (single && previous?.single && /^[ \t]*\r?\n[ \t]*$/.test(source.slice(previous.end, range.pos))) {
      previous.text += ` ${text}`;
      previous.end = range.end;
    } else blocks.push({ line: sourceFile.getLineAndCharacterOfPosition(range.pos).line + 1, text, single, end: range.end });
  }
  return blocks.map(({ line, text }) => ({ line, text: text.replace(/\s+/g, " ").trim() }));
}

/**
 * Every way the markers break the checklist, as `file:line: message`. A comment that says
 * `provisional` or `verified: false` names its rows (`verify: PF-…`); one that says `unobserved`
 * names the item that observes the fact; `unverified` needs one of the two; every fact id is a row
 * of the register, and no comment points to a parked item. `parkedOnly` sources (JSON data) are
 * checked for parked items only: their `verified` flags are switches, not markers.
 */
function markerProblems(sources, { ids, items }) {
  const found = [];
  for (const { file, comments, parkedOnly } of sources) {
    for (const { line, text } of comments) {
      const fail = (message) => found.push(`${file}:${line}: ${message}`);
      for (const [item] of text.matchAll(ITEM))
        if (items.get(item)?.startsWith("parked")) fail(`${item} is parked: name the fact's row, or the item that observes it`);
      if (parkedOnly) continue;
      const words = [...text.matchAll(MARKER)].map((match) => match[1].toLowerCase());
      for (const [token] of text.matchAll(FACT_TOKEN)) {
        if (!/^PF-[a-d]-[1-9]\d*$/.test(token)) fail(`${token} is not a fact id PF-<a–d>-<n>`);
        else if (!ids.has(token)) fail(`${token} is not in the register`);
      }
      const verified = VERIFY.test(text);
      if ((words.includes("provisional") || words.includes("verified: false")) && !verified)
        fail("a marker without a fact id: name its row, verify: PF-<a–d>-<n>");
      const observers = [];
      for (const match of text.matchAll(UNOBSERVED)) {
        if (match[1]) observers.push(match[1]);
        else fail("an unobserved fact without the item that observes it: unobserved: B-<n>");
      }
      for (const item of observers) if (!items.has(item)) fail(`unobserved: ${item} is no item of docs/backlog/`);
      if (words.includes("unverified") && !verified && !observers.length)
        fail("unverified names neither its row (verify: PF-…) nor the item that observes it (unobserved: B-…)");
    }
  }
  return found;
}

/** src/'s comments: TypeScript parsed, JSON line by line; a file without a marker word, a fact id or a parked item is skipped. */
function srcSources(items) {
  const parked = [...items].filter(([, status]) => status.startsWith("parked")).map(([id]) => `${id}(?!\\d)`);
  const hint = new RegExp(["provisional", "unverified", "unobserved", "verified: false", "PF-", ...parked].join("|"), "i");
  const sources = [];
  for (const entry of readdirSync(path.join(ROOT, "src"), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ts|json)$/.test(entry.name)) continue;
    const full = path.join(entry.parentPath, entry.name);
    const text = readFileSync(full, "utf8");
    if (!hint.test(text)) continue;
    const file = path.relative(ROOT, full).split(path.sep).join("/");
    if (entry.name.endsWith(".json")) sources.push({ file, parkedOnly: true, comments: text.split("\n").map((line, k) => ({ line: k + 1, text: line })) });
    else sources.push({ file, comments: commentsOf(text, file) });
  }
  return sources;
}

test("every marker in src/ names its register row, or the item that observes a fact no row holds; none points to a parked item (B-137)", () => {
  const items = backlogItems();
  const ids = new Set(factTable(register).rows.map((row) => row.get("id")));
  const sources = srcSources(items);
  assert.deepEqual(markerProblems(sources, { ids, items }), []);
  const markers = sources.flatMap(({ comments, parkedOnly }) => (parkedOnly ? [] : comments.filter(({ text }) => text.match(MARKER))));
  assert.ok(markers.length >= 30, `${markers.length} marker comments checked`);
  assert.ok(markers.some(({ text }) => VERIFY.test(text)) && markers.some(({ text }) => /unobserved: B-\d{3}/i.test(text)));
});

test("a marker without a fact id, an id outside the register, an unobserved fact without its item or a parked item fails (B-137)", () => {
  const items = backlogItems();
  const ids = new Set(factTable(register).rows.map((row) => row.get("id")));
  const parked = [...items].find(([, status]) => status.startsWith("parked"))[0];
  const check = (source, parkedOnly = false) => {
    const comments = parkedOnly ? [{ line: 1, text: source }] : commentsOf(source);
    return markerProblems([{ file: "src/planted.ts", parkedOnly, comments }], { ids, items }).join("\n");
  };
  const cases = [
    ["// provisional: a later item verifies it\nexport const A = 1;", /^src\/planted\.ts:1: a marker without a fact id: name its row, verify: PF-<a–d>-<n>$/m],
    [
      "export const A = 1;\n/** The page layout; verified: false until a PDI sees it. */\nexport const B = 2;",
      /^src\/planted\.ts:2: a marker without a fact id/m,
    ],
    ["// provisional (verify: PF-c-999)\nexport const A = 1;", /: PF-c-999 is not in the register$/m],
    ["// provisional (verify: PF-e-1)\nexport const A = 1;", /: PF-e-1 is not a fact id PF-<a–d>-<n>$/m],
    ["// unobserved, until a PDI sees it\nexport const A = 1;", /: an unobserved fact without the item that observes it: unobserved: B-<n>$/m],
    ["// unobserved: B-999\nexport const A = 1;", /: unobserved: B-999 is no item of docs\/backlog\/$/m],
    [`// unobserved: ${parked}\nexport const A = 1;`, new RegExp(`: ${parked} is parked: name the fact's row, or the item that observes it$`, "m")],
    ["// The endpoint is unverified.\nexport const A = 1;", /: unverified names neither its row/],
    [`export const A = 1; // ${parked} confirms it`, new RegExp(`: ${parked} is parked`)],
  ];
  for (const [source, expected] of cases) assert.match(check(source), expected, source);
  assert.match(check(`"verified: false marks a switch; ${parked} confirms it",`, true), new RegExp(`: ${parked} is parked`));
  assert.equal(check('"verified: false marks a switch; B-139 confirms it per family",', true), "", "a JSON switch is no marker");
  const fine = [
    "// Provisional: the keyset (sys_id order and its comparison);",
    "// verify: PF-c-37.",
    "export const A = 1;",
    "/**",
    " * Property names provisional (verify: PF-a-10,",
    " * PF-b-3). Unobserved:",
    " * B-138 observes the rest.",
    " */",
    'export const B = "provisional, unverified, unobserved: words in a string are no marker";',
    "// WRITE-UNVERIFIED-FILTER and --kb-unverified are names, not markers; verified: true is no marker either.",
    "export const C = 3; // unobserved: B-138 records the page",
  ].join("\n");
  assert.equal(check(fine), "");
});

/** fact-script's argv for every entry, page-since with a fixed --since. */
const ENTRY_ARGS = ENTRIES.map((entry) => [entry.id, ...(entry.params?.includes("since") ? ["--since", SINCE] : [])]);

/** fact-script in this process: its exit code, stdout as bytes, stderr. */
async function factScriptOutput(argv) {
  const chunks = [];
  let stderr = "";
  const code = await factScript(argv, { stdout: { write: (chunk) => chunks.push(Buffer.from(chunk)) }, stderr: { write: (chunk) => (stderr += chunk) } });
  return { code, stdout: Buffer.concat(chunks), stderr };
}

test("fact-script's output is the same bytes in every locale and time zone, without the network (B-137)", async () => {
  const environments = [
    { LANG: "C", LC_ALL: "C", TZ: "UTC" },
    { LANG: "tr_TR.UTF-8", LC_ALL: "tr_TR.UTF-8", TZ: "Asia/Kathmandu" },
    { LANG: "de_DE.UTF-8", LC_ALL: "de_DE.UTF-8", TZ: "America/St_Johns" },
    { LANG: "ja_JP.UTF-8", LC_ALL: "ja_JP.UTF-8", TZ: "Pacific/Kiritimati" },
  ].map((variables) => ({ PATH: process.env.PATH, ...variables }));
  if (process.platform !== "win32") {
    const probe = "process.stdout.write(`${Intl.DateTimeFormat().resolvedOptions().locale} ${new Date(0).getTimezoneOffset()}`)";
    const seen = environments.map((env) => execFileSync(process.execPath, ["-e", probe], { env, encoding: "utf8" }));
    assert.equal(new Set(seen).size, environments.length, `each environment changes node's locale and zone: ${seen.join(", ")}`);
  }
  const invocations = [...ENTRY_ARGS, ...ENTRY_ARGS.map((args) => [...args, "--script"]), ["--list"]];
  // The fetch guard fails any fetch, as in npm test: fact-script makes no request.
  const spawned = async (args, env) =>
    (await execFileAsync(process.execPath, ["--import", FETCH_GUARD, FACT_SCRIPT, ...args], { env, encoding: "buffer" })).stdout;
  const outputs = await Promise.all(environments.map((env) => Promise.all(invocations.map((args) => spawned(args, env)))));
  for (const [k, args] of invocations.entries()) {
    assert.ok(outputs[0][k].length > 0, args.join(" "));
    for (const other of outputs.slice(1)) assert.ok(other[k].equals(outputs[0][k]), `${args.join(" ")}: the same bytes`);
    const inProcess = await factScriptOutput(args);
    assert.ok(inProcess.stdout.equals(outputs[0][k]), `${args.join(" ")}: as main() prints it`);
  }
});

test("fact-script's sha256 is check's scriptHash for the script it prints; check passes every fact's script (B-137)", async () => {
  const { runCli, testEnv } = await import("./support/cli.mjs");
  const dir = tempDir("ai4snow-fact-script-");
  for (const args of ENTRY_ARGS) {
    const entry = ENTRIES.find((candidate) => candidate.id === args[0]);
    const document = (await factScriptOutput(args)).stdout.toString("utf8");
    const script = (await factScriptOutput([...args, "--script"])).stdout;
    const sha256 = /^sha256: ([0-9a-f]{64})$/m.exec(document)?.[1];
    assert.equal(sha256, createHash("sha256").update(script).digest("hex"), entry.id);
    const shown = /\n--- script, (\d+) bytes; [^\n]*\n([\s\S]*)\n--- end of script ---\n$/.exec(document);
    assert.deepEqual([Number(shown?.[1]), shown?.[2]], [script.length, script.toString("utf8")], `${entry.id}: the document shows the script whole`);
    assert.match(document, new RegExp(`^oracle: .+$`, "m"));
    assert.match(document, new RegExp(`^control: .+$`, "m"));
    const file = path.join(dir, `${entry.id}.js`);
    writeFileSync(file, script);
    const checked = await runCli(["check", file], { env: testEnv() });
    assert.equal(checked.json.scriptHash, sha256, `${entry.id}: check's scriptHash`);
    if (entry.kind === "fact") {
      assert.deepEqual(
        [checked.exit, checked.json.decision, checked.json.mode],
        [0, "pass", "read"],
        `${entry.id}: ${JSON.stringify(checked.json.analysis?.findings)}`,
      );
    } else {
      assert.deepEqual(
        [checked.json.decision, checked.json.analysis.findings.map((finding) => finding.rule)],
        ["block", ["CORR-AGG-IMPLICIT-GROUP"]],
        entry.id,
      );
      const forced = await runCli(["check", file, "--force"], { env: testEnv() });
      assert.deepEqual([forced.json.decision, forced.json.scriptHash], ["warn", sha256], `${entry.id} --force`);
    }
  }
});

test("fact-script refuses an unknown entry, a missing, malformed or unexpected --since and a stray argument (B-137)", async () => {
  const cases = [
    [[], 64, /usage:/],
    [["page-first", "page-after"], 64, /usage:/],
    [["no-such-entry"], 64, /no entry no-such-entry: node scripts\/fact-script\.mjs --list names them/],
    [["page-since"], 64, /page-since needs --since/],
    [["page-since", "--since", "2026-01-02T03:04:05Z"], 64, /--since "2026-01-02T03:04:05Z" is not YYYY-MM-DD HH:MM:SS/],
    [["page-first", "--since", SINCE], 64, /page-first takes no --since/],
    [["--list", "page-first"], 64, /usage:/],
    [["page-first", "--no-such-flag"], 64, /Unknown option/],
  ];
  for (const [argv, code, message] of cases) {
    const out = await factScriptOutput(argv);
    assert.deepEqual([out.code, out.stdout.length], [code, 0], argv.join(" "));
    assert.match(out.stderr, message, argv.join(" "));
  }
  const listed = (await factScriptOutput(["--list"])).stdout.toString("utf8").trimEnd().split("\n");
  assert.deepEqual(
    listed.map((line) => line.split(/\s+/)[0]),
    ENTRIES.map((entry) => entry.id),
  );
  assert.equal((await factScriptOutput(["--help"])).code, 0);
});

test("the identifier gate passes on the register and its rules, and fails on a host planted in a row (B-137)", async () => {
  const root = tempDir("ai4snow-facts-gate-");
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
  const write = (name, text) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  };
  write("docs/verification/platform-facts.md", register);
  write("docs/verification/README.md", README);
  const matcher = denyListMatcher();
  const hits = async () =>
    (await runGate({ root, matcher, baseline: [], snapshot: false })).hits.map(
      (hit) => `${hit.file}:${hit.line}: ${hit.rule ?? `deny-list entry ${hit.entry}`}`,
    );
  assert.deepEqual(await hits(), []);
  // Assembled at run time, so this file passes the gate itself.
  const host = ["qq-planted", "service-now", "com"].join(".");
  const row = factTable(register).rows.find((candidate) => candidate.get("id") === "PF-a-9");
  write("docs/verification/platform-facts.md", plantRow("PF-a-9", { result: `${row.get("result")}; signed in to ${host}` }));
  assert.deepEqual(await hits(), [`docs/verification/platform-facts.md:${row.line}: servicenow-host`]);
});
