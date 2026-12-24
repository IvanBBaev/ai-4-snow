// The line counts of scripts/coverage.mjs, from an lcov report. The analyzer's bundle (FIX-160) is left out of them: it
// is the code of build/analyzer/ a second time, run by the CLI tests, so its lines would count each analyzer line twice
// and lend the average what the modules' own tests do not cover. The modules count alone, as before the bundle.
import path from "node:path";

export const BUNDLE = "build/analyzer.js";

const toSource = (file) => file.replace(/^build\//, "src/").replace(/\.js$/, ".ts");

/**
 * Per source file of `built` its found and hit lines, their total, and the built files that no test loads, the bundle
 * among them; `branches` and `branchTotal` count the report's branches (B-130) the same way.
 */
export function lineCounts(lcov, built, cwd = process.cwd()) {
  const covered = new Map();
  const branches = new Map();
  const loaded = new Set();
  let current = null;
  let branch = null;
  for (const line of lcov.split(/\r?\n/)) {
    if (line.startsWith("SF:")) {
      const file = path
        .relative(cwd, path.resolve(cwd, line.slice(3)))
        .split(path.sep)
        .join("/");
      const ours = file.startsWith("build/") && file.endsWith(".js");
      if (ours) loaded.add(file);
      current = ours && file !== BUNDLE ? { found: 0, hit: 0 } : null;
      branch = current && { found: 0, hit: 0 };
      if (current) {
        covered.set(toSource(file), current);
        branches.set(toSource(file), branch);
      }
    } else if (current && line.startsWith("DA:")) {
      current.found++;
      if (Number(line.split(",")[1]) > 0) current.hit++;
    } else if (branch && line.startsWith("BRDA:")) {
      // BRDA:<line>,<block>,<branch>,<times taken>, or "-" for a branch that was never reached.
      branch.found++;
      if (Number(line.slice(line.lastIndexOf(",") + 1)) > 0) branch.hit++;
    }
  }
  return { covered, total: sum(covered), branches, branchTotal: sum(branches), unloaded: built.filter((file) => !loaded.has(file)).map(toSource) };
}

function sum(files) {
  const total = { found: 0, hit: 0 };
  for (const counts of files.values()) {
    total.found += counts.found;
    total.hit += counts.hit;
  }
  return total;
}
