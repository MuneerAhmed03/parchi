import {
  Room,
  Seat,
  phase,
  isHuman,
  isVacant,
  hostSeat,
  canStartNow,
} from "./room";

// The only projection sent to players. Never serialize a Room onto the wire.
export function view(room: Room, seat: Seat) {
  const hostSeatId = hostSeat(room)?.id;
  return {
    roomId: room.id,
    needsTitle: seat.title === null,
    mode: room.mode ?? "friends",
    hostSeatId,
    canStart: hostSeatId === seat.id && canStartNow(room),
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
      kind: player.kind ?? "human",
      isConnected: isHuman(player) && player.connection !== null,
      vacant: isVacant(player),
      wins: player.wins ?? 0,
      rematch: !!player.rematch,
      title: room.round ? null : player.title,
    })),
  };
}

export type Snapshot = ReturnType<typeof view>;
