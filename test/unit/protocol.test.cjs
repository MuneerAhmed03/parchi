const test = require("node:test");
const assert = require("node:assert/strict");
const { parseFrame } = require("../../dist/transport/websocket/protocol");

test("commands have exact shapes, stable card IDs and no client-selected actor", () => {
  const play = { type: "play_card", cardId: "apple-1", version: 2, round: 1 };
  assert.deepEqual(parseFrame(JSON.stringify(play)), play);
  const start = { type: "start_round", version: 2, round: 0 };
  assert.deepEqual(parseFrame(JSON.stringify(start)), start);
  assert.throws(() =>
    parseFrame(JSON.stringify({ ...start, seatId: "computer" })),
  );
  const vote = { type: "rematch", version: 2, round: 1, ready: true };
  assert.deepEqual(parseFrame(JSON.stringify(vote)), vote);
  for (const invalid of [
    null,
    { ...vote, ready: "yes" },
    { ...vote, seat: 1 },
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

test("command decoders preserve validation errors and reject inherited names", () => {
  const frame = { round: 1, version: 3 };
  for (const [payload, code] of [
    [{ type: "toString" }, "UNKNOWN_COMMAND"],
    [{ type: "__proto__" }, "UNKNOWN_COMMAND"],
    [{ type: ["claim_win"] }, "UNKNOWN_COMMAND"],
    [{ type: "claim_win", seatId: "other" }, "INVALID_REQUEST"],
    [{ type: "play_card", cardId: "" }, "INVALID_CARD"],
    [{ type: "rematch", ready: null }, "INVALID_VOTE"],
    [{ type: "submit_title", title: " " }, "INVALID_TEXT"],
    [{ type: "start_round", version: 1.5 }, "INVALID_VERSION"],
  ]) {
    assert.throws(() => parseFrame(JSON.stringify({ ...frame, ...payload })), {
      code,
    });
  }
});
