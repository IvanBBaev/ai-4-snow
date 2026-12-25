// CHORE-019: the coverage of many processes, joined into that of one (scripts/coverage-join.mjs), is the same in every order, and holds
// as unrun exactly what no process ran. How the gate uses it: test/ci-shards.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CoverageJoin } from "../scripts/coverage-join.mjs";

const URL = "file:///project/build/step.js";
const LENGTH = 205;
/** "7-204:1" as V8's range. */
const range = (text) => {
  const [, startOffset, endOffset, count] = /^(\d+)-(\d+):(\d+)$/.exec(text).map(Number);
  return { startOffset, endOffset, count };
};
const fn = (functionName, ranges, isBlockCoverage = true) => ({ functionName, ranges: ranges.map(range), isBlockCoverage });
/** One process's coverage: the module, and these functions of it. */
const ran = (functions, url = URL) => ({ result: [{ scriptId: "9", url, functions: [fn("", [`0-${LENGTH}:1`]), ...functions] }] });

const joined = (processes) => {
  const join = new CoverageJoin();
  for (const one of processes) join.add(structuredClone(one));
  return join.result();
};
const orders = (list) => (list.length < 2 ? [list] : list.flatMap((one, i) => orders(list.toSpliced(i, 1)).map((rest) => [one, ...rest])));
/** The join of these processes, the same in every order: per function its ranges, as `range` reads them. */
function inEveryOrder(processes) {
  const first = joined(processes);
  for (const order of orders(processes)) assert.deepEqual(joined(order), first);
  assert.equal(first.result.length, 1);
  return Object.fromEntries(
    first.result[0].functions.map(({ functionName, ranges }) => [functionName, ranges.map((r) => `${r.startOffset}-${r.endOffset}:${r.count}`)]),
  );
}

test("the unrun part that every process has is kept in every order, where Node 22 loses it in two of the six", () => {
  // What V8 writes on Node 22.13.0 for step(1, 1, 0), step(0, 0, 0) and step(1, 0, 0) of
  //   function step(first, second, third) {
  //     if (first) { if (second) { return "both"; }  if (third) { … }  Math.abs(3); }
  //     return "end";
  //   }
  const both = ran([fn("step", ["7-204:1", "104-203:0"])]);
  const none = ran([fn("step", ["7-204:1", "58-186:0"])]);
  const one = ran([fn("step", ["7-204:1", "76-104:0", "120-165:0"])]);
  assert.deepEqual(inEveryOrder([both, none, one]).step, ["7-204:3", "120-165:0"]);
  assert.deepEqual(inEveryOrder([both, none]).step, ["7-204:2", "104-186:0"], "two that overlap leave what they share");
});

test("an unrun part inside a branch that another process ran is kept, after the branch, and each branch that ran is counted once", () => {
  const twice = ran([fn("step", ["7-168:2", "51-135:1", "97-135:0", "135-167:1"])]);
  const none = ran([fn("step", ["7-168:1", "51-135:0"])]);
  const both = ran([fn("step", ["7-168:1", "97-167:0"])]);
  assert.deepEqual(inEveryOrder([twice, none, both]).step, ["7-168:4", "51-135:1", "97-135:0", "135-167:1"]);
  const start = ran([fn("step", ["7-168:2", "51-135:1", "51-80:0"])]);
  assert.deepEqual(inEveryOrder([start, none]).step, ["7-168:3", "51-135:1", "51-80:0"], "also where both start together");
  assert.deepEqual(inEveryOrder([twice, twice]).step, ["7-168:4", "51-135:2", "97-135:0", "135-167:2"]);
});

test("code that any process ran is not unrun, and one process comes out as it went in", () => {
  const first = ran([fn("step", ["7-168:1", "20-40:0", "60-80:0"])]);
  const second = ran([fn("step", ["7-168:1", "80-100:0"])]);
  assert.deepEqual(inEveryOrder([first, second]).step, ["7-168:2"]);
  const branch = ran([fn("step", ["7-168:2", "20-40:1"])]);
  assert.deepEqual(inEveryOrder([ran([fn("step", ["7-168:2", "20-40:0"])]), branch]).step, ["7-168:4", "20-40:1"], "the same ranges, run and unrun");
  // Two unrun parts stay two, and a part that ran inside an unrun range is no part of it.
  assert.deepEqual(inEveryOrder([first]).step, ["7-168:1", "20-40:0", "60-80:0"]);
  const inner = ran([fn("step", ["7-168:1", "20-90:0", "40-60:1"])]);
  assert.deepEqual(inEveryOrder([inner]).step, ["7-168:1", "20-90:0", "40-60:1"]);
  assert.deepEqual(inEveryOrder([inner, ran([fn("step", ["7-168:1", "30-60:0"])])]).step, ["7-168:2", "30-40:0", "40-60:1"]);
  // Also where it starts or ends with that range.
  const atStart = ran([fn("step", ["7-168:1", "20-90:0", "20-40:1"])]);
  assert.deepEqual(inEveryOrder([atStart, ran([fn("step", ["7-168:1", "30-60:0"])])]).step, ["7-168:2", "20-40:1", "40-60:0"]);
  const atEnd = ran([fn("step", ["7-168:1", "20-90:0", "70-90:1"])]);
  assert.deepEqual(inEveryOrder([atEnd, ran([fn("step", ["7-168:1", "60-80:0"])])]).step, ["7-168:2", "60-70:0", "70-90:1"]);
});

test("a function that a process never called, or does not list, says nothing about its branches", () => {
  const called = ran([fn("step", ["7-100:1", "20-40:0"]), fn("inner", ["50-90:1"])]);
  const idle = ran([fn("step", ["7-100:0"], false)]);
  const { step, inner } = inEveryOrder([called, idle, ran([])]);
  assert.deepEqual(step, ["7-100:1", "20-40:0"]);
  assert.deepEqual(inner, ["50-90:1"]);
  const never = joined([idle, idle]).result[0].functions[1];
  assert.deepEqual(never, fn("step", ["7-100:0"], false), "V8 lists no blocks of a function that no process called");
});

test("two functions of one range are told apart by their names", () => {
  const { step, other } = inEveryOrder([ran([fn("step", ["7-100:1", "20-40:0"])]), ran([fn("other", ["7-100:1", "50-60:0"])])]);
  assert.deepEqual(
    [step, other],
    [
      ["7-100:1", "20-40:0"],
      ["7-100:1", "50-60:0"],
    ],
  );
});

test("two functions of one name at different places stay two: a call of one covers nothing of the other", () => {
  const first = fn("step", ["7-60:1"]);
  const second = fn("step", ["70-120:1", "80-100:0"]);
  const idle = (range) => fn("step", [`${range}:0`], false);
  const { functions } = joined([ran([first, idle("70-120")]), ran([idle("7-60"), idle("70-120")])]).result[0];
  assert.deepEqual(functions.slice(1), [first, idle("70-120")]);
  assert.deepEqual(joined([ran([first, second])]).result[0].functions.slice(1), [first, second]);
});

test("a function stands before those inside it whichever process named it, and a module imported afresh is the same file", () => {
  const order = (processes) => joined(processes).result.map(({ url, functions }) => [url, functions.map(({ functionName }) => functionName)]);
  const inner = ran([fn("inner", ["50-90:1"])]);
  const outer = ran([fn("step", ["7-100:1"])], `${URL}?process=2`);
  for (const processes of orders([inner, outer])) assert.deepEqual(order(processes), [[URL, ["", "step", "inner"]]]);
  const other = ran([], "file:///project/build/other.js");
  for (const processes of orders([inner, other]))
    assert.deepEqual(
      order(processes).map(([url]) => url),
      ["file:///project/build/other.js", URL],
    );
});
