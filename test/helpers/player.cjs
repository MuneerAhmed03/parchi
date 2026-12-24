const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { origin } = require("./backend.cjs");

async function until(condition, timeout = 3000) {
  const deadline = performance.now() + timeout;
  do {
    if (condition()) return;
    await delay(10);
  } while (performance.now() < deadline);
  assert.fail(`Timed out waiting for ${condition}`);
}

async function resume(lab, instance, session) {
  const socket = new WebSocket(instance.base.replace("http", "ws") + "/ws", {
    origin,
  });
  lab.sockets.add(socket);
  const player = {
    socket,
    session,
    acknowledgements: 0,
    heartbeats: 0,
    snapshots: [],
    errors: [],
    send(frame) {
      socket.send(JSON.stringify(frame));
    },
    act(action) {
      this.send({
        round: this.state.round,
        version: this.state.version,
        ...action,
      });
    },
  };
  socket.on("message", (raw) => {
    const frame = JSON.parse(raw);
    if (frame.type === "snapshot") {
      player.state = frame.data;
      player.snapshots.push(frame.data.version);
    } else if (frame.type === "ack") player.acknowledgements++;
    else if (frame.type === "heartbeat") player.heartbeats++;
    else if (frame.type === "error") {
      player.error = frame.message;
      player.errors.push(frame.message);
    }
  });
  await once(socket, "open");
  player.send({ type: "resume", ...session });
  await until(() => player.state);
  return player;
}

module.exports = { resume, until };
