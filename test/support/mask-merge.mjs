// The readings that more than one of the merge's test files reads (FIX-246): test/mask-merge.test.js,
// test/mask-merge-groups.test.js and test/mask-merge-comparisons.test.js.
import { maskLogLine, maskScript, maskText } from "../../build/mask/index.js";
import { maskAsVersion14, maskAsVersion15, maskAsVersion16, maskAsVersion19, maskAsVersion24 } from "../../build/mask/text.js";

export const readNow = {
  "the journal's script": (text) => maskScript(text).value,
  "a condition": (text) => maskText(text),
  "a log line": (text) => maskLogLine(text).value,
};
export const readV14 = {
  "the journal's script": (text) => maskAsVersion14(text, "script"),
  "a condition": (text) => maskAsVersion14(text, "text"),
  "a log line": (text) => maskAsVersion14(text, "log"),
};
export const readV15 = {
  "the journal's script": (text) => maskAsVersion15(text, "script"),
  "a condition": (text) => maskAsVersion15(text, "text"),
  "a log line": (text) => maskAsVersion15(text, "log"),
};
export const readV16 = {
  "the journal's script": (text) => maskAsVersion16(text, "script"),
  "a condition": (text) => maskAsVersion16(text, "text"),
  "a log line": (text) => maskAsVersion16(text, "log"),
};
export const readV19 = {
  "the journal's script": (text) => maskAsVersion19(text, "script"),
  "a condition": (text) => maskAsVersion19(text, "text"),
  "a log line": (text) => maskAsVersion19(text, "log"),
};
export const readV24 = {
  "the journal's script": (text) => maskAsVersion24(text, "script"),
  "a condition": (text) => maskAsVersion24(text, "text"),
  "a log line": (text) => maskAsVersion24(text, "log"),
};
