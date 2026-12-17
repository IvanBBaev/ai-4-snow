// The person's process (B-437, lib/person.mjs): it gets its command and its seams over IPC alone, calls the CLI's
// `main(argv, io, deps)`, and sends back the exit code and the output. It reads no variable, flag or file for them.
import { mockFetch } from "../mocks/instance.mjs";

process.once("message", async ({ cli, argv, stdin, env, cwd, mock, baseDir }) => {
  let stdout = "";
  let stderr = "";
  const io = {
    stdout: { write: (chunk) => ((stdout += chunk), true) },
    stderr: { write: (chunk) => ((stderr += chunk), true) },
    stdin: (async function* () {
      if (stdin) yield stdin;
    })(),
    stdinIsTTY: stdin === undefined,
    stdoutIsTTY: false,
    stderrIsTTY: false,
  };
  const deps = { fetchImpl: mockFetch(mock, { baseDir }), env, platform: process.platform, cwd: () => cwd };
  let exit;
  try {
    const { main } = await import(cli);
    exit = await main(argv, io, deps);
  } catch (error) {
    exit = 70;
    stderr += `${error?.stack ?? error}\n`;
  }
  process.send({ exit, stdout, stderr });
});
