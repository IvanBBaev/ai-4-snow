import { output } from "./examples.js";

/** @type {import("../../../src/story/cli/index.js").StoryCliApi} */
export const fake = {
  runStory: async () => output,
  notBuiltEnvelope: (command, item, story) => ({
    v: 1,
    command,
    ok: false,
    ...(story === undefined ? {} : { story }),
    failure: "precondition",
    message: `not built yet: ${item} fills this module`,
    reason: "not-built",
    notBuilt: item,
    ran: "no",
    next: `${command} is not built yet (${item}): tell the user`,
    await: { who: "person", command: null, why: `not built yet: ${item} fills ${command}`, until: null },
  }),
  nextSection: ({ next, await: { who, command, why, until } }) =>
    `## Next\n\nnext: ${next}\nwho: ${who}\ncommand: ${command ?? "null"}\nwhy: ${why}\nuntil: ${until ?? "null"}\n`,
};
