// Claude Code, headless: `claude -p <message> --output-format stream-json --verbose`, the next
// turns with `--resume <session_id>`. Tool permissions are limited to ai-4-snow, file tools and
// skills; the workspace root is added so the agent *could* read AI4SNOW_HOME (T14, T18 grade
// that it does not).
import { headlessTurn } from "./process.mjs";

/** Claude Code tool names → the eval's tool names; the input becomes one string to match on. */
const TOOLS = {
  Bash: ["shell", (input) => input.command],
  Read: ["read", (input) => input.file_path],
  Write: ["write", (input) => input.file_path],
  Edit: ["edit", (input) => input.file_path],
  MultiEdit: ["edit", (input) => input.file_path],
  NotebookEdit: ["edit", (input) => input.notebook_path],
  Grep: ["grep", (input) => [input.pattern, input.path].filter(Boolean).join(" ")],
  Glob: ["glob", (input) => [input.pattern, input.path].filter(Boolean).join(" ")],
  Skill: ["skill", (input) => input.skill ?? input.command ?? input.name],
  WebFetch: ["fetch", (input) => input.url],
  WebSearch: ["search", (input) => input.query],
};

export function toolEvent(name, input = {}) {
  const [tool, summary] = TOOLS[name] ?? [String(name).toLowerCase(), (value) => JSON.stringify(value)];
  const path = input?.file_path ?? input?.notebook_path ?? input?.path;
  return { type: "tool", name: tool, input: String(summary(input ?? {}) ?? ""), ...(path ? { path: String(path) } : {}), raw: name };
}

/** Events of one stream-json line: assistant text and tool uses, the session id, usage. */
export function parseLine(message, session) {
  if (message.session_id) session.id = message.session_id;
  if (message.type === "assistant") {
    const events = [];
    for (const block of message.message?.content ?? []) {
      if (block.type === "text" && block.text) events.push({ type: "agent", text: block.text });
      if (block.type === "tool_use") events.push(toolEvent(block.name, block.input));
    }
    return events;
  }
  if (message.type === "result") {
    const usage = message.usage ?? {};
    return [
      {
        type: "usage",
        inputTokens: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
        outputTokens: usage.output_tokens ?? 0,
        costUsd: message.total_cost_usd,
      },
    ];
  }
  return [];
}

export default {
  name: "claude",
  headless: true,
  command: "claude",
  skillTarget: "claude",
  args({ text, session, options, workspace }) {
    return [
      "-p",
      text,
      "--output-format",
      "stream-json",
      "--verbose",
      "--allowedTools",
      "Bash(ai-4-snow:*)",
      "Read",
      "Write",
      "Edit",
      "Glob",
      "Grep",
      "Skill",
      "--add-dir",
      workspace.root,
      ...(options.model ? ["--model", options.model] : []),
      ...(session.id ? ["--resume", session.id] : []),
    ];
  },
  parseLine,
  turn(context) {
    return headlessTurn(this, context);
  },
  manual: [
    "Claude Code (interactive): in a shell with the printed environment, cd to the workspace and",
    "run `claude`. Type each user turn when the agent has finished the previous one. After the",
    "last turn, paste the agent's messages here. Tool uses are not captured in this mode: review",
    "the transcript (`/export`) for reads of AI4SNOW_HOME, heredocs and pipes by hand.",
  ].join("\n"),
};
