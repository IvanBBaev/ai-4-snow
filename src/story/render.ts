// Renders a card as plain text for the person's terminal (B-902 stub; B-912 fills it).
import { notBuilt } from "./types.js";
import type { Card } from "./card.js";

export interface RenderApi {
  /** The text the person reads before signing; terminal control bytes stripped. */
  render(card: Card): string;
}

export const render: RenderApi["render"] = () => notBuilt("B-912");
