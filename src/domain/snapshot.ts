import { Room, Seat, phase } from "./room";

// The only projection sent to players. Never serialize a Room onto the wire.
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

export type Snapshot = ReturnType<typeof view>;
