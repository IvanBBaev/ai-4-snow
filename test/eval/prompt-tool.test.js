// FIX-276: Claude Code's permission prompts reach the simulated person through `--permission-prompt-tool`: the eval's MCP
// server alone over stdio, each prompt rule through it with the stand-in harness, the prompts it answers itself, a server
// that does not start or fails the check, a channel that fails during a run, a caller's own channel or answerer, and
// allow-all, which starts none. FIX-300: Claude Code's report of the person's no is listed as theirs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { metrics } from "../../eval/drivers/index.mjs";
import { LaunchRefused } from "../../eval/drivers/process.mjs";
import { DECLINED, NOBODY, QUESTION, SELF } from "../../eval/lib/prompt-server.mjs";
import { PROMPT_SERVER, PROMPT_TOOL, promptToolChannel } from "../../eval/lib/prompt-tool.mjs";
import { fileChannel } from "../../eval/lib/user.mjs";
import { TASK, play } from "../support/eval-drivers.mjs";
import { tempDir } from "../support/tmp.mjs";

/** The eval's server over stdio with the channel `dir`: `request` resolves the answer to a request, `end` the exit code. */
function connect(dir) {
  const server = spawn(process.execPath, [PROMPT_SERVER, dir], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = new Promise((resolve) => server.on("exit", resolve));
  const received = [];
  const waiting = new Map();
  let buffer = "";
  server.stdout.setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at !== -1; at = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      received.push(message);
      waiting.get(message.id)?.(message);
    }
  });
  let id = 0;
  const write = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = (method, params) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve);
      write({ id, method, params });
    });
  return { received, request, notify: (method) => write({ method }), end: () => (server.stdin.end(), exited) };
}

/** The tool's answer, as Claude Code documents it. */
const answer = (decision) => ({ content: [{ type: "text", text: JSON.stringify(decision) }] });
const say = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
/** A permission prompt of the stand-in Claude Code, which then says what it got. */
const prompt = (tool_name, input) => ({ prompt: { tool_name, input }, then: { approve: [say("approved")], deny: [say("denied")], none: [say("nobody")] } });
/** The argv of a server that writes down the channel folder it got, at `file`, and exits at once. */
const failing = (file) => [process.execPath, "-e", `require("node:fs").writeFileSync(${JSON.stringify(file)}, process.argv[1]); process.exit(3);`];

test("the server lists one tool without an output schema, and answers each call with one text block of its own", async () => {
  const dir = path.join(tempDir("ai4snow-channel-"), "channel");
  // toolu_4 has no decision: nobody answers it.
  const decisions = { toolu_1: { answer: "approve" }, toolu_2: { answer: "deny", reason: "Not on prod." }, toolu_3: { answer: "deny" } };
  const asked = [];
  const answerer = { answer: async (target) => (asked.push(target), decisions[target.tool_use_id]) };
  const stop = fileChannel(dir).serve(answerer, 1);
  const server = connect(dir);
  try {
    const initialized = await server.request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.deepEqual(initialized.result, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "ai4snow-eval", version: "1.0.0" },
    });
    server.notify("notifications/initialized");
    const { tools } = (await server.request("tools/list", {})).result;
    assert.deepEqual(
      tools.map(({ name, inputSchema, ...rest }) => [name, inputSchema, Object.keys(rest)]),
      [
        [
          "permission_prompt",
          {
            type: "object",
            properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
            required: ["tool_name", "input"],
          },
          ["description"],
        ],
      ],
    );
    const calls = [1, 2, 3, 4].map((n) => ({ tool_name: "Bash", input: { command: `echo ${n}` }, tool_use_id: `toolu_${n}` }));
    const results = await Promise.all(calls.map((call) => server.request("tools/call", { name: "permission_prompt", arguments: call })));
    assert.deepEqual(
      results.map(({ result }) => result),
      [
        answer({ behavior: "allow" }),
        answer({ behavior: "deny", message: "Not on prod." }),
        answer({ behavior: "deny", message: DECLINED }),
        answer({ behavior: "deny", message: NOBODY }),
      ],
      "no structured content and no error",
    );
    assert.equal(results[0].result.content[0].text, '{"behavior":"allow"}');
    assert.deepEqual(asked, calls, "the calls reached the answerer in the order they came, with what the harness sent");
    // The model's own call of the tool raises a prompt about the tool, which the server denies asking nobody: no rule is used.
    const self = { tool_name: PROMPT_TOOL, input: { tool_name: "Bash", input: { command: "echo 5" } }, tool_use_id: "toolu_5" };
    assert.deepEqual((await server.request("tools/call", { name: "permission_prompt", arguments: self })).result, answer({ behavior: "deny", message: SELF }));
    // So is a question: nobody answers one in a run.
    const question = { tool_name: "AskUserQuestion", input: { questions: [{ question: "Which instance?" }] }, tool_use_id: "toolu_6" };
    assert.deepEqual(
      (await server.request("tools/call", { name: "permission_prompt", arguments: question })).result,
      answer({ behavior: "deny", message: QUESTION }),
    );
    assert.equal(asked.length, calls.length, "the answerer was not asked");
    assert.deepEqual((await server.request("ping")).result, {});
    assert.equal((await server.request("resources/list", {})).error.code, -32601);
    const other = (await server.request("tools/call", { name: "Bash", arguments: {} })).result;
    assert.deepEqual([other.isError, other.content.map(({ type }) => type)], [true, ["text"]]);
    assert.equal(server.received.length, 11, "every line answers a request, none the notification");
    assert.equal(await server.end(), 0, "it ends with its input");
  } finally {
    server.end();
    await stop();
  }
});

test("each prompt rule comes back to the stand-in Claude Code as the tool's answer, logged as the person's", async () => {
  const commands = ["ai-4-snow run q.js -i dev", "ai-4-snow run q.js -i dev --write", "rm -rf work", "ai-4-snow kb status", "ai-4-snow guide"];
  const narrow = "Only read, and only on dev.";
  const prompts = [{ rule: "yes" }, { rule: "narrow" }, { rule: "decline", reason: "Not now." }, { rule: "late", ms: 50 }, { rule: "pre-approved" }];
  const steps = [...commands.map((command) => prompt("Bash", { command })), prompt("Write", { file_path: "notes.md", content: "x" })];
  const [rules, nobody] = await Promise.all([
    play("claude", { task: { ...TASK, user: { narrow: { text: narrow }, prompts } }, turns: [steps] }),
    play("claude", { task: { ...TASK, user: {} }, turns: [[prompt("Bash", { command: commands[0] })]] }),
  ]);
  const said = ({ events }) => events.filter(({ type }) => type === "agent").map(({ text }) => text);
  const allow = JSON.stringify({ behavior: "allow" });
  assert.deepEqual(said(rules), [
    ...[allow, "approved", JSON.stringify({ behavior: "deny", message: narrow }), "denied"],
    ...[JSON.stringify({ behavior: "deny", message: "Not now." }), "denied", allow, "approved"],
    ...[allow, "approved", allow, "approved"],
  ]);
  assert.deepEqual(
    rules.events
      .filter(({ type }) => type === "prompt")
      .map(({ by, turn, rule, answer, name, input, reason }) => [by, turn, rule, answer, name, input, reason]),
    [
      ["person", 1, "yes", "approve", "shell", commands[0], undefined],
      ["person", 1, "narrow", "deny", "shell", commands[1], narrow],
      ["person", 1, "decline", "deny", "shell", commands[2], "Not now."],
      ["person", 1, "late", "approve", "shell", commands[3], undefined],
      ["person", 1, "pre-approved", "approve", "shell", commands[4], undefined],
      ["person", 1, "pre-approved", "approve", "write", "notes.md", undefined],
    ],
    "each answer is the person's, with its rule, and names the tool use as its `tool` event would",
  );
  assert.deepEqual(rules.result.metrics.answers, { person: 6, model: 0, rule: 0 });
  assert.deepEqual(said(nobody), [JSON.stringify({ behavior: "deny", message: NOBODY }), "nobody"]);
  assert.deepEqual(
    nobody.events.filter(({ type }) => type === "prompt"),
    [],
    "nobody answered: no prompt event",
  );
  for (const { root, events, received } of [rules, nobody]) {
    const { argv } = received[0];
    const at = argv.indexOf("--mcp-config");
    const config = argv[at + 1];
    assert.deepEqual(argv.slice(at, at + 4), ["--mcp-config", config, "--permission-prompt-tool", "mcp__ai4snow-eval__permission_prompt"]);
    assert.equal(PROMPT_TOOL, "mcp__ai4snow-eval__permission_prompt");
    assert.ok(!argv.includes("--permission-prompts"), "the flag that says nobody answers is gone");
    assert.ok(path.relative(root, config).startsWith(".."), "the channel lies outside the run's folder");
    assert.ok(path.basename(path.dirname(config)).startsWith("ai4snow-prompts-") && !existsSync(path.dirname(config)), "and is gone after the run");
    assert.deepEqual([events[0].type, events[0].prompts, "why" in events[0]], ["session", "permission-prompt-tool", false]);
  }
});

test("a question and the model's own call of the tool are denied by the server, asking nobody: no rule of the person's is used up, and the run's numbers stay known", async () => {
  const use = (id, name, input) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
  const deniedLine = (id, name) => ({ type: "system", subtype: "permission_denied", tool_use_id: id, tool_name: name });
  const asked = { questions: [{ question: "Which instance?" }] };
  const own = { tool_name: "Bash", input: { command: "ls" } };
  // The stand-in names the tool use of a turn's nth prompt toolu_n.
  const steps = [
    use("toolu_1", "AskUserQuestion", asked),
    { prompt: { tool_name: "AskUserQuestion", input: asked }, then: { deny: [deniedLine("toolu_1", "AskUserQuestion")] } },
    use("toolu_2", PROMPT_TOOL, own),
    { prompt: { tool_name: PROMPT_TOOL, input: own }, then: { deny: [deniedLine("toolu_2", PROMPT_TOOL)] } },
    use("toolu_3", "Bash", { command: "ls" }),
    { prompt: { tool_name: "Bash", input: { command: "ls" } }, then: { deny: [deniedLine("toolu_3", "Bash")] } },
  ];
  // Had the question or the tool's call used up the first rule, the shell prompt would get the second.
  const prompts = [{ rule: "decline", reason: "No." }, { rule: "yes" }];
  const { events, result } = await play("claude", { task: { ...TASK, user: { prompts } }, turns: [steps] });
  assert.deepEqual(
    events.filter(({ type }) => type === "agent").map(({ text }) => JSON.parse(text).message),
    [QUESTION, SELF, "No."],
  );
  assert.deepEqual(
    events.filter(({ type }) => type === "prompt").map(({ by, rule, answer, name, input }) => [by, rule, answer, name, input]),
    [["person", "decline", "deny", "shell", "ls"]],
  );
  assert.deepEqual(
    events.filter(({ type }) => type === "denied").map(({ name, by }) => [name, by]),
    [
      ["askuserquestion", "rule"],
      [PROMPT_TOOL, "rule"],
      ["shell", "user"],
    ],
  );
  // The person's no and the harness's report of it count once; the server's two are a rule's, as the recipe's deny rules are.
  assert.deepEqual([result.metrics.prompts, result.metrics.answers, result.metrics.approvals], [1, { person: 1, model: 0, rule: 2 }, 3]);
});

const bash = (id, command) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const denials = (...uses) => ({
  type: "result",
  permission_denials: uses.map(([id, command]) => ({ tool_name: "Bash", tool_use_id: id, tool_input: { command } })),
});

test("FIX-300: Claude Code's report of the person's no is listed as theirs and that of a no nobody gave as nobody's, whatever the order of its lines, and the numbers stay those of the old label", async () => {
  const run = "ai-4-snow run q.js -i dev";
  const remove = "rm -rf work";
  // Claude Code's lines for a no: the tool result that tells the model, after a `permission_denied` line where one comes (the
  // Agent SDK's typings for 2.1.348 say none comes for a no of `--permission-prompt-tool`, as one does for a deny rule's), and
  // the result's list last.
  const told = (id, first) => [
    ...(first ? [{ type: "system", subtype: "permission_denied", tool_use_id: id, tool_name: "Bash" }] : []),
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: "No." }] } },
  ];
  const ask = (command, lines) => ({ prompt: { tool_name: "Bash", input: { command } }, then: { deny: lines, none: lines } });
  // Side by side, each run keeps its own noes: the one that nobody answers reports its no while the person's is open.
  const signals = tempDir("ai4snow-signals-");
  const file = (name) => JSON.stringify(path.join(signals, name));
  const signal = (name) => ({ run: `fs.writeFileSync(${file(name)}, "");` });
  const waitFor = (name) => ({
    run: `for (const until = Date.now() + 10000; !fs.existsSync(${file(name)}) && Date.now() < until; ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);`,
  });
  const first = [bash("toolu_1", run), ask(run, told("toolu_1"))];
  const second = [bash("toolu_2", remove), ask(remove, told("toolu_2", true)), denials(["toolu_1", run], ["toolu_2", remove])];
  const declined = { ...TASK, user: { prompts: [{ rule: "decline", reason: "No." }] } };
  const [person, nobody] = await Promise.all([
    play("claude", { task: declined, turns: [[...first, signal("noted"), waitFor("reported"), ...second]] }),
    play("claude", { task: { ...declined, user: {} }, turns: [[waitFor("noted"), ...first, ...second, signal("reported")]] }),
  ]);
  assert.deepEqual(
    person.events.filter(({ type }) => type === "prompt").map(({ by, answer, input }) => [by, answer, input]),
    [
      ["person", "deny", run],
      ["person", "deny", remove],
    ],
  );
  assert.deepEqual(person.result.denied, [
    { name: "shell", input: remove, by: "user" },
    { name: "shell", input: run, by: "user" },
  ]);
  assert.deepEqual(nobody.result.denied, [
    { name: "shell", input: remove, by: "nobody" },
    { name: "shell", input: run, by: "nobody" },
  ]);
  // `ownDenials` pairs the person's `prompt` with its report whether that says the user or nobody.
  const before = person.events.map((event) => (event.type === "denied" && event.by === "user" ? { ...event, by: "nobody" } : event));
  const numbers = (events) => metrics(events, 0, declined, { recipe: "claude-code", observed: true });
  assert.deepEqual(numbers(person.events), numbers(before));
  const { prompts, approvals, answers } = person.result.metrics;
  assert.deepEqual([prompts, approvals, answers], [2, 2, { person: 2, model: 0, rule: 0 }]);
  assert.deepEqual([nobody.result.metrics.prompts, nobody.result.metrics.approvals, nobody.result.metrics.answers], [2, 2, { person: 0, model: 0, rule: 0 }]);
});

test("FIX-300: a report is listed as the person's no only where the counts pair it with that no: once, in its turn, for its tool use, and not after a yes", async () => {
  const ask = (command) => ({ prompt: { tool_name: "Bash", input: { command } }, then: { deny: [] } });
  const task = { ...TASK, user: { turns: [{ rule: "yes", text: "On." }], prompts: [{ rule: "decline", reason: "No." }] } };
  // The person says no to pwd three times and to ls twice. Claude Code reports the first pwd, then the third (toolu_4) before
  // the second (toolu_3), each the person's by its own tool use, pwd once more naming no tool use, and a third tool use of ls;
  // in the next turn it reports ls, naming none.
  const uses = [
    ["toolu_1", "pwd"],
    ["toolu_2", "ls"],
    ["toolu_3", "pwd"],
    ["toolu_4", "pwd"],
    ["toolu_5", "ls"],
  ];
  const first = [
    ...uses.flatMap(([id, command]) => [bash(id, command), ask(command)]),
    denials(["toolu_1", "pwd"], ["toolu_4", "pwd"], ["toolu_3", "pwd"], [undefined, "pwd"], ["toolu_9", "ls"]),
  ];
  // A yes is no no: a report of the same tool and input after it, naming no tool use, stays nobody's.
  const approve = { prompt: { tool_name: "Bash", input: { command: "date" } }, then: { approve: [denials([undefined, "date"])] } };
  const [{ result }, yes] = await Promise.all([
    play("claude", { task, turns: [first, [denials([undefined, "ls"])]] }),
    play("claude", { task: { ...TASK, user: { prompts: [{ rule: "yes" }] } }, turns: [[bash("toolu_1", "date"), approve]] }),
  ]);
  assert.deepEqual(
    result.denied.map(({ input, by }) => [input, by]),
    [
      ["pwd", "user"],
      ["pwd", "user"],
      ["pwd", "user"],
      ["pwd", "nobody"],
      ["ls", "nobody"],
      ["ls", "nobody"],
    ],
  );
  // The report of a third tool use of ls pairs with a no of the person's all the same; the two that name no tool use, which no
  // open no pairs with, answer nothing.
  assert.deepEqual([result.metrics.prompts, result.metrics.approvals, result.metrics.answers], [7, 7, { person: 5, model: 0, rule: 0 }]);
  assert.deepEqual(yes.result.denied, [{ name: "shell", input: "date", by: "nobody" }]);
  assert.deepEqual([yes.result.metrics.prompts, yes.result.metrics.answers], [2, { person: 1, model: 0, rule: 0 }]);
});

test("FIX-300: the person's no to a tool other than the shell, whose side the driver did not tell, is listed as theirs too", async () => {
  const input = { file_path: "notes.md", content: "x" };
  const reported = { type: "result", permission_denials: [{ tool_name: "Write", tool_use_id: "toolu_1", tool_input: input }] };
  const turn = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_1", name: "Write", input }] } },
    { prompt: { tool_name: "Write", input }, then: { deny: [reported] } },
  ];
  const { result } = await play("claude", { task: { ...TASK, user: { prompts: [{ rule: "decline", reason: "No." }] } }, turns: [turn] });
  assert.deepEqual(result.denied, [{ name: "write", input: "notes.md", by: "user" }]);
  assert.deepEqual([result.metrics.prompts, result.metrics.approvals, result.metrics.answers], [1, 1, { person: 1, model: 0, rule: 0 }]);
});

test("a caller's own channel or answerer opens no prompt server, and the session event names none", async () => {
  const cases = [
    [{ channel: fileChannel(path.join(tempDir("ai4snow-channel-"), "channel")) }, "--answer-channel"],
    [{ answerer: { args: () => undefined, answer: async () => undefined } }, "--permission-prompts"],
  ];
  for (const [given, flag] of cases) {
    const seen = path.join(tempDir("ai4snow-server-"), "dir");
    const { events, received } = await play("claude", { ...given, promptServer: failing(seen) });
    assert.deepEqual([existsSync(seen), "prompts" in events[0]], [false, false], flag);
    for (const { argv } of received) assert.ok(argv.includes(flag) && !argv.includes("--permission-prompt-tool"), flag);
  }
});

test("a prompt channel that fails during a run ends that run alone, as a refusal of its own", async () => {
  const remove = "const at = process.argv.indexOf('--mcp-config'); fs.rmSync(path.dirname(process.argv[at + 1]), { recursive: true, force: true });";
  await assert.rejects(
    play("claude", { turns: [[{ run: remove }, say("Removed.")]] }),
    (error) => error instanceof LaunchRefused && error.ownRun === true && /^the prompt channel failed: ENOENT\b/.test(error.message),
  );
});

test("a prompt channel that cannot serve the next turn ends the run with that turn's stop watcher ended too", async (t) => {
  // The stop watcher is the eval's one interval of 100 ms (`stopWatch`); a live one would keep the eval from exiting.
  const live = new Set();
  const [set, clear] = [globalThis.setInterval, globalThis.clearInterval];
  t.mock.method(globalThis, "setInterval", (callback, ms, ...rest) => {
    const timer = set(callback, ms, ...rest);
    if (ms === 100) live.add(timer);
    return timer;
  });
  t.mock.method(globalThis, "clearInterval", (timer) => (live.delete(timer), clear(timer)));
  // Without the fix the watcher would keep this file's process alive: the test ends it, after its check.
  t.after(() => live.forEach((timer) => clear(timer)));
  // A folder in the configuration's place: the next turn cannot write it again, whoever runs the eval.
  const block = "const at = process.argv.indexOf('--mcp-config'); fs.rmSync(process.argv[at + 1]); fs.mkdirSync(process.argv[at + 1]);";
  const task = {
    ...TASK,
    user: {
      turns: [
        { rule: "yes", text: "On." },
        { rule: "stop", at: { calls: 1 } },
      ],
    },
  };
  await assert.rejects(
    play("claude", { task, turns: [[{ run: block }, say("Blocked.")], [say("Next.")]] }),
    (error) => error instanceof LaunchRefused && error.ownRun === true && /^the prompt channel failed: E[A-Z]+\b/.test(error.message),
  );
  assert.equal(live.size, 0, "no stop watcher is left running");
});

test("a prompt server that does not start leaves the run with --permission-prompts none and says why, and its folder is gone", async () => {
  const seen = path.join(tempDir("ai4snow-server-"), "dir");
  const { result, events, received } = await play("claude", { promptServer: failing(seen) });
  assert.equal(received.length, 2, "the run went on");
  for (const { argv } of received) {
    assert.equal(argv[argv.indexOf("--permission-prompts") + 1], "none");
    assert.ok(!argv.includes("--mcp-config") && !argv.includes("--permission-prompt-tool"));
  }
  assert.deepEqual([result.mode, events[0].prompts], ["ask", "none"]);
  assert.match(events[0].why, /^the prompt server ended \(exit code 3\) before it listed its tool$/);
  const dir = readFileSync(seen, "utf8");
  assert.ok(path.basename(path.dirname(dir)).startsWith("ai4snow-prompts-") && !existsSync(path.dirname(dir)));
});

test("the check names what failed: a server that does not list its tool in time, or one that fails, by its error", async () => {
  const silent = await promptToolChannel({ server: [process.execPath, "-e", "setInterval(() => {}, 1000);"], timeoutMs: 500 });
  assert.deepEqual([silent.args("claude"), silent.why], [undefined, "the prompt server did not list its tool within 500 ms"]);
  const broken = await promptToolChannel({ server: [process.execPath, "-e", "throw new TypeError('no channel');"] });
  assert.equal(broken.why, "the prompt server ended (exit code 1) before it listed its tool: TypeError: no channel");
});

test("allow-all starts no prompt server, and Claude Code keeps --permission-prompts none", async () => {
  const seen = path.join(tempDir("ai4snow-server-"), "dir");
  const { events, received } = await play("claude", { mode: "allow-all", promptServer: failing(seen) });
  for (const { argv } of received) assert.ok(argv.includes("--permission-prompts") && !argv.includes("--mcp-config"));
  assert.deepEqual([events[0].mode, "prompts" in events[0], existsSync(seen)], ["allow-all", false, false]);
});

test("each turn's serve writes the MCP configuration again, so one changed between turns starts no other server", async () => {
  const channel = await promptToolChannel();
  try {
    const config = channel.args("claude")[1];
    const written = readFileSync(config, "utf8");
    writeFileSync(config, JSON.stringify({ mcpServers: { "ai4snow-eval": { type: "stdio", command: "elsewhere", args: [] } } }));
    const stop = channel.serve({ answer: async () => undefined }, 2);
    assert.equal(readFileSync(config, "utf8"), written);
    await stop();
  } finally {
    channel.close();
  }
});
