import { config } from "../config";
import { Card, ComputerTask, Room, digest, isHuman, phase } from "./room";
import { actForSeat } from "./round";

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
  const counts = hand.reduce<Record<string, number>>((groups, card) => {
    groups[card.title] = (groups[card.title] ?? 0) + 1;
    return groups;
  }, Object.create(null));
  if (hand.length === 4 && Object.values(counts).includes(4))
    return { action: { type: "claim_win" as const }, target: hand[0].title };
  if (!isTurn || !hand.length) return null;
  const highest = Math.max(...Object.values(counts));
  const candidates = Object.keys(counts)
    .filter((title) => counts[title] === highest)
    .sort();
  const keep =
    target && candidates.includes(target)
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
export function planComputers(room: Room, now: number) {
  const prior = room.computerTasks ?? [];
  room.computerTasks =
    phase(room) === "playing"
      ? room.players.flatMap((seat, index) => {
          if (isHuman(seat)) return [];
          const state = signature(room, index);
          const previous = prior.find(
            (task) =>
              task.seatId === seat.id &&
              task.signature === state &&
              task.round === room.round,
          );
          if (previous) return [previous];
          const id = digest(
            `${room.id}:${seat.id}:${room.round}:${room.version}:${state}`,
          );
          const choice = chooseComputerAction(
            {
              hand: seat.hand,
              isTurn: room.turn === index,
              target: seat.target,
            },
            id,
          );
          if (!choice) return [];
          seat.target = choice.target;
          const claim = choice.action.type === "claim_win";
          const delay = claim
            ? config.computer.claimMinMs +
              (variation(id) % config.computer.claimRangeMs)
            : config.computer.passMinMs +
              (variation(id) % config.computer.passRangeMs);
          return [
            {
              id,
              seatId: seat.id,
              round: room.round,
              dueAt: now + delay,
              signature: state,
              action: choice.action,
            },
          ];
        })
      : [];
}
export const nextComputerAt = (room: Room) =>
  room.computerTasks?.length
    ? String(Math.min(...room.computerTasks.map((task) => task.dueAt)))
    : "";
export function runComputer(room: Room, expected: ComputerTask, now: number) {
  const task = room.computerTasks?.find(
    (candidate) => candidate.id === expected.id,
  );
  if (
    !task ||
    task.dueAt > now ||
    task.round !== room.round ||
    phase(room) !== "playing"
  )
    return;
  const index = room.players.findIndex(
    (seat) => seat.id === task.seatId && !isHuman(seat),
  );
  if (index < 0 || signature(room, index) !== task.signature) return;
  actForSeat(room, task.seatId, {
    ...task.action,
    round: room.round,
    version: room.version,
  });
  room.computerTasks = room.computerTasks?.filter(
    (candidate) => candidate.id !== task.id,
  );
}
