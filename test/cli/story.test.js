// B-919 (STORY-CLI): the story surface. Every verb exists through the injected seam and refuses `not-built` naming its
// item, with zero requests, no file written, and `next` and `await` (not-built.v1; the open story-<verb>.v1 envelopes
// accept it too); without the seam every story entry refuses B-930; a removed verb exits 64 naming what to do instead;
// the person's commands take nothing before them; `story report --md` ends in `## Next`; `approval-key`, `scratch` and
// `history resolve` are lazy rows that refuse until their items land; and the static imports of build/cli.js and of each command's module reach none
// of their modules, so kb's import closure is unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { storyExit } from "../../build/cli.js";
import { NO_STORY_SEAM, PERSON_ONLY, REMOVED, VERBS, nextSection, notBuiltEnvelope } from "../../build/story/cli/index.js";
import { storyInstance } from "../../build/story/instance.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { SCHEMAS } from "../support/schema.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A complete story seam whose every method records its use and throws: no verb uses it before its item fills it. */
function trapSeam() {
  const used = [];
  const trap = (name) => () => {
    used.push(name);
    throw new Error(`the story seam was used: ${name}`);
  };
  return {
    used,
    seam: {
      transport: { post: trap("post") },
      signer: { fingerprint: trap("fingerprint"), sign: trap("sign") },
      person: { readSecret: trap("readSecret"), readLine: trap("readLine") },
      clock: { now: trap("now"), sleep: trap("sleep") },
    },
  };
}

/** Every file below the folders, with its size. */
function files(...dirs) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.push(`${full} ${statSync(full).size}`);
    }
  };
  for (const dir of dirs) walk(dir);
  return found.sort();
}

/** Runs the CLI in a working folder of its own with a fetch that records every request: none may be made, no file written. */
async function story(argv, { seam, env = testEnv(), validate = true } = {}) {
  const requests = [];
  const cwd = tempDir("ai4snow-story-cwd-");
  const before = files(env.AI4SNOW_HOME, cwd);
  const out = await runCli(argv, {
    env,
    validate,
    cwd: () => cwd,
    ...(seam ? { story: seam } : {}),
    fetchImpl: async (url) => {
      requests.push(String(url));
      throw new Error("a story command makes no request");
    },
  });
  assert.deepEqual(requests, [], `${argv.join(" ")}: no request`);
  assert.deepEqual(files(env.AI4SNOW_HOME, cwd), before, `${argv.join(" ")}: no file written`);
  return out;
}

test("every story verb exists through the seam and refuses not-built naming its item, with zero requests; the envelope validates and carries next and await (AC 1)", async () => {
  assert.deepEqual(
    VERBS.map((row) => [row.verb, row.tier, row.writeClass, row.item]),
    [
      ["frame", "person", "other", "B-915"],
      ["approve", "person", "other", "B-914"],
      ["new", "auto", "ai4snow", "B-906"],
      ["status", "auto", "none", "B-906"],
      ["report", "auto", "ai4snow", "B-955"],
      ["stop", "auto", "stop-event", "B-920"],
      ["preview", "ask", "other", "B-911"],
      ["apply", "ask", "other", "B-916"],
      ["verify", "ask", "other", "B-918"],
    ],
  );
  for (const row of VERBS) {
    for (const [args, id] of [
      [["demo-story"], "demo-story"],
      [[], null],
      [["Not-An-Id", "-i", "dev"], null],
    ]) {
      const argv = ["story", row.verb, ...args];
      const trap = trapSeam();
      const { exit, json, stderr } = await story(argv, { seam: trap.seam });
      assert.equal(exit, 3, argv.join(" "));
      assert.deepEqual(json, notBuiltEnvelope(`story ${row.verb}`, row.item, id), argv.join(" "));
      assert.equal(stderr, `ai-4-snow: not built yet: ${row.item} fills this module\n`);
      assert.deepEqual(trap.used, [], `${argv.join(" ")}: the seam is not used`);
      assert.equal(typeof json.next, "string");
      assert.deepEqual(json.await, { who: "person", command: null, why: `not built yet: ${row.item} fills story ${row.verb}`, until: null });
      // runCli validated it against not-built.v1; the open envelope of the verb accepts it too (story-status.v1 is closed).
      if (row.verb !== "status") assert.ok(SCHEMAS[`story-${row.verb}`](json), `story-${row.verb}.v1: ${JSON.stringify(SCHEMAS[`story-${row.verb}`].errors)}`);
    }
  }
});

test("without deps.story every story entry refuses not-built B-930 with zero requests; a partial seam is none, and the placeholder refuses B-930 (AC 4)", async () => {
  const { seam } = trapSeam();
  const incomplete = [
    undefined,
    {},
    NO_STORY_SEAM,
    { ...seam, clock: undefined },
    { ...seam, signer: null },
    { ...seam, transport: {} },
    { ...seam, person: { readSecret: seam.person.readSecret } },
  ];
  for (const row of VERBS) {
    for (const [argv, id] of [
      [["story", row.verb], null],
      [["story", row.verb, "demo-story", "--pretty"], "demo-story"],
    ]) {
      for (const candidate of incomplete) {
        const { exit, json } = await story(argv, { seam: candidate });
        assert.equal(exit, 3, argv.join(" "));
        assert.deepEqual(json, notBuiltEnvelope(`story ${row.verb}`, "B-930", id), argv.join(" "));
      }
    }
  }
  const methods = { transport: ["post"], signer: ["fingerprint", "sign"], person: ["readSecret", "readLine"], clock: ["now", "sleep"] };
  for (const [member, names] of Object.entries(methods)) {
    for (const name of names) {
      assert.throws(
        () => NO_STORY_SEAM[member][name](),
        (error) => error.notBuilt === "B-930" && error.exit === 3,
        `${member}.${name}`,
      );
    }
  }
  assert.ok(Object.isFrozen(NO_STORY_SEAM) && Object.isFrozen(NO_STORY_SEAM.clock));
});

test("each removed verb exits 64 naming what to do instead, with or without the seam (AC 2)", async () => {
  assert.deepEqual(
    [...REMOVED],
    [
      ["audit", "story verify"],
      ["rollback", "story report --rollback"],
      ["show", "story status"],
      ["resume", "story frame <id> resume"],
      ["plan", "write the change set, then story preview"],
      ["extend", "story frame <id> open --widen"],
      ["narrow", "story frame <id> open --widen"],
      ["widen", "story frame <id> open --widen"],
      ["wait", "end the turn, then story status"],
    ],
  );
  for (const [verb, instead] of REMOVED) {
    for (const seam of [undefined, trapSeam().seam]) {
      const { exit, json } = await story(["story", verb, "demo-story"], { seam });
      assert.equal(exit, 64, verb);
      assert.equal(json.failure, "usage");
      assert.equal(json.message, `"story ${verb}" was removed; instead: ${instead}`);
    }
  }
  for (const argv of [["story"], ["story", "frobnicate"], ["story", "constructor"], ["story", "--pretty", "status"], ["story", "--", "status"]]) {
    const { exit, json } = await story(argv);
    assert.deepEqual([exit, json.failure, json.command], [64, "usage", "story"], argv.join(" "));
  }
});

test("the person's commands take nothing before them: ai-4-snow --pretty story approve S1 exits 64 with zero requests (AC 2)", async () => {
  assert.deepEqual(PERSON_ONLY, [...VERBS.filter((row) => row.tier === "person").map((row) => `story ${row.verb}`), "approval-key"]);
  const { seam } = trapSeam();
  const pretty = await story(["--pretty", "story", "approve", "S1"], { seam });
  assert.deepEqual([pretty.exit, pretty.json.failure, pretty.json.command], [64, "usage", "story approve"]);
  assert.match(pretty.json.message, /the person runs exactly "ai-4-snow story approve …" in their own terminal/);
  for (const argv of [
    ["--quiet", "story", "frame", "demo-story", "open"],
    ["--version", "story", "approve", "S1"],
    ["-h", "approval-key", "init"],
    ["--ascii", "approval-key", "show"],
  ]) {
    const { exit, json } = await story(argv, { seam });
    assert.deepEqual([exit, json.failure], [64, "usage"], argv.join(" "));
  }
  const canonical = await story(["story", "approve", "S1"], { seam });
  assert.deepEqual([canonical.exit, canonical.json.command, canonical.json.notBuilt], [3, "story approve", "B-914"]);
  const other = await story(["--pretty", "story", "status"], { seam });
  assert.deepEqual([other.exit, other.json.notBuilt], [3, "B-906"], "a global flag before another verb still prints");
  assert.match(other.stdout, /^\{\n {2}"v": 1,/);
});

/** The `## Next` section that ends a Markdown report: { next, who, command, why, until }, `null` read as null. */
function nextOf(markdown) {
  const at = markdown.lastIndexOf("\n## Next\n");
  assert.ok(at !== -1, "a ## Next section");
  const [heading, blank, ...lines] = markdown
    .slice(at + 1)
    .trimEnd()
    .split("\n");
  assert.deepEqual([heading, blank], ["## Next", ""]);
  return Object.fromEntries(
    lines.map((line) => {
      const m = /^(next|who|command|why|until): (.*)$/.exec(line);
      assert.ok(m, `a key: value line: ${line}`);
      return [m[1], m[2] === "null" ? null : m[2]];
    }),
  );
}

test("story report --md ends with ## Next holding the JSON form's next and await; JSON is the default; with --out stdout is the JSON envelope and nothing is written (AC 1)", async () => {
  for (const seam of [trapSeam().seam, undefined]) {
    const json = await story(["story", "report", "demo-story", "--json"], { seam });
    assert.equal(json.exit, 3);
    assert.deepEqual((await story(["story", "report", "demo-story"], { seam })).json, json.json, "JSON is the default");
    const md = await story(["story", "report", "demo-story", "--md"], { seam });
    assert.equal(md.exit, 3);
    assert.equal(md.json, undefined, "Markdown, not JSON");
    assert.match(md.stdout, /^# story report\n\nnot built yet: B-9\d\d fills this module\n\n## Next\n/);
    assert.deepEqual(nextOf(md.stdout), { next: json.json.next, ...json.json.await });
    for (const out of [
      ["--md", "--out", ".ai4snow/report.md"],
      ["--out=.ai4snow/report.md", "--md"],
    ]) {
      const written = await story(["story", "report", "demo-story", ...out], { seam });
      assert.equal(written.exit, 3);
      assert.deepEqual(written.json, json.json, out.join(" "));
      assert.ok(SCHEMAS["story-report"](written.json));
    }
  }
  const both = await story(["story", "report", "demo-story", "--md", "--json"]);
  assert.deepEqual([both.exit, both.json.failure, both.json.message], [64, "usage", "--md and --json exclude each other"]);
  assert.equal(
    nextSection({ next: "run story status", await: { who: "agent", command: "ai-4-snow story status demo-story", why: "two\nlines", until: null } }),
    "## Next\n\nnext: run story status\nwho: agent\ncommand: ai-4-snow story status demo-story\nwhy: two lines\nuntil: null\n",
  );
});

test("history resolve dispatches lazily and refuses not-built (B-921) with zero requests and no file written, with the story envelope's next and await (AC 4); a wrong form of approval-key (built by B-913) or history resolve exits 64", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const cases = [[["history", "resolve", "run-1", "-i", "dev"], "history resolve", "B-921"]];
  // One document wherever the refusal comes from: the keys in the order of a story verb's, which has `story` too.
  const keys = Object.keys((await story(["story", "status"], { env })).json).filter((key) => key !== "story");
  for (const seam of [undefined, trapSeam().seam]) {
    for (const [argv, command, item] of cases) {
      const { exit, json, stderr } = await story(argv, { env, seam });
      assert.equal(exit, 3, argv.join(" "));
      assert.deepEqual(json, notBuiltEnvelope(command, item), argv.join(" "));
      assert.deepEqual(Object.keys(json), keys, argv.join(" "));
      assert.equal(stderr, `ai-4-snow: not built yet: ${item} fills this module\n`);
    }
  }
  for (const argv of [
    ["approval-key"],
    ["approval-key", "rotate"],
    ["approval-key", "--pretty", "init"],
    ["history", "resolve", "-i", "dev"],
    ["scratch", "a", "b"],
  ]) {
    const { exit, json } = await story(argv, { env });
    assert.deepEqual([exit, json.failure], [64, "usage"], argv.join(" "));
  }
});

/** The files a module imports statically, followed recursively; an `import(` at the point of use is not followed. */
function staticClosure(entry, read = (file) => readFileSync(file, "utf8")) {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, specifier] of read(file).matchAll(/^\s*(?:import|export)\s(?:[^"'`;]*?\sfrom\s*)?["']([^"']+)["']/gm)) {
      if (specifier.startsWith(".")) visit(path.resolve(path.dirname(file), specifier));
    }
  };
  visit(entry);
  return seen;
}

test("the static imports of build/cli.js and of each command's module reach no module under story/, approval/ or kinds/ and neither scratch, history-resolve nor workdir: the rows load them at the point of use (AC 4)", () => {
  const build = path.join(root, "build");
  const commands = readdirSync(path.join(build, "commands")).filter((name) => name.endsWith(".js"));
  assert.ok(commands.includes("run.js") && commands.includes("story.js"), commands.join(", "));
  // The dispatcher loads a command's module with import(): each is an entry of its own (B-123).
  const entries = [path.join(build, "cli.js"), ...commands.map((name) => path.join(build, "commands", name))];
  const closure = [...new Set(entries.flatMap((file) => [...staticClosure(file)]))].map((file) => path.relative(build, file).split(path.sep).join("/"));
  assert.ok(closure.includes("agent-recipe.js") && closure.includes("knowledge/pages/diagram-views.js"), "the walk follows the static imports");
  const lazy = (file) => /^(story|approval|kinds)\//.test(file) || ["scratch.js", "history-resolve.js", "workdir.js"].includes(file);
  assert.deepEqual(closure.filter(lazy), []);
  for (const [command, module] of Object.entries({
    story: "../story/cli/index.js",
    "approval-key": "../approval/cli.js",
    scratch: "../scratch.js",
    history: "../history-resolve.js",
  })) {
    assert.ok(
      readFileSync(path.join(build, "commands", `${command}.js`), "utf8").includes(`import("${module}")`),
      `${command} loads ${module} at the point of use`,
    );
  }
  const at = (name) => path.resolve(path.sep, "planted", name);
  const sources = {
    [at("cli.js")]: 'import { a } from "./a.js";\nconst b = await import("./b.js");\nexport const word = "./c.js";',
    [at("a.js")]: 'export {\n  c,\n} from "./story/c.js";',
    [at("story/c.js")]: 'import "../d.json";',
    [at("d.json")]: "{}",
  };
  assert.deepEqual([...staticClosure(at("cli.js"), (file) => sources[file])].sort(), [at("a.js"), at("cli.js"), at("d.json"), at("story/c.js")].sort());
});

test("a story verb resolves its instance as every command does: -i, else AI4SNOW_INSTANCE or the use default, from the CLI's environment; with no instance configured a stub still refuses not-built (FIX-081)", async () => {
  const row = VERBS.find((entry) => entry.verb === "status");
  const load = row.load;
  // A test verb in status's row: it resolves its instance through the helper and answers it (not a status document, so
  // its answers skip the schema check).
  row.load = async () => ({
    run: async (ctx) => ({
      v: 1,
      command: "story status",
      ok: true,
      story: ctx.storyId,
      next: "story status",
      await: { who: "none", command: null, why: "a test verb", until: null },
      instance: storyInstance(ctx),
    }),
  });
  try {
    const env = testEnv({ AI4SNOW_INSTANCE: "dev" });
    writeInstance(env, "dev");
    writeInstance(env, "prod");
    for (const [argv, instance] of [
      [["story", "status"], "dev"],
      [["story", "status", "-i", "prod"], "prod"],
      [["story", "status", "--instance=prod"], "prod"],
      [["story", "status", "S1", "-iprod"], "prod"],
      [["story", "status", "-i", "dev", "-i", "prod"], "prod"],
      [["story", "status", "--", "-i", "prod"], "dev"],
    ]) {
      const out = await story(argv, { seam: trapSeam().seam, env, validate: false });
      assert.deepEqual([out.exit, out.json.instance], [0, instance], argv.join(" "));
    }
    // An empty or missing name is refused, as every command refuses it, never taken for the default.
    for (const argv of [
      ["story", "status", "-i", ""],
      ["story", "status", "--instance="],
      ["story", "status", "-i"],
      ["story", "status", "-i=prod"],
    ]) {
      const out = await story(argv, { seam: trapSeam().seam, env, validate: false });
      assert.notEqual(out.exit, 0, JSON.stringify(argv));
      assert.equal(out.json.instance, undefined, JSON.stringify(argv));
    }
    const { AI4SNOW_INSTANCE: _set, ...unset } = env;
    assert.equal((await runCli(["use", "prod"], { env: unset })).exit, 0);
    assert.equal((await story(["story", "status"], { seam: trapSeam().seam, env: unset, validate: false })).json.instance, "prod", "the use default");
    const none = await story(["story", "status"], { seam: trapSeam().seam, env: testEnv(), validate: false });
    assert.notEqual(none.exit, 0, "no instance configured: the helper refuses, never guesses");
    assert.match(none.stdout, /No instances configured/);
  } finally {
    row.load = load;
  }
  // A context without the CLI's environment is refused: the process's own never stands in for it.
  assert.throws(() => storyInstance({ instance: undefined, env: undefined }), /carries no environment/);
  assert.equal(storyInstance({ instance: undefined, env: testEnv({ AI4SNOW_INSTANCE: "dev" }) }), "dev");
  const { seam, used } = trapSeam();
  const stub = await story(["story", "status"], { seam, env: testEnv() });
  assert.deepEqual([stub.exit, stub.json.reason, stub.json.notBuilt], [3, "not-built", VERBS.find((entry) => entry.verb === "status").item]);
  assert.deepEqual(used, []);
});

test("story --help lists every verb with its tier and item and every removed verb with what to do instead; -h and --help work anywhere (spec item 1)", async () => {
  const help = await story(["story", "--help"]);
  assert.equal(help.exit, 0);
  assert.match(help.stdout, /^Usage: ai-4-snow story <verb> \[<id>\] \[options\]\n/);
  for (const row of VERBS) assert.ok(help.stdout.includes(`\n  ai-4-snow ${row.usage}\n      ${row.tier}, ${row.item}: ${row.summary}\n`), row.verb);
  for (const [verb, instead] of REMOVED) assert.ok(help.stdout.includes(`  ${verb.padEnd(16)}instead: ${instead}\n`), verb);
  assert.doesNotMatch(help.stdout, /\bstory\s+audit\b/i, "the help never pairs a retired name with story (C-24f)");
  for (const argv of [
    ["story", "-h"],
    ["story", "approve", "--help"],
    ["story", "status", "demo-story", "-h"],
    ["story", "-h", "approve"],
    ["--help", "story", "status"],
    ["story", "frobnicate", "--help"],
  ]) {
    const other = await story(argv);
    assert.deepEqual([other.exit, other.stdout], [0, help.stdout], argv.join(" "));
  }
  const key = await story(["approval-key", "--help"]);
  assert.match(key.stdout, /^Usage: ai-4-snow approval-key init\|show\n/);
  const top = await story(["--help"]);
  for (const line of ["ai-4-snow story <verb> …", "ai-4-snow approval-key init|show", "ai-4-snow scratch", "ai-4-snow history resolve <runId>"]) {
    assert.ok(top.stdout.includes(`\n  ${line} `), line);
  }
});

test("the README's not-built example is what story status prints", async () => {
  const readme = readFileSync(path.join(root, "README.md"), "utf8");
  const section = readme.slice(readme.indexOf("\n## Story commands (not available yet)\n"));
  const example = /```json\n(.*)\n```/.exec(section)?.[1];
  assert.ok(example, "the section shows the refusal");
  assert.equal((await story(["story", "status"])).stdout, `${example}\n`);
});

test("a story verb's failure exits as B-279's outcome table maps it, so later verbs need no src/cli.ts edit (B-919)", () => {
  const cases = [
    [{ ok: true }, 0],
    // A malformed answer never exits 0: it may have run, so 4 or a bug (70).
    [{ ok: true, ran: "unknown" }, 4],
    [{ ok: true, failure: "script", ran: "yes" }, 70],
    [{ ok: "false", failure: "io", ran: "yes" }, 70],
    [{ ok: 1 }, 70],
    [{ ok: false, failure: "ok", ran: "yes" }, 70],
    [{ ok: true, ran: "yes" }, 0],
    [{ ok: false, failure: "script", ran: "yes" }, 1],
    [{ ok: false, failure: "precondition", ran: "no", precondition: { kind: "schema" } }, 1],
    [{ ok: false, failure: "io", ran: "no" }, 2],
    [{ ok: false, failure: "busy", ran: "no", kind: "inFlight" }, 2],
    [{ ok: false, failure: "precondition", ran: "no", reason: "not-built" }, 3],
    [{ ok: false, failure: "precondition", ran: "no", precondition: { kind: "approval" } }, 3],
    [{ ok: false, failure: "stopped", ran: "no" }, 3],
    [{ ok: false, failure: "budget", ran: "no" }, 3],
    [{ ok: false, failure: "unresolved", ran: "no" }, 3],
    [{ ok: false, failure: "unknown", ran: "unknown" }, 4],
    [{ ok: false, failure: "timeout", ran: "unknown" }, 4],
    [{ ok: false, failure: "usage" }, 64],
    // What the table does not list follows run's outcome(): never 70 for a failure the CLI can name.
    [{ ok: false, failure: "interrupted", ran: "no" }, 2],
    [{ ok: false, failure: "timeout", ran: "no" }, 2],
    [{ ok: false, failure: "precondition", ran: "no" }, 3],
    [{ ok: false, failure: "precondition", ran: "no", precondition: { kind: "card-mismatch" } }, 3],
    [{ ok: false, failure: "precondition", ran: "no", precondition: { kind: "account" } }, 3],
    [{ ok: false, failure: "precondition", ran: "no", reason: "stale" }, 3],
    [{ ok: false, failure: "not-in-the-table", ran: "no" }, 2],
    // What ran never exits 2 or 3 ("not run", "not sent"): it may have written; never re-run it as it is.
    [{ ok: false, failure: "io", ran: "yes" }, 1],
    [{ ok: false, failure: "transport", ran: "yes" }, 1],
    [{ ok: false, failure: "busy", ran: "yes" }, 1],
    [{ ok: false, failure: "stopped", ran: "yes" }, 1],
    [{ ok: false, failure: "not-in-the-table", ran: "yes" }, 1],
    [{ ok: false, failure: "suspect", ran: "yes" }, 1],
    [{ ok: false, failure: "setup" }, 2],
    // A local failure's rows carry no `ran`; an answer that says `ran: "no"` there keeps the row's exit.
    [{ ok: false, failure: "input", reason: "card-too-large", ran: "no" }, 64],
    [{ ok: false, failure: "usage", ran: "no" }, 64],
    [{ ok: false, failure: "config", ran: "no" }, 64],
    [{ ok: false, failure: "setup", ran: "no" }, 2],
    [{ ok: false, failure: "usage", ran: "yes" }, 1],
    [{ ok: false, failure: "transport" }, 70],
    [{ ok: false }, 70],
  ];
  for (const [output, exit] of cases) assert.equal(storyExit(output), exit, JSON.stringify(output));
});
