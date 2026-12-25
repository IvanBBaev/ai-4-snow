import { isDeepStrictEqual } from "node:util";
import * as real from "../../../build/environments.js";
import { writeInstance } from "../../support/cli.mjs";
import { tempDir } from "../../support/tmp.mjs";
import { fake } from "../fakes/environments.js";
import { contract } from "../fakes/contract.js";

// The real module reads the profiles of this folder, never the user's: one, on a PDI host, that declares no role.
const env = { AI4SNOW_HOME: tempDir() };
writeInstance(env, "demo-instance", { host: "dev00000.service-now.com" });

const NONE = { kinds: [], requires: [] };
const answers = (api, role, expected, signals) => isDeepStrictEqual(api.kindsFor(role, signals), expected);

contract({
  module: "environments",
  item: "B-965",
  todo: false,
  real: { ...real, roleOf: (instance) => real.roleOf(instance, env) },
  fake,
  cases: {
    "an instance with no declared role has none": (api) => api.roleOf("no-such-instance") === null,
    "a PDI that declares no role is one": (api) => api.roleOf("demo-instance") === "pdi",
    "a PDI and dev add nothing to the frame": (api) => ["pdi", "dev"].every((role) => answers(api, role, { kinds: "frame", requires: [] })),
    "test allows data, with both requirements": (api) => answers(api, "test", { kinds: ["data"], requires: ["notifications-off", "authorisation-record"] }),
    "uat, staging, clone, no role and an unknown one allow none": (api) =>
      ["uat", "staging", "clone", null, undefined, "production", "constructor", "__proto__"].every((role) => answers(api, role, NONE)),
    "a production signal allows none": (api) => ["pdi", "dev", "test"].every((role) => answers(api, role, NONE, { production: true })),
  },
});
