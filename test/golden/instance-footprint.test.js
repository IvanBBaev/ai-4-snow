// INSTANCE-FOOTPRINT (B-132; OD-38 C16, named by OD-57 I4-U18): every golden script in this folder has exactly one
// row in INSTANCE-FOOTPRINT.md of what it leaves on the instance, and the row carries the SHA-256 of the golden's
// bytes. A changed golden whose row still carries the old hash fails here, naming the row, and so do a golden
// without a row, a row without a golden and a row that still holds a placeholder of the row `npm run golden:update`
// prints for a new golden. golden:update prints the rows to change; it never writes them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FOOTPRINT, footprintHash, footprintProblems, isGolden } from "./update.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const HINT = "INSTANCE-FOOTPRINT.md is the reviewed record of what each golden leaves on the instance; npm run golden:update prints what to change";

/** Every golden script's footprintHash, by file name, from the files as golden.test.js reads them. */
const goldenHashes = () =>
  Object.fromEntries(
    readdirSync(dir)
      .filter(isGolden)
      .map((name) => [name, footprintHash(readFileSync(path.join(dir, name), "utf8"))]),
  );
const problemsOf = (kinds, hashes = goldenHashes(), markdown = readFileSync(FOOTPRINT, "utf8")) =>
  footprintProblems(hashes, markdown)
    .filter((problem) => kinds.includes(problem.kind))
    .map((problem) => problem.text);

test("INSTANCE-FOOTPRINT.md has one table, and every row of it is well formed", () => {
  const problems = problemsOf(["table", "malformed"]);
  assert.deepEqual(problems, [], `${problems.join("\n")}\n${HINT}`);
});

test("every golden script has exactly one INSTANCE-FOOTPRINT row, and every row a golden script (AC 2)", () => {
  assert.ok(Object.keys(goldenHashes()).length >= 4, "the goldens are found");
  const problems = problemsOf(["missing", "duplicate", "extra"]);
  assert.deepEqual(problems, [], `${problems.join("\n")}\n${HINT}`);
});

test("every INSTANCE-FOOTPRINT row carries the SHA-256 of its golden's bytes (AC 1)", () => {
  const problems = problemsOf(["stale"]);
  assert.deepEqual(problems, [], `${problems.join("\n")}\n${HINT}`);
});

test("the hash is of the bytes git stores: a checkout with CRLF line ends hashes as the LF one", () => {
  const text = readFileSync(path.join(dir, "instance.js"), "utf8");
  assert.ok(text.includes("\n"));
  assert.equal(footprintHash(text.replace(/\r?\n/g, "\r\n")), footprintHash(text.replace(/\r\n/g, "\n")));
});

test("one changed byte, a golden without its row, a row without its golden and a row left as golden:update printed it each fail, naming the row; the updated row passes (AC 1)", () => {
  const lines = readFileSync(FOOTPRINT, "utf8").split(/\r?\n/);
  const header = lines.findIndex((line) => line.startsWith("| Golden |"));
  const name = "instance.js";
  const rows = ["wrapper-v2.js", name].map((golden) => lines.find((line) => line.startsWith(`| \`${golden}\` |`)));
  assert.ok(header >= 0 && rows.every(Boolean), `the table has its header and the rows of wrapper-v2.js and ${name}`);
  // A table of those two rows, whose own hashes stand for the goldens: these cases hold whatever the rest of the table
  // and the goldens are now, which the tests above judge. The row of instance.js is on its line 4.
  const markdown = [lines[header], lines[header + 1], ...rows, ""].join("\n");
  const recorded = Object.fromEntries(rows.map((line) => /^\| `([^`]+)` \| `([0-9a-f]{64})` \|/.exec(line).slice(1)));
  const row = rows[1];
  assert.deepEqual(footprintProblems(recorded, markdown), []);

  const text = readFileSync(path.join(dir, name), "utf8");
  const at = text.length >> 1;
  const changed = { ...recorded, [name]: footprintHash(`${text.slice(0, at)}${text[at] === "x" ? "y" : "x"}${text.slice(at + 1)}`) };
  assert.notEqual(changed[name], recorded[name]);
  const stale = footprintProblems(changed, markdown);
  assert.deepEqual(
    stale.map(({ kind, text: problem }) => [kind, problem]),
    [
      [
        "stale",
        `INSTANCE-FOOTPRINT.md:4: the row of ${name} carries SHA-256 ${recorded[name]}, and the golden's bytes hash to ${changed[name]}: ` +
          "review the row's text against the change, then write the new hash",
      ],
    ],
  );
  assert.equal(stale[0].row, row.replace(recorded[name], changed[name]));
  assert.deepEqual(footprintProblems(changed, markdown.replace(row, stale[0].row)), [], "the updated row passes");

  const missing = footprintProblems(recorded, markdown.replace(`${row}\n`, ""));
  assert.deepEqual(
    missing.map(({ kind, text: problem }) => [kind, problem]),
    [["missing", `${name} has no row in INSTANCE-FOOTPRINT.md: add one, its text read from the code that posts it`]],
  );
  assert.ok(missing[0].row.startsWith(`| \`${name}\` | \`${recorded[name]}\` | <what posts it> |`), missing[0].row);
  // The row golden:update prints, pasted as it is, says nothing: it is refused, naming its line, and so is a row with one
  // cell left a placeholder, or wholly `<…>`. Filled in with what the code does, which may hold `<id>`, the row passes.
  const refused = (table) => footprintProblems(recorded, table).map(({ kind, text: problem }) => [kind, problem]);
  assert.deepEqual(refused(markdown.replace(row, missing[0].row)), [
    [
      "malformed",
      `INSTANCE-FOOTPRINT.md:4: the row of ${name}: its Posted by, Reads, Row or byte cap, Writes, Leaves on the instance cells ` +
        "still hold placeholders: write them from the code that builds and posts the script",
    ],
  ]);
  assert.ok(row.includes("| none |") && row.includes("<id>"), row);
  for (const cell of ["<its writes, none for a read>", "<none yet>"])
    assert.deepEqual(refused(markdown.replace(row, row.replace("| none |", `| ${cell} |`))), [
      [
        "malformed",
        `INSTANCE-FOOTPRINT.md:4: the row of ${name}: its Writes cell still holds a placeholder: write it from the code that builds and posts the script`,
      ],
    ]);
  const placeholders = missing[0].row.match(/<[^<>]+>/g);
  const [, , ...written] = row
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
  assert.equal(placeholders.length, written.length);
  const filled = placeholders.reduce((line, placeholder, column) => line.replace(placeholder, () => written[column]), missing[0].row);
  assert.equal(filled, row, "the printed row has the table's columns");
  assert.deepEqual(refused(markdown.replace(row, filled)), [], "the row filled in passes");

  const { [name]: _gone, ...without } = recorded;
  assert.deepEqual(
    footprintProblems(without, markdown).map(({ kind, text: problem }) => [kind, problem]),
    [["extra", `INSTANCE-FOOTPRINT.md:4: the row of ${name} has no golden script: remove the row`]],
  );
  assert.deepEqual(
    footprintProblems(recorded, markdown.replace(row, `${row}\n${row}`)).map(({ kind, text: problem }) => [kind, problem]),
    [["duplicate", `INSTANCE-FOOTPRINT.md:5: a second row of ${name}, whose row is on line 4: remove one`]],
  );
});
