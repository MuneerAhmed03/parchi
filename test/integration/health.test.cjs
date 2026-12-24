const test = require("node:test");
const assert = require("node:assert/strict");
const { lab, integration, origin } = require("../helpers/backend.cjs");

test(
  "subscriber degradation is observable while command readiness and liveness stay available",
  integration,
  async (context) => {
    const world = lab(context);
    const instance = await world.backend();
    assert.equal((await fetch(`${instance.base}/health`)).status, 200);
    await instance.subscriber.close();
    const report = await fetch(`${instance.base}/health`);
    assert.equal(report.status, 503);
    assert.deepEqual(await report.json(), {
      status: "degraded",
      instance: instance.instanceId,
      redis: "connected",
      subscriber: "disconnected",
    });
    const ready = await fetch(`${instance.base}/health/ready`);
    assert.equal(ready.status, 200);
    assert.equal(ready.headers.get("X-Parchi-Instance"), instance.instanceId);
    assert.equal((await fetch(`${instance.base}/health/live`)).status, 200);
    await world.enter(instance, "Still able to join");
    await instance.subscriber.start();
    assert.equal((await fetch(`${instance.base}/health`)).status, 200);
    await instance.store.close();
    assert.equal((await fetch(`${instance.base}/health/ready`)).status, 503);
    assert.equal((await fetch(`${instance.base}/health/live`)).status, 200);
    const rejected = await fetch(`${instance.base}/create-room`, {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify({ playerName: "Alice" }),
    });
    assert.equal(rejected.status, 503);
  },
);
