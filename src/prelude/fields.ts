import type { PreludeSlot } from "./types.js";

/** The schema assertion of `before()` (B-613, B-253): tables and fields the knowledge could not confirm. */
export const slot: PreludeSlot = ({ schema }) =>
  schema && Object.keys(schema).length
    ? {
        before: [
          "var missingNames = missingSchema(P.schema);",
          "if (missingNames.length) { refuse('schema', '{\"message\":' + q(schemaError(missingNames, ' (checked before the first line of the script, so none of it ran)').message) + ',\"missing\":' + strings(missingNames) + '}'); }",
        ],
      }
    : {};
