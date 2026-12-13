const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const test = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { service } = require("../dist/index");
const origin = "http://localhost:3000";

async function until(condition) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (condition()) return;
    await delay(10);
  }
  assert.fail(`Timed out: ${condition}`);
}

test(
  "four players survive simultaneous submissions, reconnection, restart and replacement",
  { skip: !process.env.TEST_REDIS_URL, timeout: 15000 },
  async (context) => {
    let app, base;
    async function start() {
      app = service(process.env.TEST_REDIS_URL, origin);
      await app.store.client.connect();
      app.server.listen(0, "127.0.0.1");
      await once(app.server, "listening");
      base = `http://127.0.0.1:${app.server.address().port}`;
    }
    await start();
    context.after(async () => {
      await app.close();
    });
    async function enter(playerName, roomId) {
      const result = await fetch(`${base}/${roomId ? "join" : "create"}-room`, {
        method: "POST",
        headers: { origin, "Content-Type": "application/json" },
        body: JSON.stringify({ playerName, roomId }),
      });
      assert.equal(result.status, 200);
      return result.json();
    }
    async function resume(session) {
      const socket = new WebSocket(base.replace("http", "ws") + "/ws", {
        origin,
      });
      const client = {
        socket,
        send(data) {
          socket.send(JSON.stringify(data));
        },
      };
      socket.on("message", (raw) => {
        const event = JSON.parse(raw);
        if (event.type === "snapshot") client.state = event.data;
        else if (event.type === "error") client.error = event.message;
      });
      await once(socket, "open");
      client.send({ type: "resume", ...session });
      await until(() => client.state);
      return client;
    }
    const host = await enter("A");
    const sessions = [
      host,
      ...(await Promise.all(
        ["B", "C", "D"].map((name) => enter(name, host.roomId)),
      )),
    ];
    let clients = await Promise.all(sessions.map(resume));
    clients.forEach((client, index) =>
      client.send({
        type: "submit_title",
        title: `title ${index}`,
        version: client.state.version,
        round: 0,
      }),
    );
    await until(() =>
      clients.every((client) => client.state.phase === "playing"),
    );
    const first = clients[0];
    assert.equal(first.state.round, 1);
    assert.equal(
      new Set(
        clients.flatMap((client) => client.state.hand.map((card) => card.id)),
      ).size,
      16,
    );
    const move = {
      type: "play_card",
      round: 1,
      version: first.state.version,
      cardId: first.state.hand[0].id,
    };
    first.send(move);
    await until(() =>
      clients.every((client) => client.state.currentPlayerIndex === 1),
    );
    first.send(move);
    await until(() => first.error);
    assert.equal(first.state.hand.length, 3);
    first.socket.terminate();
    await until(() => clients[1].state.phase === "paused");
    clients[0] = await resume(host);
    assert.deepEqual(clients[0].state.hand, first.state.hand);
    await app.close();
    await start();
    clients = await Promise.all(sessions.map(resume));
    await until(() =>
      clients.every((client) => client.state.phase === "playing"),
    );
    assert.deepEqual(clients[0].state.hand, first.state.hand);
    const departing = clients[2];
    departing.send({ type: "room_exit" });
    await once(departing.socket, "close");
    const replacement = await resume(await enter("E", host.roomId));
    assert.deepEqual(replacement.state.hand, departing.state.hand);
    assert.equal(replacement.state.phase, "playing");
    for (const client of [clients[0], clients[1], replacement, clients[3]]) {
      client.send({ type: "room_exit" });
      await once(client.socket, "close");
    }
    assert.equal(await app.store.client.exists(`parchi:v2:${host.roomId}`), 0);
  },
);
