const test = require("node:test");
const assert = require("node:assert/strict");
const {
  newRoom,
  admit,
  attach,
  detach,
  expireSeats,
  phase,
} = require("../../dist/domain/room");
const { act } = require("../../dist/domain/round");
const { view } = require("../../dist/domain/snapshot");
const { config } = require("../../dist/config");
const grace = config.connection.resumeGraceMs;

function lobby() {
  const room = newRoom("ABCDE");
  for (const name of "ABCD") {
    admit(room, name, name, 0);
    attach(room, name, name, 0);
  }
  return room;
}
const submit = (room, name) =>
  act(room, name, {
    type: "submit_title",
    title: name,
    round: 0,
    version: 0,
  });

test("disconnect pauses play, reconnect fences old socket, replacement inherits only the seat", () => {
  const room = lobby();
  for (const name of "ABCD") submit(room, name);
  const hand = room.players[0].hand;
  attach(room, "A", "new", 1);
  detach(room, "A", 2);
  assert.equal(phase(room), "playing");
  detach(room, "new", 3);
  assert.equal(phase(room), "paused");
  assert.throws(() => admit(room, "E", "E", 4));
  for (const name of "BCD") attach(room, name, name, 30_000);
  expireSeats(room, grace + 4);
  admit(room, "E", "E", grace + 4);
  assert.throws(() => attach(room, "A", "old", grace + 5));
  const seat = attach(room, "E", "E", grace + 5);
  assert.equal(phase(room), "playing");
  assert.deepEqual(view(room, seat).hand, hand);
  assert.ok(view(room, seat).players.every((player) => !("hand" in player)));
  detach(room, "E", grace + 6, true);
  assert.equal(seat.secret, "");
});

test("a delayed sweep expires both a lease and its reservation exactly once", () => {
  const room = newRoom("ABCDE", "solo");
  const seat = admit(room, "Alice", "token", 0);
  attach(room, "token", "socket", 0);
  const version = room.version;
  const now = seat.deadline + grace;
  expireSeats(room, now);
  assert.equal(seat.connection, null);
  assert.equal(seat.secret, "");
  assert.equal(room.hostSeatId, undefined);
  assert.equal(room.players.length, 3);
  assert.equal(room.version, version + 2);
  expireSeats(room, now);
  assert.equal(room.version, version + 2);
});
