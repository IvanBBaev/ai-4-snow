#!/usr/bin/env node
// The fact kit's generator (B-137; OD-28 Q7, F1; OD-39 C17): prints the script a platform fact is
// observed with on a PDI of a supported family (Yokohama and later, the UI in English: OD-06,
// E5-Q3), generated only from the shipped code that the CLI itself posts: `pageScript` and
// `INSTANCE_SCRIPT` (src/knowledge/extract.ts). `run` wraps it in the wrapper and its prelude, so
// every run also observes those through its own markers. Each entry fixes its oracle and its
// control before any run; a hand-written probe has no entry, so it is never a register row's
// generator (docs/verification/README.md). It contacts nothing, reads no profile and writes no
// file, and its output depends on the build alone, never on the locale, the time zone or the clock.
//
//   node scripts/fact-script.mjs <id> [--since <YYYY-MM-DD HH:MM:SS>]           the script, its sha256, oracle and control
//   node scripts/fact-script.mjs <id> --script [--since …] > .ai4snow/fact.js   the script alone, byte for byte: check and run read it
//   node scripts/fact-script.mjs --list                                         every entry, its kind and the register rows it observes
//
// The sha256 is `check`'s `scriptHash`: the same function (build/analyzer/verdict.js) over the
// text as `check` decodes a script file's bytes (build/script-input.js). Needs `npm run build`.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** The dataset of the page entries: sys_script_include, whose rows carry sys_updated_on. */
const PAGE_DATASET = "script_includes";
/** Its fields as the oracles count them: sys_id first, sys_updated_on last. */
const PAGE_FIELDS = 8;
/** Rows per page: enough to see an order, and a result of metadata that stays small. */
export const PAGE_ROWS = 3;
/** page-after's keyset start: the middle of the 32-hex sys_id space. */
export const MIDPOINT = "7fffffffffffffffffffffffffffffff";
/** The one line page-first-grouped drops from page-first. */
const SET_GROUP = "  gm.setGroup(false);";

const USAGE = `usage:
  node scripts/fact-script.mjs <id> [--since <YYYY-MM-DD HH:MM:SS>]
  node scripts/fact-script.mjs <id> --script [--since <YYYY-MM-DD HH:MM:SS>] > .ai4snow/fact.js
  node scripts/fact-script.mjs --list
`;

/** A wrong invocation (exit 64) or a build that cannot give the script (exit 1). */
export class FactScriptError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

/**
 * The page dataset with a short page, and `since` when the entry takes it. A shipped dataset that no
 * longer has the fields the oracles count gives no script until its oracles are reviewed again.
 */
const pageSpec = (shipped, since) => {
  const spec = shipped.DATASETS.find((dataset) => dataset.file === PAGE_DATASET);
  if (!spec) throw new FactScriptError(`the shipped datasets have no ${PAGE_DATASET}`);
  const { fields } = spec;
  if (fields.length !== PAGE_FIELDS || fields[0] !== "sys_id" || fields.at(-1) !== "sys_updated_on") {
    throw new FactScriptError(
      `the oracles count ${PAGE_FIELDS} fields of ${PAGE_DATASET}, sys_id first and sys_updated_on last; review them against its fields`,
    );
  }
  return { ...spec, pageSize: PAGE_ROWS, ...(since ? { since } : {}) };
};

/**
 * The catalogue. `fact` entries are shipped code as the CLI posts it, with the parameters the
 * shipped code takes; a `control` entry is a fact entry's script with one named line taken out, for
 * a row's `control` only. `rows` are the register ids an entry observes: an observed row's
 * generator must list it (test/platform-facts.test.js). An item adds the entry of its fact with
 * the shipped code that runs it, before the run, and the row's id when it writes the row (B-138,
 * B-139, B-140, B-145, B-146); a fact checked inside the wrapper runs with a slot of
 * src/prelude/ (B-279), which the item that fills the slot adds.
 */
export const ENTRIES = [
  {
    id: "instance-info",
    kind: "fact",
    from: "INSTANCE_SCRIPT (src/knowledge/extract.ts), discover's instance info",
    rows: ["PF-a-10", "PF-a-14", "PF-a-15", "PF-a-16", "PF-b-1", "PF-b-2", "PF-b-3", "PF-b-4", "PF-b-5"],
    build: (shipped) => shipped.INSTANCE_SCRIPT,
    oracle:
      'Run with --verbose. ok is true, ran is "yes", and the result, read from the markers behind the print prefix, is one object with ' +
      "exactly production, instanceName, instanceId, build, war, timeZone, dateFormat, timeFormat, dictCount, dictUpdated, " +
      'domainSeparated, sessionDomain and clock (PF-b-1). production is "true", "false" or "unknown". instanceName is set and ' +
      "instanceId is 32 lower-case hex characters (PF-a-10). The run's build, live.instanceName and live.instanceId equal the " +
      "result's build, instanceName and instanceId (PF-b-2, PF-b-3), capture names an update set and an application (PF-b-4), and " +
      "historyId is 32 lower-case hex characters (PF-b-5). dictCount is an integer above 0; dictUpdated and clock read " +
      "YYYY-MM-DD HH:MM:SS, clock the UTC time of the run; on a PDI without domain separation domainSeparated is false and " +
      "sessionDomain empty. " +
      "The execution-history row historyId names, opened in the UI, holds in script the whole posted text: the wrapper, this script " +
      "and the attribution trailer with the run's reason (PF-a-14); in result the run's printed markers (PF-a-15); and the fields " +
      "executed_by, started, finished, result, rollback_context, script and transaction (PF-a-16).",
    control:
      "A second run of instance-info with another --reason: the script field of its execution-history row differs from the first's " +
      "only in the wrapper's nonce, the run id and the trailer's reason, which tells the posted text from the script alone (PF-a-14). " +
      "The meta marker reads " +
      "the build and the identity itself, through the prelude, before the script's first line: two readers that agree, while a " +
      'property the platform does not answer reads "" in the result and leaves its key out of the marker (PF-a-10, PF-b-2, PF-b-3).',
  },
  {
    id: "page-first",
    kind: "fact",
    from: `pageScript (src/knowledge/extract.ts), the first page of ${PAGE_ROWS} rows of the dataset ${PAGE_DATASET} (sys_script_include)`,
    rows: ["PF-c-34", "PF-c-35", "PF-c-36", "PF-c-37"],
    build: (shipped) => shipped.pageScript(pageSpec(shipped), ""),
    oracle:
      `rows holds ${PAGE_ROWS} arrays of ${PAGE_FIELDS} strings in ascending code-point order of their first field, the sys_id (PF-c-37); first ` +
      `and last are the first and the last row's sys_id; count is an integer of at least ${PAGE_ROWS}; updated, the MAX of sys_updated_on with ` +
      "setGroup(false), reads YYYY-MM-DD HH:MM:SS (PF-c-36) and is not older than any row's sys_updated_on, the last field (PF-c-35).",
    control:
      "page-first-grouped, the same script without setGroup(false): on a table with two or more values of sys_updated_on its " +
      "updated is older than page-first's, which tells an implicit grouping from none (PF-c-34); page-since tells whether updated is " +
      "the newest value (PF-c-35). Run page-first again after the PDI user's time zone was changed in the UI: the same updated, so " +
      "the value is not in the session's zone (PF-c-36); both zones go into the row's session zone.",
  },
  {
    id: "page-first-grouped",
    kind: "control",
    from: `page-first without its one line ${SET_GROUP.trim()}`,
    controls: "page-first",
    rows: [],
    build: (shipped) => {
      const lines = shipped.pageScript(pageSpec(shipped), "").split("\n");
      const found = lines.filter((line) => line === SET_GROUP).length;
      if (found !== 1) throw new FactScriptError(`page-first holds ${found} lines ${SET_GROUP.trim()}, not one: its control no longer derives from it`);
      return lines.filter((line) => line !== SET_GROUP).join("\n");
    },
    oracle:
      "As page-first, except updated: the MAX of the first group the aggregate makes without setGroup(false), the oldest " +
      "sys_updated_on, so older than page-first's on a table with two or more values of it (PF-c-34). The analyzer blocks it " +
      "(CORR-AGG-IMPLICIT-GROUP), so it is sent with --force, on a PDI only.",
    control: "page-first, the same script with setGroup(false).",
  },
  {
    id: "page-after",
    kind: "fact",
    from: `pageScript (src/knowledge/extract.ts), a later page of ${PAGE_ROWS} rows of the dataset ${PAGE_DATASET}, after the sys_id ${MIDPOINT}`,
    rows: ["PF-c-37"],
    build: (shipped) => shipped.pageScript(pageSpec(shipped), MIDPOINT),
    oracle:
      `rows holds ${PAGE_ROWS} arrays of ${PAGE_FIELDS} strings whose sys_ids, the first field, are greater than ${MIDPOINT} and ascend in ` +
      "code-point order; first and last are the first and the last row's sys_id; the answer has no count and no updated, which " +
      "only the first page carries (PF-c-37).",
    control:
      "page-first, the start of the same keyset: its rows lie below the midpoint, so the two pages are disjoint and both ascend; a " +
      "platform that ignored sys_id> would answer page-first's rows here.",
  },
  {
    id: "page-since",
    kind: "fact",
    from: `pageScript (src/knowledge/extract.ts), the first page of ${PAGE_ROWS} rows of the dataset ${PAGE_DATASET} with since, the incremental refresh's read`,
    rows: ["PF-c-35", "PF-c-36"],
    params: ["since"],
    build: (shipped, params) => shipped.pageScript(pageSpec(shipped, params.since), ""),
    oracle:
      "With --since set to page-first's updated (U): at least one row, each with sys_updated_on equal to U, and updated equal to U " +
      "(PF-c-35). With --since one second after U: no row. The comparison and the values are in one zone, UTC (PF-c-36): with the " +
      "PDI user's time zone other than UTC, a comparison in the session's zone would move the boundary by that zone's offset and " +
      "empty the first run or fill the second.",
    control:
      "The second run, one second after U, is the control: updated is the newest value, and the comparison is in its zone, only " +
      "when the first run finds rows and the second none. The session's zone goes into the row's session zone.",
  },
];

/** The entry with this id. */
export function entryOf(id) {
  const entry = ENTRIES.find((candidate) => candidate.id === id);
  if (!entry) throw new FactScriptError(`no entry ${id}: node scripts/fact-script.mjs --list names them`, 64);
  return entry;
}

/** The shipped modules the entries build from, and `check`'s hash and decoder. */
export async function loadShipped() {
  try {
    const [extract, verdict, input] = await Promise.all([
      import("../build/knowledge/extract.js"),
      import("../build/analyzer/verdict.js"),
      import("../build/script-input.js"),
    ]);
    return {
      DATASETS: extract.DATASETS,
      GLIDE_DATE_TIME: extract.GLIDE_DATE_TIME,
      INSTANCE_SCRIPT: extract.INSTANCE_SCRIPT,
      pageScript: extract.pageScript,
      scriptHash: verdict.scriptHash,
      decodeScript: input.decodeScript,
    };
  } catch (error) {
    throw new FactScriptError(`fact-script needs \`npm run build\` first: ${String(error?.message ?? error).split("\n")[0]}`);
  }
}

/**
 * An entry's script, its bytes and its sha256 as `check` reports `scriptHash` for a file of those
 * bytes: `check` decodes the file (decodeScript) and hashes the text (scriptHash), and so does this.
 */
export function generate(entry, params, shipped) {
  const given = Object.keys(params).filter((name) => params[name] !== undefined);
  for (const name of given) if (!(entry.params ?? []).includes(name)) throw new FactScriptError(`${entry.id} takes no --${name}`, 64);
  for (const name of entry.params ?? []) if (!given.includes(name)) throw new FactScriptError(`${entry.id} needs --${name}`, 64);
  if (params.since !== undefined && !shipped.GLIDE_DATE_TIME.test(params.since)) {
    throw new FactScriptError(`--since ${JSON.stringify(params.since)} is not YYYY-MM-DD HH:MM:SS (UTC, as page-first's updated reads)`, 64);
  }
  const script = entry.build(shipped, params);
  const bytes = Buffer.from(script, "utf8");
  return { script, bytes, sha256: shipped.scriptHash(shipped.decodeScript(bytes)) };
}

/** The register rows an entry observes, or the entry it controls; a new fact has no row until a PDI observes it. */
const observes = (entry) => (entry.kind === "fact" ? `rows: ${entry.rows.join(", ") || "none yet"}` : `controls: ${entry.controls}`);

/** The full document for one entry: header lines, then the script between two marker lines. */
export function describe(entry, params, { script, bytes, sha256 }) {
  const lines = [
    `fact-script ${entry.id}: a ${entry.kind} entry (B-137); never sent by this tool`,
    `from: ${entry.from}`,
    observes(entry),
    ...(params.since !== undefined ? [`since: ${params.since}`] : []),
    `sha256: ${sha256}`,
    `oracle: ${entry.oracle}`,
    `control: ${entry.control}`,
    `--- script, ${bytes.length} bytes; --script prints it alone, for check and run ---`,
    script,
    "--- end of script ---",
  ];
  return `${lines.join("\n")}\n`;
}

/** One line per entry: id, kind, the rows it observes (or the entry it controls). */
export function list() {
  const width = Math.max(...ENTRIES.map((entry) => entry.id.length));
  return ENTRIES.map((entry) => `${entry.id.padEnd(width)}  ${entry.kind.padEnd(7)}  ${observes(entry)}\n`).join("");
}

export async function main(argv, io = {}) {
  const { stdout = process.stdout, stderr = process.stderr } = io;
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { script: { type: "boolean" }, since: { type: "string" }, list: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    });
  } catch (error) {
    stderr.write(`fact-script: ${error.message}\n${USAGE}`);
    return 64;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    stdout.write(USAGE);
    return 0;
  }
  if (values.list) {
    if (positionals.length || values.script || values.since !== undefined) {
      stderr.write(USAGE);
      return 64;
    }
    stdout.write(list());
    return 0;
  }
  if (positionals.length !== 1) {
    stderr.write(USAGE);
    return 64;
  }
  try {
    const entry = entryOf(positionals[0]);
    const params = { since: values.since };
    const generated = generate(entry, params, await loadShipped());
    if (values.script) stdout.write(generated.bytes);
    else stdout.write(describe(entry, params, generated));
    return 0;
  } catch (error) {
    if (!(error instanceof FactScriptError)) throw error;
    stderr.write(`fact-script: ${error.message}\n`);
    return error.code;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
