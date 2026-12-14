// B-017: the run's canonical input (input.v0) and its hash. The known-answer vectors, the properties
// of QM-10, the one read of the script and of every --file through the fs seam, and the static test
// that nothing in src/ says something approves by scriptHash.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canon, H } from "../build/canon.js";
import { INPUT_VERSION, inputHash, inputRecord, POSTED_NONCE } from "../build/input-hash.js";
import { NODE_GUARD_FS } from "../build/local-file.js";
import { parseOutput, wrapScript } from "../build/protocol.js";
import { postedScript } from "../build/runner.js";
import { readParamFiles, readScript } from "../build/script-input.js";
import { createRuntime } from "../eval/fake-glide/index.mjs";
import { testEnv } from "./support/cli.mjs";
import { tempDir } from "./support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hashOf = (run) => inputHash(inputRecord(run));

const MINIMAL = {
  script: "return 1;\n",
  posted: "return 1;\n// ai-4-snow 0.1.0 run <run id>",
  files: [],
  flags: { write: false, allow: [], force: false, allowProtected: false, rollback: false, raw: false, timeoutMs: 110000, maxResult: 1048576, scope: "global" },
  instance: { host: "example.service-now.com", user: "admin", protected: false },
  sysScope: "global",
  versions: { cli: "0.1.0", analyzer: "0.1.0" },
};

// Names and rules whose order by UTF-16 code unit differs from a locale's ("C" before "b", "WRITE-…" before "a-…").
const RICH = {
  script: "var name = '\u0418\u0432\u0430\u043d';\u2028return name; // \"q\"\n",
  posted:
    `(function () { var P = {"nonce":"${"0".repeat(32)}","body":"var name = '\u0418\u0432\u0430\u043d';"}; })();\n` +
    "// ai-4-snow 0.9.0-test run <run id> reason: the user asked ticket: CHG0012345",
  files: [
    { name: "b", bytes: 7, sha256: "1".repeat(64) },
    { name: "C", bytes: 0, sha256: "2".repeat(64) },
  ],
  flags: {
    write: true,
    allow: ["WRITE-PROPERTY", "EXEC-EVAL", "WRITE-PROPERTY", "a-rule"],
    force: true,
    allowHeavy: true,
    allowProtected: true,
    rollback: true,
    raw: false,
    timeoutMs: 60000.4,
    maxResult: 102400,
    scope: "global",
    reason: 'the user asked: "why"',
    ticket: "CHG0012345",
  },
  instance: { host: "Example.Service-Now.com", user: "  Acme.AI ", instanceId: " 0123456789ABCDEF0123456789ABCDEF ", protected: true },
  sysScope: "global",
  versions: { cli: "0.9.0-test", analyzer: "0.1.0" },
};

// Known answers computed with an independent implementation (Python: the canonical text spelled out literally, then
// hashlib.sha256 over the UTF-8 bytes of "ai4snow/input/v1\n" and that text).
const VECTORS = [
  [
    "minimal",
    MINIMAL,
    '{"files":[],"flags":{"allow":[],"allowHeavy":false,"allowProtected":false,"force":false,"maxResult":1048576,"raw":false,"reason":null,' +
      '"rollback":false,"scope":"global","ticket":null,"timeoutMs":110000,"write":false},' +
      '"instance":{"class":null,"host":"example.service-now.com","instanceId":null,"protected":false,"user":"admin"},' +
      '"posted":{"length":41,"sha256":"03a271ddf35b4e08b6824393a1b3c024ac0a5e1127923f1522ae316efc560710"},' +
      '"script":"return 1;\\n","sysScope":"global","v":0,"versions":{"analyzer":"0.1.0","cli":"0.1.0"}}',
    "8ce6833260b0cf03995e9eb5eb75fd7c8e091dc51470565fdad0342c66b87dc9",
  ],
  [
    "rich",
    RICH,
    `{"files":[{"length":0,"name":"C","sha256":"${"2".repeat(64)}"},{"length":7,"name":"b","sha256":"${"1".repeat(64)}"}],` +
      '"flags":{"allow":["EXEC-EVAL","WRITE-PROPERTY","a-rule"],"allowHeavy":true,"allowProtected":true,"force":true,"maxResult":102400,"raw":false,' +
      '"reason":"the user asked: \\"why\\"","rollback":true,"scope":"global","ticket":"CHG0012345","timeoutMs":60000,"write":true},' +
      '"instance":{"class":null,"host":"example.service-now.com","instanceId":"0123456789abcdef0123456789abcdef","protected":true,"user":"acme.ai"},' +
      '"posted":{"length":185,"sha256":"6e5d57d5134fbbd95649d3ef22ce0458bf6df088a97c229bf2fa91e67be236d4"},' +
      '"script":"var name = \'\u0418\u0432\u0430\u043d\';\u2028return name; // \\"q\\"\\n","sysScope":"global","v":0,' +
      '"versions":{"analyzer":"0.1.0","cli":"0.9.0-test"}}',
    "40a6b0ab50466a4d00342ae6bcfae83fa00e3d381189f2b4ce5685415983e4ed",
  ],
];

test("input.v0 matches its known-answer vectors: the canonical text and its hash, under the input domain", () => {
  assert.equal(INPUT_VERSION, 0);
  for (const [name, run, text, hash] of VECTORS) {
    const record = inputRecord(run);
    assert.equal(canon(record), text, name);
    assert.equal(inputHash(record), hash, name);
    assert.equal(H("ai4snow/input/v1", record), hash, name);
    assert.equal(sha256(Buffer.from(`ai4snow/input/v1\n${text}`, "utf8")), hash, name);
    assert.notEqual(H("card", record), hash, `${name}: another type of the same value hashes differently`);
  }
});

// The base of the properties: every field set, so that each variant changes one value.
const BASE = {
  script: "var gr = new GlideRecord('incident');\ngr.query();\nreturn gr.getRowCount();\n",
  posted: `(function () { var P = {"schema":{"incident":["u_missing"]},"max":1048576}; })();\n// ai-4-snow 0.1.0 run <run id> reason: count incidents`,
  files: [
    { name: "rows", bytes: 11, sha256: sha256("a,b\n1,2\n3,4") },
    { name: "map", bytes: 2, sha256: sha256("{}") },
  ],
  flags: {
    write: false,
    allow: ["EXEC-DYNAMIC", "SIDE-OUTBOUND"],
    force: false,
    allowHeavy: false,
    allowProtected: false,
    rollback: false,
    raw: false,
    timeoutMs: 110000,
    maxResult: 1048576,
    scope: "global",
    reason: "count incidents",
    ticket: "CHG0000001",
  },
  instance: { host: "example.service-now.com", user: "acme.ai", instanceId: "0123456789abcdef0123456789abcdef", protected: false },
  sysScope: "global",
  versions: { cli: "0.1.0", analyzer: "0.1.0" },
};
const withFlags = (flags) => ({ ...BASE, flags: { ...BASE.flags, ...flags } });
const withInstance = (instance) => ({ ...BASE, instance: { ...BASE.instance, ...instance } });
const [ROWS, MAP] = BASE.files;

test("QM-10: one changed value of the script, the posted form, a --file, a bound flag, the instance or the scope changes inputHash", () => {
  const variants = {
    "a byte of the script": { ...BASE, script: BASE.script.replace("incident", "incidenT") },
    "the posted form without its schema check": { ...BASE, posted: BASE.posted.replace('"schema":{"incident":["u_missing"]},', "") },
    "the posted form's result cap": { ...BASE, posted: BASE.posted.replace("1048576", "102400") },
    "a byte of a --file (its SHA-256)": { ...BASE, files: [{ ...ROWS, sha256: sha256("a,b\n1,2\n3,5") }, MAP] },
    "a --file's length": { ...BASE, files: [{ ...ROWS, bytes: 12 }, MAP] },
    "a --file's name": { ...BASE, files: [{ ...ROWS, name: "rows2" }, MAP] },
    "one --file more": { ...BASE, files: [...BASE.files, { name: "more", bytes: 0, sha256: sha256("") }] },
    "one --file less": { ...BASE, files: [ROWS] },
    "--write": withFlags({ write: true }),
    "--allow": withFlags({ allow: ["EXEC-DYNAMIC"] }),
    "--force": withFlags({ force: true }),
    "--allow-heavy": withFlags({ allowHeavy: true }),
    "--allow-protected": withFlags({ allowProtected: true }),
    rollback: withFlags({ rollback: true }),
    "--raw": withFlags({ raw: true }),
    "--timeout": withFlags({ timeoutMs: 60000 }),
    "--max-result": withFlags({ maxResult: 102400 }),
    "--scope": withFlags({ scope: "x_acme_app" }),
    "--reason": withFlags({ reason: "count incidents again" }),
    "no --reason": withFlags({ reason: undefined }),
    "--ticket": withFlags({ ticket: "CHG0000002" }),
    "a waived ticket": withFlags({ ticket: "waived" }),
    "the host": withInstance({ host: "example2.service-now.com" }),
    "the account": withInstance({ user: "acme.reader" }),
    "the instance id": withInstance({ instanceId: "fedcba9876543210fedcba9876543210" }),
    "an instance id not known": withInstance({ instanceId: undefined }),
    protection: withInstance({ protected: true }),
    "the posted scope": { ...BASE, sysScope: "0123456789abcdef0123456789abcdef" },
    "the CLI version": { ...BASE, versions: { ...BASE.versions, cli: "0.1.1" } },
    "the analyzer version": { ...BASE, versions: { ...BASE.versions, analyzer: "0.1.1" } },
  };
  const seen = new Map([[hashOf(BASE), "the base"]]);
  for (const [name, run] of Object.entries(variants)) {
    const hash = hashOf(run);
    assert.ok(!seen.has(hash), `${name} gives the hash of ${seen.get(hash)}`);
    seen.set(hash, name);
  }
});

test("QM-10: every single changed byte of the script, the posted form or a --file's bytes changes inputHash", () => {
  const seen = new Set([hashOf(BASE)]);
  const flip = (text, i) => text.slice(0, i) + String.fromCharCode(text.charCodeAt(i) ^ 1) + text.slice(i + 1);
  for (let i = 0; i < BASE.script.length; i++) seen.add(hashOf({ ...BASE, script: flip(BASE.script, i) }));
  assert.equal(seen.size, 1 + BASE.script.length);
  for (let i = 0; i < BASE.posted.length; i++) seen.add(hashOf({ ...BASE, posted: flip(BASE.posted, i) }));
  assert.equal(seen.size, 1 + BASE.script.length + BASE.posted.length);
  const bytes = Buffer.from("a,b\n1,2\n3,4");
  for (let i = 0; i < bytes.length; i++) {
    const changed = Buffer.from(bytes);
    changed[i] ^= 1;
    seen.add(hashOf({ ...BASE, files: [{ ...ROWS, sha256: sha256(changed) }, MAP] }));
  }
  assert.equal(seen.size, 1 + BASE.script.length + BASE.posted.length + bytes.length);
});

test("QM-10: reordered --file and --allow values, a repeated rule, the case of the host, account and instance id, and what the record never holds do not change it", () => {
  const hash = hashOf(BASE);
  const same = {
    "reordered --file values": { ...BASE, files: [MAP, ROWS] },
    "reordered --allow values": withFlags({ allow: ["SIDE-OUTBOUND", "EXEC-DYNAMIC"] }),
    "a repeated --allow rule": withFlags({ allow: ["EXEC-DYNAMIC", "SIDE-OUTBOUND", "EXEC-DYNAMIC"] }),
    "the host's case": withInstance({ host: "Example.SERVICE-NOW.com" }),
    "the instance id's case and spaces": withInstance({ instanceId: " 0123456789ABCDEF0123456789ABCDEF\n" }),
    "the account's case and spaces": withInstance({ user: " Acme.AI " }),
    "the profile's name, presentation flags and --dry-run beside the record's fields": {
      ...BASE,
      profile: "dev",
      instanceName: "dev",
      dryRun: true,
      flags: { ...BASE.flags, pretty: true, verbose: true, ascii: true, quiet: true, out: "x.json", maxStdout: 1, dryRun: true },
      instance: { ...BASE.instance, name: "dev" },
    },
  };
  for (const [name, run] of Object.entries(same)) assert.equal(hashOf(run), hash, name);
  assert.equal(hashOf(withFlags({ allowHeavy: undefined })), hash, "--allow-heavy absent is --allow-heavy off");
  assert.equal(hashOf(withFlags({ reason: "" })), hashOf(withFlags({ reason: undefined })), "an empty --reason is none");
  assert.equal(hashOf(withFlags({ timeoutMs: 110000.2 })), hash, "the deadline in whole milliseconds");
  assert.throws(() => inputRecord({ ...BASE, files: [ROWS, { ...MAP, name: "rows" }] }), /given twice/);
});

// The one read of each path (AC 3): an fs seam that counts the reads and rewrites the file right after its read, as another
// process could. The run's text, parameter, fingerprint and hash must all come from the first read.
test("through the fs seam each path is read once: a --file changed after its read is not read again, and the posted parameter and the hash come from the first read", async () => {
  const dir = tempDir("ai4snow-once-");
  const script = path.join(dir, "q.js");
  const rows = path.join(dir, "rows.csv");
  const first = { script: "return A4S.params.rows;\r\n", rows: "a,b\r\n1,2\r\n" };
  writeFileSync(script, first.script);
  writeFileSync(rows, first.rows);
  const later = new Map([
    [realpathSync.native(script), "return 2;\n"],
    [realpathSync.native(rows), "x,y\n9,9\n"],
  ]);
  const opened = new Map();
  const reads = new Map();
  const fs = {
    ...NODE_GUARD_FS,
    open: (file, flags) => {
      const fd = NODE_GUARD_FS.open(file, flags);
      opened.set(fd, file);
      return fd;
    },
    read: (fd) => {
      const file = opened.get(fd);
      reads.set(file, (reads.get(file) ?? 0) + 1);
      const bytes = NODE_GUARD_FS.read(fd);
      writeFileSync(file, later.get(file));
      return bytes;
    },
  };
  const guard = { env: testEnv(), platform: process.platform, cwd: dir, fs };
  const input = await readScript(script, { stdin: [], stdinIsTTY: false }, guard);
  const { params, files } = readParamFiles([`rows=${rows}`], guard);
  assert.deepEqual([...reads.values()], [1, 1], "one read per path");
  assert.deepEqual([readFileSync(script, "utf8"), readFileSync(rows, "utf8")], [...later.values()], "both files changed after their read");
  assert.equal(input.text, "return A4S.params.rows;\n");
  assert.deepEqual({ ...params }, { rows: "a,b\n1,2\n" });
  assert.deepEqual(files, [{ name: "rows", bytes: 10, sha256: sha256(first.rows) }]);
  const trailer = "// ai-4-snow 0.1.0 run <run id>";
  const form = (text, rowsText) => postedScript(text, POSTED_NONCE, { trailer, params: { rows: rowsText } }, false);
  const posted = postedScript(input.text, POSTED_NONCE, { trailer, params }, false);
  const literal = JSON.parse(/\((\{"nonce".*?\}), function/.exec(posted)[1]);
  assert.deepEqual([literal.body, literal.params], [input.text, { rows: "a,b\n1,2\n" }], "the posted body and parameter are the first read's");
  const run = (text, file, postedForm) => hashOf({ ...MINIMAL, script: text, posted: postedForm, files: [file] });
  const hash = run(input.text, files[0], posted);
  const firstFile = { name: "rows", bytes: Buffer.byteLength(first.rows), sha256: sha256(first.rows) };
  assert.equal(hash, run("return A4S.params.rows;\n", firstFile, form("return A4S.params.rows;\n", "a,b\n1,2\n")));
  assert.notEqual(hash, run("return 2;\n", { name: "rows", bytes: 8, sha256: sha256("x,y\n9,9\n") }, form("return 2;\n", "x,y\n9,9\n")));
  assert.deepEqual([...reads.values()], [1, 1], "and nothing read either path again");
});

// A --file is bound by its name, so its name must reach A4S.params as a key of its own on the instance too.
test("a --file name the posted literal would not carry is refused; every other name, constructor and prototype included, reaches A4S.params as the hash binds it", () => {
  const dir = tempDir("ai4snow-names-");
  const file = path.join(dir, "v.txt");
  writeFileSync(file, "v");
  const guard = { env: testEnv(), platform: process.platform, cwd: dir };
  const nonce = "0123456789abcdef0123456789abcdef";
  const runParams = (params, body) => parseOutput(createRuntime().run(wrapScript(body, nonce, params)).output, nonce).result;
  // Why: in the posted literal "__proto__" sets the object's prototype, so the parameter never reaches the script.
  const proto = JSON.parse('{"__proto__":"v"}');
  assert.deepEqual(Object.keys(proto), ["__proto__"]);
  assert.deepEqual(runParams(proto, "return Object.keys(A4S.params);"), []);
  for (const name of ["__proto__", "__parent__", "__iterator__", "__x__"]) {
    assert.throws(
      () => readParamFiles([`${name}=${file}`], guard),
      (error) =>
        error.failure === "usage" && error.message === `--file ${name}: a name that starts and ends with __ means something else to JavaScript; choose another`,
      name,
    );
  }
  const names = ["constructor", "prototype", "toString", "hasOwnProperty", "valueOf", "__a", "b__", "rows"];
  const { params, files } = readParamFiles(
    names.map((name) => `${name}=${file}`),
    guard,
  );
  assert.equal(Object.getPrototypeOf(params), null);
  assert.deepEqual(Object.keys(params), [...names].sort(), "in name order, whatever the order of the flags");
  assert.deepEqual(
    files.map((f) => f.name),
    Object.keys(params),
  );
  const reached = runParams(params, "var out = {}; for (var k in A4S.params) { out[k] = A4S.params[k]; } return out;");
  assert.deepEqual(reached, Object.fromEntries(names.map((name) => [name, "v"])), "each name is an own key of A4S.params on the instance");
  assert.deepEqual(
    inputRecord({ ...MINIMAL, files }).files.map((f) => f.name),
    [...names].sort(),
  );
});

// AC 4: no text in src/ says that something approves by scriptHash. The approval hash of the old B-227 is superseded;
// B-931's approval hash binds the input hash instead. A sentence split over two comment lines counts.
const SCRIPT_HASH = String.raw`script[\s_-]?(?:hash|sha-?256)`;
const SAME_SENTENCE = String.raw`(?:(?!\.\s)[^;\n]){0,60}?`;
const APPROVES_BY_SCRIPT_HASH = new RegExp(String.raw`\bapprov\w*${SAME_SENTENCE}${SCRIPT_HASH}|${SCRIPT_HASH}${SAME_SENTENCE}\bapprov`, "i");
const joinComment = (line) => line.replace(/^\s*(?:\/\/+|\/?\*+(?!\/))?\s*/, "");
function approvalsByScriptHash(text) {
  const lines = text.split(/\r?\n/);
  return lines.flatMap((line, i) => {
    const pair = i + 1 < lines.length ? `${line} ${joinComment(lines[i + 1])}` : line;
    return APPROVES_BY_SCRIPT_HASH.test(line) || APPROVES_BY_SCRIPT_HASH.test(pair) ? [i + 1] : [];
  });
}

test("no text in src/ says that something approves by scriptHash", () => {
  for (const planted of [
    "      // A dry run sends nothing, so it needs no confirmation (B-227 approves by its scriptHash).",
    "// the user approves the script by its scriptHash",
    "/** An approval binds the script hash and the target. */",
    "scriptSha256 is what an approval binds",
    "// B-227 approves by its\n      // scriptHash, so a dry run needs no confirmation.",
    " * Approved by verdict.scriptHash.",
  ]) {
    assert.notDeepEqual(approvalsByScriptHash(planted), [], planted);
  }
  for (const fine of [
    "    scriptHash: verdict.scriptHash,",
    "  /** SHA-256 of the decoded script: the script the analyzer judged, as the user is shown it. */",
    'export const REDACTION_NOTE = "If the user approves with --allow DATA-SECRET-FIELD, the run\'s output is not redacted either.";',
    "// The attempt guard keys on the scriptHash. The user approves each run in the harness.",
    "// the person signs the card's hash with the approval key",
  ]) {
    assert.deepEqual(approvalsByScriptHash(fine), [], fine);
  }
  const walk = (dir) =>
    readdirSync(path.join(root, dir)).flatMap((entry) => {
      const rel = `${dir}/${entry}`;
      return statSync(path.join(root, rel)).isDirectory() ? walk(rel) : [rel];
    });
  const files = walk("src");
  assert.ok(files.includes("src/cli.ts") && files.includes("src/analyzer/verdict.ts"));
  const found = files.flatMap((file) => approvalsByScriptHash(readFileSync(path.join(root, file), "utf8")).map((line) => `${file}:${line}`));
  assert.deepEqual(found, []);
});
