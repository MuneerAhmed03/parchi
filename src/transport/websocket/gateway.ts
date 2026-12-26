import { randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { config } from "../../config";
import { RoomService } from "../../application/room-service";
import { GameError } from "../../domain/errors";
import { Logger, errorDetails } from "../../logger";
import { Connections, Peer, send } from "./connections";
import { Frame, parseFrame } from "./protocol";

export class Gateway {
  readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: config.websocket.maxPayloadBytes,
  });
  private stopping = false;
  private pending = new Set<Promise<void>>();

  constructor(
    private rooms: RoomService,
    private connections: Connections,
    private log: Logger,
  ) {}

  async refresh(roomId: string) {
    if (this.stopping || !this.connections.hasRoom(roomId)) return;
    const room = await this.rooms.read(roomId);
    if (room) this.connections.broadcast(room);
    else this.connections.closeRoom(roomId);
  }

  accept(socket: WebSocket) {
    if (this.stopping) return socket.terminate();
    const peer: Peer = {
      socket,
      id: randomUUID(),
      roomId: "",
      alive: true,
      version: -1,
    };
    const timeout = setTimeout(
      () => socket.terminate(),
      config.connection.handshakeTimeoutMs,
    );
    let busy = false;
    let credits: number = config.websocket.rateLimitBurst;
    let last = Date.now();
    socket.on("error", () => socket.terminate());
    socket.on("pong", () => {
      peer.alive = true;
    });
    socket.on("close", () => {
      clearTimeout(timeout);
      if (!this.connections.has(peer)) return;
      this.connections.remove(peer);
      this.log("socket_closed", { roomId: peer.roomId });
      this.track(this.disconnect(peer));
    });
    socket.on("message", (raw, binary) => {
      if (this.stopping) return;
      const now = Date.now();
      credits = Math.min(
        config.websocket.rateLimitBurst,
        credits + (now - last) / config.websocket.creditIntervalMs,
      );
      last = now;
      if (binary || --credits < 0)
        return socket.close(1008, "Invalid message or rate limit");
      if (busy) {
        send(socket, {
          type: "error",
          message: "Wait for the previous action",
        });
        return;
      }
      busy = true;
      this.track(
        this.handle(peer, raw.toString(), () => clearTimeout(timeout)).finally(
          () => {
            busy = false;
          },
        ),
      );
    });
  }

  private async handle(peer: Peer, raw: string, authenticated: () => void) {
    try {
      const frame = parseFrame(raw);
      if (frame.type === "resume") {
        await this.resume(peer, frame, authenticated);
        return;
      }
      if (!peer.roomId)
        throw new GameError("SESSION_REQUIRED", "Session required");
      if (frame.type === "room_exit") {
        await this.leave(peer);
        return;
      }
      const room = await this.rooms.execute(peer.roomId, peer.id, frame);
      this.connections.broadcast(room);
      send(peer.socket, { type: "ack" });
    } catch (error) {
      this.handleError(peer, error);
    }
  }

  private async resume(
    peer: Peer,
    frame: Extract<Frame, { type: "resume" }>,
    authenticated: () => void,
  ) {
    if (peer.roomId)
      throw new GameError("ALREADY_CONNECTED", "Already connected");
    const room = await this.rooms.resume(frame.roomId, frame.token, peer.id);
    authenticated();
    peer.roomId = room.id;
    if (this.stopping || peer.socket.readyState !== WebSocket.OPEN)
      return this.disconnect(peer);
    this.connections.add(peer);
    this.connections.broadcast(room);
    this.log("seat_resumed", { roomId: room.id, version: room.version });
    // Reconcile notifications missed before registration without blocking the first action.
    this.track(
      this.refresh(room.id).catch((error) =>
        this.log("room_refresh_failed", {
          roomId: room.id,
          ...errorDetails(error),
        }),
      ),
    );
  }

  private async leave(peer: Peer) {
    const room = await this.rooms.leave(peer.roomId, peer.id);
    this.connections.remove(peer);
    peer.roomId = "";
    this.connections.broadcast(room);
    peer.socket.close(1000, "Left room");
  }

  private handleError({ socket, roomId }: Peer, error: unknown) {
    if (!(error instanceof GameError)) {
      this.log("socket_action_failed", { roomId, ...errorDetails(error) });
      return socket.close(1011, "Service unavailable");
    }
    if (
      !roomId ||
      error.code === "SESSION_EXPIRED" ||
      error.code === "ROOM_NOT_FOUND"
    )
      return socket.close(4001, error.message);
    send(socket, { type: "error", message: error.message });
  }

  private track(task: Promise<void>) {
    this.pending.add(task);
    void task.then(
      () => this.pending.delete(task),
      (error) => {
        this.pending.delete(task);
        this.log("socket_operation_failed", errorDetails(error));
      },
    );
  }

  private async disconnect(peer: Peer) {
    try {
      const room = await this.rooms.disconnect(peer.roomId, [peer.id]);
      this.connections.broadcast(room);
    } catch (error) {
      this.log("seat_disconnect_failed", {
        roomId: peer.roomId,
        ...errorDetails(error),
      });
    }
  }

  async shutdown() {
    this.stopping = true;
    const groups = this.connections.drain();
    for (const socket of this.sockets.clients) socket.terminate();
    await Promise.allSettled(this.pending);
    await Promise.allSettled(
      groups.map(([id, group]) =>
        this.rooms.disconnect(
          id,
          [...group].map((peer) => peer.id),
        ),
      ),
    );
    await new Promise<void>((resolve) => this.sockets.close(() => resolve()));
  }
}
