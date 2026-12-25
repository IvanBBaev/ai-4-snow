// Joins the V8 coverage of many processes into that of one (CHORE-019), before Node's test runner reads it for its report. Node 22 joins
// them itself (lib/internal/test_runner/coverage.js at v22.13.0), in the order in which the file system lists the files, and loses
// code that no process ran:
//   - mergeCoverageRanges keeps an unrun range only when it equals one of the other side, holds it or lies in it. Of two that overlap it
//     keeps neither, nor the part that both have; and one whose range the other side ran as a whole is compared no further;
//   - a line or branch without an unrun range counts as covered, so what was lost once is covered, whatever a later file says.
// So its figures move with the order, and are often too high in every order. Here they come out the same in every order:
//   - each range that some process ran is a covered branch, as in Node's own joining;
//   - code that no process ran is an uncovered branch for each part that lies in one unrun range of every process;
//   - a range stands before those inside it, as V8 writes them, so a line is hit when any process hit it.

/** The unrun ranges of one process's function as lists of pieces: each without the ranges inside it, which have counts of their own. */
function unrunOf(ranges) {
  const blocks = [];
  ranges.forEach((range, i) => {
    if (range.count > 0) return;
    const pieces = [];
    let from = range.startOffset;
    for (const inner of ranges.slice(i + 1).filter((r) => r.startOffset >= range.startOffset && r.endOffset <= range.endOffset)) {
      if (inner.startOffset > from) pieces.push([from, inner.startOffset]);
      from = Math.max(from, inner.endOffset);
    }
    if (from < range.endOffset) pieces.push([from, range.endOffset]);
    if (pieces.length > 0) blocks.push(pieces);
  });
  return blocks;
}

function intersect(one, other) {
  const both = [];
  for (const [a, b] of one) {
    for (const [c, d] of other) if (Math.max(a, c) < Math.min(b, d)) both.push([Math.max(a, c), Math.min(b, d)]);
  }
  return both;
}

/** V8's order: by start, the wider first. The last range over a line decides it. */
const byPosition = (a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset;

class JoinedFunction {
  #ran = new Map();
  #unrun = null;
  #seen = new Set();

  constructor({ functionName, ranges }) {
    this.functionName = functionName;
    this.whole = { startOffset: ranges[0].startOffset, endOffset: ranges[0].endOffset, count: 0 };
  }

  add({ ranges, isBlockCoverage }) {
    // V8 has no blocks for a function that a process never called: it says nothing about them.
    if (!isBlockCoverage) return void (this.whole.count += ranges[0].count);
    for (const { startOffset, endOffset, count } of ranges) {
      if (count === 0) continue;
      const key = `${startOffset}-${endOffset}`;
      const known = this.#ran.get(key);
      if (known) known.count += count;
      else this.#ran.set(key, { startOffset, endOffset, count });
    }
    const shape = ranges.map(({ startOffset, endOffset, count }) => `${startOffset}-${endOffset}${count > 0 ? "+" : ""}`).join();
    if (this.#seen.has(shape)) return;
    this.#seen.add(shape);
    const unrun = unrunOf(ranges);
    this.#unrun = this.#unrun === null ? unrun : this.#unrun.flatMap((one) => unrun.map((other) => intersect(one, other))).filter((both) => both.length > 0);
  }

  result() {
    const { functionName, whole } = this;
    if (this.#unrun === null) return { functionName, ranges: [whole], isBlockCoverage: false };
    const unrun = this.#unrun.map((pieces) => ({ startOffset: pieces[0][0], endOffset: pieces.at(-1)[1], count: 0 }));
    return { functionName, ranges: [...this.#ran.values(), ...unrun].sort(byPosition), isBlockCoverage: true };
  }
}

/** Takes the coverage of one process after another (`add`) and gives that of all of them (`result`), whatever their order. */
export class CoverageJoin {
  #scripts = new Map();

  add({ result }) {
    for (const { url, functions } of result) {
      // `history.js?process=2`, which a test imports to get a fresh module, is the same code.
      const file = url.replace(/[?#].*$/, "");
      if (!this.#scripts.has(file)) this.#scripts.set(file, new Map());
      const joined = this.#scripts.get(file);
      for (const fn of functions) {
        const key = `${fn.ranges[0].startOffset}-${fn.ranges[0].endOffset} ${fn.functionName}`;
        if (!joined.has(key)) joined.set(key, new JoinedFunction(fn));
        joined.get(key).add(fn);
      }
    }
  }

  result() {
    const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const functions = (joined) =>
      [...joined.values()].map((fn) => fn.result()).sort((a, b) => byPosition(a.ranges[0], b.ranges[0]) || byName(a.functionName, b.functionName));
    return {
      result: [...this.#scripts].sort(([a], [b]) => byName(a, b)).map(([url, joined], i) => ({ scriptId: String(i + 1), url, functions: functions(joined) })),
    };
  }
}
