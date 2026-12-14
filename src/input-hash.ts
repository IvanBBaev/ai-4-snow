// The canonical input of a run and its hash (B-017; OD-41 D1, OD-47 Q4). Pure: no I/O. At run time it
// imports node:crypto, canon.ts and errors.ts only; the story's types come in as types, so nothing under
// src/story/ joins the CLI's import closure through this module.
//
// input.v0 is the record `inputRecord` builds of what a run sends and where; canon.v1 sorts its keys:
//   v         0: input.v0 as B-017 first ships it; once it has shipped, a field added or a meaning
//             changed bumps it (B-017's open point 1: iteration 4 fixes the form with a version bump)
//   script    the script text as sent, decoded from its one read (a BOM or UTF-16 decoded, CRLF as LF:
//             script-input.ts does it before the analyzer, the hashes or the POST sees the text)
//   posted    {length, sha256} of the UTF-8 bytes of the `script` field the POST carries, built by
//             runner.ts's postedScript with POSTED_NONCE and the trailer of POSTED_RUN_ID, the two
//             parts every run makes new: the wrapper and its prelude (the read-only form, the result
//             cap, the schema checks the knowledge adds, the --file parameters) and the trailer, or
//             with --raw the script and its trailer; the dry run shows this text
//   files     every --file as {name, length, sha256}: its A4S.params name, its length in bytes and the
//             SHA-256 of its bytes as read (the parameter sent is decoded from those bytes), sorted by
//             name
//   flags     what the run does with its flags: write, allow (sorted, each rule once), force,
//             allowHeavy, allowProtected, rollback (after --write, --rollback and --no-rollback), raw,
//             timeoutMs (whole milliseconds), maxResult (the result cap in characters of JSON), scope
//             (the scope the analyzer judged for), reason and ticket (as the trailer carries them, a
//             waived ticket as "waived"; null when there is none)
//   instance  {host (lower case), user (the account it signs in with, trimmed, lower case),
//             instanceId (lower case; null unless known), protected, class (null: reserved until B-271)}
//   sysScope  the scope the POST carries (its sys_scope field)
//   versions  {cli, analyzer}: the CLI's and the analysis engine's versions; the run judges the script
//             again, so the hash binds what is sent, not the analyzer's rules
// Never in it: the profile's name, presentation and output flags, --dry-run, and the run's id and nonce
// (new for every run). Strings are compared by UTF-16 code unit, never by locale.
//
// inputHash(x) = H("input", x): the SHA-256, as 64 lower-case hex characters, of the UTF-8 bytes of
// "ai4snow/input/v1\n" + canon(x) (canon.ts; that "v1" is canon's, the record's own version is `v`).
// Known-answer vectors: test/input-hash.test.js.

import { createHash } from "node:crypto";
import { H } from "./canon.js";
import { InputError } from "./errors.js";
import type { Sha256Hex } from "./story/types.js";

/** input.v0's version: the record's `v`. */
export const INPUT_VERSION = 0;

/** The nonce and the run id of the posted form the hash binds: every run makes both new; the dry run shows these. */
export const POSTED_NONCE = "0".repeat(32);
export const POSTED_RUN_ID = "<run id>";

/** One `--file` as script-input.ts read it: its name, its length in bytes and the SHA-256 of its bytes. */
export interface InputFile {
  name: string;
  bytes: number;
  sha256: Sha256Hex;
}

/** What a run sends and where, as the CLI resolved it: what `inputRecord` turns into input.v0. */
export interface RunInput {
  /** The script text as sent: decoded from its one read. */
  script: string;
  /** The `script` field the POST carries, built with {@link POSTED_NONCE} and {@link POSTED_RUN_ID}. */
  posted: string;
  /** Every `--file`, in any order. */
  files: readonly InputFile[];
  flags: {
    write: boolean;
    /** The `--allow` rules, in any order. */
    allow: readonly string[];
    force: boolean;
    allowHeavy?: boolean | undefined;
    allowProtected: boolean;
    /** Whether the run records rollback, after `--write`, `--rollback` and `--no-rollback`. */
    rollback: boolean;
    raw: boolean;
    /** The run's deadline in milliseconds: `--timeout`, else the default. */
    timeoutMs: number;
    /** The result cap in characters of JSON: `--max-result`, else the default. */
    maxResult: number;
    /** The scope the analyzer judged for: `--scope`, else "global". */
    scope: string;
    /** `--reason` as the trailer carries it. */
    reason?: string | undefined;
    /** `--ticket` as the trailer carries it; "waived" when the profile's waiver stands in. */
    ticket?: string | undefined;
  };
  instance: {
    host: string;
    /** The account the profile signs in with (`SN_USER`). */
    user: string;
    /** The instance's instance_id, when the CLI knows it. */
    instanceId?: string | undefined;
    protected: boolean;
  };
  /** The scope the POST carries (`sys_scope`). */
  sysScope: string;
  versions: { cli: string; analyzer: string };
}

/** input.v0: the canonical record of a run's input. */
export interface InputRecord {
  v: typeof INPUT_VERSION;
  script: string;
  posted: { length: number; sha256: Sha256Hex };
  files: { name: string; length: number; sha256: Sha256Hex }[];
  flags: {
    write: boolean;
    allow: string[];
    force: boolean;
    allowHeavy: boolean;
    allowProtected: boolean;
    rollback: boolean;
    raw: boolean;
    timeoutMs: number;
    maxResult: number;
    scope: string;
    reason: string | null;
    ticket: string | null;
  };
  instance: { host: string; user: string; instanceId: string | null; protected: boolean; class: null };
  sysScope: string;
  versions: { cli: string; analyzer: string };
}

export interface InputHashApi {
  /** `H("input", x)` over the canonical form of a step's inputs; for a run, its input.v0 record. */
  inputHash(inputs: unknown): Sha256Hex;
  /** A run's input.v0 record: values sorted, the posted form and each `--file` by their bytes' hash, the class reserved. */
  inputRecord(run: RunInput): InputRecord;
}

export const inputHash: InputHashApi["inputHash"] = (inputs) => H("input", inputs);

const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export const inputRecord: InputHashApi["inputRecord"] = (run) => {
  const files = run.files.map((file) => ({ name: file.name, length: file.bytes, sha256: file.sha256 })).sort(byName);
  // A name given twice would leave the order to the caller: no canonical form.
  if (new Set(files.map((file) => file.name)).size !== files.length) throw new InputError("input.v0: a --file name is given twice");
  const posted = Buffer.from(run.posted, "utf8");
  const { flags, instance } = run;
  return {
    v: INPUT_VERSION,
    script: run.script,
    posted: { length: posted.length, sha256: createHash("sha256").update(posted).digest("hex") },
    files,
    flags: {
      write: flags.write,
      allow: [...new Set(flags.allow)].sort(),
      force: flags.force,
      allowHeavy: Boolean(flags.allowHeavy),
      allowProtected: flags.allowProtected,
      rollback: flags.rollback,
      raw: flags.raw,
      // --timeout takes fractions of a second; canon.v1 writes integers only.
      timeoutMs: Math.round(flags.timeoutMs),
      maxResult: flags.maxResult,
      scope: flags.scope,
      reason: flags.reason || null,
      ticket: flags.ticket || null,
    },
    instance: {
      host: instance.host.toLowerCase(),
      user: instance.user.trim().toLowerCase(),
      instanceId: instance.instanceId?.trim().toLowerCase() || null,
      protected: instance.protected,
      class: null,
    },
    sysScope: run.sysScope,
    versions: { cli: run.versions.cli, analyzer: run.versions.analyzer },
  };
};
