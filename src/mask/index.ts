// The masking (B-250, B-240): a leaf that imports nothing from the rest of src/. The rules are in
// text.ts (URLs, conditions, log lines, results), code.ts (code), broken.ts (text whose structure is
// broken), person.ts (a person's free text: a reason, a ticket, a waiver), connection.ts and names.ts;
// the patterns and the versions in masking.json.

import { maskSource } from "./code.js";
import { MARKER } from "./marker.js";
import { maskPlain, maskText, maskUrl, type MaskContext } from "./text.js";

export { maskSource, maskSourceLines, type MaskedSource, type SourceContext, type SourceLevel } from "./code.js";
export { MARKER } from "./marker.js";
export { maskPersonText } from "./person.js";
export {
  isCredentialKey,
  isSecretName,
  MASK_VERSION,
  MASK_VERSIONS,
  maskLogLine,
  maskResultString,
  maskScript,
  maskText,
  maskUrl,
  type MaskContext,
  type MaskingVersion,
} from "./text.js";

/**
 * What a stored column holds, which says how it is masked (B-240). `text`: free text (a UI action's
 * condition, a join clause, a default value). `query`: an encoded query. `url`: an endpoint. `code`: a
 * script (maskSource; one that does not parse is stored as a marker only). `id`, `name`, `flag`,
 * `number`, `date`: a value that is no free text, where only a credential by its own shape is masked.
 */
export type MaskRule = "id" | "name" | "flag" | "number" | "date" | "text" | "query" | "url" | "code";

/** A stored value of the knowledge masked by its column's kind, until it masks to itself. */
export function maskColumn(rule: MaskRule, value: string, context: MaskContext = {}): string {
  switch (rule) {
    case "url":
      return maskUrl(value, context);
    case "text":
    case "query":
      return maskText(value, rule, context);
    case "code": {
      const masked = maskSource(value, context);
      return masked.ok ? masked.value : MARKER;
    }
    default:
      return maskPlain(value, context);
  }
}
