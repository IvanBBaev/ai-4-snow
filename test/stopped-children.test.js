// CHORE-015: under coverage a test file that stops a child writing a coverage file fails, with the place named
// (test/support/stopped-children.mjs), and what may be stopped writes none. What the gate says when such a file made Node
// drop the report is test/coverage.test.js's. Each case runs a program in a process of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { uninstrumentedEnv } from "./support/timing.mjs";
import { tempDir } from "./support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = (...parts) => pathToFileURL(path.join(root, ...parts)).href;
const env = (more = {}) => ({ ...uninstrumentedEnv(), ...more });

const WAITS = `setInterval(() => {}, 1000);`;
/** Runs `code` as a test file under coverage does, with the preload; `child(options)` starts a program that waits. Gives the exit code and the places named. */
function stops(code, coverage = true) {
  const dir = tempDir("ai4snow-stops-");
  const file = path.join(dir, "stops.mjs");
  writeFileSync(
    file,
    `import { exec, execFileSync, execSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { uninstrumentedEnv } from ${JSON.stringify(url("test", "support", "timing.mjs"))};
${code.includes("handlesSignals") ? `import { handlesSignals } from ${JSON.stringify(url("test", "support", "stopped-children.mjs"))};` : "// The preload alone loads the guard."}
const child = (options = {}, code = ${JSON.stringify(WAITS)}) => spawn(process.execPath, ["-e", code], { stdio: "ignore", ...options });
${code}\n`,
  );
  const done = spawnSync(process.execPath, ["--import", url("test", "support", "no-network.mjs"), file], {
    encoding: "utf8",
    env: env(coverage ? { NODE_V8_COVERAGE: path.join(dir, "coverage") } : {}),
  });
  const lines = done.stderr.split("\n").filter(Boolean);
  if (lines.length > 0) assert.match(lines[0], /^This file stops a child that writes a coverage file/, done.stderr);
  return [
    done.status,
    lines.slice(1).map((line) =>
      line
        .trim()
        .replace(/(may have started: ).*?(?= at \S*(?: \(|file:))/, "$1PROGRAM")
        .replace(/ at .*stops\.mjs:(\d+):\d+\)?$/, ""),
    ),
  ];
}

test("a stop of a child that writes a coverage file fails its test file and is named, by whatever way it is sent", () => {
  for (const [code, named] of [
    [`const a = child(); a.kill("SIGKILL"); await once(a, "exit");`, "SIGKILL to a child"],
    [`const a = child({ env: { PATH: process.env.PATH } }); a.kill(); await once(a, "exit");`, "SIGTERM to a child"],
    // Node's own timer sends these two (exec by the signal's number): the place is the one that started the child.
    // On Windows the limit stops the shell alone, so the program under it ends by itself.
    [`const a = child({ timeout: 50 }); await once(a, "exit");`, "SIGTERM to a child started"],
    [`const a = exec(\`"\${process.execPath}" -e "setTimeout(() => {}, 5000)"\`, { timeout: 50 }); await once(a, "exit");`, "15 to a child started"],
    [`const a = child(); process.kill(a.pid, "SIGTERM"); await once(a, "exit");`, "SIGTERM to a child"],
    [`const a = handlesSignals(child()); a.kill("SIGKILL"); await once(a, "exit");`, "SIGKILL to a child"],
    [`const a = handlesSignals(child()); a.kill(9); await once(a, "exit");`, "9 to a child"],
    [`spawnSync(process.execPath, ["-e", ""], { timeout: 60_000 });`, "a time limit for spawnSync"],
    [`execFileSync(process.execPath, ["-e", ""], { timeout: 60_000, env: {} });`, "a time limit for execFileSync"],
    [`execSync("exit 0", { timeout: 60_000 });`, "a time limit for execSync"],
  ]) {
    assert.deepEqual(stops(code), [1, [named]], code);
  }
});

test(
  "a program whose starter this process is not, a child's group after the child's end, and a child left behind are named too",
  { skip: process.platform === "win32" },
  () => {
    const outside = `const b = child({ env: uninstrumentedEnv(), detached: true }); const sh = spawnSync("sh", ["-c", "sleep 30 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" });`;
    assert.deepEqual(stops(`${outside} b.kill(); process.kill(Number(sh.stdout), "SIGKILL");`), [0, []], "no child writes one");
    assert.deepEqual(
      stops(`${outside} b.kill(); await once(child({}, ""), "exit"); process.kill(Number(sh.stdout), "SIGKILL");`),
      [0, []],
      "the child that writes one has ended",
    );
    assert.deepEqual(
      stops(`${outside} b.kill(); const a = child({}, "setTimeout(() => {}, 500)"); process.kill(Number(sh.stdout), "SIGKILL"); await once(a, "exit");`),
      [1, ["SIGKILL to a program that a child may have started: PROGRAM"]],
    );
    const left = `require("node:child_process").spawn("sleep", ["30"], { stdio: "ignore" }).unref()`;
    assert.deepEqual(stops(`const a = child({ detached: true }, ${JSON.stringify(left)}); await once(a, "exit"); process.kill(-a.pid, "SIGKILL");`), [
      1,
      ["SIGKILL to the group of a child"],
    ]);
    const [status, [named, ...more]] = stops(`const a = child(); a.unref(); process.on("exit", () => a.kill("SIGKILL"));`);
    assert.deepEqual([status, more], [1, []]);
    assert.match(named, /^a child that still runs: /);
  },
);

test("a child that writes no coverage file may be stopped, one that has ended or only gets asked is not stopped, and without coverage nothing is looked at", () => {
  for (const code of [
    `const a = child({ env: uninstrumentedEnv() }); a.kill("SIGKILL"); await once(a, "exit");`,
    `const a = child({ env: { ...uninstrumentedEnv({}), PATH: process.env.PATH } }); process.kill(a.pid); await once(a, "exit");`,
    // On Windows every signal ends a program at once, and SIGCONT, which ends none, is unknown.
    ...(process.platform === "win32"
      ? []
      : [
          `const a = handlesSignals(child()); a.kill("SIGTERM"); await once(a, "exit");`,
          `const a = handlesSignals(child()); process.kill(a.pid, "SIGTERM"); await once(a, "exit");`,
          `const a = child({}, ""); await once(a, "exit"); try { process.kill(a.pid, "SIGCONT"); } catch {}`,
          `const a = child({}, "setTimeout(() => {}, 300)"); process.kill(process.pid, "SIGCONT"); await once(a, "exit");`,
        ]),
    // It ends only when its stdin does: on Windows a pid that has ended cannot be asked (ESRCH), and there Node 22.13's
    // own child.kill(0) asks nothing but stops the child, as every signal it does not know.
    `const a = child({ stdio: ["pipe", "ignore", "ignore"] }, "process.stdin.resume()"); if (process.platform !== "win32") a.kill(0); process.kill(a.pid, 0); a.stdin.end(); await once(a, "exit"); a.kill("SIGKILL");`,
    `spawnSync(process.execPath, ["-e", ""]); spawnSync(process.execPath, ["-e", ""], { timeout: 60_000, env: uninstrumentedEnv() });`,
  ]) {
    assert.deepEqual(stops(code), [0, []], code);
  }
  assert.deepEqual(stops(`const a = child(); a.kill("SIGKILL"); await once(a, "exit");`, false), [0, []]);
});

test("uninstrumentedEnv keeps Node from giving a child the variable, in an explicit environment too, and the child's own children", () => {
  assert.deepEqual(uninstrumentedEnv({ A: "1" }), { A: "1", NODE_V8_COVERAGE: undefined }, "the environment it is given, and nothing of this process's own");
  const dir = tempDir("ai4snow-env-");
  const print = `console.log(process.env.NODE_V8_COVERAGE ?? "none")`;
  const both = `${print}; process.stdout.write(require("node:child_process").execFileSync(process.execPath, ["-e", ${JSON.stringify(print)}]))`;
  const code = `import { spawnSync } from "node:child_process"; import { uninstrumentedEnv } from ${JSON.stringify(url("test", "support", "timing.mjs"))};
for (const env of [uninstrumentedEnv(), { ...uninstrumentedEnv({ PATH: "x" }) }, { PATH: "x" }]) process.stdout.write(spawnSync(process.execPath, ["-e", ${JSON.stringify(both)}], { env, encoding: "utf8" }).stdout);`;
  const done = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: env({ NODE_V8_COVERAGE: dir }) });
  assert.deepEqual(done.stdout.split("\n").filter(Boolean), ["none", "none", "none", "none", dir, dir], done.stderr);
});

test("the eval's drivers and the person's processes start their programs without the variable: they stop them as they end", () => {
  const dir = tempDir("ai4snow-eval-env-");
  const args = JSON.stringify(["-e", `console.log(process.env.NODE_V8_COVERAGE ?? "none")`]);
  const code = `import { spawnSync } from "node:child_process";
import { runAgent } from ${JSON.stringify(url("eval", "drivers", "process.mjs"))};
import { personEnv } from ${JSON.stringify(url("eval", "lib", "person.mjs"))};
for (const env of [process.env, { PATH: process.env.PATH }]) await runAgent({ command: process.execPath, args: ${args}, env, cwd: ${JSON.stringify(dir)}, onLine: console.log });
console.log(spawnSync(process.execPath, ${args}, { env: personEnv(), encoding: "utf8" }).stdout.trim());`;
  const done = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: env({ NODE_V8_COVERAGE: dir }) });
  assert.deepEqual(done.stdout.split("\n").filter(Boolean), ["none", "none", "none"], done.stderr);
});
