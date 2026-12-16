// Renders a card as plain text for the person's terminal (B-912; OD-47 Q4: B-937 shares it): the
// card's code line, its lines, which hold every instance or agent string escaped, and GRC's
// signature label. `story approve` re-renders the stored card through it.
import type { Card } from "./card.js";
import { text } from "./card.js";

export interface RenderApi {
  /** The text the person reads before signing; terminal control bytes escaped. */
  render(card: Card): string;
}

export const render: RenderApi["render"] = (card) => text(card);
