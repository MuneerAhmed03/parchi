const { once } = require("node:events");
const { createServer } = require("node:http");
const test = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { GameError } = require("../../dist/domain/errors");
const {
  newRoom,
  admit,
  attach,
  issueToken,
} = require("../../dist/domain/room");
const { Gateway } = require("../../dist/transport/websocket/gateway");
const { Connections } = require("../../dist/transport/websocket/connections");
const { until } = require("../helpers/player.cjs");

async function connected(context, execute, read) {
  const room = newRoom("ABCDE");
  const token = issueToken();
  admit(room, "Alice", token, Date.now());
  const rooms = {
    async resume(id, secret, connection) {
      attach(room, secret, connection, Date.now());
      return room;
    },
    read: read ?? (async () => room),
    execute,
    async disconnect() {
      return room;
    },
  };
  const gateway = new Gateway(rooms, new Connections(() => {}), () => {});
  const server = createServer();
  server.on("upgrade", (request, socket, head) =>
    gateway.sockets.handleUpgrade(request, socket, head, (client) =>
      gateway.accept(client),
    ),
  );
  context.after(async () => {
    const stopped = new Promise((resolve) => server.close(resolve));
    await gateway.shutdown();
    await stopped;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  const frames = [];
  socket.on("message", (raw) => frames.push(JSON.parse(raw)));
  await once(socket, "open");
  socket.send(JSON.stringify({ type: "resume", roomId: room.id, token }));
  await until(() => frames.some((frame) => frame.type === "snapshot"));
  return {
    socket,
    frames,
    act: () =>
      socket.send(
        JSON.stringify({
          type: "claim_win",
          round: room.round,
          version: room.version,
        }),
      ),
  };
}

test(
  "error codes determine session closure even when display messages change",
  { timeout: 5000 },
  async (context) => {
    let error = new GameError(
      "ROOM_FULL",
      "Room expired is just display text here",
    );
    const player = await connected(context, async () => {
      throw error;
    });
    player.act();
    await until(() => player.frames.some((frame) => frame.type === "error"));
    assert.equal(player.socket.readyState, WebSocket.OPEN);
    error = new GameError("SESSION_EXPIRED", "Please reconnect to your seat");
    player.act();
    const [code, reason] = await once(player.socket, "close");
    assert.equal(code, 4001);
    assert.equal(reason.toString(), error.message);
  },
);

test(
  "a pending resume reconciliation does not block the first player action",
  { timeout: 5000 },
  async (context) => {
    let release;
    const read = new Promise((resolve) => {
      release = resolve;
    });
    // Release before the connection fixture's shutdown awaits background reads.
    context.after(() => release(null));
    const player = await connected(
      context,
      async () => newRoom("ABCDE"),
      () => read,
    );
    player.act();
    await until(() => player.frames.some((frame) => frame.type === "ack"));
    assert.ok(!player.frames.some((frame) => frame.type === "error"));
  },
);
