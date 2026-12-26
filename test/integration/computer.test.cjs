const test = require("node:test");
const assert = require("node:assert/strict");
const { RoomStore } = require("../../dist/redis/room-store");
const { RoomService } = require("../../dist/application/room-service");
const {
  ComputerScheduler,
} = require("../../dist/application/computer-scheduler");
const {
  attach,
  digest,
  issueToken,
  detach,
} = require("../../dist/domain/room");
const { computerDue, roomKey } = require("../../dist/redis/scripts");
const { integration, lab } = require("../helpers/backend.cjs");
async function setup(context) {
  const world = lab(context);
  const stores = [0, 1].map(
    () => new RoomStore(process.env.TEST_REDIS_URL, () => {}),
  );
  await Promise.all(stores.map((s) => s.connect()));
  context.after(() => Promise.all(stores.map((s) => s.close())));
  const requestId = issueToken();
  world.keys.add(
    `parchi:entry:${digest(JSON.stringify([requestId, "Human", undefined, "solo"]))}`,
  );
  const entries = await Promise.all(
    stores.map((s) => s.reserve("Human", undefined, requestId, "solo")),
  );
  assert.deepEqual(entries[0].session, entries[1].session);
  const { roomId, token } = entries[0].session;
  world.keys.add(roomKey(roomId));
  const services = stores.map((s) => new RoomService(s));
  await stores[0].update(roomId, (room, now) =>
    attach(room, token, "human", now),
  );
  let room = await stores[0].read(roomId);
  await services[0].execute(roomId, "human", {
    type: "submit_title",
    title: "Human title",
    round: 0,
    version: room.version,
  });
  return { world, stores, services, roomId };
}
async function arrange(store, id, hands, turn) {
  await store.update(id, (room) => {
    room.turn = turn;
    hands.forEach((titles, i) => {
      room.players[i].hand = titles.map((title, j) => ({
        id: `${i}-${j}`,
        title,
      }));
    });
    room.computerTasks = [];
    room.version++;
  });
  return store.update(id, (room) => {
    room.computerTasks.forEach((t) => {
      t.dueAt = Date.now() - 1;
    });
  });
}
test(
  "two replicas commit a scheduled pass once, retain the due index and recover on the other scheduler",
  integration,
  async (context) => {
    const { world, stores, services, roomId } = await setup(context);
    const before = await arrange(
      stores[0],
      roomId,
      [
        ["H", "I", "J"],
        ["A", "A", "B", "C", "D"],
        ["B", "B", "C", "D"],
        ["C", "C", "D", "A"],
      ],
      1,
    );
    const task = before.computerTasks.find(
      (t) => t.action.type === "play_card",
    );
    assert.ok((await stores[1].dueRooms(Date.now())).includes(roomId));
    await Promise.all(services.map((s) => s.executeComputer(roomId, task)));
    const after = await stores[0].read(roomId);
    assert.equal(after.version, before.version + 1);
    assert.equal(after.turn, 2);
    assert.equal(after.players[1].hand.length, 4);
    assert.equal(after.players[2].hand.length, 5);
    await services[1].executeComputer(roomId, task);
    assert.equal((await stores[0].read(roomId)).version, after.version);
    await stores[0].close();
    await stores[1].update(roomId, (room) => {
      room.computerTasks.forEach((t) => {
        t.dueAt = Date.now() - 1;
      });
    });
    const worker = new ComputerScheduler(stores[1], services[1], () => {});
    await worker.tick();
    await worker.stop();
    assert.equal((await stores[1].read(roomId)).turn, 3);
    await services[1].leave(roomId, "human");
    assert.equal(await stores[1].read(roomId), null);
    assert.equal(await (await world.redis()).zScore(computerDue, roomId), null);
  },
);
test(
  "human/computer THAPP race produces one winner, one score and no remaining scheduled work",
  integration,
  async (context) => {
    const { world, stores, services, roomId } = await setup(context);
    const room = await arrange(
      stores[0],
      roomId,
      [
        ["H", "H", "H", "H"],
        ["A", "A", "A", "A"],
        ["B", "C", "D", "E"],
        ["C", "D", "E", "F"],
      ],
      0,
    );
    const task = room.computerTasks.find((t) => t.action.type === "claim_win");
    await Promise.allSettled([
      services[0].execute(roomId, "human", {
        type: "claim_win",
        round: room.round,
        version: room.version,
      }),
      services[1].executeComputer(roomId, task),
    ]);
    const finished = await stores[0].read(roomId);
    assert.ok(finished.winner);
    assert.equal(
      finished.players.reduce((n, p) => n + p.wins, 0),
      1,
    );
    assert.deepEqual(finished.computerTasks, []);
    assert.equal(await (await world.redis()).zScore(computerDue, roomId), null);
    await services[1].executeComputer(roomId, task);
    assert.equal((await stores[0].read(roomId)).version, finished.version);
  },
);
test(
  "disconnect cancels computer work, reservation expiry deletes the room and stale index entries are reclaimed",
  integration,
  async (context) => {
    const { world, stores, services, roomId } = await setup(context);
    await arrange(
      stores[0],
      roomId,
      [
        ["H", "I", "J"],
        ["A", "A", "B", "C", "D"],
        ["B", "B", "C", "D"],
        ["C", "C", "D", "A"],
      ],
      1,
    );
    await stores[0].update(roomId, (room, now) => detach(room, "human", now));
    let room = await stores[0].read(roomId);
    assert.deepEqual(room.computerTasks, []);
    assert.equal(await (await world.redis()).zScore(computerDue, roomId), null);
    await stores[0].update(roomId, (room) => {
      room.players[0].deadline = Date.now() - 1;
    });
    await assert.rejects(
      stores[1].update(roomId, () => {}),
      { code: "ROOM_NOT_FOUND" },
    );
    assert.equal(await stores[0].read(roomId), null);
    const admin = await world.redis();
    await admin.zAdd(computerDue, { score: 0, value: roomId });
    const worker = new ComputerScheduler(stores[1], services[1], () => {});
    await worker.tick();
    await worker.stop();
    assert.equal(await admin.zScore(computerDue, roomId), null);
  },
);

test(
  "computer moves publish private increasing snapshots to humans on both replicas",
  integration,
  async (context) => {
    const world = lab(context);
    const [first, second] = await Promise.all([
      world.backend(),
      world.backend(),
    ]);
    const host = await world.enter(first, "Host");
    const friend = await world.enter(second, "Friend", host.roomId);
    const { resume, until } = require("../helpers/player.cjs");
    const a = await resume(world, first, host);
    const b = await resume(world, second, friend);
    a.act({ type: "submit_title", title: "Alpha" });
    await until(() => a.state.players[0].title === "Alpha");
    b.act({ type: "submit_title", title: "Beta" });
    await until(() => a.state.canStart);
    a.act({ type: "start_round" });
    await until(
      () => a.state.phase === "playing" && b.state.phase === "playing",
    );
    const arranged = await arrange(
      first.store,
      host.roomId,
      [
        ["H", "I", "J"],
        ["B", "B", "C", "D"],
        ["A", "A", "B", "C", "D"],
        ["C", "C", "D", "A"],
      ],
      2,
    );
    await until(
      () =>
        a.state.version >= arranged.version + 2 &&
        b.state.version >= arranged.version + 2 &&
        a.state.currentPlayerIndex === 0 &&
        b.state.currentPlayerIndex === 0 &&
        a.state.hand.length === 4,
      6000,
    );
    for (const player of [a, b]) {
      assert.equal(player.errors.length, 0);
      assert.ok(
        player.state.players.every((p) => !("hand" in p) && !("secret" in p)),
      );
      assert.ok(player.snapshots.every((v, i, all) => !i || v > all[i - 1]));
    }
  },
);
