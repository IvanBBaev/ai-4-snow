// The file list the npm tarball must have, derived from the sources (B-123): a new file in src/ is expected in build/
// without an edit here. Only a file a rule below knows is expected, so a stray note, archive or build product that npm
// would pack fails test/pack.test.js; the files no rule derives are named in test/pack-files.txt.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("../../", import.meta.url));

/** The files below `dir` of `root`, as paths from `root` with "/". */
const below = (root, dir) =>
  readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));

export function expectedPackFiles(root = repository) {
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  // The analyzer ships as one bundle, build/analyzer.js, built from src/analyzer.ts with its data (FIX-160); attempts.ts is the CLI's own.
  const built = below(root, "src")
    .filter((file) => !file.startsWith("src/analyzer/") || file === "src/analyzer/attempts.ts")
    .filter((file) => /\.(ts|json)$/.test(file) && !file.endsWith(".d.ts"))
    .map((file) => file.replace(/^src\//, "build/").replace(/\.ts$/, ".js"));
  const schemas = below(root, "schemas").filter((file) => /^schemas\/[a-z][a-z-]*\.v\d+\.json$/.test(file));
  // A file of the skill says so at its top: its front matter's name, or the `guide` topic that prints it.
  const skill = below(root, "skills/ai-4-snow").filter(
    (file) => file.endsWith(".md") && /^name: ai-4-snow|\bPrinted by `ai-4-snow guide /m.test(read(file).slice(0, 400)),
  );
  // The vendored acorn: what its checksums list, and the two files that describe the copy.
  const sums = [...read("vendor/acorn/SHA256SUMS").matchAll(/^[0-9a-f]{64} [ *](\S+)$/gm)].map(([, name]) => name);
  const acorn = [...new Set([...sums, "SHA256SUMS", "VERSION"])].map((name) => `vendor/acorn/${name}`);
  const named = read("test/pack-files.txt")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  return [...built, ...schemas, ...skill, ...acorn, ...named].sort();
}
