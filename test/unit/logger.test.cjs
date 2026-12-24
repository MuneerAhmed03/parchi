const test = require("node:test");
const assert = require("node:assert/strict");
const { createLogger, errorDetails } = require("../../dist/logger");

test("operational failures remain logged when room events are disabled and errors omit secrets", () => {
  const entries = [];
  const log = createLogger("api-1", false, (entry) =>
    entries.push(JSON.parse(entry)),
  );
  log("snapshot_sent", { roomId: "ABCDE", version: 4 });
  log(
    "redis_error",
    errorDetails(new Error("redis://user:password@private-host")),
  );
  assert.deepEqual(entries, [
    { error: "Error", instance: "api-1", event: "redis_error" },
  ]);
});
