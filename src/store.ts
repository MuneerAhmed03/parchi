import { createClient } from "redis";
import { GameError } from "./utils/GameError";
import {
  admit,
  expireSeats,
  issueToken,
  newRoom,
  Room,
  roomCode,
} from "./room";

const ttl = 1800;
const key = (id: string) => `parchi:v2:${id}`;
const compareAndSet = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  if ARGV[2] == '' then redis.call('DEL', KEYS[1])
  else redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) end
  return 1`;

export class RoomStore {
  readonly client;
  constructor(url: string) {
    this.client = createClient({ url, disableOfflineQueue: true });
    this.client.on("error", () => console.error("Redis unavailable"));
  }

  async create(name: string) {
    const token = issueToken();
    for (let attempt = 0; attempt < 10; attempt++) {
      const room = newRoom(roomCode());
      admit(room, name, token, Date.now());
      if (
        await this.client.set(key(room.id), JSON.stringify(room), {
          NX: true,
          EX: ttl,
        })
      ) {
        return { roomId: room.id, token };
      }
    }
    throw new GameError("Please retry room creation");
  }

  async update(id: string, mutate: (room: Room, now: number) => void) {
    for (let attempt = 0; attempt < 24; attempt++) {
      const original = await this.client.get(key(id));
      if (!original) throw new GameError("Room expired or not found");
      const room: Room = JSON.parse(original);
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
          arguments: [original, next, String(ttl)],
        })
      )
        return room;
    }
    throw new GameError("Room busy. Please retry");
  }
}
