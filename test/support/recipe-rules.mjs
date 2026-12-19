// The agent recipes' rules as each harness applies them (B-919): a model reads the snippet that `agent recipe <agent>`
// prints, in the agent's own format, and answers whether a command line is denied or runs without a prompt. The person's
// three commands must meet a deny rule wherever the harness can deny (test/story/parser-vectors.test.js,
// test/cli/agent-recipe.test.js).
import assert from "node:assert/strict";

/**
 * The agents whose harness denies a command, deny winning over ask and allow. VS Code and Cursor cannot deny; Copilot
 * CLI's snippet denies the person's commands, but whether its two-word patterns match a binary other than git or gh is
 * unverified, so it counts as one that may only keep them from being approved.
 */
export const DENYING = ["claude-code", "codex", "gemini-cli"];
export const NOT_DENYING = ["copilot-vscode", "cursor", "copilot-cli"];

/** Splits a command line into words; double quotes group (enough for the snippets and the samples). */
export function words(line) {
  return [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

const escape = (text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

const MODELS = {
  /**
   * Claude Code: deny > ask > allow; `*` is any text, and where it is the only one and ends the rule after a space, the bare
   * command matches too; the Bash and the PowerShell tool each need their own rule.
   */
  "claude-code"(snippet) {
    const { permissions } = JSON.parse(snippet);
    const hits = (rules, tool, line) =>
      rules.some((rule) => {
        const m = new RegExp(`^${tool}\\((.*)\\)$`, "s").exec(rule);
        if (m === null) return false;
        const bare = /^[^*]* \*$/.test(m[1]) && line === m[1].slice(0, -2);
        return (
          bare ||
          new RegExp(
            `^${m[1]
              .split(/(\\\*|\*)/)
              .map((token) => (token === "*" ? ".*" : token === "\\*" ? "\\*" : escape(token)))
              .join("")}$`,
            "s",
          ).test(line)
        );
      });
    const tools = ["Bash", "PowerShell"];
    return {
      denies: (line) => tools.every((tool) => hits(permissions.deny, tool, line)),
      /** An ask rule matches in both tools: no mode runs the line without asking (B-435). */
      asks: (line) => tools.every((tool) => !hits(permissions.deny, tool, line) && hits(permissions.ask, tool, line)),
      /** The tools in which an ask rule matches the line (FIX-163: none for an allow-listed command). */
      askedIn: (line) => tools.filter((tool) => hits(permissions.ask, tool, line)),
      /** The tools in which a deny rule matches the line (FIX-194: none for an allow- or ask-listed command). */
      deniedIn: (line) => tools.filter((tool) => hits(permissions.deny, tool, line)),
      approves: (line) =>
        tools.some((tool) => !hits(permissions.deny, tool, line) && !hits(permissions.ask, tool, line) && hits(permissions.allow, tool, line)),
    };
  },
  /** Copilot CLI: `--deny-tool` wins over `--allow-tool`; `shell(<command>:*)` is the command and anything after a space. */
  "copilot-cli"(snippet) {
    const [program, ...rest] = words(snippet.trim());
    assert.equal(program, "copilot");
    const allow = [];
    const deny = [];
    for (let i = 0; i < rest.length; i += 2) {
      const m = /^shell\((.+)\)$/.exec(rest[i + 1] ?? "");
      assert.ok(["--allow-tool", "--deny-tool"].includes(rest[i]) && m, `${rest[i]} ${rest[i + 1]}`);
      (rest[i] === "--deny-tool" ? deny : allow).push(m[1]);
    }
    const hits = (pattern, line) => (pattern.endsWith(":*") ? line === pattern.slice(0, -2) || line.startsWith(`${pattern.slice(0, -2)} `) : line === pattern);
    return {
      denies: (line) => deny.some((pattern) => hits(pattern, line)),
      approves: (line) => !deny.some((pattern) => hits(pattern, line)) && allow.some((pattern) => hits(pattern, line)),
    };
  },
  /** Codex: `prefix_rule`s over the command's words; the strictest matching decision wins (forbidden > prompt > allow). */
  codex(snippet) {
    const rules = snippet
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"))
      .map((line) => {
        const m = /^prefix_rule\((.*)\)$/.exec(line);
        assert.ok(m, `not a prefix_rule: ${line}`);
        return JSON.parse(`{${m[1].replace(/(?:^|, )(\w+) = /g, (all, key) => `${all.startsWith(",") ? ", " : ""}"${key}": `)}}`);
      });
    const rank = { allow: 0, prompt: 1, forbidden: 2 };
    const decision = (line) => {
      const argv = words(line);
      const matched = rules.filter((rule) => rule.pattern.every((part, i) => [part].flat().includes(argv[i])));
      return matched.length === 0 ? undefined : matched.reduce((a, b) => (rank[b.decision] > rank[a.decision] ? b : a)).decision;
    };
    return { denies: (line) => decision(line) === "forbidden", approves: (line) => decision(line) === "allow" };
  },
  /** Gemini CLI: the matching rule with the highest priority decides; `commandRegex` runs on the arguments' JSON. */
  "gemini-cli"(snippet) {
    const rules = [];
    for (const line of snippet.split("\n")) {
      if (line === "" || line.startsWith("#")) continue;
      if (line === "[[rule]]") {
        rules.push({});
        continue;
      }
      const m = /^([A-Za-z]+) = (.+)$/.exec(line);
      assert.ok(m && rules.length, `not TOML: ${line}`);
      rules.at(-1)[m[1]] = JSON.parse(m[2]);
    }
    const hits = (rule, line) =>
      rule.commandRegex !== undefined
        ? new RegExp(`^\\{"command":"(?:${rule.commandRegex})`).test(JSON.stringify({ command: line }))
        : [rule.commandPrefix].flat().some((prefix) => line.startsWith(prefix));
    const decision = (line) => rules.filter((rule) => hits(rule, line)).sort((a, b) => b.priority - a.priority)[0]?.decision;
    return { denies: (line) => decision(line) === "deny", approves: (line) => decision(line) === "allow" };
  },
  /** VS Code: it cannot deny; a `false` rule keeps a command line from being auto-approved, and it wins over `true`. */
  "copilot-vscode"(snippet) {
    const rules = Object.entries(JSON.parse(snippet)["chat.tools.terminal.autoApprove"]).map(([key, value]) => {
      assert.match(key, /^\/.*\/$/, "every key is a /regex/");
      return { re: new RegExp(key.slice(1, -1)), approve: typeof value === "boolean" ? value : value.approve };
    });
    const refuses = (line) => rules.some((rule) => !rule.approve && rule.re.test(line));
    return { denies: () => false, refuses, approves: (line) => !refuses(line) && rules.some((rule) => rule.approve && rule.re.test(line)) };
  },
  /** Cursor: it cannot deny; the allowlist approves a prefix, and the autoRun instructions only steer a classifier. */
  cursor(snippet) {
    const { terminalAllowlist, autoRun } = JSON.parse(snippet);
    return {
      denies: () => false,
      approves: (line) => terminalAllowlist.some((entry) => line === entry || line.startsWith(`${entry} `)),
      instructions: autoRun.block_instructions,
    };
  },
};

/** The model of `agent`'s harness over the snippet its recipe prints. */
export function recipeModel(agent, snippet) {
  const model = MODELS[agent];
  assert.ok(model, `no model for ${agent}`);
  return model(snippet);
}
