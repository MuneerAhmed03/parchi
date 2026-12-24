import { createClient } from "redis";
import { config } from "../config";
import type { Reservation, RoomRepository } from "../application/room-service";
import { GameError } from "../domain/errors";
import {
  admit,
  digest,
  expireSeats,
  hasReservations,
  issueToken,
  newRoom,
  Room,
  roomCode,
} from "../domain/room";
import { Logger, errorDetails } from "../logger";
import { COMMIT_ROOM, RESERVE_SEAT, roomKey, roomUpdates } from "./scripts";

function activeRoom(original: string | null, now: number) {
  if (!original)
    throw new GameError("ROOM_NOT_FOUND", "Room expired or not found");
  const room: Room = JSON.parse(original);
  const version = room.version;
  expireSeats(room, now);
  if (!hasReservations(room))
    throw new GameError("ROOM_NOT_FOUND", "Room expired or not found");
  return { original, room, version };
}

function restoreSession(receipt: string, requestId: string): Reservation {
  const { roomId, salt } = JSON.parse(receipt);
  return { session: { roomId, token: digest(requestId + salt) } };
}

export class RoomStore implements RoomRepository {
  private client;
  constructor(url: string, log: Logger) {
    this.client = createClient({ url, disableOfflineQueue: true });
    this.client.on("error", (error) => log("redis_error", errorDetails(error)));
  }

  get isReady() {
    return this.client.isReady;
  }

  connect() {
    return this.client.connect();
  }

  async close() {
    if (!this.client.isOpen) return;
    await (this.client.isReady ? this.client.quit() : this.client.disconnect());
  }

  async read(id: string): Promise<Room | null> {
    const raw = await this.client.get(roomKey(id));
    return raw ? JSON.parse(raw) : null;
  }

  async reserve(name: string, requested?: string, requestId = issueToken()) {
    if (!/^[a-f0-9]{64}$/.test(requestId))
      throw new GameError("INVALID_REQUEST_ID", "Invalid request ID");
    const receipt = `parchi:entry:${digest(JSON.stringify([requestId, name, requested]))}`;
    return this.retry(() =>
      this.reserveSeat(name, requested, requestId, receipt),
    );
  }

  /**
   * Re-read and retry when another instance commits first. Mutations must be
   * synchronous and free of I/O, sends or other external effects. Only the
   * successful Lua commit publishes an update. Visible changes must bump version.
   */
  update(id: string, mutate: (room: Room, now: number) => void) {
    return this.retry(async () => {
      const raw = await this.client.get(roomKey(id));
      const now = Date.now();
      const { original, room, version } = activeRoom(raw, now);
      mutate(room, now);
      const next = hasReservations(room) ? JSON.stringify(room) : "";
      const visibleChange = !next || room.version !== version;
      const committed = await this.client.eval(COMMIT_ROOM, {
        keys: [roomKey(id)],
        arguments: [
          original,
          next,
          String(config.room.ttlSeconds),
          roomUpdates,
          visibleChange ? id : "",
        ],
      });
      return committed ? room : undefined;
    });
  }

  private async reserveSeat(
    name: string,
    requested: string | undefined,
    requestId: string,
    receipt: string,
  ): Promise<Reservation | undefined> {
    const id = requested ?? roomCode();
    const [original, prior] = await this.client.mGet([roomKey(id), receipt]);
    if (prior) return restoreSession(prior, requestId);
    if (!requested && original) return undefined;

    const now = Date.now();
    const room = requested ? activeRoom(original, now).room : newRoom(id);
    const salt = issueToken();
    const token = digest(requestId + salt);
    admit(room, name, token, now);
    const committed = await this.client.eval(RESERVE_SEAT, {
      keys: [roomKey(id), receipt],
      arguments: [
        original ?? "",
        JSON.stringify(room),
        String(config.room.ttlSeconds),
        JSON.stringify({ roomId: id, salt }),
        String(config.room.receiptTtlSeconds),
        roomUpdates,
        id,
      ],
    });
    return committed ? { room, session: { roomId: id, token } } : undefined;
  }

  // Only contention retries. Validation and Redis errors propagate immediately.
  private async retry<T>(operation: () => Promise<T | undefined>): Promise<T> {
    for (let attempt = 0; attempt < config.redis.maxCommitAttempts; attempt++) {
      const result = await operation();
      if (result !== undefined) return result;
    }
    throw new GameError("ROOM_BUSY", "Room busy. Please retry");
  }
}
