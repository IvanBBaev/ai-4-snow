// `doctor` (B-405): checks the local setup and prints one `{check, status, detail, hint}` per
// finding. Offline by default: only `--online -i <name>` signs in (a probe, through the CLI's
// usual protected confirmation). It reads, never writes, and never prints a secret: no password,
// no proxy credentials, no NODE_OPTIONS values, and the OpenSSL variables and SSLKEYLOGFILE by
// name only. Exit 0 without a `fail`, else 64.
// One module per check in doctor/, and their order in doctor/index.ts; this file is what other modules import.

export { runDoctor } from "./doctor/index.js";
export { fileErrorCode, type CheckStatus, type DoctorCheck, type DoctorInputs, type DoctorOutput, type DoctorProbeStop } from "./doctor/check.js";
export { nodeCheck } from "./doctor/node.js";
export { nodeOptionsCheck } from "./doctor/node-options.js";
export { foldersCheck } from "./doctor/folders.js";
export { layoutCheck } from "./doctor/layout.js";
export { permissionsCheck } from "./doctor/permissions.js";
export { keysCheck } from "./doctor/keys.js";
export { approvalKeyCheck } from "./doctor/approval-key.js";
export { tlsCheck } from "./doctor/tls.js";
export { opensslStoreIsDefault, type CaCheckOptions, caCheck } from "./doctor/ca.js";
export { proxyCheck } from "./doctor/proxy.js";
export { transportCheck } from "./doctor/transport.js";
export { shadowingCheck } from "./doctor/shadowing.js";
export { skillChecks } from "./doctor/skill.js";
export { defaultCheck } from "./doctor/default.js";
export { profileCheck } from "./doctor/profile.js";
export { policyCheck } from "./doctor/policy.js";
