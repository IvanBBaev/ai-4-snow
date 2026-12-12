// B-106: console encoding (--ascii, UTF-8 without a BOM) and the agent-facing stderr
// (prefixed plain lines, progress on a TTY only, --quiet, no ANSI codes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DATASETS } from "../../build/knowledge/extract.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { indexNotice, sqliteStatus } from "../../build/knowledge/index-db.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptError, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { keysetPage, pageRequest, plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "build", "bin.js");
const ESC = "\u001b";
const UNICODE = { name: "Иван Петров", mark: "✓ naïve", emoji: "😀", del: "a\u007fb", nbsp: "a\u00a0b", quote: 'say "hi"\n' };

const KNOWLEDGE = plausible({
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
  warnings: [],
  datasets: {
    tables: [["t1", "incident", `Inci${ESC}[31mdent${ESC}[0m`, "", "global", "0"]],
    fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
  },
});

function devEnv(extra = {}) {
  const env = testEnv(extra);
  writeInstance(env, "dev");
  return env;
}

/** A fake instance that pages through KNOWLEDGE for discover. */
function discoverable() {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult(KNOWLEDGE.info)(call);
      const spec = DATASETS.find((d) => d.table === pageRequest(script).table);
      return scriptResult(keysetPage(KNOWLEDGE.datasets[spec.file] ?? [], script))(call);
    }),
  );
}

/** Every stderr line (progress segments included) is prefixed plain text, never JSON. */
function assertAgentStderr(stderr) {
  assert.ok(!stderr.includes(ESC), `no ANSI codes on stderr: ${JSON.stringify(stderr)}`);
  for (const line of stderr.split(/[\r\n]/).filter((l) => l.trim())) {
    assert.ok(line.startsWith("ai-4-snow: "), `prefixed: ${JSON.stringify(line)}`);
    assert.doesNotMatch(line.slice("ai-4-snow: ".length).trim(), /^[[{]/, `no JSON on stderr: ${line}`);
  }
}

const isAscii = (text) => [...text].every((char) => char.charCodeAt(0) < 0x7f);

test("--ascii prints pure ASCII that parses to the same document", async () => {
  const run = (flags) =>
    runCli(["run", "-i", "dev", "--no-history", ...flags], {
      env: devEnv(),
      stdin: "return 1;",
      fetchImpl: fakeFetch(scriptsBackground(scriptResult(UNICODE))).fetchImpl,
    });
  const plain = await run([]);
  assert.equal(plain.exit, 0, plain.stderr);
  assert.deepEqual(plain.json.result, UNICODE);
  assert.ok(!isAscii(plain.stdout), "UTF-8 by default");
  for (const flags of [["--ascii"], ["--ascii", "--pretty"]]) {
    const ascii = await run(flags);
    assert.equal(ascii.exit, 0, ascii.stderr);
    assert.ok(isAscii(ascii.stdout), ascii.stdout);
    assert.deepEqual({ ...ascii.json, durationMs: 0 }, { ...plain.json, durationMs: 0 });
  }
  assert.match((await run(["--ascii"])).stdout, /\\u0418\\u0432\\u0430\\u043d .*\\ud83d\\ude00.*a\\u007fb/);
});

test("--ascii also covers error envelopes, as a global flag too", async () => {
  for (const argv of [
    ["run", "-i", "dév", "--ascii"],
    ["--ascii", "nöpe"],
    ["nöpe", "--ascii"],
  ]) {
    const { exit, stdout, json } = await runCli(argv, { env: devEnv() });
    assert.equal(exit, 64);
    assert.ok(isAscii(stdout), stdout);
    assert.match(json.message, /dév|nöpe/);
  }
});

test("the bin writes UTF-8 without a BOM, pure ASCII with --ascii, and one prefixed stderr line", () => {
  const env = { PATH: process.env.PATH, ...testEnv() };
  const utf8 = spawnSync(process.execPath, [bin, "nöpe"], { env });
  assert.equal(utf8.status, 64);
  assert.notDeepEqual([...utf8.stdout.subarray(0, 3)], [0xef, 0xbb, 0xbf], "no BOM");
  assert.equal(utf8.stdout[0], "{".charCodeAt(0));
  assert.match(JSON.parse(utf8.stdout.toString("utf8")).message, /nöpe/);
  assert.match(utf8.stderr.toString("utf8"), /^ai-4-snow: [^\n]*\n$/);
  const ascii = spawnSync(process.execPath, [bin, "nöpe", "--ascii"], { env });
  assert.ok([...ascii.stdout].every((byte) => byte < 0x80));
  assert.deepEqual(JSON.parse(ascii.stdout.toString("ascii")), JSON.parse(utf8.stdout.toString("utf8")));
});

test("discover: no progress on a captured stderr; on a TTY one overwritten line, unless --quiet", async () => {
  const piped = await runCli(["discover", "-i", "dev"], { env: devEnv(), fetchImpl: discoverable().fetchImpl });
  assert.equal(piped.exit, 0, piped.stderr);
  // Besides progress, only the index.db notice where node:sqlite is missing (B-602).
  const notice = sqliteStatus().sqlite ? "" : `ai-4-snow: warning: ${indexNotice(sqliteStatus().reason)}\n`;
  const progress = (stderr) => stderr.replace(notice, "");
  assert.equal(piped.stderr, notice, "non-TTY stderr holds no progress lines");

  const tty = await runCli(["discover", "-i", "dev"], { env: devEnv(), fetchImpl: discoverable().fetchImpl, stderrIsTTY: true });
  assert.equal(tty.exit, 0, tty.stderr);
  assert.match(progress(tty.stderr), /^\rai-4-snow: building knowledge for "dev"…/);
  assert.match(progress(tty.stderr), /\rai-4-snow: tables: \d+/);
  assert.equal(progress(tty.stderr).split("\n").length, 2, "one line, ended once");
  assert.ok(progress(tty.stderr).endsWith("\n"));
  assertAgentStderr(tty.stderr);

  const quiet = await runCli(["discover", "-i", "dev", "--quiet"], { env: devEnv(), fetchImpl: discoverable().fetchImpl, stderrIsTTY: true });
  assert.equal(quiet.exit, 0, quiet.stderr);
  assert.equal(quiet.stderr, notice);
  assert.deepEqual(quiet.json.counts, tty.json.counts);
});

test("a failure after TTY progress ends the progress line before its own line", async () => {
  const instance = discoverable();
  let posts = 0;
  const fetchImpl = async (url, init = {}) => {
    if (init.method === "POST" && String(url).includes("sys.scripts.do") && ++posts > 3) {
      throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
    }
    return instance.fetchImpl(url, init);
  };
  const { exit, stderr } = await runCli(["discover", "-i", "dev"], { env: devEnv(), fetchImpl, stderrIsTTY: true });
  assert.notEqual(exit, 0);
  assert.match(stderr, /^\r[^\n]*\n(ai-4-snow: [^\r\n]+\n)+$/, JSON.stringify(stderr));
  assertAgentStderr(stderr);
});

test("with NO_COLOR=1 no output carries ANSI codes, even when the instance sends them", async () => {
  const env = devEnv({ NO_COLOR: "1" });
  writeKnowledge("dev", "dev1.service-now.com", KNOWLEDGE, 1, dataDir(env));
  const script = path.join(tempDir("ai4snow-stderr-"), "q.js");
  writeFileSync(script, "return 1;");
  const answers = scriptsBackground(scriptError({ message: `${ESC}[31mbad${ESC}[0m\nsecond line`, line: 2 }));
  const runs = [
    await runCli(["run", script, "-i", "dev", "--no-history"], { env, fetchImpl: fakeFetch(answers).fetchImpl }),
    await runCli(["run", script, "-i", "dev", "--no-history"], { env, fetchImpl: fakeFetch(answers).fetchImpl, stderrIsTTY: true }),
    await runCli(["run", script, "-i", "dev", "--no-history"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(`${ESC}[2J`))).fetchImpl }),
    await runCli(["kb", "table", "incident", "-i", "dev"], { env }),
    await runCli(["discover", "-i", "dev"], { env, fetchImpl: discoverable().fetchImpl, stderrIsTTY: true }),
    await runCli(["--help"], { env }),
    await runCli([`n${ESC}[31mope\r\nsecond line`], { env }),
  ];
  assert.equal(runs[0].exit, 1);
  assert.equal(runs[0].stderr.split("\n").length, 2, "one stderr line");
  assert.match(runs[3].stdout, /# incident — Inci\\u001b\[31mdent\\u001b\[0m\n/, "made visible on the card (B-214)");
  assert.match(runs[6].stderr, /^ai-4-snow: unknown command "nope second line" \(ai-4-snow --help\)\n$/);
  for (const { stdout, stderr } of runs) {
    assert.ok(!stdout.includes(ESC), `no ANSI codes on stdout: ${stdout}`);
    assertAgentStderr(stderr);
  }
});
