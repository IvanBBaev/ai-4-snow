// Rewrites the golden files from the current build: npm run golden:update.
// Review the diff: every changed byte is posted to the instance. It then prints the rows of INSTANCE-FOOTPRINT
// (INSTANCE-FOOTPRINT.md, B-132) that need a new hash and a reviewed text, and never writes that table. Then rewrites
// the analyzer's golden `check` outputs (test/analyzer/golden/*.json) and the cards (test/golden/cards/*.txt, B-912)
// and the help and doctor snapshots (test/cli/snapshots/, B-123) by running their tests with UPDATE_GOLDEN=1.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { goldenFiles } from "../support/server-scripts.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
export const isGolden = (name) => name.endsWith(".js") && !name.endsWith(".test.js");

/** INSTANCE-FOOTPRINT (B-132; OD-38 C16, OD-57 I4-U18): one row per golden script of what it leaves on the instance. */
export const FOOTPRINT = path.join(dir, "INSTANCE-FOOTPRINT.md");
const COLUMNS = ["Golden", "SHA-256", "Posted by", "Reads", "Row or byte cap", "Writes", "Leaves on the instance"];
/** The text cells of the row golden:update prints for a golden that has none, after its name and hash. */
const PLACEHOLDERS = ["<what posts it>", "<the tables it reads>", "<its row or byte cap>", "<its writes, none for a read>", "<what it leaves on the instance>"];

/** A cell that says nothing yet: it still holds a printed placeholder, or is wholly `<…>`. Text that merely holds `<id>` says something. */
const unfilled = (cell) => PLACEHOLDERS.some((placeholder) => cell.includes(placeholder)) || /^<[^<>]+>$/.test(cell);

/**
 * The SHA-256 of a golden's bytes as git stores them (LF line ends): its text as golden.test.js reads it, as UTF-8,
 * with every CRLF read as LF, so that a checkout with CRLF line ends hashes the same on every platform.
 */
export function footprintHash(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

/** The cells of a Markdown table line, split at each `|` not escaped as `\|`; undefined for a line that is no table row. */
function cellsOf(line) {
  const row = line.trim();
  if (!row.startsWith("|") || !row.endsWith("|") || row.length < 2) return undefined;
  return row
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

/**
 * Where INSTANCE-FOOTPRINT.md and the golden scripts disagree, each problem naming its row by its line: a row that is
 * malformed (a cell empty, or still a placeholder), a golden with no row or with two, a row with no golden, a row whose
 * hash is not its golden's. `hashes` holds every golden's footprintHash by file name. A problem that a new row or a new
 * hash settles carries that row, with the golden's hash, as `row`: what golden:update prints for review.
 */
export function footprintProblems(hashes, markdown) {
  const lines = markdown.split(/\r?\n/);
  const at = (index) => `INSTANCE-FOOTPRINT.md:${index + 1}`;
  const headers = lines.flatMap((line, index) => (cellsOf(line)?.join("|") === COLUMNS.join("|") ? [index] : []));
  if (headers.length !== 1)
    return [{ kind: "table", text: `INSTANCE-FOOTPRINT.md needs one table headed | ${COLUMNS.join(" | ")} |; it has ${headers.length}` }];
  const [header] = headers;
  const problems = [];
  if (!cellsOf(lines[header + 1] ?? "")?.every((cell) => /^:?-{3,}:?$/.test(cell)))
    problems.push({ kind: "table", text: `${at(header + 1)}: the table's delimiter row is missing` });
  const rows = new Map();
  for (let index = header + 2; index < lines.length && cellsOf(lines[index]); index++) {
    const cells = cellsOf(lines[index]);
    const golden = /^`([^`/\\]+\.js)`$/.exec(cells[0])?.[1];
    const hash = /^`([0-9a-f]{64})`$/.exec(cells[1] ?? "")?.[1];
    const empty = COLUMNS.filter((_, column) => !cells[column]);
    const placeholders = COLUMNS.filter((_, column) => unfilled(cells[column] ?? ""));
    const malformed =
      cells.length !== COLUMNS.length
        ? `${cells.length} cells, not ${COLUMNS.length}`
        : !golden
          ? "its first cell names no golden (`<file>.js`)"
          : !hash
            ? "its SHA-256 is not 64 lower-case hex digits in backticks"
            : empty.length
              ? `its ${empty.join(", ")} cell is empty`
              : placeholders.length
                ? `its ${placeholders.join(", ")} ${placeholders.length > 1 ? "cells still hold placeholders: write them" : "cell still holds a placeholder: write it"} from the code that builds and posts the script`
                : undefined;
    if (malformed) {
      problems.push({ kind: "malformed", text: `${at(index)}: ${golden ? `the row of ${golden}` : "a row"}: ${malformed}` });
      if (!golden) continue;
    }
    const first = rows.get(golden);
    if (first !== undefined) {
      problems.push({ kind: "duplicate", golden, text: `${at(index)}: a second row of ${golden}, whose row is on line ${first.index + 1}: remove one` });
      continue;
    }
    rows.set(golden, { index, hash, line: lines[index] });
    if (!(golden in hashes)) problems.push({ kind: "extra", golden, text: `${at(index)}: the row of ${golden} has no golden script: remove the row` });
    else if (hash && hash !== hashes[golden])
      problems.push({
        kind: "stale",
        golden,
        text: `${at(index)}: the row of ${golden} carries SHA-256 ${hash}, and the golden's bytes hash to ${hashes[golden]}: review the row's text against the change, then write the new hash`,
        row: lines[index].replace(hash, hashes[golden]),
      });
  }
  for (const [golden, hash] of Object.entries(hashes))
    if (!rows.has(golden))
      problems.push({
        kind: "missing",
        golden,
        text: `${golden} has no row in INSTANCE-FOOTPRINT.md: add one, its text read from the code that posts it`,
        row: `| \`${golden}\` | \`${hash}\` | ${PLACEHOLDERS.join(" | ")} |`,
      });
  return problems;
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const files = goldenFiles();
  for (const name of readdirSync(dir).filter(isGolden)) if (!(name in files)) rmSync(path.join(dir, name));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  console.log(`${Object.keys(files).length} golden files written to ${path.relative(process.cwd(), dir) || "."}`);
  const hashes = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, footprintHash(text)]));
  const problems = footprintProblems(hashes, existsSync(FOOTPRINT) ? readFileSync(FOOTPRINT, "utf8") : "");
  const table = path.relative(process.cwd(), FOOTPRINT);
  if (!problems.length) console.log(`INSTANCE-FOOTPRINT: every golden has one row in ${table}, with its hash`);
  else {
    console.log(`INSTANCE-FOOTPRINT: ${problems.length} change(s) to make by hand in ${table}, each row's text reviewed against the change:`);
    for (const { text, row } of problems) console.log(`- ${text}${row ? `\n  ${row}` : ""}`);
  }
  const rewrite = (test) =>
    spawnSync(process.execPath, ["--import", pathToFileURL(path.join(dir, "../support/no-network.mjs")).href, "--test", "--test-reporter=dot", path.join(dir, test)], {
      env: { ...process.env, UPDATE_GOLDEN: "1" },
      stdio: "inherit",
    });
  const analyzer = rewrite("../analyzer/golden.test.js");
  if (analyzer.status !== 0) process.exit(analyzer.status ?? 1);
  console.log(`analyzer golden outputs written to ${path.relative(process.cwd(), path.join(dir, "../analyzer/golden")) || "."}`);
  const cards = rewrite("../story/card.test.js");
  if (cards.status !== 0) process.exit(cards.status ?? 1);
  console.log(`card goldens written to ${path.relative(process.cwd(), path.join(dir, "cards")) || "."}`);
  const cli = rewrite("../cli/snapshots.test.js");
  if (cli.status !== 0) process.exit(cli.status ?? 1);
  console.log(`help and doctor snapshots written to ${path.relative(process.cwd(), path.join(dir, "../cli/snapshots")) || "."}`);
}
