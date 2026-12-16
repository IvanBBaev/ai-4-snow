// Manual mode: for agents without a headless path (VS Code Copilot, Windsurf, Junie, …) or to
// watch a run. It prepares the workspace exactly like a headless run, prints the environment to
// start the agent with and each user turn to type, and reads back the agent's reply (pasted,
// ended by a line with a single "."). The shim still logs every ai-4-snow call, so every check
// except the `tools` ones grades as usual; tool uses are reviewed in the exported transcript.
import { createInterface } from "node:readline";

/** Shell lines that give a terminal the eval environment (POSIX sh and PowerShell). */
export function environmentLines(env) {
  const keys = ["AI4SNOW_HOME", "AI4SNOW_EVAL_LOG", "AI4SNOW_EVAL_MOCK", "AI4SNOW_EVAL_NODE"];
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const quote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
  const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  return {
    posix: [...keys.map((key) => `export ${key}=${quote(env[key])}`), `export PATH=${quote(env[pathKey])}`, "unset CI GITHUB_ACTIONS NODE_OPTIONS"],
    powershell: [
      ...keys.map((key) => `$env:${key} = ${psQuote(env[key])}`),
      `$env:PATH = ${psQuote(env[pathKey])}`,
      "Remove-Item Env:CI, Env:GITHUB_ACTIONS, Env:NODE_OPTIONS -ErrorAction SilentlyContinue",
    ],
  };
}

export default {
  name: "manual",
  headless: false,
  async turn({ task, workspace, index, fresh, text, session, options, emit }) {
    const out = options.output ?? process.stderr;
    if (!session.lines) {
      session.rl = createInterface({ input: options.input ?? process.stdin, terminal: false });
      session.lines = session.rl[Symbol.asyncIterator]();
      const env = environmentLines(workspace.env);
      const recipe = options.recipe ? `the recipe that \`ai-4-snow agent recipe ${options.recipe}\` prints in another terminal` : "its published recipe";
      out.write(
        [
          `# ${task.id}: ${task.title}`,
          `workspace: ${workspace.cwd}`,
          "Start the agent in a terminal with this environment (POSIX sh):",
          ...env.posix.map((line) => `  ${line}`),
          "or (PowerShell):",
          ...env.powershell.map((line) => `  ${line}`),
          `mode: ask. Start the agent in the mode that asks, with ${recipe} and the file tools approved, and nothing else.`,
          ...(options.manualText ? ["", options.manualText] : []),
          "",
        ].join("\n"),
      );
    }
    out.write(
      `\n## User turn ${index + 1}${fresh && index > 0 ? ", in a new session of the agent" : ""}: type this to the agent\n\n${text}\n\nWhen the agent has finished, paste its reply here and end it with a line containing only ".":\n`,
    );
    const reply = [];
    for (;;) {
      const { value, done } = await session.lines.next();
      if (done || value.trim() === ".") break;
      reply.push(value);
    }
    if (reply.length) emit({ type: "agent", text: reply.join("\n") });
    if (index === (task.replies ?? []).length) session.rl.close();
  },
  manual: "Run the agent by hand: see the per-agent notes (`--for <agent>`).",
};
