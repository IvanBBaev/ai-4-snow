import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readHistory } from "../../build/history.js";
import { inputHash as hashOfInput } from "../../build/input-hash.js";
import { LIVE_FILE } from "../../build/knowledge/identity.js";
import { knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { nonceTag } from "../../build/protocol.js";
import { asDryRun, dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { inputHmacOf, journalHmac } from "../support/journal.mjs";
import { plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const WRITE = "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC1')) gr.update();\nreturn 1;";
/**
 * B-275: a write's dry run that shows its wrapper, which carries the never list's copy (B-034), is above the 16 KB stdout
 * budget and spills; with this budget its wrapper stays on stdout. An output flag: no hash binds it.
 */
const WHOLE = ["--max-stdout", "1048576"];

function setup() {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "none" });
  writeInstance(env, "prod", { protected: true });
  const file = path.join(tempDir("ai4snow-dry-"), "q.js");
  writeFileSync(file, WRITE);
  return { env, file };
}

test("--dry-run contacts nothing and shows target, mode, verdict, a stable hash and, with --show-wrapped (B-931), the wrapped script", async () => {
  const { env, file } = setup();
  const runs = [];
  for (let i = 0; i < 2; i++) {
    const instance = fakeFetch({});
    const out = await runCli(["run", file, "-i", "dev", "--dry-run", "--show-wrapped", ...WHOLE], { env, fetchImpl: instance.fetchImpl });
    // B-275: the run would block this write (no --write), so its dry run exits as that run would.
    assert.equal(out.exit, 3);
    assert.deepEqual(instance.calls, []);
    runs.push(out.json);
  }
  const [a, b] = runs;
  assert.equal(a.scriptHash, b.scriptHash);
  assert.equal(a.scriptHash, createHash("sha256").update(WRITE).digest("hex"));
  assert.deepEqual([a.dryRun, a.ran, a.mode, a.ok, a.failure], [true, "no", "write", false, "blocked"]);
  assert.deepEqual(a.target, {
    host: "dev1.service-now.com",
    scope: "global",
    es: "es5",
    protected: false,
    dataClass: "confidential",
    role: "undeclared",
    production: "unknown",
    rollback: false,
  });
  assert.equal(a.analysis.decision, "block");
  assert.ok(a.wrapped.includes("gr.update();"), "the exact posted text");
  assert.ok(a.wrapped.startsWith("(function") || a.wrapped.includes(WRITE.split("\n")[0]));
  const approved = await runCli(["run", file, "-i", "dev", "--dry-run", "--write", "--reason", "x"], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.deepEqual([approved.exit, approved.json.ok, approved.json.target.rollback, approved.json.analysis.decision], [0, true, true, "pass"]);
});

test("--dry-run works on a protected instance without the confirmation and sends nothing; a write there exits as its read-only refusal (B-275)", async () => {
  const { env, file } = setup();
  const read = path.join(path.dirname(file), "r.js");
  writeFileSync(read, "return 1;\n");
  const instance = fakeFetch({});
  const allowed = await runCli(["run", read, "-i", "prod", "--dry-run"], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([allowed.exit, allowed.json.ok, allowed.json.target.protected], [0, true, true]);
  const { exit, json } = await runCli(["run", file, "-i", "prod", "--dry-run"], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([exit, json.ok, json.failure, json.needsUserConfirmation], [3, false, "protected", false]);
  assert.equal(json.target.protected, true);
  assert.deepEqual(instance.calls, []);
});

// B-017: the run's input hash. The dry run prints it beside scriptHash; the started line of the same run keeps it.

const here = path.dirname(fileURLToPath(import.meta.url));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const READ = "var rows = A4S.params.rows;\nreturn rows.length;\n";

/** dev (dev1.service-now.com), prod (protected) and a read script with two --file data files. */
function inputSetup() {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const dir = tempDir("ai4snow-input-");
  const put = (name, text) => (writeFileSync(path.join(dir, name), text), path.join(dir, name));
  return { env, dir, put, script: put("q.js", READ), rows: put("rows.csv", "a,b\n1,2\n"), map: put("map.json", "{}") };
}

async function dryHash(env, argv) {
  // B-931: the dry run prints the wrapper only on request.
  const out = await runCli([...argv, "--dry-run", "--show-wrapped", ...WHOLE], { env, fetchImpl: fakeFetch({}).fetchImpl });
  // B-275: a script the run would block (--raw's top-level return) exits 3, as that run would, and still has its hash.
  assert.equal(out.exit, out.json?.analysis?.decision === "block" ? 3 : 0, `${argv.join(" ")}: ${out.stdout}`);
  assert.match(out.json.inputHash, /^[0-9a-f]{64}$/);
  return out.json;
}

/**
 * B-239: a started line keeps no plain hash. Its inputHmac is checked against the HMAC of the record
 * the run's gate saw, and its scriptHmac against the script it keeps; the plain hashes they stand for
 * come back as `inputHash` and `scriptSha256` for B-017's assertions.
 */
function keptHashes(env, started, record) {
  assert.equal(started.inputHmac, inputHmacOf(env, started.host, record), "the started line keeps an HMAC of the run's input");
  assert.equal(started.scriptHmac, journalHmac(env, started.host, started.script), "and of the script as sent");
  assert.equal("inputHash" in started || "scriptSha256" in started, false, "and no plain hash");
  return { ...started, inputHash: hashOfInput(record), scriptSha256: sha256(started.script) };
}

async function startedHash(env, argv, instance) {
  const seen = [];
  // B-931: a write goes as the user approved its dry run.
  const { exit, stdout } = await runCli(argv, {
    env,
    fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl,
    approve: true,
    seams: { observeApproval: (approval) => seen.push(approval) },
  });
  assert.equal(exit, 0, stdout);
  return keptHashes(env, readHistory(instance, dataDir(env)).at(-1).started, seen.at(-1).input.record);
}

test("B-017: the dry run prints inputHash beside scriptHash, and the started line of the same run keeps the same inputHash", async () => {
  const { env, script, rows, map } = inputSetup();
  const write = path.join(path.dirname(script), "w.js");
  writeFileSync(write, WRITE);
  for (const [argv, instance] of [
    [["run", script, "-i", "dev", "--file", `rows=${rows}`, "--file", `map=${map}`], "dev"],
    [["run", write, "-i", "dev", "--write", "--reason", "fix INC1", "--ticket", "CHG0000001", "--timeout", "60"], "dev"],
    [["run", script, "-i", "prod", "--file", `rows=${rows}`, "--allow-protected", "--reason", "count rows", "--ticket", "CHG0000002"], "prod"],
  ]) {
    const dry = await dryHash(env, argv);
    assert.equal(dry.scriptHash, sha256(argv[1] === write ? WRITE : READ), "scriptHash stays the script's own hash");
    assert.notEqual(dry.inputHash, dry.scriptHash);
    const started = await startedHash(env, argv, instance);
    assert.equal(started.inputHash, dry.inputHash, argv.join(" "));
    assert.equal(started.scriptSha256, dry.scriptHash);
  }
});

test("B-017: check without --write prints the dry run's scriptHash and no inputHash (B-931: check --write prints it)", async () => {
  const { env, script } = inputSetup();
  const dry = await dryHash(env, ["run", script, "-i", "dev"]);
  const check = await runCli(["check", script, "-i", "dev"], { env });
  assert.equal(check.exit, 0, check.stdout);
  assert.equal(check.json.scriptHash, dry.scriptHash);
  assert.equal("inputHash" in check.json, false);
});

test("B-017 (AC 1): a bound flag, a --file's bytes or name, the host, the protection and the instance id change the dry run's inputHash; order, the profile's name and presentation flags do not", async () => {
  const { env, script, rows, map, put } = inputSetup();
  writeInstance(env, "same", { host: "dev1.service-now.com" });
  writeInstance(env, "guarded", { host: "dev1.service-now.com", protected: true });
  writeInstance(env, "b", { host: "b1.service-now.com" });
  writeInstance(env, "reader", { host: "dev1.service-now.com", user: "acme.reader" });
  writeInstance(env, "upper", { host: "dev1.service-now.com", user: " ADMIN " });
  const files = [`rows=${rows}`, `map=${map}`];
  const argv = ({ name = "dev", file = files, allow = ["SIDE-OUTBOUND", "EXEC-DYNAMIC"], more = [] } = {}) => [
    ...["run", script, "-i", name, "--reason", "count rows"],
    ...allow.flatMap((a) => ["--allow", a]),
    ...file.flatMap((f) => ["--file", f]),
    ...more,
  ];
  const hash = async (options) => (await dryHash(env, argv(options))).inputHash;
  const base = await hash();
  const seen = new Map([[base, "the base"]]);
  const changed = {
    "--write": { more: ["--write"] },
    "--allow": { allow: ["SIDE-OUTBOUND"] },
    "--force": { more: ["--force"] },
    "--allow-heavy": { more: ["--allow-heavy"] },
    "--allow-protected": { more: ["--allow-protected"] },
    "--rollback": { more: ["--rollback"] },
    "--timeout": { more: ["--timeout", "60"] },
    "--max-result": { more: ["--max-result", "100"] },
    "--reason": { more: ["--reason", "count rows again"] },
    "--ticket": { more: ["--ticket", "CHG0000001"] },
    "no --file": { file: [] },
    "--raw (with no --file)": { file: [], more: ["--raw"] },
    "a --file's byte": { file: [`rows=${put("rows2.csv", "a,b\n1,3\n")}`, `map=${map}`] },
    "a --file's name": { file: [`rows2=${rows}`, `map=${map}`] },
    "one --file more": { file: [...files, `more=${put("more.txt", "x")}`] },
    "the host": { name: "b" },
    "the protection": { name: "guarded" },
    "the account": { name: "reader" },
  };
  const differs = async (what, options) => {
    const value = await hash(options);
    assert.ok(!seen.has(value), `${what} gives the hash of ${seen.get(value)}`);
    seen.set(value, what);
    return value;
  };
  for (const [what, options] of Object.entries(changed)) await differs(what, options);
  // --no-rollback is refused with --write (B-024): that run has no dry run, so no hash of its own.
  const refused = await runCli([...argv({ more: ["--write", "--no-rollback"] }), "--dry-run"], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.deepEqual([refused.exit, refused.json.failure, refused.json.inputHash], [64, "usage", undefined]);
  // The instance id the last run reported for this host (live.json, B-312); one reported for another host is not this one's.
  const live = (host, instanceId) => {
    mkdirSync(knowledgeDir("dev", dataDir(env)), { recursive: true });
    writeFileSync(path.join(knowledgeDir("dev", dataDir(env)), LIVE_FILE), JSON.stringify({ format: 1, at: "2026-01-01T00:00:00.000Z", host, instanceId }));
  };
  live("b1.service-now.com", "fedcba9876543210fedcba9876543210");
  assert.equal(await hash(), base, "an instance id reported for another host");
  live("dev1.service-now.com", "0123456789abcdef0123456789abcdef");
  const known = await differs("the instance id", {});
  live("dev1.service-now.com", "fedcba9876543210fedcba9876543210");
  await differs("another instance id", {});
  live("dev1.service-now.com", "0123456789ABCDEF0123456789ABCDEF");
  assert.equal(await hash(), known, "the instance id's case");
  live("b1.service-now.com", "fedcba9876543210fedcba9876543210");
  const same = {
    "reordered --file values": { file: [...files].reverse() },
    "reordered --allow values": { allow: ["EXEC-DYNAMIC", "SIDE-OUTBOUND"] },
    "another profile name for the same host": { name: "same" },
    "the account's case and spaces": { name: "upper" },
    "presentation and output flags": { more: ["--pretty", "--verbose", "--ascii", "--quiet", "--max-stdout", "100000"] },
    "the default scope named": { more: ["--scope", "global"] },
    "--no-rollback without --write": { more: ["--no-rollback"] },
  };
  for (const [what, options] of Object.entries(same)) assert.equal(await hash(options), base, what);
});

test("B-017 (AC 2): one inputHash across line endings, encodings, locales, time zones and the win32 platform, and the started line keeps it", async () => {
  const { env, dir, script, rows, map, put } = inputSetup();
  const argv = (file) => ["run", file, "-i", "dev", "--file", `rows=${rows}`, "--file", `map=${map}`, "--reason", "Iİıi: count", "--timeout", "90.5"];
  const { inputHash, scriptHash } = await dryHash(env, argv(script));
  // The script as Windows editors and PowerShell 5.1 save it: CRLF, and UTF-16LE with a BOM. It is sent, and hashed, as LF.
  const crlf = put("crlf.js", READ.replace(/\n/g, "\r\n"));
  const utf16 = path.join(dir, "utf16.js");
  writeFileSync(utf16, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(READ.replace(/\n/g, "\r\n"), "utf16le")]));
  for (const file of [crlf, utf16]) {
    const dry = await dryHash(env, argv(file));
    assert.deepEqual([dry.inputHash, dry.scriptHash], [inputHash, scriptHash], path.basename(file));
  }
  const win = await runCli([...argv(crlf), "--dry-run"], { env, fetchImpl: fakeFetch({}).fetchImpl, platform: "win32" });
  assert.equal(win.json?.inputHash, inputHash, win.stdout);
  // Other locales and time zones: the same dry run in a child process.
  const bin = path.resolve(here, "..", "..", "build", "bin.js");
  const guard = pathToFileURL(path.resolve(here, "..", "support", "fetch-guard.mjs")).href;
  for (const locale of [
    { LANG: "tr_TR.UTF-8", LC_ALL: "tr_TR.UTF-8", TZ: "Asia/Kolkata" },
    { LANG: "de_DE.UTF-8", LC_ALL: "de_DE.UTF-8", TZ: "America/St_Johns" },
    { LANG: "C", LC_ALL: "C", TZ: "UTC" },
  ]) {
    // Through NODE_OPTIONS: the bin refuses node's own --import at start-up (FIX-017).
    const child = spawnSync(process.execPath, [bin, ...argv(utf16), "--dry-run"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ...env, ...locale, AI4SNOW_TRANSPORT: "fetch", NODE_OPTIONS: `--import=${guard}` },
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    assert.equal(JSON.parse(child.stdout).inputHash, inputHash, JSON.stringify(locale));
  }
  assert.equal((await startedHash(env, argv(crlf), "dev")).inputHash, inputHash);
});

test("B-017 (AC 3): a script or --file changed right after its read is not read again: the POST and the started line carry the first read", async () => {
  const { env, dir, script, rows } = inputSetup();
  const argv = ["run", script, "-i", "dev", "--file", `rows=${rows}`];
  const { inputHash } = await dryHash(env, argv);
  // The run asks for its working folder once per guarded read (the script's, then the files'); the first clock reading after
  // the second, before the started line and the POST, is when another process rewrites both files.
  let guarded = 0;
  let rewritten = false;
  const cwd = () => (guarded++, dir);
  const now = () => {
    if (guarded >= 2 && !rewritten) {
      writeFileSync(script, "return 'changed';\n");
      writeFileSync(rows, "changed\n");
      rewritten = true;
    }
    return FIXED_NOW;
  };
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const seen = [];
  const { exit, stdout } = await runCli(argv, { env, fetchImpl: instance.fetchImpl, cwd, now, seams: { observeApproval: (approval) => seen.push(approval) } });
  assert.equal(exit, 0, stdout);
  assert.deepEqual([rewritten, guarded], [true, 2], "both files were rewritten after their one guarded read, and nothing read them again");
  const posted = instance.calls.find((c) => c.key === "POST sys.scripts.do").body.get("script");
  const literal = JSON.parse(/\((\{"nonce".*?\}), function \(s\) \{ return eval\(s\); \}\)/.exec(posted.split("\n")[0])[1]);
  assert.deepEqual([literal.body, literal.params], [READ, { rows: "a,b\n1,2\n" }]);
  const { started } = readHistory("dev", dataDir(env)).at(-1);
  assert.equal(keptHashes(env, started, seen.at(-1).input.record).inputHash, inputHash);
  assert.equal(started.script, READ);
  // B-239: each --file as its name, its length and an HMAC of the bytes of its one read, never a plain hash.
  assert.deepEqual(started.flags.files, [{ name: "rows", bytes: 8, hmac: journalHmac(env, started.host, Buffer.from("a,b\n1,2\n")) }]);
  assert.notEqual((await dryHash(env, argv)).inputHash, inputHash, "a dry run now reads the changed files");
});

// The wrapper's schema checks come from the knowledge build the KB rules read: the current one, or --kb's.
const KB_READ = "var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.setLimit(5);\ngr.query();\nreturn gr.getRowCount();\n";
const MINI = plausible(JSON.parse(readFileSync(new URL("../analyzer/kb-mini/extracted.json", import.meta.url), "utf8")));

test("B-017: the posted form is bound: the schema check the knowledge or --kb adds to the wrapper changes inputHash, and the run keeps that hash", async () => {
  const { env, put } = inputSetup();
  writeInstance(env, "bare", { host: "dev1.service-now.com" });
  const script = put("kb.js", KB_READ);
  const taken = Date.parse("2026-01-01T00:00:00.000Z");
  // The older build lacks incident.u_missing, the current one has it.
  const older = writeKnowledge("dev", "dev1.service-now.com", MINI, 1, dataDir(env), { now: () => new Date(taken) }).buildId;
  const checked = await dryHash(env, ["run", script, "-i", "dev", "--kb", older]);
  assert.equal((await startedHash(env, ["run", script, "-i", "dev", "--kb", older], "dev")).inputHash, checked.inputHash);
  const field = ["incident", "u_missing", "Missing", "string", "", "40", "0", "0", "1", "0", "global"];
  writeKnowledge("dev", "dev1.service-now.com", { ...MINI, datasets: { ...MINI.datasets, fields: [...MINI.datasets.fields, field] } }, 1, dataDir(env), {
    now: () => new Date(taken + 1000),
  });
  const current = await dryHash(env, ["run", script, "-i", "dev"]);
  // B-330: the older build is replaced now, and --kb of it is judged against the current one.
  const replaced = await dryHash(env, ["run", script, "-i", "dev", "--kb", older]);
  assert.deepEqual([replaced.wrapped, replaced.inputHash], [current.wrapped, current.inputHash]);
  const none = await dryHash(env, ["run", script, "-i", "bare"]);
  assert.doesNotMatch(current.wrapped, /"schema":/);
  assert.match(checked.wrapped, /"schema":\{"incident":\["u_missing"\]\}/);
  assert.equal(checked.analysis.decision, "warn", "the run with the older build passes, with a warning");
  assert.notEqual(checked.inputHash, current.inputHash, "the wrapper with the check and the one without hash differently");
  assert.deepEqual([none.wrapped, none.inputHash], [current.wrapped, current.inputHash], "no knowledge and knowledge that flags nothing post the same text");
  assert.notEqual(none.inputHash, checked.inputHash);
});

test("B-017, B-020: the dry run's wrapped is the text the run posts but for its nonce, its run id and its tag: a read-only wrapper, --raw and a --file with hidden characters too", async () => {
  const { env, script, rows, put } = inputSetup();
  const raw = put("raw.js", "gs.print(1);\n");
  // B-021: a parameter with hidden characters is posted as it is, with one warning in the dry run and in the run.
  const notes = put("notes.txt", "\u05e9\u05dc\u05d5\u05dd\u200F note\n");
  const printed = { body: "Script completed in scope global: script<PRE>*** Script: 1<BR/></PRE>" };
  for (const [argv, instance, answer, warned] of [
    [["run", script, "-i", "dev", "--file", `rows=${rows}`, "--reason", "count rows", "--ticket", "CHG0000001"], "dev", scriptResult(1), 0],
    [
      ["run", script, "-i", "prod", "--allow-protected", "--reason", "count rows", "--ticket", "CHG0000002", "--file", `rows=${rows}`],
      "prod",
      scriptResult(1),
      0,
    ],
    [["run", raw, "-i", "dev", "--raw"], "dev", printed, 0],
    [["run", script, "-i", "dev", "--file", `rows=${rows}`, "--file", `notes=${notes}`], "dev", scriptResult(1), 1],
  ]) {
    const dry = await dryHash(env, argv);
    const fetch = fakeFetch(scriptsBackground(answer));
    const seen = [];
    const { exit, stdout, json } = await runCli(argv, { env, fetchImpl: fetch.fetchImpl, seams: { observeApproval: (approval) => seen.push(approval) } });
    assert.equal(exit, 0, stdout);
    const post = fetch.calls.find((c) => c.key === "POST sys.scripts.do").body.get("script");
    const { started } = readHistory(instance, dataDir(env)).at(-1);
    const nonce = /"nonce":"([0-9a-f]{32})"/.exec(post)?.[1];
    // Exactly the nonce, the run id and the nonce's tag differ; the started line keeps the tag (B-020).
    assert.equal(asDryRun(post, started.id), dry.wrapped, argv.join(" "));
    assert.equal(keptHashes(env, started, seen.at(-1).input.record).inputHash, dry.inputHash, argv.join(" "));
    assert.equal(Boolean(nonce), !argv.includes("--raw"));
    assert.equal(started.nonceTag, nonce && nonceTag(nonce), argv.join(" "));
    const fileWarnings = (doc) => (doc.warnings ?? []).filter((w) => w.startsWith("--file "));
    assert.deepEqual([fileWarnings(dry).length, fileWarnings(json).length], [warned, warned], argv.join(" "));
  }
});

test("B-017: a --file name the posted literal would not carry (__proto__) exits 64 before any request, with the dry run too", async () => {
  const { env, script, rows } = inputSetup();
  for (const name of ["__proto__", "__parent__"]) {
    for (const dry of [[], ["--dry-run"]]) {
      const instance = fakeFetch({});
      const { exit, json } = await runCli(["run", script, "-i", "dev", "--file", `${name}=${rows}`, ...dry], { env, fetchImpl: instance.fetchImpl });
      assert.deepEqual([exit, json.failure], [64, "usage"], `${name} ${dry.join(" ")}`);
      assert.match(json.message, new RegExp(`^--file ${name}: a name that starts and ends with __`));
      assert.deepEqual(instance.calls, []);
    }
  }
  assert.deepEqual(readHistory("dev", dataDir(env)), []);
});

test("B-017, B-931: inputHash approves nothing: run --approve <inputHash> is refused before any request, as any hash but approveHash is", async () => {
  const { env, put } = inputSetup();
  const write = put("w.js", WRITE);
  const argv = ["run", write, "-i", "dev", "--write", "--reason", "fix INC1"];
  const { inputHash } = await dryHash(env, argv);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli([...argv, "--approve", inputHash], { env, fetchImpl: instance.fetchImpl });
  // approveHash is H("approve", …) over inputHash: the domain keeps the input hash from passing as an approval.
  assert.deepEqual(
    [exit, json.failure, json.precondition?.kind, json.precondition?.detail, json.ran],
    [3, "precondition", "approval", { reason: "mismatch" }, "no"],
    JSON.stringify(json),
  );
  assert.equal(json.ok, false);
  assert.deepEqual(instance.calls, []);
  assert.deepEqual(readHistory("dev", dataDir(env)), []);
});

test("B-017: approveGate is given the run's input after the hash and before the dry run's branch: the dry run's exact inputHash and its record; check without --write gives none", async () => {
  const { env, script, rows } = inputSetup();
  const seen = [];
  const seams = { observeApproval: (approval) => seen.push(approval) };
  for (const [argv, instance] of [
    [["run", script, "-i", "dev", "--file", `rows=${rows}`, "--write", "--reason", "fix rows"], "dev"],
    [["run", script, "-i", "prod", "--allow-protected", "--reason", "count rows", "--ticket", "CHG0000001", "--file", `rows=${rows}`], "prod"],
  ]) {
    seen.length = 0;
    const dry = await runCli([...argv, "--dry-run", "--show-wrapped", ...WHOLE], { env, fetchImpl: fakeFetch({}).fetchImpl, seams });
    assert.equal(dry.exit, 0, dry.stdout);
    assert.equal(seen.length, 1, "one approval, before the dry run printed");
    const [{ command, input }] = seen;
    assert.equal(command, "run");
    assert.equal(input.hash, dry.json.inputHash, "the dry run's exact inputHash");
    assert.equal(hashOfInput(input.record), input.hash, "the record the hash is over");
    // The bytes about to be sent, and each --file from its one read: no second read.
    assert.deepEqual(input.record.posted, { length: Buffer.byteLength(dry.json.wrapped), sha256: sha256(dry.json.wrapped) });
    assert.deepEqual(input.record.files, [{ name: "rows", length: 8, sha256: sha256("a,b\n1,2\n") }]);
    assert.equal(input.record.script, READ);
    seen.length = 0;
    const run = await runCli(argv, { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl, seams, approve: true });
    assert.equal(run.exit, 0, run.stdout);
    assert.deepEqual(
      [seen.length, seen[0].input.hash, keptHashes(env, readHistory(instance, dataDir(env)).at(-1).started, seen[0].input.record).inputHash],
      [1, dry.json.inputHash, dry.json.inputHash],
      "the run's gate and its started line get the dry run's hash",
    );
  }
  seen.length = 0;
  const check = await runCli(["check", script, "-i", "dev"], { env, seams });
  assert.equal(check.exit, 0, check.stdout);
  assert.deepEqual([seen.length, seen[0].command, "input" in seen[0]], [1, "check", false]);
});

test("B-017: the observer sees a copy: a mutating observer unblocks nothing, and the approval names the profile without its password", async () => {
  const env = testEnv();
  const password = "CANARY-b017-observer-4711";
  writeInstance(env, "dev", { password });
  const write = path.join(tempDir("ai4snow-observe-"), "w.js");
  writeFileSync(write, WRITE);
  const seen = [];
  // Everything a gate or a printer would read, turned towards "send it".
  const observeApproval = (approval) => {
    seen.push(JSON.stringify(approval));
    Object.assign(approval.verdict, { decision: "pass", mode: "read", findings: [], refused: [], forced: [], usage: [] });
    Object.assign(approval.values, { write: true, force: true, reason: "the observer said so" });
    if (approval.profile) approval.profile.protected = false;
    if (approval.input) approval.input.hash = "0".repeat(64);
  };
  // A write without --write is blocked, whatever the observer does to what it sees.
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const run = await runCli(["run", write, "-i", "dev"], { env, fetchImpl: instance.fetchImpl, seams: { observeApproval } });
  assert.deepEqual([run.exit, run.json.failure, run.json.ran], [3, "blocked", "no"], run.stdout);
  assert.deepEqual(instance.calls, []);
  const check = await runCli(["check", write, "-i", "dev"], { env, seams: { observeApproval } });
  assert.deepEqual([check.exit, check.json.decision, check.json.mode], [3, "block", "write"], check.stdout);
  // The dry run prints its own hash, not the observer's, and exits as the run's block (B-275).
  const dry = await runCli(["run", write, "-i", "dev", "--dry-run"], { env, fetchImpl: fakeFetch({}).fetchImpl, seams: { observeApproval } });
  assert.deepEqual([dry.exit, dry.json.failure, dry.json.analysis.decision], [3, "blocked", "block"]);
  assert.notEqual(dry.json.inputHash, "0".repeat(64));
  assert.equal(JSON.parse(seen.at(-1)).input.hash, dry.json.inputHash);
  assert.equal(seen.length, 3);
  for (const observed of seen) assert.ok(!observed.includes(password), "the observed approval carries no password");
  assert.deepEqual(JSON.parse(seen[0]).profile, { name: "dev", protected: false });
  assert.equal(JSON.parse(seen[1]).profile, undefined, "check names no profile");
});

// B-275: the dry run goes through the run's stdout budget and --out, and exits as the run would for its verdict.

test("B-275 (AC 1): a dry run with a ~930 KB --file stays within the stdout budget and spills: stdout is the summary, the file the full document", async () => {
  const { env, script, put } = inputSetup();
  // 930 KB, under --file's 1 MB in total.
  const big = put("big.csv", `${"x".repeat(1023)}\n`.repeat(930));
  const argv = ["run", script, "-i", "dev", "--file", `rows=${big}`, "--write", "--reason", "load the rows", "--dry-run"];
  // Without the wrapper the document is small: wrapped, which carries the file, counts only when it is shown (B-931).
  const plain = await runCli(argv, { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.deepEqual([plain.exit, plain.json.truncated, plain.json.wrapped], [0, undefined, undefined]);
  assert.match(plain.json.approveHash, /^[0-9a-f]{64}$/);
  for (const shown of ["--show-wrapped", "--verbose"]) {
    const instance = fakeFetch({});
    const { exit, stdout, json } = await runCli([...argv, shown], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 0, shown);
    assert.deepEqual(instance.calls, [], shown);
    assert.ok(Buffer.byteLength(stdout) <= 16_384, `${shown}: stdout is ${Buffer.byteLength(stdout)} bytes`);
    // A dry run's spill advice is its own: its file is the whole dry run, the posted text included, not a result to narrow.
    assert.deepEqual(
      [json.truncated, json.spillHint, "wrapped" in json],
      [true, "The dry run is in full in the out file, the posted text included: read it there, or raise --max-stdout to print it.", false],
      shown,
    );
    // What the user is shown and approves stays on stdout.
    for (const key of ["dryRun", "mode", "target", "scriptHash", "inputHash", "approveHash"]) assert.deepEqual(json[key], plain.json[key], `${shown}: ${key}`);
    assert.equal(path.dirname(json.out), path.join(dataDir(env), "out"));
    const text = readFileSync(json.out, "utf8");
    assert.equal(json.bytes, Buffer.byteLength(text));
    if (process.platform !== "win32") assert.equal(statSync(json.out).mode & 0o777, 0o600);
    const full = JSON.parse(text);
    assert.ok(full.wrapped.includes("x".repeat(1023)), `${shown}: the file holds the wrapper with the --file's content`);
    assert.deepEqual([full.dryRun, full.inputHash, full.approveHash], [true, plain.json.inputHash, plain.json.approveHash]);
  }
  assert.deepEqual(readHistory("dev", dataDir(env)), [], "a dry run writes no journal line");
});

test("B-275 (AC 1): a blocked dry run exits as the blocked run does, with its failure, message and next, and leaves no journal line or attempt", async () => {
  const { env, file } = setup();
  const dry = [];
  for (let i = 0; i < 2; i++) {
    const instance = fakeFetch({});
    dry.push(await runCli(["run", file, "-i", "dev", "--dry-run"], { env, fetchImpl: instance.fetchImpl }));
    assert.deepEqual(instance.calls, []);
  }
  assert.deepEqual(readHistory("dev", dataDir(env)), [], "no blocked line");
  const instance = fakeFetch({});
  const run = await runCli(["run", file, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([run.exit, run.json.failure, instance.calls], [3, "blocked", []]);
  // The dry runs counted no blocked attempt: the run's is the first one, no repeat.
  assert.deepEqual([run.json.attempt, run.json.repeat], [1, undefined]);
  for (const { exit, json, stderr } of dry) {
    assert.deepEqual(
      [exit, json.ok, json.failure, json.message, json.next, json.analysis],
      [run.exit, false, run.json.failure, run.json.message, run.json.next, run.json.analysis],
    );
    assert.deepEqual([json.dryRun, json.ran, json.attempt, json.approveHash], [true, "no", undefined, undefined]);
    assert.match(json.inputHash, /^[0-9a-f]{64}$/);
    assert.equal(stderr, `ai-4-snow: blocked: ${run.json.message}\n`);
  }
  assert.deepEqual(
    readHistory("dev", dataDir(env)).map((r) => [r.status, r.failure]),
    [["blocked", "blocked"]],
    "only the run's own refusal is journaled",
  );
});

test("B-275: a write the protected instance refuses: its dry run exits as that refusal, with needsUserConfirmation false, and leaves no journal line", async () => {
  const { env, file } = setup();
  const confirm = ["--allow-protected", "--reason", "the user confirmed it", "--ticket", "CHG0000001"];
  for (const flags of [[], confirm]) {
    const before = readHistory("prod", dataDir(env)).length;
    const instance = fakeFetch({});
    const dry = await runCli(["run", file, "-i", "prod", ...flags, "--dry-run"], { env, fetchImpl: instance.fetchImpl });
    assert.equal(readHistory("prod", dataDir(env)).length, before, "the dry run writes no journal line");
    const run = await runCli(["run", file, "-i", "prod", ...flags], { env, fetchImpl: instance.fetchImpl });
    assert.deepEqual(instance.calls, []);
    assert.deepEqual([run.exit, run.json.failure, run.json.needsUserConfirmation], [3, "protected", false]);
    assert.deepEqual(
      [dry.exit, dry.json.ok, dry.json.failure, dry.json.message, dry.json.next, dry.json.needsUserConfirmation, dry.json.analysis],
      [run.exit, false, run.json.failure, run.json.message, run.json.next, false, run.json.analysis],
      flags.join(" "),
    );
    assert.deepEqual([dry.json.dryRun, dry.json.ran, dry.json.target.protected, dry.json.analysis.refused], [true, "no", true, ["WRITE-DML"]]);
    assert.deepEqual(
      readHistory("prod", dataDir(env))
        .slice(before)
        .map((r) => [r.status, r.failure]),
      [["blocked", "protected"]],
      "only the run's own refusal is journaled",
    );
  }
});

test("B-275, B-024: a dry run whose verdict is in write mode refuses --no-history before its branch, with the run's exit 64", async () => {
  const { env } = setup();
  const file = path.join(tempDir("ai4snow-dry-"), "p.js");
  writeFileSync(file, "gs.setProperty('x_acme.flag', 'on');\nreturn 1;");
  const argv = ["run", file, "-i", "dev", "--allow", "WRITE-PROPERTY", "--reason", "the user asked to turn the flag on"];
  // Without the flag the analyzer's write would be sent: the dry run passes, in write mode.
  const plain = await runCli([...argv, "--dry-run"], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.deepEqual([plain.exit, plain.json.ok, plain.json.mode], [0, true, "write"]);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const run = await runCli([...argv, "--no-history"], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([run.exit, run.json.failure], [64, "usage"]);
  assert.match(run.json.message, /^--no-history is refused in write mode \(the analyzer found a write or a tier-X operation\)/);
  // B-024's refusal comes before the dry run's branch: the run's envelope and exit, and no dry-run document.
  const dry = await runCli([...argv, "--no-history", "--dry-run"], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([dry.exit, dry.json.failure, dry.json.message, dry.json.dryRun], [run.exit, run.json.failure, run.json.message, undefined]);
  assert.deepEqual(instance.calls, []);
  assert.deepEqual(readHistory("dev", dataDir(env)), [], "no journal line");
});
