import { config } from "../../config";
import { WebSocket } from "ws";
import { RoomService } from "../../application/room-service";
import { Logger, errorDetails } from "../../logger";
import { Connections, send } from "./connections";

export class Heartbeat {
  private timer?: ReturnType<typeof setInterval>;
  private pending = new Map<string, Promise<void>>();

  constructor(
    private rooms: RoomService,
    private connections: Connections,
    private log: Logger,
  ) {}

  start() {
    this.timer ??= setInterval(
      () => void this.tick(),
      config.connection.heartbeatMs,
    );
  }

  async tick() {
    for (const [roomId, group] of this.connections.groups()) {
      // Slow Redis must not cause overlapping lease writes for the same room.
      if (this.pending.has(roomId)) continue;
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
      const task = this.rooms
        .renewLeases(roomId, responsive)
        .then((room) => this.connections.broadcast(room))
        .catch((error) => {
          this.log("heartbeat_failed", { roomId, ...errorDetails(error) });
          for (const peer of group) peer.socket.terminate();
        })
        .finally(() => this.pending.delete(roomId));
      this.pending.set(roomId, task);
    }
    await Promise.all(this.pending.values());
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    await Promise.allSettled(this.pending.values());
  }
}
