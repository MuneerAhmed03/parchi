import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { GameError } from "./utils/GameError";

export const grace = 60_000;
export const lease = 35_000;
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
    throw new GameError(`Invalid ${label}`);
  const normalized = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!normalized || normalized.length > 32)
    throw new GameError(`${label} must be 1–32 characters`);
  return normalized;
}

export function newRoom(id: string): Room {
  return { id, version: 0, round: 0, players: [], turn: 0, winner: null };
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
      player.deadline += grace;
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
  if (vacant < 0 && room.players.length >= 4)
    throw new GameError("Room is full");
  const previous = room.players[vacant];
  const seat: Seat = {
    id: randomUUID(),
    name: text(name, "Name"),
    secret: digest(token),
    connection: null,
    deadline: now + grace,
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
  if (!seat || seat.deadline <= now) throw new GameError("Session expired");
  seat.connection = connection;
  seat.deadline = now + lease;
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
  seat.deadline = leave ? now : now + grace;
  room.version++;
  expireSeats(room, now);
}

export function view(room: Room, seat: Seat) {
  return {
    roomId: room.id,
    version: room.version,
    round: room.round,
    phase: phase(room),
    currentPlayerIndex: room.turn,
    winner: room.winner,
    result: room.result,
    lastPass: room.lastPass,
    playerIndex: room.players.indexOf(seat),
    hand: seat.hand,
    players: room.players.map((player) => ({
      id: player.id,
      name: player.name,
      isConnected: !!player.connection,
      vacant: !player.secret,
      wins: player.wins ?? 0,
      rematch: !!player.rematch,
      title: room.round ? null : player.title,
    })),
  };
}
