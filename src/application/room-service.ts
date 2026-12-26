import { config } from "../config";
import {
  Room,
  RoomMode,
  ComputerTask,
  isHuman,
  attach,
  detach,
  text,
} from "../domain/room";
import { runComputer } from "../domain/computer";
import { Command, act, startIfReady } from "../domain/round";

export type Reservation = {
  room?: Room;
  session: { roomId: string; token: string };
};

// The application depends on room persistence, without knowing its Redis client.
export interface RoomRepository {
  read(id: string): Promise<Room | null>;
  reserve(
    name: string,
    roomId?: string,
    requestId?: string,
    mode?: RoomMode,
  ): Promise<Reservation>;
  /** The callback can run again after contention. It must have no external effects. */
  update(id: string, mutate: (room: Room, now: number) => void): Promise<Room>;
}

export class RoomService {
  constructor(private store: RoomRepository) {}

  read(roomId: string) {
    return this.store.read(roomId);
  }

  join(
    name: string,
    roomId?: string,
    requestId?: string,
    mode: RoomMode = "friends",
  ) {
    return this.store.reserve(text(name, "Name"), roomId, requestId, mode);
  }

  resume(roomId: string, token: string, connectionId: string) {
    return this.store.update(roomId, (room, now) => {
      attach(room, token, connectionId, now);
      startIfReady(room);
    });
  }

  execute(roomId: string, connectionId: string, command: Command) {
    return this.store.update(roomId, (room) =>
      act(room, connectionId, command),
    );
  }

  executeComputer(roomId: string, task: ComputerTask) {
    return this.store.update(roomId, (room, now) =>
      runComputer(room, task, now),
    );
  }

  leave(roomId: string, connectionId: string) {
    return this.store.update(roomId, (room, now) =>
      detach(room, connectionId, now, true),
    );
  }

  disconnect(roomId: string, connectionIds: Iterable<string>) {
    // Materialize before the retried callback, so an iterator is never consumed twice.
    const ids = [...connectionIds];
    return this.store.update(roomId, (room, now) => {
      ids.forEach((id) => detach(room, id, now));
    });
  }

  renewLeases(roomId: string, responsive: ReadonlySet<string>) {
    return this.store.update(roomId, (room, now) => {
      room.players
        .filter(isHuman)
        .filter(
          (seat) => seat.connection !== null && responsive.has(seat.connection),
        )
        .forEach((seat) => {
          seat.deadline = now + config.connection.leaseMs;
        });
    });
  }
}
