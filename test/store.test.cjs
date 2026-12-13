const test = require("node:test");
const assert = require("node:assert/strict");
const { RoomStore } = require("../dist/store");
const {
  admit,
  issueToken,
  attach,
  detach,
  expireSeats,
  grace,
  view,
} = require("../dist/room");

test(
  "atomic admission, expiry and single-key cleanup",
  { skip: !process.env.TEST_REDIS_URL },
  async (context) => {
    const store = new RoomStore(process.env.TEST_REDIS_URL);
    await store.client.connect();
    context.after(() => store.client.quit());
    const { roomId, token } = await store.create("host");
    const key = `parchi:v2:${roomId}`;
    context.after(() => store.client.isOpen && store.client.del(key));
    const joins = await Promise.allSettled(
      Array.from({ length: 100 }, (_, index) =>
        store.update(roomId, (room, now) =>
          admit(room, String(index), issueToken(), now),
        ),
      ),
    );
    assert.equal(
      joins.filter((result) => result.status === "fulfilled").length,
      3,
    );
    const room = await store.update(roomId, (state, now) =>
      attach(state, token, "first", now),
    );
    assert.equal(room.players.length, 4);
    assert.ok((await store.client.ttl(key)) > 0);
    assert.ok(!JSON.stringify(view(room, room.players[0])).includes("secret"));
    await store.update(roomId, (state, now) =>
      expireSeats(state, now + grace * 2),
    );
    assert.equal(await store.client.exists(key), 0);
  },
);
