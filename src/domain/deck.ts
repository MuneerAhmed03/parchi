import { config } from "../config";
import { randomInt } from "node:crypto";
import type { Card as Chit } from "./room";

export default class Deck {
  createDeck(titles: string[]): Chit[] {
    return titles.flatMap((title) =>
      Array.from({ length: config.game.cardsPerTitle }, (_, index) => ({
        title,
        id: `${title}-${index}`,
      })),
    );
  }

  shuffleDeck(deck: Chit[]) {
    for (let i = deck.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
  }

  dealHands(deck: Chit[], players: number) {
    return Array.from({ length: players }, () =>
      deck.splice(0, config.game.cardsPerHand),
    );
  }

  verifyWin(hand: readonly Chit[]): boolean {
    return (
      hand.length === config.game.cardsPerHand &&
      hand.every((chit) => chit.title === hand[0].title)
    );
  }
}
