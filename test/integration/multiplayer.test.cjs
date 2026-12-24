const { once } = require("node:events");
const test = require("node:test");
const assert = require("node:assert/strict");
const { lab, integration } = require("../helpers/backend.cjs");
const { resume, until } = require("../helpers/player.cjs");
const { playingRoom } = require("../helpers/room.cjs");
const { roomKey } = require("../../dist/redis/scripts");

test(
  "four players survive simultaneous submissions, reconnection, restart and replacement",
  integration,
  async (context) => {
    const world = lab(context);
    let instance = await world.backend();
    let { players, roomId } = await playingRoom(world, [instance]);
    const sessions = players.map((player) => player.session);
    const [first] = players;
    assert.equal(first.state.round, 1);
    assert.equal(
      new Set(
        players.flatMap((player) => player.state.hand.map((card) => card.id)),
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
      players.every((player) => player.state.currentPlayerIndex === 1),
    );
    first.send(move);
    await until(() => first.error);
    assert.equal(first.state.hand.length, 3);
    first.socket.terminate();
    await until(() => players[1].state.phase === "paused");
    players[0] = await resume(world, instance, sessions[0]);
    assert.deepEqual(players[0].state.hand, first.state.hand);
    await instance.close();
    instance = await world.backend();
    players = await Promise.all(
      sessions.map((session) => resume(world, instance, session)),
    );
    await until(() =>
      players.every((player) => player.state.phase === "playing"),
    );
    assert.deepEqual(players[0].state.hand, first.state.hand);
    const departing = players[2];
    departing.send({ type: "room_exit" });
    await once(departing.socket, "close");
    const replacement = await resume(
      world,
      instance,
      await world.enter(instance, "E", roomId),
    );
    assert.deepEqual(replacement.state.hand, departing.state.hand);
    assert.equal(replacement.state.phase, "playing");
    for (const player of [players[0], players[1], replacement, players[3]]) {
      player.send({ type: "room_exit" });
      await once(player.socket, "close");
    }
    assert.equal(await (await world.redis()).exists(roomKey(roomId)), 0);
  },
);
