// `agent recipe <agent>` (B-404): every snippet parses in its agent's native format, approves
// only the safe-read commands, never a write flag or the protected-instance override, `check`
// only for a script in `.ai4snow/` (B-251), denies the person's commands where the harness can
// (B-919), and matches docs/agents.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BLOCK_BODY } from "../../build/agent-install.js";
import { KB_WRITES } from "../../build/cli/kb-usage.js";
import { COMMANDS } from "../../build/commands/index.js";
import { VERBS } from "../../build/story/cli/index.js";
import { APPROVABLE_WRITES } from "../../build/write-class.js";
import { runCli } from "../support/cli.mjs";
import { recipeDecision, recipeLineDecision } from "../../build/agent-recipe.js";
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

/**
 * Command lines and the decision of each recipe, in the order of AGENTS: a(pprove), s: ask, d(eny). VS Code and Cursor cannot deny,
 * and the unsupported coding agent always asks.
 */
const DECISIONS = [
  ["ai-4-snow kb table incident", "aaasaaa"],
  ["ai-4-snow kb", "aaasaas"],
  ['ai-4-snow kb find "work order" -i dev', "aaasaaa"],
  ["ai-4-snow guide glide", "aaasaaa"],
  ["ai-4-snow guide flow", "aaasaaa"],
  ["ai-4-snow instances --pretty", "aassaaa"],
  ["ai-4-snow check .ai4snow/q.js -i dev", "aassssa"],
  ["ai-4-snow check .ai4snow/../.env", "sssssss"],
  ["ai-4-snow check q.js", "sssssss"],
  ["ai-4-snow check", "sssssss"],
  ["ai-4-snow run .ai4snow/q.js -i dev", "sssssss"],
  ["ai-4-snow kb table incident --write", "ssasaas"],
  ["ai-4-snow probe -i dev", "sssssss"],
  ["ai-4-snow add dev --host example.service-now.com --user admin", "dsdsdsd"],
  ["ai-4-snow use dev", "dsdsdsd"],
  ["ai-4-snow approval-key init", "dsdsdsd"],
  ["ai-4-snow story approve demo-story", "dsdsdsd"],
  ["ai-4-snow story status demo-story", "sssssss"],
  ["ai-4-snow no-such-command", "sssssss"],
  ["ai-4-snow guides", "ssssssa"],
  ['ai-4-snow "guide glide"', "sssssss"],
  ["ai-4-snow", "sssssss"],
];
const LETTER = { approve: "a", ask: "s", deny: "d" };

test("recipeDecision answers what each agent's snippet says, read in the agent's own format (B-418)", async () => {
  const decisions = (line) => AGENTS.map((agent) => LETTER[recipeDecision(agent, words(line).slice(1))]).join("");
  assert.deepEqual(
    DECISIONS.map(([line]) => [line, decisions(line)]),
    DECISIONS,
  );
  const lines = [...DECISIONS.map(([line]) => line), ...SAFE, ...NEVER, ...CHECK_ELSEWHERE, ...PERSON, ...AGENT_STORY];
  for (const agent of AGENTS) {
    const { json } = await runCli(["agent", "recipe", agent]);
    const model = json.snippet && recipeModel(agent, json.snippet);
    for (const line of lines.filter((l) => l.startsWith("ai-4-snow"))) {
      const expected = model?.denies(line) ? "deny" : model?.approves(line) ? "approve" : "ask";
      assert.equal(recipeDecision(agent, words(line).slice(1)), expected, `${agent}: ${line}`);
    }
  }
});

test("every recipe approves guide <topic> for each topic guide lists, and Copilot CLI's snippet names none (FIX-083)", async () => {
  const unknown = await runCli(["guide", "no-such-topic"]);
  assert.equal(unknown.exit, 64, "guide prints its listed topics only");
  const topics = /guide \[(.+)\]/.exec(unknown.json.hint)[1].split("|");
  for (const topic of ["glide", "story"]) assert.ok(topics.includes(topic), topic);
  for (const agent of AGENTS) {
    const { json } = await runCli(["agent", "recipe", agent]);
    if (json.status === "unsupported") continue;
    const model = recipeModel(agent, json.snippet);
    for (const topic of topics) {
      assert.ok(model.approves(`ai-4-snow guide ${topic}`), `${agent}: ${topic}`);
      assert.equal(recipeDecision(agent, ["guide", topic]), "approve", `${agent}: ${topic}`);
      if (agent === "copilot-cli") assert.doesNotMatch(json.snippet, new RegExp(`guide ${topic}\\b`));
    }
  }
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

// B-435 (OD-41 D4, OD-37 C19; U8): no surface suggests pre-approval; Claude Code, whose default auto mode hands a form
// no rule matches to a classifier, asks for the other forms B-435 names and for what its limits say asks; no limit says
// that a form no rule matches asks; and README, docs/agents.md and the SKILL carry the honesty line for writes.

/** Text as a reader sees it: no code-span backticks or emphasis, one space for each run of white space. */
const prose = (text) => text.replace(/[`*]/g, "").replace(/\s+/g, " ").trim();
/** A text's sentences: its blocks (split at blank lines, list items, table rows and headings), each split at sentence ends. */
const sentences = (text) =>
  text
    .split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.|#+|\|)\s)/)
    .flatMap((block) => prose(block).split(/(?<=[.!?])\s+(?=[A-Z"'(])/))
    .filter(Boolean);
/** Every string of a JSON value, each its own block. */
const strings = (value) => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : []);
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");

/** The packaged skill's files, the AGENTS.md block, docs/agents.md and every recipe's output. */
async function surfaces() {
  const skill = path.join(root, "skills", "ai-4-snow");
  const recipes = await Promise.all(
    AGENTS.map(async (agent) => [`agent recipe ${agent}`, strings((await runCli(["agent", "recipe", agent])).json).join("\n\n")]),
  );
  return {
    ...Object.fromEntries(readdirSync(skill).map((name) => [`skills/ai-4-snow/${name}`, readFileSync(path.join(skill, name), "utf8")])),
    "the AGENTS.md block": BLOCK_BODY.join("\n"),
    "docs/agents.md": read("docs", "agents.md"),
    ...Object.fromEntries(recipes),
  };
}

/** The retracted phrases (U8): each stands only in a sentence that forbids it, after the word that forbids it. */
const RETRACTED = {
  "pre-approve": /\bpre-?approv\w*/gi,
  "approve for the session": /\b(?:approv|allow)\w*(?: \S+){0,2} for the (?:(?:rest|remainder) of the )?(?:running )?session\b/gi,
  "don't ask again": /\bdon['’]t ask again\b/gi,
  "allow-all": /\ballow-all\b/gi,
};
const FORBIDS = /\b(?:never|nor|do not|must not)\b|\bdon['’]t\b/i;
const retractedFindings = (places) =>
  Object.entries(places).flatMap(([place, text]) =>
    sentences(text).flatMap((sentence) =>
      Object.entries(RETRACTED).flatMap(([phrase, re]) =>
        [...sentence.matchAll(re)].filter((m) => !FORBIDS.test(sentence.slice(0, m.index))).map(() => `"${phrase}" in ${place}: ${sentence}`),
      ),
    ),
  );

test("no surface suggests pre-approval: a retracted phrase stands only where its sentence forbids it, and neither the packaged skill nor the AGENTS.md block has allowed-tools (B-435)", async () => {
  const places = await surfaces();
  assert.deepEqual(retractedFindings(places), []);
  for (const [place, text] of Object.entries(places)) {
    if (place.startsWith("skills/") || place === "the AGENTS.md block") assert.doesNotMatch(text, /allowed-tools/i, place);
  }
  for (const planted of [
    "Pre-approve ai-4-snow run so that it stops asking.",
    'Choose "Yes, and approve TOOL for the rest of the running session".',
    "Allow ai-4-snow for the session.",
    'Pick "don\'t ask again" for ai-4-snow.',
    "Deny rules win over saved approvals and --allow-all.",
    "If it does not ask, pre-approve it.",
  ]) {
    assert.equal(retractedFindings({ planted }).length, 1, planted);
  }
  assert.deepEqual(
    retractedFindings({
      planted: 'Never pre-approve run. Do not allow it for the session, and never save a "don\'t ask again" approval or use --allow-all-tools.',
    }),
    [],
  );
});

/** The other forms of a command that B-435 names (global flags first, the `.cmd` shim, npx): Claude Code asks for them. */
const OTHER_FORMS = [
  "ai-4-snow --pretty run .ai4snow/q.js -i dev",
  "ai-4-snow --quiet kb table incident",
  "ai-4-snow --verbose story approve demo-story",
  "ai-4-snow -v",
  "ai-4-snow.cmd run .ai4snow/q.js -i dev --write --reason fix",
  "ai-4-snow.cmd kb table incident",
  "ai-4-snow.cmd",
  "npx ai-4-snow",
  "npx ai-4-snow kb status",
  "npx ai-4-snow@latest run .ai4snow/q.js -i dev",
  "npx -y ai-4-snow run .ai4snow/q.js -i dev",
  "npx --yes ai-4-snow@1 check .ai4snow/q.js",
];
/** What the Claude Code limits say asks, besides the other forms: an ask rule matches each in both tools. */
const CLAUDE_CODE_ASKS = [
  "ai-4-snow check",
  "ai-4-snow check -",
  "ai-4-snow check - -i dev",
  "ai-4-snow check -i dev .ai4snow/q.js",
  "ai-4-snow check /home/dev/.ssh/id_rsa -i dev",
  "ai-4-snow check ~/.config/ai-4-snow/instances/dev.env",
  "ai-4-snow check $HOME/.env",
  "ai-4-snow check ./q.js -i dev",
  "ai-4-snow check .ai4snow/../.env",
  "ai-4-snow check .ai4snow/q.js --write",
  "ai-4-snow check --force .ai4snow/q.js",
  "ai-4-snow run .ai4snow/q.js -i dev",
  "ai-4-snow probe -i dev",
  "ai-4-snow discover -i dev",
];
/** The check paths the Claude Code limit says match no rule, so the mode decides them: a rule that names one moves it out. */
const CLAUDE_CODE_CHECK_GAPS = [
  "ai-4-snow check q.js -i dev",
  "ai-4-snow check .env",
  "ai-4-snow check other/.ai4snow/q.js",
  "ai-4-snow check C:/Users/dev/q.js",
];
/** A sentence about a form no rule matches that says it asks; "without a prompt", "without asking" and an ask rule do not. */
const UNMATCHED = /\bno rules?\b|\bnot match|\bmatch(?:es)? no\b|\bunmatched\b|\bnot name|\bany other\b/i;
const ASKS = /\b(?:asks?|prompts?)\b/i;
const NOT_ASKING = /\bwithout (?:a prompt|asking)\b|\bask rules?\b/gi;
const unmatchedAskFindings = (places) =>
  Object.entries(places).flatMap(([place, text]) =>
    sentences(text)
      .filter((sentence) => UNMATCHED.test(sentence) && ASKS.test(sentence.replace(NOT_ASKING, "")))
      .map((sentence) => `${place}: ${sentence}`),
  );

test("the Claude Code recipe asks for the other forms B-435 names and for what its limits say asks, and no limit says that a form no rule matches asks (B-435)", async () => {
  const { json } = await runCli(["agent", "recipe", "claude-code"]);
  const model = recipeModel("claude-code", json.snippet);
  for (const line of [...OTHER_FORMS, ...CLAUDE_CODE_ASKS]) assert.ok(model.asks(line) && !model.approves(line), `claude-code asks: ${line}`);
  for (const line of CLAUDE_CODE_CHECK_GAPS) {
    assert.ok(!model.asks(line) && !model.approves(line) && !model.denies(line), `claude-code: no rule matches ${line}, as its limit says`);
  }
  const limits = {};
  for (const agent of AGENTS) limits[`agent recipe ${agent}`] = (await runCli(["agent", "recipe", agent])).json.limits.join("\n\n");
  assert.deepEqual(unmatchedAskFindings({ ...limits, "docs/agents.md": read("docs", "agents.md") }), []);
  for (const planted of [
    "Invoke exactly as `ai-4-snow <command>`: npx, a path to the binary, global flags before the command or a wrapper script do not match these rules and ask.",
    "| `npx ai-4-snow …`, global flags before the command | ask (no rule matches) | Invoke exactly as `ai-4-snow <command>`. |",
    "check runs without a prompt only for a script in the .ai4snow/ scratch folder; any other path asks, since check reads that file.",
  ]) {
    assert.equal(unmatchedAskFindings({ planted }).length, 1, planted);
  }
});

const HONESTY =
  "A write's consent today is the command line your harness shows. A mode that approves everything removes it, and then only the CLI's gates hold, which are an accident guard, not a security boundary";

test("README, docs/agents.md and the SKILL carry the honesty line for writes, and no surface says 'safe to auto-approve' (B-435)", async () => {
  for (const file of ["README.md", "docs/agents.md", "skills/ai-4-snow/SKILL.md"]) assert.ok(prose(read(file)).includes(HONESTY), file);
  const places = {
    ...(await surfaces()),
    README: read("README.md"),
    "SECURITY.md": read("SECURITY.md"),
    "CHANGELOG.md": read("CHANGELOG.md"),
    "docs/threat-model.md": read("docs", "threat-model.md"),
  };
  for (const [place, text] of Object.entries(places)) assert.doesNotMatch(prose(text), /\bsafe to auto-?approve/i, place);
});

// FIX-163 (OD-68 E8-Q7: human control): in Claude Code's auto mode a form no rule matches goes to the classifier, so every
// ask rule for a command or a flag that reaches an instance or writes has a twin that matches the name wherever it stands.

/** The forms of a command line that name the CLI other than `ai-4-snow <command>`. */
const NAMED_FORMS = {
  "a path to the binary": (line) => `/usr/local/bin/${line}`,
  "a relative path to the binary": (line) => `./node_modules/.bin/${line}`,
  "npm exec": (line) => line.replace(/^ai-4-snow /, "npm exec ai-4-snow -- "),
  "pnpm dlx": (line) => `pnpm dlx ${line}`,
  bunx: (line) => `bunx ${line}`,
  env: (line) => `env AI4SNOW_X=1 ${line}`,
  "sh -c": (line) => `sh -c '${line}'`,
  npx: (line) => `npx ${line}`,
  "ai-4-snow.cmd": (line) => line.replace(/^ai-4-snow /, "ai-4-snow.cmd "),
  "global flags first": (line) => line.replace(/^ai-4-snow /, "ai-4-snow --pretty "),
};
/** `run` and each write flag, and the other commands that reach an instance or change local files. */
const WRITE_LINES = [
  "ai-4-snow run .ai4snow/q.js -i dev",
  "ai-4-snow run .ai4snow/q.js -i dev --write --reason fix",
  "ai-4-snow run .ai4snow/q.js -i dev --force",
  "ai-4-snow run .ai4snow/q.js -i dev --allow EXEC-HTTP",
  "ai-4-snow check .ai4snow/q.js --write --reason fix",
  "ai-4-snow check .ai4snow/q.js --force",
  "ai-4-snow check .ai4snow/q.js --allow DATA-SECRET-FIELD",
  "ai-4-snow check .ai4snow/../.env",
  "ai-4-snow probe -i dev",
  "ai-4-snow discover -i dev",
  "ai-4-snow history list",
  "ai-4-snow migrate --pretty",
  "ai-4-snow agent install --project .",
];
/** The commands that reach an instance or change local files, bare: the twin right after the name takes sh -c's closing quote. */
const BARE_LINES = ["ai-4-snow run", "ai-4-snow probe", "ai-4-snow discover", "ai-4-snow history", "ai-4-snow migrate", "ai-4-snow agent"];
/** The allow-listed commands in their documented forms; the kb names and words look like command words. */
const DOCUMENTED_SAFE = [
  ...SAFE,
  "ai-4-snow kb table discovery_schedule -i dev",
  "ai-4-snow kb field incident.run_count -i dev",
  'ai-4-snow kb find "dry run" -i dev',
  'ai-4-snow kb grep "agent history" -i dev --in fields,choices',
  "ai-4-snow kb page integrations/index -i dev",
  "ai-4-snow check .ai4snow/q.js -i dev",
  "ai-4-snow check .ai4snow/sub/count-v2.js --pretty",
];

test("the Claude Code recipe asks for run, each write flag and every command that reaches an instance in every listed form that names the CLI, in both tools, and the allow-listed commands match no ask rule (FIX-163)", async () => {
  const { json } = await runCli(["agent", "recipe", "claude-code"]);
  const model = recipeModel("claude-code", json.snippet);
  for (const [form, write] of Object.entries(NAMED_FORMS)) {
    for (const line of [...WRITE_LINES, ...BARE_LINES].map(write)) {
      assert.deepEqual(model.askedIn(line), ["Bash", "PowerShell"], `${form}: ${line}`);
      assert.ok(model.asks(line) && !model.approves(line), `${form} asks: ${line}`);
    }
  }
  for (const line of DOCUMENTED_SAFE) {
    assert.deepEqual(model.askedIn(line), [], `no ask rule matches ${line}`);
    assert.ok(model.approves(line), `claude-code approves: ${line}`);
  }
  // What the limit names as escaping every rule stays a gap until a rule can name it: a variable that holds the name,
  // text built inside sh -c, and shell quoting of the command word or of a flag.
  for (const line of [
    "$A4S run .ai4snow/q.js -i dev --write",
    'sh -c "ai-4-$(printf snow) run .ai4snow/q.js -i dev --write"',
    'ai-4-snow "probe" -i dev',
    'ai-4-snow check .ai4snow/q.js "--write"',
  ]) {
    assert.deepEqual(model.askedIn(line), [], `still a gap: ${line}`);
  }
  assert.ok(json.limits.some((line) => /A form that hides the name or the command word \(a variable that holds either, text built inside sh -c/.test(line)));
});

// FIX-194 (OD-68 E8-Q7: human control and the refusal of protected profiles): the person's setup commands are denied in
// every listed form with the command word right after the name, and nothing allow-listed or ask-listed is denied.

/** The person's setup commands as an agent might write them. */
const SETUP_LINES = [
  "ai-4-snow add dev --host example.service-now.com --user admin --unprotected",
  "ai-4-snow use dev",
  "ai-4-snow class -i dev --lower --data-class synthetic",
  "ai-4-snow use",
];
/** Allow-listed commands with the setup commands' words in an argument: none is one of the three commands. */
const SETUP_WORDS_SAFE = [
  "ai-4-snow kb find address -i dev",
  "ai-4-snow kb find user -i dev",
  "ai-4-snow kb table sys_user -i dev",
  'ai-4-snow kb find "user classes" -i dev',
  "ai-4-snow kb find class -i dev",
  "ai-4-snow kb find use -i dev",
  "ai-4-snow kb grep add -i dev",
  "ai-4-snow kb field cmdb_ci.class -i dev",
];

test("FIX-313: redirects, substitutions and the Bun shim prompt in both tools without matching trailing redirects", async () => {
  const { json } = await runCli(["agent", "recipe", "claude-code"]);
  const model = recipeModel("claude-code", json.snippet);
  const redirects = ["<in", ">out", ">>out", "&>out", "*>out", ...Array.from("0123456789").flatMap((digit) => [digit + "<in", digit + ">out"])];
  const names = ["ai-4-snow", "'/bin/ai-4-snow'", '"C:/Program Files/ai-4-snow"'];
  const forms = ["ai-4-snow.exe", '"C:/bin/ai-4-snow.exe"', ...names.flatMap((name) => ["$(command -v " + name + ")", ...redirects.map((op) => name + op)])];
  for (const form of forms) {
    for (const args of ["add dev", "use dev", "class -i dev", "story frame demo open", "story approve demo", "approval-key init", "kb table incident"]) {
      const line = form + " " + args;
      assert.ok(model.asks(line), line);
      assert.equal(recipeLineDecision("claude-code", line), "ask", line);
    }
  }
  const permissions = JSON.parse(json.snippet).permissions;
  const twins = permissions.ask.filter((rule) => /ai-4-snow(?:\.exe|["']?(?:[<>)&0-9]|\\\*))/.test(rule));
  assert.ok(twins.length > 0);
  const added = recipeModel("claude-code", JSON.stringify({ permissions: { ...permissions, ask: twins } }));
  for (const line of [...DOCUMENTED_SAFE, ...CLAUDE_CODE_ASKS, ...BARE_LINES]) {
    for (const suffix of ["", " >out", " 2>>out", " *>out"]) {
      assert.deepEqual(added.askedIn(line + suffix), [], line + suffix);
    }
  }
  for (const line of ["ai-4-snow story>out approve demo", "ai-4-snow >out add dev", "ai-4-snow12>out use dev"]) assert.deepEqual(model.askedIn(line), [], line);
});

test("the Claude Code recipe denies add, use and class in every listed form that names the CLI, asks for them after global flags, and denies nothing allow-listed or ask-listed (FIX-194)", async () => {
  const { json } = await runCli(["agent", "recipe", "claude-code"]);
  const model = recipeModel("claude-code", json.snippet);
  for (const [form, write] of Object.entries(NAMED_FORMS)) {
    for (const line of SETUP_LINES.map(write)) {
      if (form === "global flags first") {
        assert.deepEqual(model.deniedIn(line), [], `${form} is not denied: ${line}`);
        assert.ok(model.asks(line), `${form} asks: ${line}`);
      } else {
        assert.deepEqual(model.deniedIn(line), ["Bash", "PowerShell"], `${form} denies: ${line}`);
      }
    }
  }
  // Global flags first and npm exec's `--` ask wherever the name stands, also with a quote right after a bare command word.
  for (const line of ["/usr/local/bin/ai-4-snow --pretty use dev", "sh -c 'ai-4-snow --pretty probe'", "sh -c 'npm exec ai-4-snow -- probe'"]) {
    assert.ok(model.asks(line), `asks: ${line}`);
  }
  // A quote that closes the name or its path, the .ps1 shim and a path to the .cmd shim are denied too.
  for (const line of [
    '"/opt/a4s/bin/ai-4-snow" use dev',
    "'/opt/a4s/bin/ai-4-snow' class -i dev --lower",
    "ai-4-snow.ps1 use dev",
    "C:/Users/dev/AppData/Roaming/npm/ai-4-snow.cmd add dev --host example.service-now.com --user admin",
  ]) {
    assert.deepEqual(model.deniedIn(line), ["Bash", "PowerShell"], `denies: ${line}`);
  }
  // A second space, a version after the name and a shim after a path ask instead, as the limit says; so does a bare command
  // word after a shim or a version inside sh -c.
  for (const line of [
    "ai-4-snow  use dev",
    "pnpm dlx ai-4-snow@1 use dev",
    "bunx ai-4-snow@latest class -i dev --lower",
    "C:/Users/dev/AppData/Roaming/npm/ai-4-snow.cmd --pretty use dev",
    "cmd /c ai-4-snow.cmd --pretty use dev",
    "sh -c 'ai-4-snow.cmd probe'",
    "sh -c 'pnpm dlx ai-4-snow@1 probe'",
    '"/opt/a4s/bin/ai-4-snow" --pretty use dev',
    "npm exec 'ai-4-snow' -- use dev",
    '"/opt/a4s/bin/ai-4-snow"  class -i dev --lower',
    '"C:/Program Files/nodejs/ai-4-snow.cmd" use dev',
  ]) {
    assert.deepEqual(model.deniedIn(line), [], `not denied: ${line}`);
    assert.ok(model.asks(line), `asks: ${line}`);
  }
  // node with a path into the package escapes every rule for these commands, as the limit says.
  const node = "node /usr/lib/node_modules/ai-4-snow/build/bin.js use dev";
  assert.deepEqual([model.deniedIn(node), model.askedIn(node)], [[], []], `still a gap: ${node}`);
  // The side effect the limit names: text that holds the name, one space and one of the words is denied, wherever it stands.
  assert.deepEqual(model.deniedIn("git -C /Users/dev/src/ai-4-snow add README.md"), ["Bash", "PowerShell"]);
  for (const line of [...DOCUMENTED_SAFE, ...SETUP_WORDS_SAFE]) {
    assert.deepEqual(model.deniedIn(line), [], `not denied: ${line}`);
    assert.ok(model.approves(line), `claude-code approves: ${line}`);
  }
  const askListed = [
    ...OTHER_FORMS,
    ...CLAUDE_CODE_ASKS,
    ...Object.values(NAMED_FORMS).flatMap((write) => [...WRITE_LINES, ...BARE_LINES].map(write)),
    "ai-4-snow run .ai4snow/add-user.js -i dev",
    "ai-4-snow history list --user admin",
  ];
  for (const line of askListed) assert.deepEqual(model.deniedIn(line), [], `not denied: ${line}`);
  assert.ok(
    json.limits.some(
      (line) =>
        /^The deny rules for add, use and class /.test(line) &&
        /Global flags before the command, a second space, a version after the name, a quote followed by a flag and a quoted path to a shim escape them/.test(
          line,
        ),
    ),
  );
});

// FIX-165 (OD-68 E8-Q7: human control): the person's own commands are denied in every form that FIX-194's twins deny the
// setup commands in, and a second space between story and its verb asks.

/** The forms that name the CLI with the command word right after the name, beyond NAMED_FORMS. */
const PERSON_FORMS = {
  ...NAMED_FORMS,
  timeout: (line) => `timeout 60 ${line}`,
  "a variable before the command": (line) => `AI4SNOW_X=1 ${line}`,
  "a quote that closes the name": (line) => line.replace(/^ai-4-snow /, '"ai-4-snow" '),
  "a quote that closes the path": (line) => `'/opt/a4s/bin/${line.replace(/^ai-4-snow /, "ai-4-snow' ")}`,
  "ai-4-snow.ps1": (line) => line.replace(/^ai-4-snow /, "ai-4-snow.ps1 "),
  "a path to the .cmd shim": (line) => `C:/Users/dev/AppData/Roaming/npm/${line.replace(/^ai-4-snow /, "ai-4-snow.cmd ")}`,
  xargs: (line) => `echo demo-story | xargs ${line}`,
  eval: (line) => `eval '${line}'`,
  "a function defined in the same command line": (line) => `f() { ${line}; }; f`,
};

test("the Claude Code recipe denies story frame, story approve and approval-key in every listed form that names the CLI, asks for them after global flags or a second space, and denies nothing allow-listed, ask-listed or an agent's story verb (FIX-165)", async () => {
  const { json } = await runCli(["agent", "recipe", "claude-code"]);
  const model = recipeModel("claude-code", json.snippet);
  for (const [form, write] of Object.entries(PERSON_FORMS)) {
    for (const line of PERSON.map(write)) {
      if (form === "global flags first") {
        assert.deepEqual(model.deniedIn(line), [], `${form} is not denied: ${line}`);
        assert.ok(model.asks(line), `${form} asks: ${line}`);
      } else {
        assert.deepEqual(model.deniedIn(line), ["Bash", "PowerShell"], `${form} denies: ${line}`);
      }
    }
  }
  // A second space after the name or after story, a version after the name and a quoted path to a shim ask instead.
  for (const line of [
    "ai-4-snow  story approve demo-story",
    "ai-4-snow story  approve demo-story",
    "ai-4-snow story   frame demo-story open",
    '"/opt/a4s/bin/ai-4-snow" story  approve demo-story',
    "'ai-4-snow' story  frame demo-story open",
    "env ai-4-snow story  approve demo-story",
    "sh -c 'ai-4-snow story  frame demo-story open'",
    "ai-4-snow.cmd story  approve demo-story",
    "npm exec ai-4-snow -- story  frame demo-story open",
    "npx ai-4-snow@1 approval-key init",
    '"C:/Program Files/nodejs/ai-4-snow.cmd" story frame demo-story open',
  ]) {
    assert.deepEqual(model.deniedIn(line), [], `not denied: ${line}`);
    assert.ok(model.asks(line), `asks: ${line}`);
  }
  // Shell quoting of the verb, a tab and node with a path into the package escape every rule, as the limit says.
  for (const line of [
    'ai-4-snow story "approve" demo-story',
    "ai-4-snow story\tframe demo-story open",
    "node /usr/lib/node_modules/ai-4-snow/build/bin.js approval-key init",
  ]) {
    assert.deepEqual([model.deniedIn(line), model.askedIn(line)], [[], []], `still a gap: ${line}`);
  }
  // The side effect the limit names: text that holds the name, one space and one of the commands is denied.
  assert.deepEqual(model.deniedIn('grep -rn "ai-4-snow approval-key" docs'), ["Bash", "PowerShell"]);
  // An agent's story verb, a story or kb word that is a person's verb, and every allow- or ask-listed form are not denied.
  for (const line of [
    ...AGENT_STORY,
    "ai-4-snow story status frame",
    "ai-4-snow story new approve-x",
    "env ai-4-snow story status demo-story",
    "sh -c 'ai-4-snow story stop demo-story'",
    "ai-4-snow.cmd story new demo-story",
  ]) {
    assert.deepEqual(model.deniedIn(line), [], `not denied: ${line}`);
  }
  for (const line of [...DOCUMENTED_SAFE, ...SETUP_WORDS_SAFE, 'ai-4-snow kb find "story frame" -i dev', "ai-4-snow kb find approval-key -i dev"]) {
    assert.deepEqual([model.deniedIn(line), model.askedIn(line)], [[], []], `neither denied nor asked: ${line}`);
    assert.ok(model.approves(line), `claude-code approves: ${line}`);
  }
  const askListed = [...OTHER_FORMS, ...CLAUDE_CODE_ASKS, ...Object.values(NAMED_FORMS).flatMap((write) => [...WRITE_LINES, ...BARE_LINES].map(write))];
  for (const line of askListed) assert.deepEqual(model.deniedIn(line), [], `not denied: ${line}`);
  assert.ok(
    json.limits.some(
      (line) =>
        /^The deny rules for add, use and class and for the person's commands, story frame, story approve and approval-key, match /.test(line) &&
        /The ask rules cover these specific forms, and a second space between story and its verb asks too\./.test(line) &&
        /for these six commands, every other rule too/.test(line),
    ),
  );
});

test("recipeLineDecision answers for a command line as typed, whatever stands before the name, what each agent's rules say (B-418)", async () => {
  const lineDecisions = (line) => AGENTS.map((agent) => LETTER[recipeLineDecision(agent, line)]).join("");
  assert.deepEqual(
    DECISIONS.map(([line]) => [line, lineDecisions(line)]),
    DECISIONS,
  );
  // Claude Code matches its rules on the text as typed: every form above that names the CLI, read by the repository's model.
  const model = recipeModel("claude-code", (await runCli(["agent", "recipe", "claude-code"])).json.snippet);
  const typed = [
    ...Object.values(NAMED_FORMS).flatMap((write) => [...SETUP_LINES, ...WRITE_LINES, ...BARE_LINES, ...DOCUMENTED_SAFE].map(write)),
    ...[...SETUP_WORDS_SAFE, ...OTHER_FORMS, ...CLAUDE_CODE_ASKS, ...CLAUDE_CODE_CHECK_GAPS],
    ...["echo 'a && ai-4-snow add x'", "git -C /src/ai-4-snow add README.md", "node /usr/lib/node_modules/ai-4-snow/build/bin.js use dev"],
  ];
  for (const line of typed) assert.equal(recipeLineDecision("claude-code", line), model.denies(line) ? "deny" : model.approves(line) ? "approve" : "ask", line);
  // Codex compares the words: the program comes first, and a quote is no part of a word.
  assert.deepEqual(
    ["npx ai-4-snow add x", "/usr/local/bin/ai-4-snow add x", "'ai-4-snow' add x", 'ai-4-snow "kb" table incident'].map((line) =>
      recipeLineDecision("codex", line),
    ),
    ["ask", "ask", "deny", "approve"],
  );
});

/** The rows a recipe approves although R-09 does not allow it: of a class no recipe may approve, or making requests. */
const wronglyApproved = (rows) =>
  rows.flatMap(({ words: argv, writeClass, requests }) =>
    AGENTS.filter((agent) => recipeDecision(agent, argv) === "approve" && (requests || !APPROVABLE_WRITES.includes(writeClass))).map(
      (agent) => `${agent}: ${argv.join(" ")}`,
    ),
  );

test("a recipe approves a command only when its row writes what R-09 allows and makes no request (B-442)", () => {
  const kb = COMMANDS.find((command) => command.name === "kb");
  const rows = [
    ...COMMANDS.map(({ name, writeClass, requests }) => ({ words: [name], writeClass, requests })),
    ...COMMANDS.map(({ name, writeClass, requests }) => ({ words: [name, ".ai4snow/x.js"], writeClass, requests })),
    ...Object.entries(KB_WRITES).map(([sub, writeClass]) => ({ words: ["kb", sub], writeClass, requests: kb.requests })),
    ...VERBS.map(({ verb, writeClass, requests }) => ({ words: ["story", verb], writeClass, requests })),
  ];
  assert.deepEqual(wronglyApproved(rows), []);
  // Every agent that approves anything approves kb, so a toy row on kb's prefix is approved: of class `other`, or with requests, it fails.
  const approving = AGENTS.filter((agent) => recipeDecision(agent, ["kb", "toy"]) === "approve").map((agent) => `${agent}: kb toy`);
  assert.ok(approving.length > 0);
  assert.deepEqual(wronglyApproved([{ words: ["kb", "toy"], writeClass: "other", requests: false }]), approving);
  assert.deepEqual(wronglyApproved([{ words: ["kb", "toy"], writeClass: undefined, requests: false }]), approving);
  assert.deepEqual(wronglyApproved([{ words: ["kb", "toy"], writeClass: "none", requests: true }]), approving);
  assert.deepEqual(wronglyApproved([{ words: ["kb", "toy"], writeClass: "cache", requests: false }]), []);
});

test("R-09's text as OD-55 amends it stands verbatim in the recipes' header, README, SECURITY.md and docs/agents.md, and the old sentence in none (B-442)", () => {
  /** A file's text on one line, without comment and quote markers. */
  const flat = (file) =>
    readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")
      .replace(/^[ \t]*(?:\/\/|>)[ \t]*/gm, "")
      .replace(/\s+/g, " ");
  const text = /R-09 is amended once \(option A\): "([^"]+)"/.exec(flat("docs/DECISIONS.md"))?.[1];
  // What the text does not say, in the same words everywhere.
  const NOTES = [
    /the row indexes of a build are not counted in the 64 MB\./i,
    /On Windows, reading a file's access list creates a folder in the user's temp folder and removes it again\./,
  ];
  assert.match(text, /^An auto-approved command makes no requests\. .* which can only stop\.$/);
  for (const file of ["src/agent-recipe.ts", "README.md", "SECURITY.md", "docs/agents.md"]) {
    const content = flat(file);
    assert.ok(content.includes(text), `${file}: R-09's text`);
    for (const note of NOTES) assert.match(content, note, file);
    assert.doesNotMatch(content, /writes nothing outside (?:it\b|`\.ai4snow\/`)|R-09 as OD-37 amends it/, file);
  }
});
