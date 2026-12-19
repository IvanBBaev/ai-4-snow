import { test } from "node:test";
import { registerBodies } from "./support/never-body.mjs";

registerBodies(test, 4);
