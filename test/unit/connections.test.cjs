const test = require("node:test");
const assert = require("node:assert/strict");
const { WebSocket } = require("ws");
const { config } = require("../../dist/config");
const { newRoom, admit, attach } = require("../../dist/domain/room");
const { Connections } = require("../../dist/transport/websocket/connections");

function peer(id) {
  const frames = [],
    closes = [];
  const socket = {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    send: (raw) => frames.push(JSON.parse(raw)),
    close: (...args) => closes.push(args),
    terminate() {
      this.terminated = true;
    },
  };
  return {
    id,
    roomId: "ABCDE",
    version: -1,
    alive: true,
    socket,
    frames,
    closes,
  };
}

test("local broadcasts preserve hand privacy, discard older versions and fence replaced connections", () => {
  const connections = new Connections(() => {});
  const room = newRoom("ABCDE");
  const alice = peer("a"),
    bob = peer("b");
  for (const player of [alice, bob]) {
    const seat = admit(room, player.id, player.id, 0);
    attach(room, player.id, player.id, 0);
    seat.hand = [{ id: player.id, title: `private-${player.id}` }];
    connections.add(player);
  }
  const old = structuredClone(room);
  connections.broadcast(room);
  connections.broadcast(room);
  connections.broadcast({ ...room, version: room.version - 1 });
  assert.equal(alice.frames.length, 1);
  assert.equal(bob.frames.length, 1);
  assert.deepEqual(alice.frames[0].data.hand, room.players[0].hand);
  assert.ok(!JSON.stringify(alice.frames[0]).includes("private-b"));
  assert.ok(!JSON.stringify(alice.frames[0]).includes("secret"));
  attach(room, "a", "replacement", 1);
  connections.broadcast(room);
  connections.broadcast(old);
  assert.deepEqual(alice.closes, [[4001, "Session replaced"]]);
  assert.deepEqual(
    bob.frames.map((frame) => frame.data.version),
    [old.version, room.version],
  );
});

test("closed and slow sockets are never marked as having received a snapshot", () => {
  const connections = new Connections(() => {});
  const room = newRoom("ABCDE");
  admit(room, "Alice", "token", 0);
  attach(room, "token", "a", 0);
  const alice = peer("a");
  connections.add(alice);
  alice.socket.readyState = WebSocket.CLOSED;
  connections.broadcast(room);
  assert.equal(alice.version, -1);
  alice.socket.readyState = WebSocket.OPEN;
  alice.socket.bufferedAmount = config.websocket.maxBufferBytes + 1;
  connections.broadcast(room);
  assert.equal(alice.version, -1);
  assert.equal(alice.socket.terminated, true);
  assert.deepEqual(alice.frames, []);
});
