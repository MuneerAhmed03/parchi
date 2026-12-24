const { once } = require("node:events");
const test = require("node:test");
const assert = require("node:assert/strict");
const { lab, integration } = require("../helpers/backend.cjs");
const { resume, until } = require("../helpers/player.cjs");
const { playingRoom } = require("../helpers/room.cjs");

// Keep the production heartbeat interval here to test the actual recovery bound.
test(
  "heartbeat reconciles a room when its subscriber misses a notification",
  integration,
  async (context) => {
    const world = lab(context);
    const [first, second] = await Promise.all([
      world.backend(),
      world.backend(),
    ]);
    const { players } = await playingRoom(world, [first, second]);
    const [sender, receiver, next] = players;
    sender.act({ type: "play_card", cardId: sender.state.hand[0].id });
    await until(() =>
      players.every((player) => player.state.currentPlayerIndex === 1),
    );
    await first.subscriber.close();
    const baseline = next.heartbeats;
    receiver.act({ type: "play_card", cardId: receiver.state.hand[0].id });
    await until(() => receiver.state.currentPlayerIndex === 2);
    await until(() => next.state.currentPlayerIndex === 2, 12_000);
    assert.ok(next.heartbeats > baseline);
  },
);

test(
  "a dropped subscriber connection resubscribes and restores cross-replica delivery",
  integration,
  async (context) => {
    const world = lab(context);
    const [first, second] = await Promise.all([
      world.backend(),
      world.backend(),
    ]);
    const { players } = await playingRoom(world, [first, second]);
    const admin = await world.redis();
    const clients = await admin.clientList();
    const connection = clients.find(
      (client) => client.name === `parchi:subscriber:${second.instanceId}`,
    );
    assert.ok(
      connection,
      "Found the subscriber independently of the command connection",
    );
    const baseline = second.logs.filter(
      (entry) => entry.event === "room_subscriber_ready",
    ).length;
    await admin.sendCommand(["CLIENT", "KILL", "ID", String(connection.id)]);
    await until(
      () =>
        second.logs.filter((entry) => entry.event === "room_subscriber_ready")
          .length > baseline,
    );
    assert.equal(second.health().status, "ready");
    const [sender] = players;
    sender.act({ type: "play_card", cardId: sender.state.hand[0].id });
    await until(() =>
      players.every((player) => player.state.currentPlayerIndex === 1),
    );
  },
);

test(
  "a player resumes on the surviving replica with the same hand and turn",
  integration,
  async (context) => {
    const world = lab(context);
    const [first, second] = await Promise.all([
      world.backend(),
      world.backend(),
    ]);
    const { players } = await playingRoom(world, [first, second]);
    const [sender] = players;
    sender.act({ type: "play_card", cardId: sender.state.hand[0].id });
    await until(() =>
      players.every((player) => player.state.currentPlayerIndex === 1),
    );
    const hand = sender.state.hand;
    const closed = once(sender.socket, "close");
    await first.close();
    await closed;
    const recovered = await resume(world, second, sender.session);
    assert.deepEqual(recovered.state.hand, hand);
    assert.equal(recovered.state.currentPlayerIndex, 1);
    assert.equal(recovered.state.round, 1);
  },
);
