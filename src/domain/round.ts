import Deck from "./deck";
import {
  Room,
  Seat,
  isComputer,
  isReserved,
  betweenRounds,
  humans,
  humansReady,
  fillComputers,
  hostSeat,
  phase,
  text,
} from "./room";
import { config } from "../config";
import { GameError } from "./errors";

const deck = new Deck();
const computerTitles = [
  "Chai",
  "Dosa",
  "Mango",
  "Kite",
  "Monsoon",
  "Jalebi",
  "Lassi",
  "Pencil",
];
export type Action =
  | { type: "submit_title"; title: string }
  | { type: "play_card"; cardId: string }
  | { type: "claim_win" }
  | { type: "start_round" }
  | { type: "rematch"; ready: boolean };
export type Command = Action & { round: number; version: number };
const normalized = (title: string) => title.normalize("NFKC").toLowerCase();

function humanTitles(room: Room) {
  return new Set(
    humans(room).flatMap(({ title }) =>
      title === null ? [] : [normalized(title)],
    ),
  );
}

function deal(room: Room) {
  fillComputers(room);
  const used = humanTitles(room);
  const titles = computerTitles.filter((title) => !used.has(normalized(title)));
  room.players.filter(isComputer).forEach((seat, index) => {
    seat.title = titles[index];
    seat.target = null;
  });
  const cards = deck.createDeck(room.players.map((player) => player.title!));
  deck.shuffleDeck(cards);
  const hands = deck.dealHands(cards, config.game.players);
  room.players.forEach((player, index) => {
    player.hand = hands[index];
    player.rematch = false;
  });
  room.turn = 0;
  room.winner = null;
  room.computerTasks = [];
  delete room.result;
  delete room.lastPass;
  room.round++;
}
export function startIfReady(room: Room) {
  if (
    room.round === 0 &&
    room.players.length === config.game.players &&
    humansReady(room)
  )
    deal(room);
}
function requirePlaying(room: Room) {
  if (phase(room) !== "playing")
    throw new GameError("GAME_NOT_PLAYING", "Game is not in progress");
}
function submitTitle(room: Room, seat: Seat, title: string) {
  if (!betweenRounds(room) || seat.title !== null)
    throw new GameError("TITLE_SUBMITTED", "Title already submitted");
  const value = text(title, "Title");
  if (humanTitles(room).has(normalized(value)))
    throw new GameError("TITLE_TAKEN", "Title taken. Choose another");
  seat.title = value;
  startIfReady(room);
}
function startNow(room: Room, seat: Seat) {
  if (hostSeat(room) !== seat)
    throw new GameError("HOST_REQUIRED", "Only the host can start the round");
  if (room.round > 0)
    throw new GameError("ROUND_IN_PROGRESS", "Round is already in progress");
  if (!humansReady(room))
    throw new GameError(
      "PLAYERS_NOT_READY",
      "Wait for everyone to connect and write their slip",
    );
  deal(room);
}
function vote(room: Room, seat: Seat, ready: boolean) {
  if (room.winner === null)
    throw new GameError("ROUND_IN_PROGRESS", "Round is still in progress");
  if (seat.title === null)
    throw new GameError("PLAYERS_NOT_READY", "Choose your slip before voting");
  seat.rematch = ready;
  if (humansReady(room) && humans(room).every((player) => player.rematch))
    deal(room);
}
function claim(room: Room, seat: Seat, index: number) {
  requirePlaying(room);
  if (!deck.verifyWin(seat.hand))
    throw new GameError("INVALID_HAND", "You need four matching cards");
  room.winner = seat.name;
  seat.wins = (seat.wins ?? 0) + 1;
  room.result = { seat: index, title: seat.hand[0].title };
}
function pass(room: Room, seat: Seat, index: number, cardId: string) {
  requirePlaying(room);
  if (index !== room.turn)
    throw new GameError("NOT_YOUR_TURN", "Not your turn");
  const cardIndex = seat.hand.findIndex((card) => card.id === cardId);
  if (cardIndex < 0)
    throw new GameError("CARD_NOT_OWNED", "Select a card from your hand");
  room.turn = (index + 1) % config.game.players;
  room.lastPass = { version: room.version + 1, from: index, to: room.turn };
  room.players[room.turn].hand.push(seat.hand.splice(cardIndex, 1)[0]);
}

// Title submissions and votes can arrive concurrently within the same round.
function acceptsVersion(room: Room, command: Command) {
  const concurrent =
    command.type === "submit_title" || command.type === "rematch";
  return (
    command.round === room.round &&
    (concurrent
      ? command.version <= room.version
      : command.version === room.version)
  );
}

function applyCommand(room: Room, seat: Seat, index: number, command: Command) {
  switch (command.type) {
    case "submit_title":
      return submitTitle(room, seat, command.title);
    case "start_round":
      return startNow(room, seat);
    case "rematch":
      return vote(room, seat, command.ready);
    case "claim_win":
      return claim(room, seat, index);
    case "play_card":
      return pass(room, seat, index, command.cardId);
    default:
      throw new GameError("UNKNOWN_COMMAND", "Unknown command");
  }
}

// Both authenticated humans and the trusted scheduler use the same game rules.
export function actForSeat(room: Room, index: number, command: Command) {
  const seat = room.players[index];
  if (!seat) throw new GameError("SESSION_EXPIRED", "Session expired");
  if (!acceptsVersion(room, command))
    throw new GameError("STALE_VERSION", "Game changed. Please try again");
  applyCommand(room, seat, index, command);
  room.version++;
}

export function act(room: Room, connection: string, command: Command) {
  const index = room.players.findIndex(
    (seat) => isReserved(seat) && seat.connection === connection,
  );
  actForSeat(room, index, command);
}
