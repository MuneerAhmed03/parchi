const test = require("node:test");
const assert = require("node:assert/strict");
const {
  newRoom,
  admit,
  attach,
  detach,
  expireSeats,
  grace,
  phase,
  view,
} = require("../dist/room");
const { act } = require("../dist/round");

function lobby() {
  const room = newRoom("ABCDE");
  for (const name of ["A", "B", "C", "D"]) {
    admit(room, name, name, 0);
    attach(room, name, name, 0);
  }
  return room;
}
const submit = (room, name, title = name) =>
  act(room, name, { type: "submit_title", round: 0, version: 0, title });
const command = (room, type, cardId) => ({
  type,
  cardId,
  round: room.round,
  version: room.version,
});

test("one unique normalized title per connected seat; deal once", () => {
  const room = lobby();
  submit(room, "A");
  assert.throws(() => submit(room, "A", "Other"));
  assert.throws(() => submit(room, "B", "  a "));
  assert.throws(() => submit(room, "B", "   "));
  submit(room, "B");
  submit(room, "C");
  assert.equal(phase(room), "lobby");
  submit(room, "D");
  assert.equal(phase(room), "playing");
  assert.throws(() => submit(room, "D"));
  assert.throws(() => act(room, "A", { ...command(room, "rematch"), ready: true }));
});

test("turns preserve all cards; stale commands and foreign cards cannot change state", () => {
  const room = lobby();
  for (const name of "ABCD") submit(room, name);
  const ids = () =>
    room.players.flatMap((player) => player.hand.map((card) => card.id)).sort();
  const original = ids();
  assert.throws(() =>
    act(room, "A", command(room, "play_card", room.players[1].hand[0].id)),
  );
  for (let step = 0; step < 100; step++) {
    const seat = room.players[step % 4];
    const play = command(room, "play_card", seat.hand[0].id);
    act(room, seat.connection, play);
    assert.deepEqual(view(room, room.players[2]).lastPass, {
      version: room.version, from: step % 4, to: (step + 1) % 4,
    });
    assert.throws(() => act(room, seat.connection, play));
    assert.deepEqual(ids(), original);
  }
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

test("score once, reveal only after winning and redeal after four independent votes", () => {
  const room = lobby();
  for (const name of "ABCD") submit(room, name);
  const cards = room.players.flatMap((player) => player.hand);
  for (const player of room.players)
    player.hand = cards.filter((card) => card.title === player.title);
  act(room, "B", command(room, "claim_win"));
  assert.throws(() => act(room, "A", command(room, "claim_win")));
  assert.equal(room.winner, "B");
  assert.deepEqual(view(room, room.players[0]).result, { seat: 1, title: "B" });
  assert.equal(room.players[1].wins, 1);
  const vote = { ...command(room, "rematch"), ready: true };
  for (const name of "AABC") act(room, name, vote);
  act(room, "C", { ...vote, ready: false });
  detach(room, "A", 1);
  attach(room, "A", "A", 2);
  act(room, "D", vote);
  assert.equal(room.round, 1);
  assert.deepEqual(room.players.map(player => player.rematch), [false,true,false,true]);
  act(room, "A", vote);
  act(room, "C", vote);
  assert.throws(() => act(room, "A", vote));
  assert.equal(room.players[1].wins, 1);
  assert.ok(room.players.every(player => !player.rematch));
  assert.equal(view(room, room.players[0]).result, undefined);
  assert.equal(room.round, 2);
  assert.equal(room.winner, null);
});
