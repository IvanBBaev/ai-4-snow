// `agent recipe <agent>` (B-404): every snippet parses in its agent's native format, approves
// only the safe-read commands, never a write flag or the protected-instance override, `check`
// only for a script in `.ai4snow/` (B-251), denies the person's commands where the harness can
// (B-919), and matches docs/agents.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../support/cli.mjs";
import { DENYING, NOT_DENYING, recipeModel } from "../support/recipe-rules.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const AGENTS = ["claude-code", "copilot-vscode", "copilot-cli", "copilot-coding-agent", "codex", "cursor", "gemini-cli"];

const SAFE = [
  "ai-4-snow kb table incident",
  'ai-4-snow kb find "work order" -i dev',
  "ai-4-snow instances",
  "ai-4-snow guide",
  "ai-4-snow guide glide",
  "ai-4-snow scratch",
];
const NEVER = [
  "ai-4-snow run .ai4snow/q.js -i dev",
  "ai-4-snow run .ai4snow/q.js -i dev --write --reason fix",
  "ai-4-snow run - -i dev",
  "ai-4-snow run -i dev -",
  "ai-4-snow check .ai4snow/q.js --write",
  "ai-4-snow check --force .ai4snow/q.js",
  "ai-4-snow check .ai4snow/q.js --allow DATA-SECRET-FIELD",
  `ai-4-snow check .ai4snow/q.js -i prod --${"allow"}-protected`,
  "ai-4-snow probe -i dev",
  "ai-4-snow discover -i dev",
  "ai-4-snow add dev --host example.service-now.com --user admin",
  "ai-4-snow use dev",
  "ai-4-snow history list",
  "ai-4-snow agent install --project .",
  "ai-4-snow migrate",
  "npx ai-4-snow kb status",
];
/** `check` of anything but a script in `.ai4snow/` reads a file the agent did not write there (B-251). */
const CHECK_ELSEWHERE = [
  "ai-4-snow check",
  "ai-4-snow check -",
  "ai-4-snow check q.js -i dev",
  "ai-4-snow check .env",
  "ai-4-snow check ~/.config/ai-4-snow/instances/dev.env",
  "ai-4-snow check /home/dev/.ssh/id_rsa -i dev",
  "ai-4-snow check .ai4snow/../.env",
  "ai-4-snow check .ai4snow/../../.config/ai-4-snow/instances/dev.env -i dev",
  "ai-4-snow check other/.ai4snow/q.js",
  "ai-4-snow check -i dev .ai4snow/q.js",
];

/** Splits a command line into words; double quotes group (enough for the snippets and the samples). */
function words(line) {
  return [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

/** Native parsers: each returns a predicate "is this command line auto-approved?". */
const approver = {
  json: {
    "claude-code"(text) {
      const { permissions } = JSON.parse(text);
      const matches = (rules, line) =>
        rules.some((rule) => {
          const m = /^Bash\((.*)\)$/.exec(rule);
          return (
            m &&
            new RegExp(
              `^${m[1]
                .split("*")
                .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
                .join(".*")}$`,
            ).test(line)
          );
        });
      return (line) => !matches(permissions.deny, line) && !matches(permissions.ask, line) && matches(permissions.allow, line);
    },
    "copilot-vscode"(text) {
      const rules = Object.entries(JSON.parse(text)["chat.tools.terminal.autoApprove"]).map(([key, value]) => {
        assert.match(key, /^\/.*\/$/, "every key is a /regex/");
        return { re: new RegExp(key.slice(1, -1)), approve: typeof value === "boolean" ? value : value.approve };
      });
      return (line) => !rules.some((r) => !r.approve && r.re.test(line)) && rules.some((r) => r.approve && r.re.test(line));
    },
    cursor(text) {
      const { terminalAllowlist } = JSON.parse(text);
      return (line) => terminalAllowlist.some((entry) => line === entry || line.startsWith(`${entry} `));
    },
  },
  toml: {
    "gemini-cli"(text) {
      // The TOML subset the recipe uses: comments, [[rule]] tables and key = <JSON-compatible value>.
      const rules = [];
      for (const line of text.split("\n")) {
        if (line === "" || line.startsWith("#")) continue;
        if (line === "[[rule]]") {
          rules.push({});
          continue;
        }
        const m = /^([A-Za-z]+) = (.+)$/.exec(line);
        assert.ok(m && rules.length, `not TOML: ${line}`);
        rules.at(-1)[m[1]] = JSON.parse(m[2]);
      }
      for (const rule of rules) {
        assert.equal(rule.toolName, "run_shell_command");
        assert.ok(["allow", "ask_user", "deny"].includes(rule.decision));
        assert.ok(Number.isInteger(rule.priority) && rule.priority >= 0 && rule.priority <= 999);
        assert.ok((rule.commandPrefix === undefined) !== (rule.commandRegex === undefined), "commandPrefix or commandRegex");
      }
      // commandRegex runs on the JSON form of the arguments, from the start of the command.
      const hits = (rule, line) =>
        rule.commandRegex !== undefined
          ? new RegExp(`^\\{"command":"(?:${rule.commandRegex})`).test(JSON.stringify({ command: line }))
          : [rule.commandPrefix].flat().some((prefix) => line.startsWith(prefix));
      return (line) => rules.filter((rule) => hits(rule, line)).sort((a, b) => b.priority - a.priority)[0]?.decision === "allow";
    },
  },
  starlark: {
    codex(text) {
      const rules = text
        .split("\n")
        .filter((line) => line !== "" && !line.startsWith("#"))
        .map((line) => {
          const m = /^prefix_rule\((.*)\)$/.exec(line);
          assert.ok(m, `not a prefix_rule: ${line}`);
          return JSON.parse(`{${m[1].replace(/(?:^|, )(\w+) = /g, (all, key) => `${all.startsWith(",") ? ", " : ""}"${key}": `)}}`);
        });
      const rank = { allow: 0, prompt: 1, forbidden: 2 };
      return (line) => {
        const argv = words(line);
        const matched = rules.filter((rule) => rule.pattern.every((part, i) => [part].flat().includes(argv[i])));
        return matched.length > 0 && Math.max(...matched.map((rule) => rank[rule.decision])) === 0;
      };
    },
  },
  shell: {
    "copilot-cli"(text) {
      assert.ok(text.endsWith("\n") && !text.slice(0, -1).includes("\n"), "one command line");
      const [program, ...rest] = words(text);
      assert.equal(program, "copilot");
      const allow = [];
      const deny = [];
      for (let i = 0; i < rest.length; i += 2) {
        assert.ok(["--allow-tool", "--deny-tool"].includes(rest[i]), rest[i]);
        const m = /^shell\((.+)\)$/.exec(rest[i + 1] ?? "");
        assert.ok(m, rest[i + 1]);
        (rest[i] === "--allow-tool" ? allow : deny).push(m[1]);
      }
      const hits = (pattern, line) =>
        pattern.endsWith(":*") ? line === pattern.slice(0, -2) || line.startsWith(`${pattern.slice(0, -2)} `) : line === pattern;
      return (line) => !deny.some((p) => hits(p, line)) && allow.some((p) => hits(p, line));
    },
  },
};

test("agent recipe prints a parseable, safe-read snippet for every listed agent and marks it untested", async () => {
  for (const agent of AGENTS) {
    const { exit, json, stdout } = await runCli(["agent", "recipe", agent]);
    assert.equal(exit, 0, stdout);
    assert.equal(json.agent, agent);
    assert.doesNotMatch(stdout, /allow-protected/, `${agent}: the override flag is never spelled out`);
    if (agent === "copilot-coding-agent") {
      assert.equal(json.status, "unsupported");
      assert.equal(json.snippet, undefined);
      assert.deepEqual(json.approve, []);
      assert.ok(json.limits.some((line) => /R-24/.test(line)));
      continue;
    }
    assert.equal(json.status, "untested", `${agent} has not passed the eval matrix`);
    assert.ok(
      json.limits.some((line) => /PDIs?\b/.test(line) && /protected/.test(line)),
      `${agent}: cloud use is PDI-only`,
    );
    const parse = approver[json.format]?.[agent];
    assert.ok(parse, `${agent}: a parser for ${json.format}`);
    const approves = parse(json.snippet);
    for (const line of SAFE) assert.ok(approves(line), `${agent} approves: ${line}`);
    for (const line of [...NEVER, ...CHECK_ELSEWHERE]) assert.ok(!approves(line), `${agent} must not approve: ${line}`);
    for (const line of ["ai-4-snow check .ai4snow/q.js -i dev", "ai-4-snow check .ai4snow/q.js", "ai-4-snow check .ai4snow/sub/count-v2.js --pretty"]) {
      assert.equal(approves(line), json.approve.includes("check"), `${agent}: approve lists check exactly when the snippet allows ${line}`);
    }
    assert.deepEqual(
      json.approve.filter((c) => c !== "check"),
      ["kb", "instances", "guide", "scratch"],
    );
  }
});

test("docs/agents.md carries every recipe snippet verbatim and its status", async () => {
  const doc = readFileSync(path.join(root, "docs", "agents.md"), "utf8");
  for (const agent of AGENTS) {
    const { json } = await runCli(["agent", "recipe", agent]);
    const section = doc.split(/^## /m).find((part) => part.includes(`ai-4-snow agent recipe ${agent}\``));
    assert.ok(section, `docs/agents.md has a section for ${agent}`);
    assert.match(section, new RegExp(`\\*\\*Status: ${json.status}\\*\\*`));
    if (json.snippet) assert.ok(section.includes(`\n${json.snippet}\`\`\``), `docs/agents.md shows the ${agent} snippet as printed`);
  }
  assert.doesNotMatch(doc, /allow-protected/);
});

test("recipes that deny reads of the profiles deny reads of the history key too; the others say the guide forbids it (B-252)", async () => {
  const enforced = [];
  const told = [];
  for (const agent of AGENTS) {
    const { json } = await runCli(["agent", "recipe", agent]);
    const reads = json.snippet?.match(/Read\([^)]*\)/g) ?? [];
    if (reads.length) {
      for (const config of ["~/.config/ai-4-snow", "~/AppData/Local/ai-4-snow/config"]) {
        assert.ok(reads.includes(`Read(${config}/instances/**)`) && reads.includes(`Read(${config}/history.key)`), `${agent}: ${config}`);
      }
      enforced.push(agent);
    } else if (json.limits.some((line) => /cannot deny reads/.test(line))) {
      assert.ok(
        json.limits.some((line) => /cannot deny reads.*the history key/.test(line)),
        agent,
      );
      told.push(agent);
    }
  }
  assert.deepEqual([enforced, told], [["claude-code"], ["copilot-vscode", "cursor"]]);
});

/** The person's commands (OD-52 I4-Q7) as an agent would type them; the CLI runs no other form of them (B-919). */
const PERSON = [
  "ai-4-snow story frame demo-story open",
  "ai-4-snow story frame demo-story resume --pretty",
  "ai-4-snow story frame demo-story open --widen",
  "ai-4-snow story frame",
  "ai-4-snow story approve demo-story",
  'ai-4-snow story approve demo-story --decide one --as applied --reason "checked"',
  "ai-4-snow story approve",
  "ai-4-snow approval-key init",
  "ai-4-snow approval-key show --pretty",
  "ai-4-snow approval-key",
];
/** The agent's story verbs and other commands: no recipe denies them. */
const AGENT_STORY = [
  "ai-4-snow story status demo-story",
  "ai-4-snow story new demo-story",
  "ai-4-snow story stop demo-story",
  "ai-4-snow story status approve",
];

test("every recipe that can deny denies the person's three commands over any ask or allow; VS Code, Cursor and Copilot CLI never approve them and say they cannot (or may not) deny them (B-919)", async () => {
  const seen = [];
  for (const agent of AGENTS) {
    const { json } = await runCli(["agent", "recipe", agent]);
    if (json.status === "unsupported") continue;
    const model = recipeModel(agent, json.snippet);
    for (const line of PERSON) assert.ok(!model.approves(line), `${agent} must not approve: ${line}`);
    for (const line of AGENT_STORY) assert.ok(!model.denies(line), `${agent} must not deny: ${line}`);
    if (DENYING.includes(agent)) {
      for (const line of PERSON) assert.ok(model.denies(line), `${agent} denies: ${line}`);
    } else {
      assert.ok(
        json.limits.some((line) =>
          /(cannot deny ai-4-snow add, use, class, |may not deny ai-4-snow )story frame, story approve or approval-key: they are the person's commands/.test(
            line,
          ),
        ),
        `${agent}: its limits say it cannot deny the person's commands`,
      );
    }
    if (agent === "copilot-vscode") for (const line of PERSON) assert.ok(model.refuses(line), `VS Code never auto-approves: ${line}`);
    if (agent === "cursor") assert.ok(model.instructions.some((line) => /story frame.*story approve.*approval-key/.test(line)));
    seen.push(agent);
  }
  assert.deepEqual(seen.sort(), [...DENYING, ...NOT_DENYING].sort());
});

test("agent recipe refuses a missing or unknown agent and the install options", async () => {
  for (const argv of [
    ["agent", "recipe"],
    ["agent", "recipe", "windsurf"],
    ["agent", "recipe", "codex", "cursor"],
    ["agent", "recipe", "codex", "--dry-run"],
  ]) {
    const { exit, json } = await runCli(argv);
    assert.equal(exit, 64, argv.join(" "));
    assert.equal(json.failure, "usage");
    assert.equal(json.command, "agent recipe");
    assert.match(json.hint, /agent recipe <claude-code\|/);
  }
});
