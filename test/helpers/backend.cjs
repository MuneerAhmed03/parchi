const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const { createClient } = require("redis");
const { service } = require("../../dist/server");
const { loadConfig } = require("../../dist/config");
const { digest, issueToken } = require("../../dist/domain/room");
const { roomKey, computerDue } = require("../../dist/redis/scripts");

const origin = "http://localhost:3000";
const integration = { skip: !process.env.TEST_REDIS_URL, timeout: 15_000 };

function lab(context) {
  const applications = new Set();
  const sockets = new Set();
  const keys = new Set();
  let admin;
  async function redis() {
    if (!admin) {
      admin = createClient({ url: process.env.TEST_REDIS_URL });
      admin.on("error", () => {});
      await admin.connect();
    }
    return admin;
  }
  context.after(async () => {
    for (const socket of sockets) socket.terminate();
    await Promise.all([...applications].map((app) => app.close()));
    if (keys.size) {
      const client = await redis();
      const rooms = [...keys]
        .filter((key) => /^parchi:v2:[A-Z0-9]{5}$/.test(key))
        .map((key) => key.slice(10));
      if (rooms.length) await client.zRem(computerDue, rooms);
      await client.del([...keys]);
    }
    if (admin?.isOpen) await admin.quit();
  });

  async function backend() {
    const logs = [];
    const settings = loadConfig({
      REDIS_URL: process.env.TEST_REDIS_URL,
      APP_ORIGIN: origin,
      INSTANCE_ID: randomUUID(),
    });
    const app = service(settings, (event, details) =>
      logs.push({ event, ...details }),
    );
    applications.add(app);
    await app.start();
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const base = `http://127.0.0.1:${app.server.address().port}`;
    return { ...app, base, logs, instanceId: settings.instanceId };
  }

  async function enter(instance, playerName, roomId, mode) {
    const requestId = issueToken();
    const receipt = `parchi:entry:${digest(JSON.stringify(mode === "solo" ? [requestId, playerName, roomId, mode] : [requestId, playerName, roomId]))}`;
    keys.add(receipt);
    const result = await fetch(
      `${instance.base}/${roomId ? "join" : "create"}-room`,
      {
        method: "POST",
        headers: {
          origin,
          "Content-Type": "application/json",
          "Idempotency-Key": requestId,
        },
        body: JSON.stringify({ playerName, roomId, mode }),
      },
    );
    assert.equal(result.status, 200, await result.clone().text());
    const session = await result.json();
    keys.add(roomKey(session.roomId));
    return session;
  }

  return { backend, enter, redis, sockets, keys };
}

module.exports = { lab, origin, integration };
