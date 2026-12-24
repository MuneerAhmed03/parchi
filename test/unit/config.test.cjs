const test = require("node:test");
const assert = require("node:assert/strict");
const { loadConfig } = require("../../dist/config");

test("production validates required deployment settings and exact browser origins", () => {
  const valid = {
    NODE_ENV: "production",
    REDIS_URL: "redis://redis:6379",
    APP_ORIGIN: "https://parchi.example",
  };
  for (const change of [
    { REDIS_URL: undefined },
    { APP_ORIGIN: undefined },
    { APP_ORIGIN: "https://parchi.example/" },
    { APP_ORIGIN: "ftp://parchi.example" },
    { REDIS_URL: "https://redis.example" },
    { PORT: "0" },
    { PORT: "65536" },
    { PORT: "8082.5" },
    { PORT: "oops" },
  ])
    assert.throws(() => loadConfig({ ...valid, ...change }));
  const settings = loadConfig({
    ...valid,
    PORT: "18082",
    INSTANCE_ID: "api-2",
    LOG_ROOM_EVENTS: "1",
  });
  assert.deepEqual(settings, {
    redisUrl: valid.REDIS_URL,
    origin: valid.APP_ORIGIN,
    port: 18082,
    instanceId: "api-2",
    logRoomEvents: true,
  });
});
