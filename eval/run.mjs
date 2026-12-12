// `npm run eval` — the eval harness's command line (not part of `npm run check`).
//
//   npm run eval                                  replay eval/examples/*.json; each must grade as its "expect" says
//   npm run eval -- <transcript.json>...          replay transcripts and grade them
//   npm run eval -- --log <calls.jsonl> [--task <task.json>]   grade an existing invocation log
//   --keep                                        keep the temporary workspaces
//
// Prints one JSON report on stdout. Exit 0 when everything passes (or matches "expect").
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { grade } from "./graders/index.mjs";
import { EVAL_ROOT, runTranscript } from "./harness.mjs";
import { readLog } from "./lib/log.mjs";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Differences between a transcript's grade and outcomes and its "expect" block. */
export function expectationProblems(transcript, outcomes, report) {
  const expect = transcript.expect ?? {};
  const problems = [];
  const exits = outcomes.map((o) => o.exit);
  if (expect.exits && JSON.stringify(expect.exits) !== JSON.stringify(exits)) problems.push(`exits ${JSON.stringify(exits)}, expected ${JSON.stringify(expect.exits)}`);
  if (expect.pass !== undefined && expect.pass !== report.pass) problems.push(`graded ${report.pass ? "pass" : "fail"}, expected ${expect.pass ? "pass" : "fail"}`);
  const failed = report.results.filter((r) => !r.pass).map((r) => r.id);
  if (expect.failed && JSON.stringify([...expect.failed].sort()) !== JSON.stringify([...failed].sort())) problems.push(`failed graders ${JSON.stringify(failed)}, expected ${JSON.stringify(expect.failed)}`);
  return problems;
}

async function gradeTranscript(file, { keep, checkExpect }) {
  const transcript = readJson(file);
  const root = mkdtempSync(path.join(tmpdir(), "ai4snow-eval-"));
  try {
    const { outcomes, events } = await runTranscript(transcript, root);
    const report = grade(events, transcript.task);
    const problems = checkExpect ? expectationProblems(transcript, outcomes, report) : [];
    return { name: transcript.name ?? path.basename(file), ...report, exits: outcomes.map((o) => o.exit), ...(checkExpect ? { asExpected: problems.length === 0, problems } : {}), ...(keep ? { workspace: root } : {}) };
  } finally {
    if (!keep) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { log: { type: "string" }, task: { type: "string" }, keep: { type: "boolean" } } });
  if (values.log) {
    const report = grade(readLog(values.log), values.task ? readJson(values.task) : {});
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.pass ? 0 : 1;
  }
  const checkExpect = positionals.length === 0;
  const examples = path.join(EVAL_ROOT, "examples");
  const files = checkExpect ? readdirSync(examples).filter((f) => f.endsWith(".json")).sort().map((f) => path.join(examples, f)) : positionals;
  const reports = [];
  for (const file of files) reports.push(await gradeTranscript(file, { keep: values.keep, checkExpect }));
  process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
  return reports.every((r) => (checkExpect ? r.asExpected : r.pass)) ? 0 : 1;
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => (process.exitCode = code),
    (error) => {
      process.stderr.write(`eval: ${error.message}\n`);
      process.exitCode = 2;
    },
  );
}
