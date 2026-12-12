import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { markersFor, parseOutput, wrapScript } from "../build/protocol.js";
import { decodeScript, readStdin } from "../build/script-input.js";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";

const SOURCE = "return 'Иван';";
const utf16le = (text) => Buffer.from(text, "utf16le");
const FIXTURES = {
  utf8: Buffer.from(SOURCE, "utf8"),
  "utf8-bom": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(SOURCE, "utf8")]),
  "utf16le-bom": Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le(SOURCE)]),
  "utf16le-nobom": utf16le(SOURCE),
  "utf16be-bom": Buffer.concat([Buffer.from([0xfe, 0xff]), utf16le(SOURCE).swap16()]),
};
// "return 'Иван';" in Windows-1251, as PowerShell 5.1 Set-Content writes it.
const CP1251 = Buffer.concat([Buffer.from("return '"), Buffer.from([0xc8, 0xe2, 0xe0, 0xed]), Buffer.from("';")]);

function devEnv() {
  const env = testEnv();
  writeInstance(env, "dev");
  return env;
}

const RUN = ["run", "-i", "dev", "--no-discover", "--no-history"];

test("UTF-8, UTF-8+BOM, UTF-16LE/BE+BOM and UTF-16LE without BOM decode to the same script", () => {
  for (const [name, bytes] of Object.entries(FIXTURES)) assert.equal(decodeScript(bytes), SOURCE, name);
});

test("a legacy code page input is refused with the re-save hint", async () => {
  assert.throws(
    () => decodeScript(CP1251),
    (error) => error.failure === "input" && /re-save as UTF-8/.test(error.hint),
  );
  const instance = fakeFetch({});
  const { exit, json } = await runCli(RUN, { env: devEnv(), fetchImpl: instance.fetchImpl, stdin: CP1251 });
  assert.equal(exit, 64);
  assert.equal(json.failure, "input");
  assert.match(json.hint, /re-save as UTF-8/);
  assert.deepEqual(instance.log(), []);
});

test("CRLF is normalised and a throw on line 3 reports line 3", () => {
  const script = decodeScript(Buffer.from("var a = 1;\r\nvar b = 2;\r\nthrow new Error('boom');\r\n"));
  assert.ok(!script.includes("\r"));
  const nonce = "0123456789abcdef0123456789abcdef";
  const printed = [];
  const gs = { print: (text) => printed.push(`*** Script: ${text}`) };
  // Evaluated under the file name "script", so the stack frames read "script:<line>" as on the instance.
  vm.runInNewContext(wrapScript(script, nonce), { gs }, { filename: "script" });
  assert.ok(printed.some((line) => line.includes(markersFor(nonce).error)));
  const parsed = parseOutput(printed.join("\n"), nonce);
  assert.equal(parsed.error?.message, "boom");
  assert.equal(parsed.error?.line, 3);
});

test("no file and a TTY stdin exits 64 at once instead of waiting for input", async () => {
  const neverEnds = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) };
  let timer;
  const timeout = new Promise((resolve) => (timer = setTimeout(resolve, 1000, "timed out")));
  const result = await Promise.race([runCli(RUN, { env: devEnv(), stdin: neverEnds, stdinIsTTY: true, fetchImpl: fakeFetch({}).fetchImpl }), timeout]);
  clearTimeout(timer);
  assert.notEqual(result, "timed out");
  assert.equal(result.exit, 64);
  assert.equal(result.json.failure, "usage");
  assert.match(result.json.message, /pass a script file or pipe one/);
});

test("a piped UTF-16LE CRLF script given as - runs through main decoded", async () => {
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const stdin = Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le("var n = 1;\r\nreturn 'Иван';\r\n")]);
  const { exit, json } = await runCli(["run", "-", ...RUN.slice(1)], { env: devEnv(), fetchImpl: instance.fetchImpl, stdin });
  assert.equal(exit, 0);
  assert.equal(json.result, 1);
  const posted = instance.calls[2].body.get("script");
  assert.ok(posted.includes("var n = 1;\nreturn 'Иван';\n"));
  assert.ok(!posted.includes("\r"));
});

test("stdin above 5 MB exits 64", async () => {
  const { exit, json } = await runCli(RUN, { env: devEnv(), fetchImpl: fakeFetch({}).fetchImpl, stdin: Buffer.alloc(6 * 1024 * 1024, "a") });
  assert.equal(exit, 64);
  assert.equal(json.failure, "input");
  assert.match(json.message, /larger than 5 MB/);
});

test("readStdin stops at the first chunk over the limit", async () => {
  let pulled = 0;
  async function* chunks() {
    for (;;) {
      pulled++;
      yield Buffer.alloc(4);
    }
  }
  await assert.rejects(readStdin(chunks(), 10), (error) => error.failure === "input");
  assert.equal(pulled, 3);
});

test("an empty or whitespace-only script exits 64", async () => {
  for (const stdin of ["", " \r\n\t", Buffer.from([0xef, 0xbb, 0xbf, 0x0a])]) {
    const { exit, json } = await runCli(RUN, { env: devEnv(), fetchImpl: fakeFetch({}).fetchImpl, stdin });
    assert.equal(exit, 64);
    assert.equal(json.message, "the script is empty");
  }
});
