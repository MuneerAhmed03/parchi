import { config } from "../config";
import {
  Card,
  ComputerSeat,
  ComputerTask,
  Room,
  digest,
  isComputer,
  phase,
} from "./room";
import { actForSeat } from "./round";
import Deck from "./deck";

const deck = new Deck();

export type ComputerObservation = {
  hand: readonly Card[];
  isTurn: boolean;
  target: string | null;
};
const variation = (seed: string) =>
  Number.parseInt(digest(seed).slice(0, 8), 16);

// This policy receives only its own hand. Opponents' cards are never available.
export function chooseComputerAction(
  observation: ComputerObservation,
  seed: string,
) {
  const { hand, isTurn, target } = observation;
  if (deck.verifyWin(hand))
    return { action: { type: "claim_win" as const }, target: hand[0].title };
  if (!isTurn || hand.length === 0) return null;
  const counts = hand.reduce<Record<string, number>>((groups, card) => {
    groups[card.title] = (groups[card.title] ?? 0) + 1;
    return groups;
  }, Object.create(null));
  const highest = Math.max(...Object.values(counts));
  const candidates = Object.keys(counts)
    .filter((title) => counts[title] === highest)
    .sort();
  const keep =
    target !== null && candidates.includes(target)
      ? target
      : candidates[variation(seed) % candidates.length];
  const discards = hand.filter((card) => card.title !== keep);
  const card =
    discards[variation(seed + ":discard") % discards.length] ?? hand[0];
  return {
    action: { type: "play_card" as const, cardId: card.id },
    target: keep,
  };
}

function signature(room: Room, index: number) {
  const seat = room.players[index];
  return JSON.stringify([
    room.round,
    room.turn === index,
    seat.hand.map((card) => card.id),
  ]);
}

function reactionDelay(action: ComputerTask["action"], id: string) {
  const { claimMinMs, claimRangeMs, passMinMs, passRangeMs } = config.computer;
  const jitter = variation(id);
  return action.type === "claim_win"
    ? claimMinMs + (jitter % claimRangeMs)
    : passMinMs + (jitter % passRangeMs);
}

function planTurn(
  room: Room,
  seat: ComputerSeat,
  index: number,
  now: number,
): ComputerTask | null {
  const state = signature(room, index);
  // Lease renewals and unrelated writes must preserve the original deadline.
  return (
    room.computerTasks?.find(
      (task) =>
        task.seatId === seat.id &&
        task.round === room.round &&
        task.signature === state,
    ) ?? createComputerTask(room, seat, index, state, now)
  );
}

function createComputerTask(
  room: Room,
  seat: ComputerSeat,
  index: number,
  state: string,
  now: number,
): ComputerTask | null {
  const id = digest(
    `${room.id}:${seat.id}:${room.round}:${room.version}:${state}`,
  );
  const choice = chooseComputerAction(
    { hand: seat.hand, isTurn: room.turn === index, target: seat.target },
    id,
  );
  if (choice === null) return null;
  seat.target = choice.target;
  return {
    id,
    seatId: seat.id,
    round: room.round,
    dueAt: now + reactionDelay(choice.action, id),
    signature: state,
    action: choice.action,
  };
}

export function planComputers(room: Room, now: number) {
  const players = phase(room) === "playing" ? room.players : [];
  room.computerTasks = players
    .map((seat, index) =>
      isComputer(seat) ? planTurn(room, seat, index, now) : null,
    )
    .filter((task): task is ComputerTask => task !== null);
}

export function nextComputerTask(room: Room) {
  return room.computerTasks?.reduce<ComputerTask | undefined>(
    (first, task) => (task.dueAt < (first?.dueAt ?? Infinity) ? task : first),
    undefined,
  );
}

export function runComputer(room: Room, expected: ComputerTask, now: number) {
  const tasks = room.computerTasks ?? [];
  const task = tasks.find(
    ({ id, round, dueAt }) =>
      id === expected.id && round === room.round && dueAt <= now,
  );
  if (!task || phase(room) !== "playing") return;
  const index = room.players.findIndex(
    (seat) => seat.id === task.seatId && isComputer(seat),
  );
  if (index < 0 || signature(room, index) !== task.signature) return;
  actForSeat(room, index, {
    ...task.action,
    round: room.round,
    version: room.version,
  });
  room.computerTasks = tasks.filter((candidate) => candidate.id !== task.id);
}
