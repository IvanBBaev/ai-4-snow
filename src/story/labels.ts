// GRC's labels, exact text, as docs/story/story-v1.md (§12) holds them: one string each, shared by
// the card (B-912) and the report (B-955); test/story/card.test.js pins them to the spec.

/** The card's footer and the report's: what a local approval signature shows and what it does not (OD-53 I4-U9). */
export const SIGNATURE_LABEL =
  "Local approval signature: shows that the holder of this workstation's approval key approved this card's hash at this time. It does not prove a person's identity to a third party, it is not an electronic signature under any regulation, and it is not an independent review.";
