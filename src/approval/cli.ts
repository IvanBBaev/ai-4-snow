// The approval's own command line, run in the person's terminal (B-913; OD-52 I4-Q7: `approval-key init|show`, no
// `rotate`; OD-53 I4-U9). The CLI's row (B-919's) hands it the person's terminal reader and the key's folder. Tests
// inject both; with no reader, `init` refuses as it does without a terminal, writes nothing and never opens a terminal
// reader of its own.
import { randomBytes } from "node:crypto";
import path from "node:path";
import { ConfigError, InputError, UsageError } from "../errors.js";
import { create, KEY_FILE, MIN_PASSPHRASE } from "./key.js";
import { defaultKeyDir, isNewKey, keyExists, readKeyState } from "./key-file.js";
import { markerWarnings, sharedScreen, terminalProblem } from "./terminal.js";

/** What the CLI's `approval-key` row hands the verb (B-919's seams): the person's terminal and the key's folder. */
export interface ApprovalCliContext {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
  /** Whether stdin is the person's terminal (B-913 refuses without one). */
  stdinIsTTY: boolean;
  /** Prints the verb's one JSON document as every command does (`--pretty`, `--ascii`, `--verbose`). */
  print(document: { v: 1; command: string; ok: boolean; [field: string]: unknown }): void;
  /** The CLI's environment (CI, GITHUB_ACTIONS and harness markers; tests inject it), never process.env read directly. */
  env: Readonly<Record<string, string | undefined>>;
  /** The platform (the Windows ACL check); tests inject it. */
  platform: string;
  /** The terminal reader (CliDeps.readSecret); absent under tests that inject none: B-913 then refuses. */
  readSecret?: (prompt: string, options?: { alternateScreen?: boolean }) => Promise<string>;
  /** The key's folder (CliDeps.approvalKeyDir, tests only); absent: B-913's pinned OS default. */
  approvalKeyDir?: string;
  /** Milliseconds since the epoch. */
  now: () => number;
}

export interface ApprovalCliApi {
  /** Runs `ai-4-snow approval-key init|show`; returns the exit code. */
  runApproval(argv: readonly string[], context?: ApprovalCliContext): Promise<number>;
}

/** Crockford's base32 in lower case: no i, l, o or u to misread. */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const GROUPS = 5;
const GROUP = 4;

/** A generated passphrase: 100 random bits as 20 characters in groups of four, joined by "-"; its own random bytes are zeroed. */
export function generatePassphrase(given?: Uint8Array): string {
  const bytes = given ?? randomBytes(13);
  try {
    let bits = 0;
    let value = 0;
    let out = "";
    for (const byte of bytes) {
      value = (value << 8) | byte;
      bits += 8;
      while (bits >= 5 && out.length < GROUPS * GROUP) {
        bits -= 5;
        out += ALPHABET[(value >> bits) & 31];
      }
      value &= (1 << bits) - 1;
    }
    if (out.length < GROUPS * GROUP) throw new InputError("generatePassphrase: too few random bytes");
    return out.match(new RegExp(`.{${GROUP}}`, "g"))!.join("-");
  } finally {
    if (!given) bytes.fill(0);
  }
}

const AGAIN = "the person runs `ai-4-snow approval-key init` again, in their own terminal";

async function init(dir: string, context: ApprovalCliContext): Promise<number> {
  const problem = terminalProblem(context);
  if (problem) throw new UsageError(`approval-key init is refused: ${problem}; nothing was written`);
  if (keyExists(dir))
    throw new ConfigError(
      `an approval key exists already: ${path.join(dir, KEY_FILE)}`,
      "a lost key is removed by hand, then `ai-4-snow approval-key init` runs again (v1 has no rotate)",
    );
  for (const line of markerWarnings(context.env)) context.stderr.write(`ai-4-snow: warning: ${line}\n`);
  const read = context.readSecret!;
  // A generated passphrase is shown, on the alternate screen, only where no other process is known to read the screen.
  const shared = sharedScreen(context.env);
  const first = await read(`New approval passphrase (at least ${MIN_PASSPHRASE} characters${shared ? "" : "; Enter alone generates one"}): `);
  let passphrase: string;
  if (first === "") {
    if (shared)
      throw new InputError(
        `no passphrase was typed, and none is generated here: ${shared}; no key was made`,
        `the person runs \`ai-4-snow approval-key init\` again and types a passphrase of their own, of at least ${MIN_PASSPHRASE} characters`,
      );
    const generated = generatePassphrase();
    const typed = await read(`Your generated passphrase, shown this once:\n\n    ${generated}\n\nKeep it where only you can read it, then type it here: `, {
      alternateScreen: true,
    });
    if (typed !== generated) throw new InputError("the passphrase typed is not the generated one: no key was made", AGAIN);
    passphrase = generated;
  } else {
    if ([...first].length < MIN_PASSPHRASE) throw new InputError(`the passphrase has fewer than ${MIN_PASSPHRASE} characters: no key was made`, AGAIN);
    if ((await read("Type the passphrase again: ")) !== first) throw new InputError("the two passphrases differ: no key was made", AGAIN);
    passphrase = first;
  }
  const record = await create(dir, passphrase, context.now(), { warn: (line) => context.stderr.write(`ai-4-snow: warning: ${line}\n`) });
  context.print({
    v: 1,
    command: "approval-key init",
    ok: true,
    keyFp: record.keyFp,
    createdAt: record.createdAt,
    newKey: true,
    file: path.join(dir, KEY_FILE),
  });
  return 0;
}

async function show(dir: string, context: ApprovalCliContext): Promise<number> {
  const state = readKeyState(dir);
  if (!state) throw new ConfigError("no approval key yet", "the person runs `ai-4-snow approval-key init` in their own terminal");
  const { record, newSince } = state;
  // NEW KEY by the later of the key's createdAt and its file's change time: a backdated key shows it too.
  const newKey = isNewKey(newSince, context.now());
  if (newKey) context.stderr.write("ai-4-snow: NEW KEY: this approval key was made or changed in the last 24 hours; check that you made it\n");
  context.print({ v: 1, command: "approval-key show", ok: true, keyFp: record.keyFp, createdAt: record.createdAt, newKey });
  return 0;
}

export const runApproval: ApprovalCliApi["runApproval"] = async (argv, context) => {
  if (!context) throw new UsageError("approval-key runs only through the CLI, in the person's own terminal");
  const [action, ...rest] = argv;
  if (rest.length || (action !== "init" && action !== "show"))
    throw new UsageError("usage: approval-key init|show, run by the person in their own terminal", "ai-4-snow approval-key --help");
  const dir = context.approvalKeyDir ?? defaultKeyDir(context.platform as NodeJS.Platform);
  return action === "init" ? init(dir, context) : show(dir, context);
};
