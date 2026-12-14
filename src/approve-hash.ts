// The binding of a write outside a story to the content the person saw (B-931, APPROVE-HASH; OD-47 Q4, OD-53
// I4-Q12). Pure: no I/O. At run time it imports canon.ts and errors.ts only; the story's types come in as types,
// so nothing under src/story/ joins the CLI's import closure through this module.
//
// One binding format, owned here: approveHash = H("approve", {input, selection, code}), the SHA-256, as 64
// lower-case hex characters, of the UTF-8 bytes of "ai4snow/approve/v1\n" + canon({code, input, selection})
// (canon.ts sorts the keys by UTF-16 code unit):
//   input      B-017's inputHash of the run, H("input", input.v0): the script as sent, every --file by name,
//              length and SHA-256, the flags, the instance, the posted scope and the posted form
//   selection  B-932's part: H("approve-selection", manifest) of its selection manifest, or null when the write
//              has no selection part (every write until B-932 lands)
//   code       B-285's part: H("approve-code", manifest) of its code manifest, or null (every write until B-285)
// B-932 and B-285 are adapters: each hands in its manifest, which this module hashes; neither has a hash format or
// an --approve of its own. A part the write lacks is null, never absent, so a hash computed without a part the
// write has never equals the write's, and each part's own domain keeps one part's manifest from passing as the
// other's. The hash binds content, not a person: an agent can pass the hash it was shown.
//
// Known-answer vectors, computed by an independent implementation: test/cli/approve-hash.test.js.

import { H } from "./canon.js";
import { InputError } from "./errors.js";
import type { Sha256Hex } from "./story/types.js";

/** The parts of a write that adapters bind beside B-017's input: B-932's selection and B-285's code. */
export const APPROVE_PARTS = ["selection", "code"] as const;

export type ApprovePart = (typeof APPROVE_PARTS)[number];

/**
 * What the parts' adapters hand in: per part the manifest of what the write touches (any canon.v1 value), absent
 * or null when the write has no such part. No adapter exists yet, so every write today hands in none.
 */
export type PartManifests = { readonly [P in ApprovePart]?: unknown };

/** What approveHash covers: B-017's input hash and each part's manifest hash, null for a part the write lacks. */
export interface ApproveBinding {
  input: Sha256Hex;
  selection: Sha256Hex | null;
  code: Sha256Hex | null;
}

const HEX64 = /^[0-9a-f]{64}$/;
/** An `--approve` value: 64 hex characters, in either case (compared in lower case). */
export const APPROVE_VALUE = /^[0-9a-fA-F]{64}$/;

function isPart(name: string): name is ApprovePart {
  return (APPROVE_PARTS as readonly string[]).includes(name);
}

/** A part's hash: H("approve-<part>", manifest); its own domain per part. Throws for a missing manifest or part. */
export function partHash(part: ApprovePart, manifest: unknown): Sha256Hex {
  if (!isPart(part)) throw new InputError(`approve: "${String(part)}" is not a part of the binding`);
  if (manifest === undefined || manifest === null) throw new InputError(`approve: the ${part} part has no manifest`);
  return H(`approve-${part}`, manifest);
}

/** A write's binding: its input hash, and the hash of each part's manifest it hands in; every other part is null. */
export function approveBinding(input: string, manifests: PartManifests = {}): ApproveBinding {
  if (!HEX64.test(input)) throw new InputError("approve: the input part is not a SHA-256 of 64 lower-case hex characters");
  for (const name of Object.keys(manifests)) if (!isPart(name)) throw new InputError(`approve: "${name}" is not a part of the binding`);
  const part = (name: ApprovePart): Sha256Hex | null => {
    const manifest = manifests[name];
    return manifest === undefined || manifest === null ? null : partHash(name, manifest);
  };
  return { input, selection: part("selection"), code: part("code") };
}

/** approveHash = H("approve", {input, selection, code}); the input is a SHA-256 in hex, each part one or null. */
export function approveHash(binding: ApproveBinding): Sha256Hex {
  const { input, selection, code } = binding;
  if (typeof input !== "string" || !HEX64.test(input)) throw new InputError("approve: the input part is not a SHA-256 of 64 lower-case hex characters");
  for (const [name, value] of [
    ["selection", selection],
    ["code", code],
  ] as const) {
    if (value !== null && (typeof value !== "string" || !HEX64.test(value)))
      throw new InputError(`approve: the ${name} part is neither null nor a SHA-256 in hex`);
  }
  return H("approve", { input, selection, code });
}

/** The parts a binding has (not null), in the order of APPROVE_PARTS. */
export function boundParts(binding: ApproveBinding): ApprovePart[] {
  return APPROVE_PARTS.filter((part) => binding[part] !== null);
}

/**
 * Whether `given`, an `--approve` value, is the binding's approveHash. A hash of another input, a hash computed without
 * a part the write has (or with one it lacks) and B-017's inputHash itself never are.
 */
export function approves(given: string, binding: ApproveBinding): boolean {
  return APPROVE_VALUE.test(given) && given.toLowerCase() === approveHash(binding);
}
