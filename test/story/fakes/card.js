import { card } from "./examples.js";

/** @type {import("../../../src/story/card.js").CardApi} */
export const fake = {
  check: () => {},
  build: (input) => ({ ...card, story: input.story, step: input.step, operations: input.changeSet.ops.length }),
  cardHash: () => "a".repeat(64),
  code: () => "AAAAAA",
  text: (doc) => doc.lines.map((line) => `${line}\n`).join(""),
  markdown: (doc) => `\`\`\`\n${doc.lines.join("\n")}\n\`\`\`\n`,
  view: (doc) => ({
    card: "a".repeat(64),
    code: "AAAAAA",
    step: doc.step,
    kind: doc.kind,
    operations: doc.operations,
    dependsOn: doc.dependsOn,
    records: [],
    lines: doc.lines.length,
    bytes: 0,
    untrusted: ["records"],
  }),
};
