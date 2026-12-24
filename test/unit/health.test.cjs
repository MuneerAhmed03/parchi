const test = require("node:test");
const assert = require("node:assert/strict");
const { healthStatus } = require("../../dist/server");

test("health rules preserve draining, availability and synchronization priority", () => {
  const scenarios = [
    [false, false, false, "unavailable"],
    [false, false, true, "unavailable"],
    [false, true, false, "degraded"],
    [false, true, true, "ready"],
    [true, false, false, "draining"],
    [true, false, true, "draining"],
    [true, true, false, "draining"],
    [true, true, true, "draining"],
  ];
  scenarios.forEach(([draining, acceptingWork, synchronized, expected]) => {
    assert.equal(
      healthStatus({ draining, acceptingWork, synchronized }),
      expected,
    );
  });
});
