// The StoryContext a verb gets from `main(argv, io, deps)`: a test verb in the called verb's row keeps its context (FIX-235).
import { VERBS } from "../../build/story/cli/index.js";
import { runCli } from "./cli.mjs";

const refuse = () => {
  throw new Error("a test verb that only keeps its context uses no seam");
};
const SEAM = {
  transport: { post: refuse },
  signer: { fingerprint: refuse, sign: refuse },
  person: { readSecret: refuse, readLine: refuse },
  clock: { now: refuse, sleep: refuse },
};

/** The test verb's answer is no document of the verb's own, so its schema is not checked. Runs `argv` (`story <verb> …`) through main with a complete seam and `seams`; returns the context its verb was given. */
export async function contextOf(argv, { env, seams = {} }) {
  const row = VERBS.find((entry) => entry.verb === argv[1]);
  const { load } = row;
  let context;
  row.load = async () => ({
    run: async (ctx) => {
      context = ctx;
      return {
        v: 1,
        command: `story ${row.verb}`,
        ok: true,
        story: ctx.storyId,
        next: "",
        await: { who: "none", command: null, why: "a test verb", until: null },
      };
    },
  });
  try {
    const out = await runCli(argv, { env, fetchImpl: refuse, seams: { ...seams, story: SEAM }, validate: false });
    if (out.exit !== 0) throw new Error(out.stdout);
    return context;
  } finally {
    row.load = load;
  }
}
