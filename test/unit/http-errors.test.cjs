const { once } = require("node:events");
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { registerRoutes } = require("../../dist/transport/http/routes");
const { GameError } = require("../../dist/domain/errors");

test("HTTP status follows the error code independently of display text", async (context) => {
  let error;
  const app = express();
  const origin = "http://localhost:3000";
  registerRoutes(app, {
    rooms: {
      async join() {
        throw error;
      },
    },
    origin,
    ready: () => true,
    health: () => ({ instance: "test" }),
    onRoomChanged: () => {},
    log: () => {},
  });
  const server = app.listen(0, "127.0.0.1");
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/create-room`;
  for (const [code, message, status] of [
    ["ROOM_NOT_FOUND", "That game is gone", 404],
    ["ROOM_FULL", "All four seats are occupied", 409],
    ["INVALID_TEXT", "Room expired is only wording", 400],
  ]) {
    error = new GameError(code, message);
    const response = await fetch(url, {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify({ playerName: "Alice" }),
    });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { message });
  }
});
