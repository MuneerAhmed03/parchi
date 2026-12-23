import { createClient } from "redis";
import { GameError } from "./utils/GameError";
import {
  admit,
  digest,
  expireSeats,
  issueToken,
  newRoom,
  Room,
  roomCode,
} from "./room";

const ttl = 1800;
export const roomUpdates = "parchi:v2:room-updates";
const key = (id: string) => `parchi:v2:${id}`;
const reserve = `
  if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
  if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  redis.call('SET', KEYS[2], ARGV[4], 'EX', 60)
  redis.call('PUBLISH', ARGV[5], ARGV[6])
  return 1`;
const compareAndSet = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  if ARGV[2] == '' then redis.call('DEL', KEYS[1])
  else redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) end
  if ARGV[5] ~= '' then redis.call('PUBLISH', ARGV[4], ARGV[5]) end
  return 1`;

export class RoomStore {
  readonly client;
  constructor(url: string) {
    this.client = createClient({ url, disableOfflineQueue: true });
    this.client.on("error", () => console.error("Redis unavailable"));
  }

  async read(id: string): Promise<Room | null> {
    const raw = await this.client.get(key(id));
    return raw ? JSON.parse(raw) : null;
  }

  async reserve(name: string, requested?: string, requestId = issueToken()) {
    if (!/^[a-f0-9]{64}$/.test(requestId))
      throw new GameError("Invalid request ID");
    const receipt = `parchi:entry:${digest(JSON.stringify([requestId, name, requested]))}`;
    for (let attempt = 0; attempt < 24; attempt++) {
      const id = requested ?? roomCode();
      const [original, prior] = await this.client.mGet([key(id), receipt]);
      if (prior) {
        const { roomId, salt } = JSON.parse(prior);
        return { session: { roomId, token: digest(requestId + salt) } };
      }
      if (requested && !original)
        throw new GameError("Room expired or not found");
      if (!requested && original) continue;
      const room: Room = original ? JSON.parse(original) : newRoom(id);
      const now = Date.now();
      expireSeats(room, now);
      if (requested && !room.players.some((player) => player.secret))
        throw new GameError("Room expired or not found");
      const salt = issueToken();
      const token = digest(requestId + salt);
      admit(room, name, token, now);
      const committed = await this.client.eval(reserve, {
        keys: [key(id), receipt],
        arguments: [
          original ?? "",
          JSON.stringify(room),
          String(ttl),
          JSON.stringify({ roomId: id, salt }),
          roomUpdates,
          id,
        ],
      });
      if (committed) return { room, session: { roomId: id, token } };
    }
    throw new GameError("Room busy. Please retry");
  }

  async update(id: string, mutate: (room: Room, now: number) => void) {
    for (let attempt = 0; attempt < 24; attempt++) {
      const original = await this.client.get(key(id));
      if (!original) throw new GameError("Room expired or not found");
      const room: Room = JSON.parse(original);
      const previousVersion = room.version;
      const now = Date.now();
      expireSeats(room, now);
      if (!room.players.some((player) => player.secret))
        throw new GameError("Room expired or not found");
      mutate(room, now);
      const next = room.players.some((player) => player.secret)
        ? JSON.stringify(room)
        : "";
      if (
        await this.client.eval(compareAndSet, {
          keys: [key(id)],
          arguments: [
            original, next, String(ttl), roomUpdates,
            !next || room.version !== previousVersion ? id : "",
          ],
        })
      )
        return room;
    }
    throw new GameError("Room busy. Please retry");
  }
}
