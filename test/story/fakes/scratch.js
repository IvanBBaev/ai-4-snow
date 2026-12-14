/** @type {import("../../../src/scratch.js").ScratchApi} */
export const fake = {
  scratch: async (cwd, story) => ({
    v: 1,
    command: "scratch",
    ok: true,
    path: `${cwd}/.ai4snow`,
    ...(story ? { story } : {}),
    files: [],
    reserved: { file: null },
  }),
};
