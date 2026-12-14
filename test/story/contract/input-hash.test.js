import * as real from "../../../build/input-hash.js";
import { fake } from "../fakes/input-hash.js";
import { contract } from "../fakes/contract.js";

const sha = (/** @type {string} */ c) => c.repeat(64);
const run = {
  script: "return 1;",
  posted: "(function () { /* the wrapper around return 1; */ })();\n// ai-4-snow 0.1.0 run <run id>",
  files: [
    { name: "rows", bytes: 3, sha256: sha("a") },
    { name: "map", bytes: 5, sha256: sha("b") },
  ],
  flags: {
    write: true,
    allow: ["WRITE-PROPERTY", "EXEC-DYNAMIC"],
    force: false,
    allowProtected: false,
    rollback: true,
    raw: false,
    timeoutMs: 110000,
    maxResult: 1048576,
    scope: "global",
    reason: "the user asked",
  },
  instance: { host: "example.service-now.com", user: "acme.ai", protected: false },
  sysScope: "global",
  versions: { cli: "0.1.0", analyzer: "0.1.0" },
};
const reordered = { ...run, files: [...run.files].reverse(), flags: { ...run.flags, allow: [...run.flags.allow].reverse() } };
const hashOf = (/** @type {any} */ api, /** @type {any} */ input) => api.inputHash(api.inputRecord(input));

contract({
  module: "input-hash",
  item: "B-017",
  real,
  fake,
  cases: {
    "equal inputs hash equal, different inputs differ": (api) =>
      api.inputHash({ a: 1 }) === api.inputHash({ a: 1 }) && api.inputHash({ a: 1 }) !== api.inputHash({ a: 2 }),
    "a hash is 64 lower-case hex characters": (api) => /^[0-9a-f]{64}$/.test(hashOf(api, run)),
    "reordered --file and --allow values give one hash": (api) => hashOf(api, run) === hashOf(api, reordered),
    "the posted form, a file's bytes, a file's name, a flag, the host, the account and the instance id each change the hash": (api) =>
      new Set([
        hashOf(api, run),
        hashOf(api, { ...run, posted: `${run.posted} ` }),
        hashOf(api, { ...run, files: [{ ...run.files[0], sha256: sha("c") }, run.files[1]] }),
        hashOf(api, { ...run, files: [{ ...run.files[0], name: "rows2" }, run.files[1]] }),
        hashOf(api, { ...run, flags: { ...run.flags, force: true } }),
        hashOf(api, { ...run, instance: { ...run.instance, host: "example2.service-now.com" } }),
        hashOf(api, { ...run, instance: { ...run.instance, user: "acme.reader" } }),
        hashOf(api, { ...run, instance: { ...run.instance, instanceId: "0123456789abcdef0123456789abcdef" } }),
      ]).size === 8,
    "the record is input.v0, with the class reserved": (api) => api.inputRecord(run).v === 0 && api.inputRecord(run).instance.class === null,
  },
});
