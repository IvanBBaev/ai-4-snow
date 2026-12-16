import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeKnowledge } from "../build/knowledge/store.js";
import { byCodePoint } from "../build/knowledge/view.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { plausible } from "./support/knowledge.mjs";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "build", "bin.js");
const LABELS = ["Zebra", "apple", "Äpfel", "banana", "Ölberg", "émile", "Zürich", "ångström"];

function knowledge() {
  return plausible({
    info: {
      instanceName: "acme1",
      build: "glide-xanadu-07-02-2024__patch1-09-25-2024",
      war: "",
      timeZone: "UTC",
      dateFormat: "",
      timeFormat: "",
      discoveredBy: "admin",
    },
    warnings: [],
    datasets: {
      tables: [["t1", "u_fruit", "Fruit", "", "global", "0"], ...LABELS.map((label, i) => [`c${i}`, `u_fruit_${i}`, `Fruit ${label}`, "t1", "global", "0"])],
      fields: [
        ...LABELS.map((label, i) => [
          "u_fruit",
          `u_${["z", "a", "ae", "b", "oe", "e", "zu", "aa"][i]}`,
          label,
          "string",
          "",
          "40",
          "0",
          "0",
          "1",
          "0",
          "global",
        ]),
        ...LABELS.map((_, i) => [`u_fruit_${i}`, "u_extra", "Extra", "string", "", "40", "0", "0", "1", "0", "global"]),
        ["u_fruit", "u_Zed", "Zed", "string", "", "40", "0", "0", "1", "0", "global"],
      ],
    },
  });
}

function setup() {
  const env = testEnv();
  writeInstance(env, "dev", { host: "acme1.service-now.com", dataClass: "none" });
  writeKnowledge("dev", "acme1.service-now.com", knowledge(), 1, dataDir(env));
  return env;
}

test("kb refuses knowledge that belongs to another host than the profile", async () => {
  const env = setup();
  writeInstance(env, "dev", { host: "acme2.service-now.com" });
  for (const argv of [
    ["kb", "status", "-i", "dev"],
    ["kb", "table", "u_fruit", "-i", "dev"],
    ["kb", "search", "fruit", "-i", "dev"],
  ]) {
    const { exit, json } = await runCli(argv, { env });
    assert.equal(exit, 64, argv.join(" "));
    assert.equal(json.failure, "config");
    assert.match(json.message, /belongs to host acme1\.service-now\.com, the profile now points to host acme2\.service-now\.com/);
    assert.equal(json.hint, "ai-4-snow discover -i dev");
  }
});

test("Markdown starts with the instance tag; JSON carries the kb object; a default instance is visible", async () => {
  const env = setup();
  const table = await runCli(["kb", "table", "u_fruit", "-i", "dev"], { env });
  assert.match(
    table.stdout.split("\n")[0],
    /^\[ai4snow\] instance=acme1 host=acme1\.service-now\.com build=\d{8}T\d{6}Z-[0-9a-f]{6} release=xanadu-patch1 stale=no profile=dev domains=session class=confidential role=undeclared$/,
  );
  const status = await runCli(["kb", "status", "-i", "dev"], { env });
  assert.deepEqual(Object.keys(status.json).slice(0, 4), ["v", "command", "ok", "kb"]);
  assert.deepEqual(
    { ...status.json.kb, build_id: "x" },
    { instance: "acme1", host: "acme1.service-now.com", build_id: "x", release: "xanadu-patch1", instanceSource: "flag", stale: false },
  );
  const viaEnv = await runCli(["kb", "status"], { env: { ...env, AI4SNOW_INSTANCE: "dev" } });
  assert.equal(viaEnv.json.kb.instanceSource, "env");
  await runCli(["use", "dev"], { env });
  const viaDefault = await runCli(["kb", "search", "fruit"], { env });
  assert.match(viaDefault.stdout.split("\n")[0], / source=default domains=session class=confidential role=undeclared$/);
  const statusDefault = await runCli(["kb", "status"], { env });
  assert.equal(statusDefault.json.kb.instanceSource, "default");
  assert.match(statusDefault.json.warnings[0], /default instance/);
});

test("ordering is by code point", () => {
  assert.deepEqual([...LABELS].sort(byCodePoint), ["Zebra", "Zürich", "apple", "banana", "Äpfel", "Ölberg", "ångström", "émile"]);
  assert.ok(byCodePoint("Z", "a") < 0 && byCodePoint("a", "Ä") < 0 && byCodePoint("\u{1F600}", "\uFFFF") > 0);
});

test("kb output is byte-identical across LANG settings", () => {
  const env = setup();
  const outputs = ["C", "de_DE.UTF-8", "sv_SE.UTF-8", "tr_TR.UTF-8"].map((lang) => {
    const run = (args) => spawnSync(process.execPath, [bin, ...args], { env: { PATH: process.env.PATH, ...env, LANG: lang, LC_ALL: lang }, encoding: "utf8" });
    return [run(["kb", "table", "u_fruit", "-i", "dev"]).stdout, run(["kb", "search", "fruit", "-i", "dev"]).stdout];
  });
  for (const other of outputs.slice(1)) assert.deepEqual(other, outputs[0]);
  const table = outputs[0][0];
  assert.match(table, /\nown: u_Zed · u_a · u_aa · u_ae · u_b · u_e · u_oe · u_z · u_zu\n/, "code point order: Z before a, whatever the locale");
});
