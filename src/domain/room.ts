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
export const isComputer = (seat: Seat): seat is ComputerSeat =>
  seat.kind === "computer";
export const isVacant = (seat: Seat) => isHuman(seat) && seat.secret === "";
export const isReserved = (seat: Seat): seat is HumanSeat =>
  isHuman(seat) && seat.secret !== "";
export const humans = (room: Room) => room.players.filter(isReserved);
export const hasReservations = (room: Room) => room.players.some(isReserved);
const available = (seat: Seat) =>
  isComputer(seat) || (isReserved(seat) && seat.connection !== null);

export function hostSeat(room: Room) {
  const players = humans(room);
  return players.find(({ id }) => id === room.hostSeatId) ?? players[0];
}
export function humansReady(room: Room) {
  const players = humans(room);
  return (
    players.length > 0 &&
    players.every(
      ({ connection, title }) => connection !== null && title !== null,
    )
  );
}

export function canStartNow(room: Room) {
  return (
    room.round === 0 &&
    humans(room).length < config.game.players &&
    humansReady(room)
  );
}

export const betweenRounds = (room: Room) =>
  room.round === 0 || room.winner !== null;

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
export function roomMode(value: unknown = "friends"): RoomMode {
  if (value !== "friends" && value !== "solo")
    throw new GameError("INVALID_REQUEST", "Invalid room mode");
  return value;
}
export function newRoom(id: string, mode: RoomMode = "friends"): Room {
  return { id, mode, version: 0, round: 0, players: [], turn: 0, winner: null };
}
export function phase(room: Room) {
  const rules = [
    { matches: room.round === 0, phase: "lobby" },
    { matches: room.winner !== null, phase: "finished" },
    {
      matches:
        room.players.length === config.game.players &&
        hasReservations(room) &&
        room.players.every(available),
      phase: "playing",
    },
  ] as const;
  return rules.find(({ matches }) => matches)?.phase ?? "paused";
}
function disconnectSeat(room: Room, seat: HumanSeat, deadline: number) {
  seat.connection = null;
  seat.rematch = false;
  seat.deadline = deadline;
  room.version++;
}

export function expireSeats(room: Room, now: number) {
  const overdue = humans(room).filter((seat) => seat.deadline <= now);
  overdue
    .filter((seat) => seat.connection !== null)
    .forEach((seat) =>
      disconnectSeat(
        room,
        seat,
        seat.deadline + config.connection.resumeGraceMs,
      ),
    );
  // A delayed sweep may cross both the lease and the reconnect deadline.
  overdue
    .filter((seat) => seat.deadline <= now)
    .forEach((seat) => {
      seat.secret = "";
      room.version++;
    });
  if (room.round === 0)
    room.players = room.players.filter((seat) => !isVacant(seat));
  room.hostSeatId = hostSeat(room)?.id;
}

export function renewLeases(
  room: Room,
  responsive: ReadonlySet<string>,
  now: number,
) {
  const deadline = now + config.connection.leaseMs;
  humans(room)
    .filter(
      ({ connection }) => connection !== null && responsive.has(connection),
    )
    .forEach((seat) => {
      seat.deadline = deadline;
    });
}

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
export const normalizedTitle = (title: string) =>
  title.normalize("NFKC").toLowerCase();

export function humanTitles(room: Room) {
  return new Set(
    humans(room).flatMap(({ title }) =>
      title === null ? [] : [normalizedTitle(title)],
    ),
  );
}

const computerNames = ["Cat", "Frog", "Panda", "Bunny"];
function computerSeat(index: number): ComputerSeat {
  return {
    id: randomUUID(),
    kind: "computer",
    name: computerNames[index],
    title: null,
    hand: [],
    wins: 0,
    rematch: false,
    target: null,
  };
}

// Reserve existing computer titles first so a human choice only displaces its match.
function assignComputerTitles(room: Room) {
  const computers = room.players.filter(isComputer);
  const used = humanTitles(room);
  const unassigned = computers.filter(
    ({ title }) => title === null || used.has(normalizedTitle(title)),
  );
  computers.forEach(({ title }) => {
    if (title !== null) used.add(normalizedTitle(title));
  });
  const available = computerTitles.filter(
    (title) => !used.has(normalizedTitle(title)),
  );
  unassigned.forEach((seat, index) => {
    seat.title = available[index];
  });
}

export function fillComputers(room: Room) {
  room.players = Array.from({ length: config.game.players }, (_, index) => {
    const seat = room.players[index];
    return seat === undefined || isVacant(seat) ? computerSeat(index) : seat;
  });
  assignComputerTitles(room);
}

function admissionIndex(room: Room) {
  const { players } = room;
  const previous =
    players.find(isVacant) ??
    (betweenRounds(room) ? players.find(isComputer) : undefined);
  const index =
    previous === undefined ? players.length : players.indexOf(previous);
  if (index < config.game.players) return index;
  if (players.some(isComputer))
    throw new GameError(
      "ROUND_IN_PROGRESS",
      "Round in progress. Try joining after this round.",
    );
  throw new GameError("ROOM_FULL", "Room is full");
}

export function admit(room: Room, name: string, token: string, now: number) {
  if (room.mode === "solo" && hasReservations(room))
    throw new GameError(
      "SOLO_ROOM",
      "This is a solo game. Create a friends room to play together.",
    );
  const index = admissionIndex(room);
  const previous = room.players[index];
  const seat: HumanSeat = {
    id: randomUUID(),
    kind: "human",
    name: text(name, "Name"),
    secret: digest(token),
    connection: null,
    deadline: now + config.connection.resumeGraceMs,
    title: previous?.kind === "computer" ? null : (previous?.title ?? null),
    hand: previous?.hand ?? [],
    wins: 0,
    rematch: false,
  };
  room.players[index] = seat;
  if (room.mode === "solo") fillComputers(room);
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
  if (seat === undefined || seat.deadline <= now)
    throw new GameError("SESSION_EXPIRED", "Session expired");
  // A lobby created before title previews may still have untitled computers.
  if (room.mode === "solo" && room.round === 0) assignComputerTitles(room);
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
  if (seat === undefined) return;
  disconnectSeat(
    room,
    seat,
    leave ? now : now + config.connection.resumeGraceMs,
  );
  expireSeats(room, now);
}
