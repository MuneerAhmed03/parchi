const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const test = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { service } = require("../dist/index");
const { roomUpdates } = require("../dist/store");

const origin = "http://localhost:3000";
async function until(condition, timeout = 2000) {
  const deadline = performance.now() + timeout;
  do {
    if (condition()) return;
    await delay(10);
  } while (performance.now() < deadline);
  assert.fail(`Timed out: ${condition}`);
}

test("split rooms synchronize, recover missed notifications and accept only one winning claim", {
  skip: !process.env.TEST_REDIS_URL,
  timeout: 35000,
}, async (context) => {
  const applications = new Set();
  const sockets = new Set();
  context.after(async () => {
    for (const socket of sockets) socket.terminate();
    await Promise.all([...applications].map((app) => app.close()));
  });

  async function backend() {
    const app = service(process.env.TEST_REDIS_URL, origin);
    applications.add(app);
    await app.start();
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    return { ...app, port: app.server.address().port, app };
  }

  async function enter(instance, playerName, roomId) {
    const result = await fetch(`http://127.0.0.1:${instance.port}/${roomId ? "join" : "create"}-room`, {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify({ playerName, roomId }),
    });
    assert.equal(result.status, 200);
    return result.json();
  }

  async function resume(instance, session) {
    const socket = new WebSocket(`ws://127.0.0.1:${instance.port}/ws`, { origin });
    sockets.add(socket);
    const player = { socket, acknowledgements: 0, heartbeats: 0, snapshots: [] };
    socket.on("message", (raw) => {
      const frame = JSON.parse(raw);
      if (frame.type === "snapshot") {
        player.state = frame.data;
        player.snapshots.push(frame.data.version);
      }
      if (frame.type === "ack") player.acknowledgements++;
      if (frame.type === "heartbeat") player.heartbeats++;
      if (frame.type === "error") player.error = frame.message;
    });
    await once(socket, "open");
    socket.send(JSON.stringify({ type: "resume", ...session }));
    await until(() => player.state);
    return player;
  }

  function send(player, action) {
    const { version, round } = player.state;
    player.socket.send(JSON.stringify({ version, round, ...action }));
  }

  const [first, second] = await Promise.all([backend(), backend()]);
  const alice = await enter(first, "Alice");
  const players = [await resume(first, alice)];
  const roomId = alice.roomId;
  for (const [index, name] of ["Bob", "Charlie", "David"].entries()) {
    const instance = index % 2 === 0 ? second : first;
    players.push(await resume(instance, await enter(instance, name, roomId)));
  }
  await until(() => players.every((player) => player.state.players.every((seat) => seat.isConnected) && player.state.players.length === 4));
  for (const [index, player] of players.entries())
    send(player, { type: "submit_title", title: `Title ${index}` });
  await until(() => players.every((player) => player.state.phase === "playing"));
  const [sender, receiver, next] = players;

  send(sender, { type: "play_card", cardId: sender.state.hand[0].id });
  await until(() => players.every((player) => player.state.currentPlayerIndex === 1));
  assert.equal(sender.state.hand.length, 3);
  assert.equal(receiver.state.hand.length, 5);
  assert.ok(receiver.state.players.every((seat) => !("hand" in seat)));

  await first.subscriber.unsubscribe(roomUpdates);
  const baseline = next.heartbeats;
  send(receiver, { type: "play_card", cardId: receiver.state.hand[0].id });
  await until(() => receiver.state.currentPlayerIndex === 2);
  await until(() => next.state.currentPlayerIndex === 2, 12000);
  assert.ok(next.heartbeats > baseline, "Heartbeat reconciled the missed notification");

  const prepared = await second.store.update(roomId, (room) => {
    const cards = room.players.flatMap((seat) => seat.hand);
    for (const seat of room.players) seat.hand = cards.filter((card) => card.title === seat.title);
    room.version++;
  });
  await until(() => players.every((player) => player.state.version === prepared.version), 12000);
  const acknowledgements = sender.acknowledgements + receiver.acknowledgements;
  send(sender, { type: "claim_win" });
  send(receiver, { type: "claim_win" });
  await until(() => sender.error || receiver.error);
  await until(() => sender.acknowledgements + receiver.acknowledgements > acknowledgements);
  assert.equal(sender.acknowledgements + receiver.acknowledgements, acknowledgements + 1);
  const result = await second.store.read(roomId);
  assert.ok(["Alice", "Bob"].includes(result.winner));
  assert.equal(result.players.reduce((wins, seat) => wins + seat.wins, 0), 1);
  await until(() => players.every((player) => player.state.winner === result.winner), 12000);
  for (const player of players)
    assert.ok(player.snapshots.every((version, index, versions) => index === 0 || version > versions[index - 1]));

  const hand = sender.state.hand;
  await first.close();
  applications.delete(first.app);
  const recovered = await resume(second, alice);
  assert.deepEqual(recovered.state.hand, hand);
  assert.equal(recovered.state.winner, result.winner);
});
