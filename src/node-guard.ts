// The Node version floor, checked by bin.ts before anything else is loaded.
// Keep this file free of syntax newer than ES2018 (no ?. or ??): it has to parse
// on the old Node versions it reports on.

export const MIN_NODE = "22.13.0";

export interface VersionFailure {
  v: 1;
  command: "bin";
  ok: false;
  failure: "usage";
  message: string;
}

function parts(version: string): number[] {
  return version
    .replace(/^v/, "")
    .split(/[.-]/)
    .slice(0, 3)
    .map((n) => Number.parseInt(n, 10) || 0);
}

/** Returns the exit-64 envelope when `version` is below MIN_NODE, else undefined. */
export function checkNodeVersion(version: string): VersionFailure | undefined {
  const have = parts(version);
  const need = parts(MIN_NODE);
  for (let i = 0; i < need.length; i++) {
    const a = have[i] || 0;
    const b = need[i] || 0;
    if (a > b) return undefined;
    if (a < b) {
      return {
        v: 1,
        command: "bin",
        ok: false,
        failure: "usage",
        message: `ai-4-snow needs Node ${MIN_NODE} or newer; this is Node ${version}. Install a current Node LTS and retry.`,
      };
    }
  }
  return undefined;
}
