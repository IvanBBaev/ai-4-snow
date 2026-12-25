// Faults of node:fs as Windows gives them while another program has a file open (FIX-322): named calls fail with an errno
// code, the platform reads as the one asked for, and the waits between two tries are recorded, not slept.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

/** Each kind of fault and the calls it stands for: a removal is refused whichever call makes it. */
const CALLS = { remove: ["unlinkSync", "rmSync"], link: ["linkSync"], rename: ["renameSync"], list: ["opendirSync"], write: ["writeSync"] };

/**
 * Runs `run({ waits, tries })` with the faults on and takes them off again. A fault gets the call's first path and how many
 * calls of its kind came before for that path; it returns the errno code to fail with, or nothing to let the call through.
 */
export function withFaults({ platform = process.platform, ...faults }, run) {
  const waits = [];
  const tries = { remove: 0, link: 0, rename: 0, list: 0, write: 0 };
  const undo = [];
  for (const [kind, fault] of Object.entries(faults)) {
    const seen = new Map();
    for (const name of CALLS[kind]) {
      const real = fs[name];
      undo.push(() => (fs[name] = real));
      fs[name] = (file, ...rest) => {
        const before = seen.get(String(file)) ?? 0;
        const code = fault(String(file), before);
        if (code) {
          seen.set(String(file), before + 1);
          tries[kind]++;
          throw Object.assign(new Error(`${code}: injected, ${name}`), { code });
        }
        return real(file, ...rest);
      };
    }
  }
  const realWait = Atomics.wait;
  const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  Atomics.wait = (_cell, _index, _value, ms) => (waits.push(ms), "timed-out");
  Object.defineProperty(process, "platform", { ...realPlatform, value: platform });
  syncBuiltinESMExports();
  const restore = () => {
    for (const step of undo) step();
    Atomics.wait = realWait;
    Object.defineProperty(process, "platform", realPlatform);
    syncBuiltinESMExports();
  };
  let result;
  try {
    result = run({ waits, tries });
  } catch (error) {
    restore();
    throw error;
  }
  if (typeof result?.then === "function") return result.finally(restore);
  restore();
  return result;
}

/** A removal of a temporary file (`.tmp` in its name) that fails with `code`: the first `times` tries for each, or every one. */
export const heldTemp =
  (code, times = Infinity) =>
  (file, before) =>
    /\.tmp\b/.test(file) && before < times ? code : undefined;
