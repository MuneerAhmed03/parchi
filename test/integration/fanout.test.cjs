const test = require("node:test");
const assert = require("node:assert/strict");
const { lab, integration } = require("../helpers/backend.cjs");
const { until } = require("../helpers/player.cjs");
const { playingRoom } = require("../helpers/room.cjs");

test(
  "a pass reaches players on another replica with private, increasing snapshots",
  integration,
  async (context) => {
    const world = lab(context);
    const instances = await Promise.all([world.backend(), world.backend()]);
    const { players } = await playingRoom(world, instances);
    const [sender, receiver] = players;
    sender.act({ type: "play_card", cardId: sender.state.hand[0].id });
    await until(() =>
      players.every((player) => player.state.currentPlayerIndex === 1),
    );
    assert.equal(sender.state.hand.length, 3);
    assert.equal(receiver.state.hand.length, 5);
    for (const player of players) {
      assert.ok(
        player.state.players.every(
          (seat) => !("hand" in seat) && !("secret" in seat),
        ),
      );
      assert.ok(
        player.snapshots.every(
          (version, index, versions) =>
            index === 0 || version > versions[index - 1],
        ),
      );
    }
  },
);
