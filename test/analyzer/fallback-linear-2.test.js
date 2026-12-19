import { test } from "node:test";
import { registerScans } from "../support/fallback-shapes.mjs";

registerScans(test, 2);
