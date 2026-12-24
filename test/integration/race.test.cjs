const test = require("node:test");
const assert = require("node:assert/strict");
const { lab, integration } = require("../helpers/backend.cjs");
const { until } = require("../helpers/player.cjs");
const { playingRoom, matchingHands } = require("../helpers/room.cjs");

test(
  "competing winning claims on different replicas commit one winner and one score",
  integration,
  async (context) => {
    const world = lab(context);
    const instances = await Promise.all([world.backend(), world.backend()]);
    const { players, roomId } = await playingRoom(world, instances);
    const prepared = await matchingHands(instances[0], roomId, players);
    const [alice, bob] = players;
    const baseline = alice.acknowledgements + bob.acknowledgements;
    const claim = {
      type: "claim_win",
      round: prepared.round,
      version: prepared.version,
    };
    alice.send(claim);
    bob.send(claim);
    await until(() => alice.error || bob.error);
    await until(() => alice.acknowledgements + bob.acknowledgements > baseline);
    assert.equal(alice.acknowledgements + bob.acknowledgements, baseline + 1);
    assert.equal(alice.error || bob.error, "Game changed. Please try again");
    const result = await instances[0].store.read(roomId);
    assert.ok(["Alice", "Bob"].includes(result.winner));
    assert.equal(
      result.players.reduce((wins, seat) => wins + seat.wins, 0),
      1,
    );
    await until(() =>
      players.every((player) => player.state.winner === result.winner),
    );
  },
);
