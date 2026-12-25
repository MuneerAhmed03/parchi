import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { config } from "../config";
import { GameError } from "./errors";

export const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export const issueToken = () => randomBytes(32).toString("hex");
export const roomCode = () =>
  randomInt(36 ** 5)
    .toString(36)
    .padStart(5, "0")
    .toUpperCase();
export type RoomMode = "friends" | "solo";
export type Card = { id: string; title: string };
type SeatBase = {
  id: string;
  name: string;
  title: string | null;
  hand: Card[];
  wins: number;
  rematch: boolean;
};
// Missing kind is a human seat from an existing v2 room.
export type HumanSeat = SeatBase & {
  kind?: "human";
  secret: string;
  connection: string | null;
  deadline: number;
};
export type ComputerSeat = SeatBase & {
  kind: "computer";
  target: string | null;
  secret?: never;
  connection?: never;
  deadline?: never;
};
export type Seat = HumanSeat | ComputerSeat;
export type ComputerTask = {
  id: string;
  seatId: string;
  round: number;
  dueAt: number;
  signature: string;
  action: { type: "claim_win" } | { type: "play_card"; cardId: string };
};
export type Room = {
  id: string;
  version: number;
  round: number;
  players: Seat[];
  turn: number;
  winner: string | null;
  mode?: RoomMode;
  hostSeatId?: string;
  computerTasks?: ComputerTask[];
  result?: { seat: number; title: string };
  lastPass?: { version: number; from: number; to: number };
};
export const isHuman = (seat: Seat): seat is HumanSeat =>
  seat.kind !== "computer";
export const humans = (room: Room) =>
  room.players.filter(isHuman).filter((seat) => !!seat.secret);
export const available = (seat: Seat) =>
  !isHuman(seat) || !!(seat.secret && seat.connection);
export const hasReservations = (room: Room) => humans(room).length > 0;
export const hostSeat = (room: Room) =>
  humans(room).find((seat) => seat.id === room.hostSeatId) ?? humans(room)[0];
export const humansReady = (room: Room) =>
  humans(room).length > 0 &&
  humans(room).every((seat) => seat.connection && seat.title);
export const canStartNow = (room: Room) =>
  !room.round && humansReady(room) && humans(room).length < config.game.players;

export function text(value: unknown, label: string) {
  if (typeof value !== "string" || /[\x00-\x1f\x7f]/.test(value))
    throw new GameError("INVALID_TEXT", `Invalid ${label}`);
  const normalized = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!normalized || normalized.length > config.game.maxTextLength)
    throw new GameError(
      "INVALID_TEXT",
      `${label} must be 1–${config.game.maxTextLength} characters`,
    );
  return normalized;
}
export function roomMode(value: unknown): RoomMode {
  if (value === undefined) return "friends";
  if (value !== "friends" && value !== "solo")
    throw new GameError("INVALID_REQUEST", "Invalid room mode");
  return value;
}
export function newRoom(id: string, mode: RoomMode = "friends"): Room {
  return { id, mode, version: 0, round: 0, players: [], turn: 0, winner: null };
}
export function phase(room: Room) {
  if (!room.round) return "lobby";
  if (room.winner) return "finished";
  return hasReservations(room) &&
    room.players.length === config.game.players &&
    room.players.every(available)
    ? "playing"
    : "paused";
}
export function expireSeats(room: Room, now: number) {
  room.players.filter(isHuman).forEach((player) => {
    if (player.connection && player.deadline <= now) {
      player.rematch = false;
      player.connection = null;
      player.deadline += config.connection.resumeGraceMs;
      room.version++;
    }
    if (player.secret && player.deadline <= now) {
      player.secret = "";
      room.version++;
    }
  });
  if (!room.round)
    room.players = room.players.filter(
      (seat) => !isHuman(seat) || !!seat.secret,
    );
  room.hostSeatId = hostSeat(room)?.id;
}
export function fillComputers(room: Room) {
  const names = ["Cat", "Frog", "Panda", "Bunny"];
  for (let index = 0; index < config.game.players; index++) {
    const previous = room.players[index];
    if (previous && (!isHuman(previous) || previous.secret)) continue;
    room.players[index] = {
      id: randomUUID(),
      kind: "computer",
      name: names[index],
      title: null,
      hand: [],
      wins: 0,
      rematch: false,
      target: null,
    };
  }
}
export function admit(room: Room, name: string, token: string, now: number) {
  if (room.mode === "solo" && hasReservations(room))
    throw new GameError(
      "SOLO_ROOM",
      "This is a solo game. Create a friends room to play together.",
    );
  const vacant = room.players.findIndex(
    (seat) => isHuman(seat) && !seat.secret,
  );
  const replaceable =
    !room.round || room.winner
      ? room.players.findIndex((seat) => !isHuman(seat))
      : -1;
  const index = vacant >= 0 ? vacant : replaceable;
  if (index < 0 && room.players.length >= config.game.players) {
    if (room.players.some((seat) => !isHuman(seat)))
      throw new GameError(
        "ROUND_IN_PROGRESS",
        "Round in progress. Try joining after this round.",
      );
    throw new GameError("ROOM_FULL", "Room is full");
  }
  const previous = room.players[index];
  const seat: HumanSeat = {
    id: randomUUID(),
    kind: "human",
    name: text(name, "Name"),
    secret: digest(token),
    connection: null,
    deadline: now + config.connection.resumeGraceMs,
    title: previous && isHuman(previous) ? previous.title : null,
    hand: previous?.hand ?? [],
    wins: 0,
    rematch: false,
  };
  if (previous) room.players[index] = seat;
  else room.players.push(seat);
  room.hostSeatId = hostSeat(room)?.id;
  room.version++;
  return seat;
}
export function attach(
  room: Room,
  token: string,
  connection: string,
  now: number,
) {
  const secret = digest(token);
  const seat = humans(room).find((player) => player.secret === secret);
  if (!seat || seat.deadline <= now)
    throw new GameError("SESSION_EXPIRED", "Session expired");
  seat.connection = connection;
  seat.deadline = now + config.connection.leaseMs;
  room.version++;
  return seat;
}
export function detach(
  room: Room,
  connection: string,
  now: number,
  leave = false,
) {
  const seat = humans(room).find((player) => player.connection === connection);
  if (!seat) return;
  seat.connection = null;
  seat.rematch = false;
  seat.deadline = leave ? now : now + config.connection.resumeGraceMs;
  room.version++;
  expireSeats(room, now);
}
