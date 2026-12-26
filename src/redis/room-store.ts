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
  RoomMode,
  roomCode,
} from "../domain/room";
import { Logger, errorDetails } from "../logger";
import {
  COMMIT_ROOM,
  RESERVE_SEAT,
  REMOVE_EXPIRED_SCHEDULE,
  computerDue,
  roomKey,
  roomUpdates,
} from "./scripts";
import { planComputers, nextComputerTask } from "../domain/computer";

const nextComputerAt = (room: Room) =>
  nextComputerTask(room)?.dueAt.toString() ?? "";

function readRoomState(original: string | null, now: number) {
  if (original === null)
    throw new GameError("ROOM_NOT_FOUND", "Room expired or not found");
  const room: Room = JSON.parse(original);
  const version = room.version;
  expireSeats(room, now);
  return { original, room, version };
}

type Entry = {
  name: string;
  requested?: string;
  requestId: string;
  mode: RoomMode;
  receipt: string;
};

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
    return raw === null ? null : JSON.parse(raw);
  }

  async reserve(
    name: string,
    requested?: string,
    requestId = issueToken(),
    mode: RoomMode = "friends",
  ) {
    if (!/^[a-f0-9]{64}$/.test(requestId))
      throw new GameError("INVALID_REQUEST_ID", "Invalid request ID");
    // Preserve existing friends-room receipt keys across upgrades.
    const identity =
      mode === "friends"
        ? [requestId, name, requested]
        : [requestId, name, requested, mode];
    const receipt = `parchi:entry:${digest(JSON.stringify(identity))}`;
    const entry = { name, requested, requestId, receipt, mode };
    return this.retry(() => this.reserveSeat(entry));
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
      const { original, room, version } = readRoomState(raw, now);
      const expired = !hasReservations(room);
      if (!expired) mutate(room, now);
      planComputers(room, now);
      const committed = await this.commit(id, original, room, version);
      if (!committed) return undefined;
      if (expired)
        throw new GameError("ROOM_NOT_FOUND", "Room expired or not found");
      return room;
    });
  }

  private async reserveSeat(entry: Entry): Promise<Reservation | undefined> {
    const { name, requested, requestId, receipt, mode } = entry;
    const id = requested ?? roomCode();
    const [original, prior] = await this.client.mGet([roomKey(id), receipt]);
    if (prior) return restoreSession(prior, requestId);
    if (!requested && original) return undefined;

    const now = Date.now();
    const room = requested
      ? readRoomState(original, now).room
      : newRoom(id, mode);
    if (requested && !hasReservations(room))
      throw new GameError("ROOM_NOT_FOUND", "Room expired or not found");
    const salt = issueToken();
    const token = digest(requestId + salt);
    admit(room, name, token, now);
    planComputers(room, now);
    const committed = await this.client.eval(RESERVE_SEAT, {
      keys: [roomKey(id), receipt, computerDue],
      arguments: [
        original ?? "",
        JSON.stringify(room),
        String(config.room.ttlSeconds),
        JSON.stringify({ roomId: id, salt }),
        String(config.room.receiptTtlSeconds),
        roomUpdates,
        id,
        nextComputerAt(room),
      ],
    });
    return committed ? { room, session: { roomId: id, token } } : undefined;
  }

  dueRooms(now: number) {
    return this.client.zRangeByScore(computerDue, 0, now, {
      LIMIT: { offset: 0, count: config.computer.batchSize },
    });
  }

  removeExpiredSchedule(id: string) {
    return this.client.eval(REMOVE_EXPIRED_SCHEDULE, {
      keys: [roomKey(id), computerDue],
      arguments: [id],
    });
  }

  private commit(
    id: string,
    original: string,
    room: Room,
    previousVersion: number,
  ) {
    const next = hasReservations(room) ? JSON.stringify(room) : "";
    const visibleChange = !next || room.version !== previousVersion;
    return this.client.eval(COMMIT_ROOM, {
      keys: [roomKey(id), computerDue],
      arguments: [
        original,
        next,
        String(config.room.ttlSeconds),
        roomUpdates,
        visibleChange ? id : "",
        id,
        nextComputerAt(room),
      ],
    });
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
