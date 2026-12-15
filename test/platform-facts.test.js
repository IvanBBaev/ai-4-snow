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
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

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
