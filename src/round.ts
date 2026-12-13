import Deck from "./deck";
import { Room, phase, text } from "./room";
import { GameError } from "./utils/GameError";

const deck = new Deck();
export type Action =
  | { type: "submit_title"; title: string }
  | { type: "play_card"; cardId: string }
  | { type: "claim_win" | "restart" };
export type Command = Action & { round: number; version: number };

function deal(room: Room) {
  const cards = deck.createDeck(room.players.map((player) => player.title!));
  deck.shuffleDeck(cards);
  const hands = deck.dealHands(cards, 4);
  room.players.forEach((player, index) => {
    player.hand = hands[index];
  });
  room.turn = 0;
  room.winner = null;
  room.round++;
}

export function startIfReady(room: Room) {
  if (
    !room.round &&
    room.players.length === 4 &&
    room.players.every((player) => player.title && player.connection)
  ) {
    deal(room);
  }
}

export function act(room: Room, connection: string, command: Command) {
  const index = room.players.findIndex(
    (player) => player.connection === connection,
  );
  const seat = room.players[index];
  if (!seat) throw new GameError("Session expired");
  if (
    command.round !== room.round ||
    (command.type !== "submit_title" && command.version !== room.version)
  ) {
    throw new GameError("Game changed. Please try again");
  }
  if (command.type === "submit_title") {
    if (room.round || seat.title)
      throw new GameError("Title already submitted");
    const title = text(command.title, "Title");
    if (
      room.players.some(
        (player) => player.title?.toLowerCase() === title.toLowerCase(),
      )
    ) {
      throw new GameError("Title taken. Choose another");
    }
    seat.title = title;
    startIfReady(room);
  } else if (command.type === "restart") {
    if (
      !room.winner ||
      index !== 0 ||
      !room.players.every((player) => player.connection)
    ) {
      throw new GameError(
        "Only the host can restart a finished game with all players connected",
      );
    }
    deal(room);
  } else {
    if (phase(room) !== "playing")
      throw new GameError("Game is not in progress");
    if (command.type === "claim_win") {
      if (!deck.verifyWin(seat.hand))
        throw new GameError("You need four matching cards");
      room.winner = seat.name;
    } else if (command.type === "play_card") {
      if (index !== room.turn) throw new GameError("Not your turn");
      const cardIndex = seat.hand.findIndex(
        (card) => card.id === command.cardId,
      );
      if (cardIndex < 0) throw new GameError("Select a card from your hand");
      room.turn = (index + 1) % 4;
      room.players[room.turn].hand.push(seat.hand.splice(cardIndex, 1)[0]);
    } else throw new GameError("Unknown command");
  }
  room.version++;
}
