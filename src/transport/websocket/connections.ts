import { WebSocket } from "ws";
import { config } from "../../config";
import { Room } from "../../domain/room";
import { view } from "../../domain/snapshot";
import { Logger } from "../../logger";

export type Peer = {
  id: string;
  roomId: string;
  socket: WebSocket;
  alive: boolean;
  version: number;
};

export function send(socket: WebSocket, data: unknown) {
  if (socket.bufferedAmount > config.websocket.maxBufferBytes) {
    socket.terminate();
    return false;
  }
  if (socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(data));
  return true;
}

export class Connections {
  private peers = new Map<string, Set<Peer>>();

  constructor(private log: Logger) {}

  hasRoom(roomId: string) {
    return this.peers.has(roomId);
  }

  has(peer: Peer) {
    return this.peers.get(peer.roomId)?.has(peer) ?? false;
  }

  add(peer: Peer) {
    const group = this.peers.get(peer.roomId) ?? new Set<Peer>();
    group.add(peer);
    this.peers.set(peer.roomId, group);
  }

  remove(peer: Peer) {
    const group = this.peers.get(peer.roomId);
    group?.delete(peer);
    if (!group?.size) this.peers.delete(peer.roomId);
  }

  groups() {
    return this.peers.entries();
  }

  drain() {
    const groups = [...this.peers];
    this.peers.clear();
    return groups;
  }

  closeRoom(roomId: string) {
    for (const peer of this.peers.get(roomId) ?? [])
      peer.socket.close(4001, "Room expired or not found");
  }

  broadcast(room: Room) {
    for (const peer of this.peers.get(room.id) ?? []) {
      if (peer.version >= room.version) continue;
      const seat = room.players.find((player) => player.connection === peer.id);
      if (!seat) {
        peer.socket.close(4001, "Session replaced");
        continue;
      }
      if (send(peer.socket, { type: "snapshot", data: view(room, seat) })) {
        peer.version = room.version;
        this.log("snapshot_sent", { roomId: room.id, version: room.version });
      }
    }
  }
}
