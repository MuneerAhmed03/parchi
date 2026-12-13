const test = require("node:test");
const assert = require("node:assert/strict");
const { parseFrame } = require("../dist/protocol");

test("commands have exact shapes, stable card IDs and no client-selected actor", () => {
  const play = { type: "play_card", cardId: "apple-1", version: 2, round: 1 };
  assert.deepEqual(parseFrame(JSON.stringify(play)), play);
  for (const invalid of [
    null,
    [],
    { ...play, version: -1 },
    { ...play, cardId: 3 },
    { ...play, playerId: "A" },
    { ...play, roomId: "ABCDE" },
    { type: "restart" },
    { type: "resume", roomId: "ABCDE", token: "" },
  ]) {
    assert.throws(() => parseFrame(JSON.stringify(invalid)));
  }
});
