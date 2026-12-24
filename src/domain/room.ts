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

export type Card = { id: string; title: string };
export type Seat = {
  id: string;
  name: string;
  secret: string;
  connection: string | null;
  deadline: number;
  title: string | null;
  hand: Card[];
  wins: number;
  rematch: boolean;
};
export type Room = {
  id: string;
  version: number;
  round: number;
  players: Seat[];
  turn: number;
  winner: string | null;
  result?: { seat: number; title: string };
  lastPass?: { version: number; from: number; to: number };
};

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

export function newRoom(id: string): Room {
  return { id, version: 0, round: 0, players: [], turn: 0, winner: null };
}

export function hasReservations(room: Room) {
  return room.players.some((player) => !!player.secret);
}

export function phase(room: Room) {
  if (!room.round) return "lobby";
  if (room.winner) return "finished";
  return room.players.every((player) => player.connection)
    ? "playing"
    : "paused";
}

export function expireSeats(room: Room, now: number) {
  for (const player of room.players) {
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
  }
  if (!room.round)
    room.players = room.players.filter((player) => player.secret);
}

export function admit(room: Room, name: string, token: string, now: number) {
  const vacant = room.players.findIndex((player) => !player.secret);
  if (vacant < 0 && room.players.length >= config.game.players)
    throw new GameError("ROOM_FULL", "Room is full");
  const previous = room.players[vacant];
  const seat: Seat = {
    id: randomUUID(),
    name: text(name, "Name"),
    secret: digest(token),
    connection: null,
    deadline: now + config.connection.resumeGraceMs,
    title: previous?.title ?? null,
    hand: previous?.hand ?? [],
    wins: 0,
    rematch: false,
  };
  if (previous) room.players[vacant] = seat;
  else room.players.push(seat);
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
  const seat = room.players.find((player) => player.secret === secret);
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
  const seat = room.players.find((player) => player.connection === connection);
  if (!seat) return;
  seat.connection = null;
  seat.rematch = false;
  seat.deadline = leave ? now : now + config.connection.resumeGraceMs;
  room.version++;
  expireSeats(room, now);
}
