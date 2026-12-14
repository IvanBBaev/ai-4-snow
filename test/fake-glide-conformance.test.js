// The fake Glide runtime's conformance to the platform facts (B-137; OD-28 Q7: first implicit
// grouping, getValue in UTC, the content of execution history and the print prefix). One case per
// fact, named by its register id in docs/verification/platform-facts.md and run on the script
// scripts/fact-script.mjs generates for the PDI. A case gates once its row is `observed` or
// `verified-family`; before that it runs as a todo, as a provisional row gates nothing
// (docs/verification/README.md, rule 5). The fake's grouping is B-278's: these cases only check it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PRINT_PREFIX } from "../build/page.js";
import { parseOutput, wrapScript } from "../build/protocol.js";
import { createRuntime, hashId, loadSeed, PRINT_PREFIX as FAKE_PRINT_PREFIX, scriptsPageAnswer } from "../eval/fake-glide/index.mjs";
import { entryOf, generate, loadShipped } from "../scripts/fact-script.mjs";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const register = readFileSync(new URL("../docs/verification/platform-facts.md", import.meta.url), "utf8");
const NONCE = "00112233445566778899aabbccddeeff";
const GATING = ["observed", "verified-family"];
const shipped = await loadShipped();

/** A register row by id, as { column: value }, code spans removed; undefined when the register has none. */
function rowOf(id, text = register) {
  const lines = text.split("\n");
  const cellsOf = (line) =>
    line
      .trim()
      .replace(/^\||(?<!\\)\|$/g, "")
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replace(/^`([^`]*)`$/, "$1"));
  const header = lines.find((line) => /^\|\s*id\s*\|/.test(line));
  const line = lines.find((candidate) => cellsOf(candidate)[0] === id);
  if (!header || !line) return undefined;
  const columns = cellsOf(header);
  const values = cellsOf(line);
  return Object.fromEntries(columns.map((column, k) => [column, values[k]]));
}

/** Whether the fact's case gates: its row is observed or verified for a family. */
const gates = (id, text = register) => GATING.includes(rowOf(id, text)?.status);

const CASES = [];

/** A conformance case: a gating test once the row is observed, a todo before. */
function conformance(id, title, body) {
  CASES.push(id);
  const status = rowOf(id)?.status;
  const todo = gates(id) ? false : `${id} is ${status ?? "missing"}: a case gates only on an observed row (docs/verification/README.md, rule 5)`;
  test(`${id}: ${title}`, { todo }, body);
}

/** The script fact-script generates for the PDI. */
const scriptOf = (id, params = {}) => generate(entryOf(id), params, shipped).script;

/** A fake instance whose script includes were last updated at `times`, one row each. */
function includesUpdatedAt(times) {
  const seed = loadSeed();
  seed.tables.sys_script_include.rows = times.map((time, k) => ({ name: `Fact${k}`, api_name: `global.Fact${k}`, sys_updated_on: time }));
  return createRuntime({ seed });
}

/** The script wrapped as the CLI posts it, run on `runtime`, read as the CLI reads it. */
function resultOf(runtime, script) {
  const run = runtime.run(wrapScript(script, NONCE));
  const out = parseOutput(run.output, NONCE);
  assert.equal(out.error, undefined, JSON.stringify(out.error ?? run.compileError));
  return out.result;
}

/** `run` through the CLI against `runtime`, as an agent sends it. */
async function cliRun(runtime, script, ...flags) {
  const env = testEnv();
  writeInstance(env, "dev");
  const file = path.join(tempDir("ai4snow-conformance-"), "fact.js");
  writeFileSync(file, script);
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const { exit, json } = await runCli(["run", file, "-i", "dev", ...flags], { env, fetchImpl: fake.fetchImpl });
  return { exit, json, posted: fake.calls.find((call) => call.key === "POST sys.scripts.do")?.body?.get("script") };
}

const TIMES = ["2025-06-01 12:00:00", "2026-01-02 03:04:05", "2024-11-30 23:59:59", "2026-01-02 03:04:05"];
const [OLDEST, NEWEST] = [[...TIMES].sort()[0], [...TIMES].sort().at(-1)];

conformance("PF-c-34", "a MAX on a field without setGroup(false) reads the oldest group, and with it the newest value", () => {
  const runtime = includesUpdatedAt(TIMES);
  const grouped = resultOf(runtime, scriptOf("page-first-grouped"));
  const whole = resultOf(runtime, scriptOf("page-first"));
  assert.equal(grouped.updated, OLDEST, "page-first-grouped: the first group, as on the platform");
  assert.equal(whole.updated, NEWEST, "page-first: setGroup(false), the newest value");
  assert.equal(whole.count, TIMES.length);
});

conformance("PF-c-36", "getValue on a date-time field, a MAX of one and addQuery's comparison are UTC, whatever the zone", () => {
  const zone = process.env.TZ;
  // Half an hour off any whole-hour zone: a value or a comparison in the local zone would show.
  process.env.TZ = "America/St_Johns";
  try {
    const runtime = includesUpdatedAt(TIMES);
    const first = resultOf(runtime, scriptOf("page-first"));
    assert.equal(first.rows.length, 3);
    for (const [, name, ...rest] of first.rows) assert.equal(rest.at(-1), TIMES[Number(name.replace("global.Fact", ""))], `getValue of ${name}`);
    assert.equal(first.updated, NEWEST);
    const since = resultOf(runtime, scriptOf("page-since", { since: NEWEST }));
    assert.ok(since.rows.length > 0 && since.rows.every((row) => row.at(-1) === NEWEST), JSON.stringify(since.rows));
    assert.deepEqual(resultOf(runtime, scriptOf("page-since", { since: "2026-01-02 03:04:06" })).rows, [], "one second after the newest value: no row");
    assert.equal(resultOf(runtime, "return new GlideDateTime().getValue();"), "2026-01-02 03:04:05", "the fixed clock, in UTC");
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

conformance("PF-a-14", "the execution history keeps the whole posted text: the wrapper, the script and the trailer with the reason", async () => {
  const runtime = createRuntime();
  const script = scriptOf("instance-info");
  const { exit, json, posted } = await cliRun(runtime, script, "--reason", "fact kit conformance", "--verbose");
  assert.equal(exit, 0, JSON.stringify(json));
  const kept = runtime.runs.at(-1);
  assert.equal(kept.script, posted, "the fake keeps the posted text whole, as the history row's script field");
  assert.ok(kept.script.includes(JSON.stringify(script)), "the generated script is in it, in the wrapper's literal");
  assert.match(
    kept.script.split("\n").at(-2),
    /^\/\/ ai-4-snow \S+ run \S+ reason: fact kit conformance n=[0-9a-f]{16}$/,
    "the attribution trailer with the reason",
  );
  assert.equal(json.historyId, hashId("history", kept.run), "the page's history link names that run");
});

conformance("PF-b-1", "the print prefix: markers and printed lines come behind `*** Script: `, and a printed `Evaluator:` line is output", async () => {
  assert.equal(FAKE_PRINT_PREFIX, PRINT_PREFIX);
  const runtime = createRuntime();
  const info = await cliRun(runtime, scriptOf("instance-info"));
  assert.equal(info.exit, 0, JSON.stringify(info.json));
  assert.deepEqual([info.json.ok, info.json.ran, typeof info.json.result], [true, "yes", "object"]);
  assert.ok(runtime.run(wrapScript("gs.print('x'); return 1;", NONCE)).lines.every((line) => line.startsWith(PRINT_PREFIX)));
  const printed = await cliRun(runtime, "gs.print('Evaluator: printed by the script');\nreturn 1;");
  assert.equal(printed.exit, 0, JSON.stringify(printed.json));
  assert.deepEqual([printed.json.ok, printed.json.result, printed.json.platformError], [true, 1, undefined]);
  assert.deepEqual(printed.json.logs, ["Evaluator: printed by the script"]);
});

test("each case names a row of the register, and gates only once that row is observed or verified for a family", () => {
  assert.deepEqual(CASES, ["PF-c-34", "PF-c-36", "PF-a-14", "PF-b-1"]);
  for (const id of CASES) assert.ok(rowOf(id), `${id} is in the register`);
  const raised = (id, status) => register.replace(new RegExp(`^(\\| ${id} \\|.*\\| )provisional( \\|[^|]*\\|[^|]*\\|)$`, "m"), `$1${status}$2`);
  for (const id of CASES) {
    assert.equal(gates(id, register), GATING.includes(rowOf(id).status), id);
    assert.equal(gates(id, raised(id, "observed")), true, `${id} observed`);
    assert.equal(gates(id, raised(id, "verified-family")), true, `${id} verified-family`);
    assert.equal(gates(id, raised(id, "contradicted")), false, `${id} contradicted`);
  }
  assert.equal(gates("PF-z-1"), false, "no row, no gate");
});
