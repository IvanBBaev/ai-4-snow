// The line counts of scripts/coverage.mjs, from an lcov report. The analyzer's bundle (FIX-160) is left out of them: it
// is the code of build/analyzer/ a second time, run by the CLI tests, so its lines would count each analyzer line twice
// and lend the average what the modules' own tests do not cover. The modules count alone, as before the bundle.
import path from "node:path";

export const BUNDLE = "build/analyzer.js";

const toSource = (file) => file.replace(/^build\//, "src/").replace(/\.js$/, ".ts");

/**
 * Per source file of `built` its found and hit lines, their total, and the built files that no test loads, the bundle
 * among them; `branches` and `branchTotal` count the report's branches (B-130) the same way.
 *
 * One file can have several records, as when Node reports on `history.js?process=2`, which a test imports to get a fresh module;
 * the gate's own report has one for each file (CHORE-019). A line counts as hit when any record hit it. Branches have no identity across records (Node
 * numbers them per record, and V8 lists a function's branches only once it ran), so the record that ran the
 * most of them stands for the file, and of two that ran equally many the one that lists more.
 */
export function lineCounts(lcov, built, cwd = process.cwd()) {
  const lines = new Map();
  const branches = new Map();
  const loaded = new Set();
  let source = null;
  let branch = null;
  const fuller = (one, other) => one.hit > other.hit || (one.hit === other.hit && one.found > other.found);
  const endRecord = () => {
    if (source && (!branches.has(source) || fuller(branch, branches.get(source)))) branches.set(source, branch);
    source = null;
  };
  for (const line of lcov.split(/\r?\n/)) {
    if (line.startsWith("SF:")) {
      endRecord();
      const file = path
        .relative(cwd, path.resolve(cwd, line.slice(3)))
        .split(path.sep)
        .join("/");
      const ours = file.startsWith("build/") && file.endsWith(".js");
      if (ours) loaded.add(file);
      if (!ours || file === BUNDLE) continue;
      source = toSource(file);
      branch = { found: 0, hit: 0 };
      if (!lines.has(source)) lines.set(source, new Map());
    } else if (source && line.startsWith("DA:")) {
      const [number, count] = line.slice(3).split(",");
      const hits = lines.get(source);
      hits.set(number, hits.get(number) === true || Number(count) > 0);
    } else if (source && line.startsWith("BRDA:")) {
      // BRDA:<line>,<block>,<branch>,<times taken>, or "-" for a branch that was never reached.
      branch.found++;
      if (Number(line.slice(line.lastIndexOf(",") + 1)) > 0) branch.hit++;
    }
  }
  endRecord();
  const covered = new Map([...lines].map(([file, hits]) => [file, { found: hits.size, hit: [...hits.values()].filter(Boolean).length }]));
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
