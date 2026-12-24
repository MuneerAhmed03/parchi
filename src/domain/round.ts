import Deck from "./deck";
import { Room, phase, text } from "./room";
import { config } from "../config";
import { GameError } from "./errors";

const deck = new Deck();
export type Action =
  | { type: "submit_title"; title: string }
  | { type: "play_card"; cardId: string }
  | { type: "claim_win" }
  | { type: "rematch"; ready: boolean };
export type Command = Action & { round: number; version: number };

function deal(room: Room) {
  const cards = deck.createDeck(room.players.map((player) => player.title!));
  deck.shuffleDeck(cards);
  const hands = deck.dealHands(cards, config.game.players);
  room.players.forEach((player, index) => {
    player.hand = hands[index];
    player.rematch = false;
  });
  room.turn = 0;
  room.winner = null;
  delete room.result;
  delete room.lastPass;
  room.round++;
}

export function startIfReady(room: Room) {
  if (
    !room.round &&
    room.players.length === config.game.players &&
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
  if (!seat) throw new GameError("SESSION_EXPIRED", "Session expired");
  if (
    command.round !== room.round ||
    command.version > room.version ||
    (command.type !== "submit_title" &&
      command.type !== "rematch" &&
      command.version !== room.version)
  ) {
    throw new GameError("STALE_VERSION", "Game changed. Please try again");
  }
  if (command.type === "submit_title") {
    if (room.round || seat.title)
      throw new GameError("TITLE_SUBMITTED", "Title already submitted");
    const title = text(command.title, "Title");
    if (
      room.players.some(
        (player) => player.title?.toLowerCase() === title.toLowerCase(),
      )
    ) {
      throw new GameError("TITLE_TAKEN", "Title taken. Choose another");
    }
    seat.title = title;
    startIfReady(room);
  } else if (command.type === "rematch") {
    if (!room.winner)
      throw new GameError("ROUND_IN_PROGRESS", "Round is still in progress");
    seat.rematch = command.ready;
    if (room.players.every((player) => player.connection && player.rematch))
      deal(room);
  } else {
    if (phase(room) !== "playing")
      throw new GameError("GAME_NOT_PLAYING", "Game is not in progress");
    if (command.type === "claim_win") {
      if (!deck.verifyWin(seat.hand))
        throw new GameError("INVALID_HAND", "You need four matching cards");
      room.winner = seat.name;
      seat.wins = (seat.wins ?? 0) + 1;
      room.result = { seat: index, title: seat.hand[0].title };
    } else if (command.type === "play_card") {
      if (index !== room.turn)
        throw new GameError("NOT_YOUR_TURN", "Not your turn");
      const cardIndex = seat.hand.findIndex(
        (card) => card.id === command.cardId,
      );
      if (cardIndex < 0)
        throw new GameError("CARD_NOT_OWNED", "Select a card from your hand");
      room.turn = (index + 1) % config.game.players;
      room.lastPass = { version: room.version + 1, from: index, to: room.turn };
      room.players[room.turn].hand.push(seat.hand.splice(cardIndex, 1)[0]);
    } else throw new GameError("UNKNOWN_COMMAND", "Unknown command");
  }
  room.version++;
}
