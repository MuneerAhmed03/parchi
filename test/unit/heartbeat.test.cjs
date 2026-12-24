const test = require("node:test");
const assert = require("node:assert/strict");
const { WebSocket } = require("ws");
const { Connections } = require("../../dist/transport/websocket/connections");
const { Heartbeat } = require("../../dist/transport/websocket/heartbeat");

test("slow lease writes do not overlap and shutdown awaits the active heartbeat", async () => {
  const connections = new Connections(() => {});
  const peer = {
    id: "a",
    roomId: "ABCDE",
    alive: true,
    version: -1,
    socket: {
      readyState: WebSocket.OPEN,
      bufferedAmount: 0,
      ping() {},
      send() {},
    },
  };
  connections.add(peer);
  let finish,
    calls = 0;
  const heartbeat = new Heartbeat(
    {
      renewLeases: async (roomId, responsive) => {
        calls++;
        assert.equal(roomId, "ABCDE");
        assert.deepEqual([...responsive], ["a"]);
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    },
    connections,
    () => {},
  );
  const first = heartbeat.tick();
  const second = heartbeat.tick();
  let stopped = false;
  const shutdown = heartbeat.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(stopped, false);
  finish({ id: "ABCDE", version: 0, players: [] });
  // Remove the peer before broadcasting the test room without a player seat.
  connections.remove(peer);
  await Promise.all([first, second, shutdown]);
  assert.equal(stopped, true);
});
