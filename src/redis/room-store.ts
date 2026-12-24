import { createClient } from "redis";
import { GameError } from "../domain/errors";
import {
  admit,
  digest,
  expireSeats,
  issueToken,
  newRoom,
  Room,
  roomCode,
} from "../domain/room";

import { config } from "../config";
import type { RoomRepository } from "../application/room-service";
import { Logger, errorDetails } from "../logger";
import { COMMIT_ROOM, RESERVE_SEAT, roomKey, roomUpdates } from "./scripts";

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
    if (this.client.isReady) await this.client.quit();
    else await this.client.disconnect();
  }

  async read(id: string): Promise<Room | null> {
    const raw = await this.client.get(roomKey(id));
    return raw ? JSON.parse(raw) : null;
  }

  async reserve(name: string, requested?: string, requestId = issueToken()) {
    if (!/^[a-f0-9]{64}$/.test(requestId))
      throw new GameError("INVALID_REQUEST_ID", "Invalid request ID");
    const receipt = `parchi:entry:${digest(JSON.stringify([requestId, name, requested]))}`;
    for (let attempt = 0; attempt < config.redis.maxCommitAttempts; attempt++) {
      const id = requested ?? roomCode();
      const [original, prior] = await this.client.mGet([roomKey(id), receipt]);
      if (prior) {
        const { roomId, salt } = JSON.parse(prior);
        return { session: { roomId, token: digest(requestId + salt) } };
      }
      if (requested && !original)
        throw new GameError("ROOM_NOT_FOUND", "Room expired or not found");
      if (!requested && original) continue;
      const room: Room = original ? JSON.parse(original) : newRoom(id);
      const now = Date.now();
      expireSeats(room, now);
      if (requested && !room.players.some((player) => player.secret))
        throw new GameError("ROOM_NOT_FOUND", "Room expired or not found");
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
      if (committed) return { room, session: { roomId: id, token } };
    }
    throw new GameError("ROOM_BUSY", "Room busy. Please retry");
  }

  /**
   * Re-read and retry when another instance commits first. Mutations must be
   * synchronous and free of I/O, sends or other external effects. Only the
   * successful Lua commit publishes an update. Visible changes must bump version.
   */
  async update(id: string, mutate: (room: Room, now: number) => void) {
    for (let attempt = 0; attempt < config.redis.maxCommitAttempts; attempt++) {
      const original = await this.client.get(roomKey(id));
      if (!original)
        throw new GameError("ROOM_NOT_FOUND", "Room expired or not found");
      const room: Room = JSON.parse(original);
      const previousVersion = room.version;
      const now = Date.now();
      expireSeats(room, now);
      if (!room.players.some((player) => player.secret))
        throw new GameError("ROOM_NOT_FOUND", "Room expired or not found");
      mutate(room, now);
      const next = room.players.some((player) => player.secret)
        ? JSON.stringify(room)
        : "";
      if (
        await this.client.eval(COMMIT_ROOM, {
          keys: [roomKey(id)],
          arguments: [
            original,
            next,
            String(config.room.ttlSeconds),
            roomUpdates,
            !next || room.version !== previousVersion ? id : "",
          ],
        })
      )
        return room;
    }
    throw new GameError("ROOM_BUSY", "Room busy. Please retry");
  }
}
