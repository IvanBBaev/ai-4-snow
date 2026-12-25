// Groups repeated findings for output (reviews/07 §2.2). Pure: no I/O.
//
// Rules emit one finding per occurrence, and the policy runs on those. For the agent,
// occurrences with the same rule, action, resolve and message (for ES-LEVEL: the same feature)
// become one entry at the first occurrence, with every line in `lines` and every edit. A finding no
// flag lifts (`resolve: "none"`) stays apart from an approvable one of its rule (FIX-159), and so
// do two of different tables, which each need their own `--allow` (B-260).

import type { Finding } from "./types.js";

export function groupFindings(findings: readonly Finding[]): Finding[] {
  const groups = new Map<string, { finding: Finding; count: number; lines: number[] }>();
  for (const finding of findings) {
    const key = `${finding.rule}\u0000${finding.action}\u0000${finding.resolve}\u0000${finding.message}\u0000${finding.unlock ?? ""}\u0000${finding.table ?? ""}`;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, {
        finding: { ...finding, ...(finding.edits ? { edits: [...finding.edits] } : {}) },
        count: 1,
        lines: [...(finding.lines ?? [finding.line])],
      });
      continue;
    }
    group.count++;
    for (const line of finding.lines ?? [finding.line]) if (!group.lines.includes(line)) group.lines.push(line);
    if (finding.edits) group.finding.edits = [...(group.finding.edits ?? []), ...finding.edits];
  }
  return [...groups.values()].map(({ finding, count, lines }) =>
    count > 1 || lines.length > 1 ? { ...finding, lines: lines.sort((a, b) => a - b) } : finding,
  );
}
