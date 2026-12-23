import { randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { RoomStore } from "./store";
import { attach, detach, lease, Room, view } from "./room";
import { act, startIfReady } from "./round";
import { parseFrame } from "./protocol";
import { GameError } from "./utils/GameError";

type Peer = {
  id: string;
  roomId: string;
  socket: WebSocket;
  alive: boolean;
  version: number;
};

function send(socket: WebSocket, data: unknown) {
  if (socket.bufferedAmount > 64 * 1024) return socket.terminate();
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}

export class Gateway {
  readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 2048 });
  private peers = new Map<string, Set<Peer>>();
  private timer = setInterval(() => this.heartbeat(), 10_000);
  constructor(
    private store: RoomStore,
    private log: (event: string, details: object) => void,
  ) {}

  async refresh(roomId: string) {
    if (!this.peers.has(roomId)) return;
    const room = await this.store.read(roomId);
    if (room) {
      this.publish(room);
    } else {
      for (const peer of this.peers.get(roomId) ?? [])
        peer.socket.close(4001, "Room expired or not found");
    }
  }

  publish(room: Room) {
    for (const peer of this.peers.get(room.id) ?? []) {
      if (peer.version >= room.version) continue;
      const seat = room.players.find((player) => player.connection === peer.id);
      if (!seat) {
        peer.socket.close(4001, "Session replaced");
        continue;
      }
      send(peer.socket, { type: "snapshot", data: view(room, seat) });
      peer.version = room.version;
      this.log("snapshot_sent", { roomId: room.id, version: room.version });
    }
  }

  private remove(peer: Peer) {
    const group = this.peers.get(peer.roomId);
    group?.delete(peer);
    if (!group?.size) this.peers.delete(peer.roomId);
  }

  accept(socket: WebSocket) {
    const peer: Peer = {
      socket,
      id: randomUUID(),
      roomId: "",
      alive: true,
      version: -1,
    };
    const timeout = setTimeout(() => socket.terminate(), 10_000);
    let busy = false;
    let credits = 12;
    let last = Date.now();
    socket.on("error", () => socket.terminate());
    socket.on("pong", () => {
      peer.alive = true;
    });
    socket.on("close", () => {
      clearTimeout(timeout);
      if (!this.peers.get(peer.roomId)?.has(peer)) return;
      this.remove(peer);
      this.log("socket_closed", { roomId: peer.roomId });
      void this.disconnect(peer);
    });
    socket.on("message", async (raw, binary) => {
      const now = Date.now();
      credits = Math.min(12, credits + (now - last) / 250);
      last = now;
      if (binary || --credits < 0)
        return socket.close(1008, "Invalid message or rate limit");
      if (busy)
        return send(socket, {
          type: "error",
          message: "Wait for the previous action",
        });
      busy = true;
      try {
        const frame = parseFrame(raw.toString());
        if (frame.type === "resume") {
          if (peer.roomId) throw new GameError("Already connected");
          const room = await this.store.update(frame.roomId, (state, time) => {
            attach(state, frame.token, peer.id, time);
            startIfReady(state);
          });
          clearTimeout(timeout);
          peer.roomId = room.id;
          if (socket.readyState !== WebSocket.OPEN)
            return void this.disconnect(peer);
          const group = this.peers.get(room.id) ?? new Set<Peer>();
          group.add(peer);
          this.peers.set(room.id, group);
          this.publish(room);
          this.log("seat_resumed", { roomId: room.id, version: room.version });
          await this.refresh(room.id);
        } else if (!peer.roomId) throw new GameError("Session required");
        else if (frame.type === "room_exit") {
          const room = await this.store.update(peer.roomId, (state, time) =>
            detach(state, peer.id, time, true),
          );
          this.remove(peer);
          peer.roomId = "";
          this.publish(room);
          socket.close(1000, "Left room");
        } else {
          const room = await this.store.update(peer.roomId, (state) =>
            act(state, peer.id, frame),
          );
          this.publish(room);
          send(socket, { type: "ack" });
        }
      } catch (error) {
        if (!(error instanceof GameError))
          return socket.close(1011, "Service unavailable");
        if (
          !peer.roomId ||
          error.message === "Session expired" ||
          error.message.startsWith("Room expired")
        ) {
          socket.close(4001, error.message);
        } else send(socket, { type: "error", message: error.message });
      } finally {
        busy = false;
      }
    });
  }

  private async disconnect(peer: Peer) {
    try {
      this.publish(
        await this.store.update(peer.roomId, (state, time) =>
          detach(state, peer.id, time),
        ),
      );
    } catch {
      console.warn("Seat will expire by lease", peer.roomId);
    }
  }

  private heartbeat() {
    for (const [id, group] of this.peers) {
      const responsive = new Set<string>();
      for (const peer of group) {
        if (!peer.alive || peer.socket.readyState !== WebSocket.OPEN) {
          peer.socket.terminate();
          continue;
        }
        responsive.add(peer.id);
        peer.alive = false;
        peer.socket.ping();
        send(peer.socket, { type: "heartbeat" });
      }
      void this.store
        .update(id, (room, now) => {
          for (const seat of room.players) {
            if (seat.connection && responsive.has(seat.connection))
              seat.deadline = now + lease;
          }
        })
        .then((room) => this.publish(room))
        .catch(() => {
          for (const peer of group) peer.socket.terminate();
        });
    }
  }

  async shutdown() {
    clearInterval(this.timer);
    const groups = [...this.peers];
    this.peers.clear();
    for (const socket of this.sockets.clients) socket.terminate();
    await Promise.allSettled(
      groups.map(([id, group]) =>
        this.store.update(id, (room, now) => {
          for (const peer of group) detach(room, peer.id, now);
        }),
      ),
    );
    this.sockets.close();
  }
}
