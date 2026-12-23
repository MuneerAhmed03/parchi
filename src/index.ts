import express from "express";
import cors from "cors";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { Gateway } from "./gateway";
import { RoomStore, roomUpdates } from "./store";
import { code, fields } from "./protocol";
import { text } from "./room";
import { GameError } from "./utils/GameError";

export function service(redisUrl: string, origin: string) {
  if (new URL(origin).origin !== origin || !/^https?:/.test(origin))
    throw new Error("Invalid APP_ORIGIN");
  const instance = process.env.INSTANCE_ID || hostname();
  const log = (event: string, details: object = {}) =>
    console.log(JSON.stringify({ instance, event, ...details }));
  const store = new RoomStore(redisUrl);
  const subscriber = store.client.duplicate();
  subscriber.on("error", () => log("room_subscriber_error"));
  subscriber.on("ready", () => log("room_subscriber_ready"));
  const gateway = new Gateway(store, process.env.LOG_ROOM_EVENTS === "1" ? log : () => {});
  const app = express();
  const server = createServer(app);
  let draining = false;
  let started = false;
  const ready = () => started && !draining && store.client.isReady;
  async function start() {
    await Promise.all([store.client.connect(), subscriber.connect()]);
    await subscriber.subscribe(roomUpdates, (roomId) => {
      if (draining || !/^[A-Z0-9]{5}$/.test(roomId)) return;
      void gateway.refresh(roomId).catch(() => log("room_refresh_failed", { roomId }));
    });
    started = true;
  }
  app.get("/health/live", (_, response) => {
    response.sendStatus(200);
  });
  app.get("/health/ready", (_, response) => {
    response.setHeader("X-Parchi-Instance", instance);
    response.sendStatus(ready() ? 200 : 503);
  });
  app.use(cors({ origin, methods: ["POST"] }));
  app.use(express.json({ limit: "2kb" }));
  app.post(["/create-room", "/join-room"], async (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.headers.origin !== origin) return void response.sendStatus(403);
    if (!ready()) return void response.sendStatus(503);
    try {
      const create = request.path === "/create-room";
      fields(request.body, create ? ["playerName"] : ["roomId", "playerName"]);
      const name = text(request.body.playerName, "Name");
      const { room, session } = await store.reserve(
        name,
        create ? undefined : code(request.body.roomId),
        request.get("Idempotency-Key"),
      );
      if (room) gateway.publish(room);
      response.json(session);
    } catch (error) {
      next(error);
    }
  });
  const errors: express.ErrorRequestHandler = (
    error,
    _request,
    response,
    _next,
  ) => {
    if (error instanceof GameError) {
      const status = error.message.startsWith("Room expired")
        ? 404
        : error.message === "Room is full"
          ? 409
          : 400;
      response.status(status).json({ message: error.message });
    } else if (error.status === 400 || error.status === 413) {
      response.status(error.status).json({ message: "Invalid request body" });
    } else {
      console.error("Room request failed", error.name);
      response.status(503).json({ message: "Service unavailable" });
    }
  };
  app.use(errors);
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/ws" || request.headers.origin !== origin)
      return socket.destroy();
    if (!ready()) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    gateway.sockets.handleUpgrade(request, socket, head, (client) =>
      gateway.accept(client),
    );
  });
  async function close() {
    draining = true;
    const stopped = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    await gateway.shutdown();
    await stopped;
    if (subscriber.isOpen) await subscriber.disconnect();
    if (store.client.isOpen) await store.client.quit();
  }
  return { server, store, subscriber, start, close };
}

if (require.main === module) {
  const { REDIS_URL, APP_ORIGIN, NODE_ENV, PORT = "8082" } = process.env;
  if (NODE_ENV === "production" && (!REDIS_URL || !APP_ORIGIN))
    throw new Error("Set REDIS_URL and APP_ORIGIN");
  if (!/^\d+$/.test(PORT) || Number(PORT) < 1 || Number(PORT) > 65535)
    throw new Error("Invalid PORT");
  const app = service(
    REDIS_URL || "redis://127.0.0.1:6379",
    APP_ORIGIN || "http://localhost:3000",
  );
  const shutdown = () => {
    setTimeout(() => process.exit(1), 10_000).unref();
    void app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  void app
    .start()
    .then(() =>
      app.server.listen(Number(PORT), () =>
        console.log(JSON.stringify({
          instance: process.env.INSTANCE_ID || hostname(),
          event: "listening",
          port: Number(PORT),
        })),
      ),
    )
    .catch(() => {
      console.error("Startup failed");
      process.exit(1);
    });
}
