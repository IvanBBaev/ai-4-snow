/** What a masked value reads, everywhere (src/mask/). */
export const MARKER = "[REDACTED:secret]";
/** What a literal of a kept condition reads when it identifies a person (person-fields.ts, B-292). */
export const PERSON_MARKER = "[REDACTED:person]";
/** What an e-mail address and a phone number read in the script a journal line keeps (person-fields.ts, B-292). */
export const EMAIL_MARK = "<email>";
export const PHONE_MARK = "<phone>";
/** The note of a kept script that the masking changed (OD-31 C4, B-292): a journal line's `scriptNote`. */
export const SCRIPT_NOTE = "masked: not to be run verbatim";
