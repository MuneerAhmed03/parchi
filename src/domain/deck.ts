import { config } from "../config";
import { randomInt } from "node:crypto";
import type { Card as Chit } from "./room";

export default class Deck {
  createDeck(titles: string[]): Chit[] {
    const deck: Chit[] = [];
    titles.forEach((title) => {
      for (let i = 0; i < config.game.cardsPerTitle; i++) {
        deck.push({ title, id: `${title}-${i}` });
      }
    });
    return deck;
  }

  shuffleDeck(deck: Chit[]) {
    for (let i = deck.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
  }

  dealHands(deck: Chit[], players: number) {
    const hands: Chit[][] = [];
    for (let i = 0; i < players; i++) {
      hands.push(deck.splice(0, config.game.cardsPerHand));
    }
    return hands;
  }

  verifyWin(hand: Chit[]): boolean {
    return (
      hand.length === config.game.cardsPerHand &&
      hand.every((chit) => chit.title === hand[0].title)
    );
  }
}
