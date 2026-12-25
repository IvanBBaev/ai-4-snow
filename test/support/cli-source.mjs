// The CLI's own source files: src/cli.ts, the shared parts in src/cli/ and the commands in src/commands/ (B-123).
// A test that reads the CLI's text reads it here, so a new file in either folder is read too.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

/** The CLI's source files, as src/… paths. */
export function cliFiles() {
  const inFolder = (dir) =>
    readdirSync(path.join(root, dir), { recursive: true })
      .map((name) => `${dir}/${String(name).split(path.sep).join("/")}`)
      .filter((file) => file.endsWith(".ts"))
      .sort();
  const files = ["src/cli.ts", ...inFolder("src/cli"), ...inFolder("src/commands")];
  if (files.length < 20) throw new Error(`the CLI's sources were not found: ${files.join(", ")}`);
  return files;
}

/** The text of all of them, one after another. */
export const cliText = () =>
  cliFiles()
    .map((file) => readFileSync(path.join(root, file), "utf8"))
    .join("\n");

/** The text of one command's module. */
export const commandText = (name) => readFileSync(path.join(root, "src", "commands", `${name}.ts`), "utf8");
