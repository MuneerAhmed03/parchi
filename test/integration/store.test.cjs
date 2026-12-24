const test = require("node:test");
const assert = require("node:assert/strict");
const { RoomStore } = require("../../dist/redis/room-store");
const {
  issueToken,
  attach,
  expireSeats,
  digest,
} = require("../../dist/domain/room");
const { view } = require("../../dist/domain/snapshot");
const { config } = require("../../dist/config");
const { roomKey, roomUpdates } = require("../../dist/redis/scripts");
const { lab, integration } = require("../helpers/backend.cjs");

// The helper owns only the keys created by this test. Never flush a shared Redis.
test(
  "atomic admission, expiry and single-key cleanup",
  integration,
  async (context) => {
    const world = lab(context);
    const store = new RoomStore(process.env.TEST_REDIS_URL, () => {});
    await store.connect();
    context.after(() => store.close());
    const requestId = issueToken();
    world.keys.add(
      `parchi:entry:${digest(JSON.stringify([requestId, "host", undefined]))}`,
    );
    const entries = await Promise.all(
      Array.from({ length: 5 }, () =>
        store.reserve("host", undefined, requestId),
      ),
    );
    const { roomId, token } = entries[0].session;
    for (const entry of entries)
      assert.deepEqual(entry.session, { roomId, token });
    const key = roomKey(roomId);
    world.keys.add(key);
    const joins = await Promise.allSettled(
      Array.from({ length: 100 }, (_, index) => {
        const name = String(index),
          requestId = issueToken();
        world.keys.add(
          `parchi:entry:${digest(JSON.stringify([requestId, name, roomId]))}`,
        );
        return store.reserve(name, roomId, requestId);
      }),
    );
    assert.equal(
      joins.filter((result) => result.status === "fulfilled").length,
      3,
    );
    const room = await store.update(roomId, (state, now) =>
      attach(state, token, "first", now),
    );
    assert.equal(room.players.length, 4);
    const admin = await world.redis();
    assert.ok((await admin.ttl(key)) > 0);
    assert.ok(!JSON.stringify(view(room, room.players[0])).includes("secret"));
    await store.update(roomId, (state, now) =>
      expireSeats(state, now + config.connection.resumeGraceMs * 2),
    );
    assert.equal(await admin.exists(key), 0);
  },
);

test(
  "lease-only commits do not publish and a failed compare-and-set retries its mutation",
  integration,
  async (context) => {
    const world = lab(context);
    const instance = await world.backend();
    const session = await world.enter(instance, "Alice");
    const admin = await world.redis();
    const observer = admin.duplicate();
    observer.on("error", () => {});
    await observer.connect();
    context.after(() => observer.disconnect());
    const notifications = [];
    await observer.subscribe(roomUpdates, (roomId) => {
      if (roomId === session.roomId) notifications.push(roomId);
    });
    const { until } = require("../helpers/player.cjs");
    let barrier = false;
    await observer.subscribe("parchi:test-barrier", () => {
      barrier = true;
    });
    await instance.store.update(session.roomId, (room) => {
      room.players[0].deadline += 1;
    });
    // Publish after the commit resolves, then wait for the observer to catch up.
    await admin.publish("parchi:test-barrier", "done");
    await until(() => barrier);
    assert.deepEqual(notifications, []);

    let attempts = 0;
    // Concurrent GETs share a pipeline, so both initially read the same room.
    await Promise.all(
      [1, 2].map(() =>
        instance.store.update(session.roomId, (room) => {
          attempts++;
          room.players[0].wins += 1;
          room.version++;
        }),
      ),
    );
    assert.ok(attempts >= 3, "A conflicting mutation was re-evaluated");
    const room = await instance.store.read(session.roomId);
    assert.equal(room.players[0].wins, 2);
    barrier = false;
    await admin.publish("parchi:test-barrier", "done");
    await until(() => barrier);
    assert.equal(
      notifications.length,
      2,
      "Only successful visible commits publish",
    );
  },
);

test(
  "seat expiry during an otherwise unchanged update still publishes its new version",
  integration,
  async (context) => {
    const world = lab(context);
    const instance = await world.backend();
    const alice = await world.enter(instance, "Alice");
    await world.enter(instance, "Bob", alice.roomId);
    await instance.store.update(alice.roomId, (room, now) =>
      attach(room, alice.token, "alice", now),
    );
    const before = await instance.store.update(alice.roomId, (room, now) => {
      room.players[0].deadline = now - 1;
    });
    const admin = await world.redis();
    const observer = admin.duplicate();
    observer.on("error", () => {});
    await observer.connect();
    context.after(() => observer.disconnect());
    const notifications = [];
    await observer.subscribe(roomUpdates, (id) => {
      if (id === alice.roomId) notifications.push(id);
    });
    const room = await instance.store.update(alice.roomId, () => {});
    const { until } = require("../helpers/player.cjs");
    await until(() => notifications.length === 1);
    assert.equal(room.version, before.version + 1);
    assert.equal(room.players[0].connection, null);
    assert.ok(
      room.players[0].secret,
      "The disconnected seat keeps its reconnect reservation",
    );
  },
);

test(
  "missing rooms and invalid request IDs reject without creating a replacement room",
  integration,
  async (context) => {
    const world = lab(context);
    const instance = await world.backend();
    const session = await world.enter(instance, "Alice");
    const admin = await world.redis();
    await admin.del(roomKey(session.roomId));
    await assert.rejects(instance.store.reserve("Bob", session.roomId), {
      code: "ROOM_NOT_FOUND",
    });
    await assert.rejects(
      instance.store.update(session.roomId, () => {}),
      { code: "ROOM_NOT_FOUND" },
    );
    await assert.rejects(instance.store.reserve("Bob", undefined, "invalid"), {
      code: "INVALID_REQUEST_ID",
    });
    assert.equal(await instance.store.read(session.roomId), null);
  },
);
