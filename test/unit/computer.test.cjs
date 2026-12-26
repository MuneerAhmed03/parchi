const test = require("node:test");
const assert = require("node:assert/strict");
const {
  newRoom,
  admit,
  attach,
  detach,
  phase,
  expireSeats,
  hasReservations,
  hostSeat,
} = require("../../dist/domain/room");
const { act } = require("../../dist/domain/round");
const { view } = require("../../dist/domain/snapshot");
const {
  chooseComputerAction,
  planComputers,
  nextComputerTask,
  runComputer,
} = require("../../dist/domain/computer");
const { config } = require("../../dist/config");
const cards = (...titles) =>
  titles.map((title, index) => ({ id: String(index), title }));
function table(count = 1, solo = false) {
  const room = newRoom("ABCDE", solo ? "solo" : "friends");
  for (let i = 0; i < count; i++) {
    admit(room, `Human ${i}`, `token${i}`, 0);
    attach(room, `token${i}`, `connection${i}`, 0);
  }
  return room;
}
function command(room, type, rest = {}, index = 0) {
  act(room, `connection${index}`, {
    type,
    round: room.round,
    version: room.version,
    ...rest,
  });
}
function start(room) {
  room.players
    .filter((p) => p.kind !== "computer")
    .forEach((_, i) =>
      command(room, "submit_title", { title: `Title ${i}` }, i),
    );
  if (!room.round) command(room, "start_round");
}
test("solo is private, auto-starts with title and exposes no computer credentials or other hands", () => {
  const room = table(1, true);
  assert.throws(() => admit(room, "Other", "other", 0), { code: "SOLO_ROOM" });
  start(room);
  assert.equal(phase(room), "playing");
  assert.equal(room.players.filter((p) => p.kind === "computer").length, 3);
  const snapshot = view(room, room.players[0]);
  assert.equal(snapshot.mode, "solo");
  snapshot.players.slice(1).forEach((p) => {
    assert.equal(p.kind, "computer");
    assert.equal(p.vacant, false);
  });
  room.players.slice(1).forEach((p) => assert.equal(p.secret, undefined));
  assert.ok(
    snapshot.players.every(
      (p) => !("hand" in p) && !("target" in p) && !("secret" in p),
    ),
  );
  assert.equal(
    new Set(room.players.flatMap((p) => p.hand.map((c) => c.id))).size,
    16,
  );
});
test("host can fill one, two or three open seats; all reserved humans must be ready", () => {
  for (const count of [1, 2, 3, 4]) {
    const room = table(count);
    if (count > 1)
      assert.throws(() => command(room, "start_round", {}, 1), {
        code: "HOST_REQUIRED",
      });
    assert.throws(() => command(room, "start_round"), {
      code: "PLAYERS_NOT_READY",
    });
    start(room);
    assert.equal(room.round, 1);
    assert.equal(
      room.players.filter((p) => p.kind === "computer").length,
      4 - count,
    );
    assert.equal(
      new Set(room.players.map((p) => p.title.toLowerCase())).size,
      4,
    );
  }
});
test("computer policy uses own cards, preserves a tied target, and claims exactly four matches", () => {
  const choice = chooseComputerAction(
    { hand: cards("A", "A", "B", "B", "C"), target: "B", isTurn: true },
    "seed",
  );
  assert.equal(choice.target, "B");
  assert.ok(["0", "1", "4"].includes(choice.action.cardId));
  assert.equal(
    chooseComputerAction(
      { hand: cards("A", "B"), target: null, isTurn: false },
      "seed",
    ),
    null,
  );
  assert.equal(
    chooseComputerAction(
      { hand: cards("A", "A", "A", "A"), target: null, isTurn: false },
      "seed",
    ).action.type,
    "claim_win",
  );
  assert.notEqual(
    chooseComputerAction(
      { hand: cards("A", "A", "A", "A", "B"), target: null, isTurn: true },
      "seed",
    ).action.type,
    "claim_win",
  );
});
test("task deadlines survive unrelated writes; pause clears tasks and reconnect resumes safely", () => {
  const room = table(1, true);
  start(room);
  room.turn = 1;
  room.players[1].hand = cards("A", "A", "B", "C", "D");
  planComputers(room, 10);
  const task = structuredClone(
    room.computerTasks.find((t) => t.seatId === room.players[1].id),
  );
  assert.ok(task.dueAt >= 910);
  room.version++;
  planComputers(room, 20);
  assert.deepEqual(
    room.computerTasks.find((t) => t.id === task.id),
    task,
  );
  const version = room.version;
  runComputer(room, task, task.dueAt - 1);
  assert.equal(room.version, version);
  runComputer(room, task, task.dueAt);
  assert.equal(room.version, version + 1);
  runComputer(room, task, task.dueAt);
  assert.equal(room.version, version + 1);
  detach(room, "connection0", 30);
  planComputers(room, 30);
  assert.equal(phase(room), "paused");
  assert.deepEqual(room.computerTasks, []);
  const hand = structuredClone(room.players[0].hand);
  attach(room, "token0", "connection0", 31);
  planComputers(room, 31);
  assert.equal(phase(room), "playing");
  assert.deepEqual(room.players[0].hand, hand);
  assert.throws(() => admit(room, "Friend", "friend", 31), {
    code: "SOLO_ROOM",
  });
});
test("friends replace computers between rounds, choose a title and vote as humans only", () => {
  const room = table();
  start(room);
  assert.throws(() => admit(room, "Friend", "friend", 1), {
    code: "ROUND_IN_PROGRESS",
  });
  room.players[0].hand = cards("A", "A", "A", "A");
  command(room, "claim_win");
  const friend = admit(room, "Friend", "friend", 1);
  attach(room, "friend", "connection1", 1);
  assert.equal(friend.wins, 0);
  assert.equal(view(room, friend).needsTitle, true);
  assert.throws(() => command(room, "rematch", { ready: true }, 1), {
    code: "PLAYERS_NOT_READY",
  });
  command(room, "submit_title", { title: "Chai" }, 1);
  command(room, "rematch", { ready: true });
  assert.equal(room.round, 1);
  command(room, "rematch", { ready: true }, 1);
  assert.equal(room.round, 2);
  assert.equal(room.players[0].wins, 1);
  assert.equal(new Set(room.players.map((p) => p.title.toLowerCase())).size, 4);
});
test("computers never hold a room alive and host passes to a remaining human; legacy seats work", () => {
  const room = table(2);
  start(room);
  delete room.players[0].kind;
  delete room.mode;
  detach(room, "connection0", 1, true);
  assert.equal(hostSeat(room).id, room.players[1].id);
  detach(room, "connection1", 2, true);
  expireSeats(room, config.connection.resumeGraceMs * 2);
  assert.equal(hasReservations(room), false);
});

test("the earliest computer deadline wins, preserving seat order for ties", () => {
  const room = newRoom("ABCDE");
  assert.equal(nextComputerTask(room), undefined);
  room.computerTasks = [
    { seatId: "late", dueAt: 20 },
    { seatId: "first", dueAt: 10 },
    { seatId: "second", dueAt: 10 },
  ];
  assert.equal(nextComputerTask(room).seatId, "first");
  assert.equal(room.computerTasks[0].seatId, "late");
});

test("a friend takes a vacant human seat before replacing a computer", () => {
  const room = table(2);
  start(room);
  room.players[0].hand = cards("A", "A", "A", "A");
  command(room, "claim_win");
  detach(room, "connection1", 1, true);
  const computers = room.players.slice(2);
  const friend = admit(room, "Friend", "friend", 2);
  assert.equal(room.players[1], friend);
  assert.equal(friend.title, "Title 1");
  assert.deepEqual(room.players.slice(2), computers);
});

test("solo lobby previews survive reconnect and only a matching computer title changes on deal", () => {
  const room = table(1, true);
  const titles = () =>
    view(room, room.players[0]).players.map((seat) => seat.title);
  assert.deepEqual(titles(), [null, "Chai", "Dosa", "Mango"]);
  room.players[1].title = null;
  attach(room, "token0", "connection0", 1);
  assert.deepEqual(titles(), [null, "Chai", "Dosa", "Mango"]);
  command(room, "submit_title", { title: "ＣＨＡＩ" });
  assert.deepEqual(
    room.players.map((seat) => seat.title),
    ["CHAI", "Kite", "Dosa", "Mango"],
  );
  assert.deepEqual(titles(), [null, null, null, null]);
});
