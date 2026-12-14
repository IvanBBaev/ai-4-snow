import { createHash } from "node:crypto";

const byName = (/** @type {{ name: string }} */ a, /** @type {{ name: string }} */ b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** @type {import("../../../src/input-hash.js").InputHashApi} */
export const fake = {
  inputHash: (inputs) => createHash("sha256").update(JSON.stringify(inputs)).digest("hex"),
  inputRecord: ({ script, posted, files, flags, instance, sysScope, versions }) => ({
    v: 0,
    script,
    posted: { length: Buffer.byteLength(posted), sha256: createHash("sha256").update(posted).digest("hex") },
    files: files.map((file) => ({ name: file.name, length: file.bytes, sha256: file.sha256 })).sort(byName),
    flags: {
      write: flags.write,
      allow: [...new Set(flags.allow)].sort(),
      force: flags.force,
      allowHeavy: Boolean(flags.allowHeavy),
      allowProtected: flags.allowProtected,
      rollback: flags.rollback,
      raw: flags.raw,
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
    sysScope,
    versions: { cli: versions.cli, analyzer: versions.analyzer },
  }),
};
