import express from "express";
import cors from "cors";
import { createServer } from "node:http";
import { Gateway } from "./gateway";
import { RoomStore } from "./store";
import { code, fields } from "./protocol";
import { admit, issueToken, text } from "./room";
import { GameError } from "./utils/GameError";

export function service(redisUrl: string, origin: string) {
  if (new URL(origin).origin !== origin || !/^https?:/.test(origin))
    throw new Error("Invalid APP_ORIGIN");
  const store = new RoomStore(redisUrl);
  const gateway = new Gateway(store);
  const app = express();
  const server = createServer(app);
  let draining = false;
  const ready = () => !draining && store.client.isReady;
  app.get("/health/live", (_, response) => {
    response.sendStatus(200);
  });
  app.get("/health/ready", (_, response) => {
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
      if (create) return void response.json(await store.create(name));
      const roomId = code(request.body.roomId);
      const token = issueToken();
      gateway.publish(
        await store.update(roomId, (room, now) =>
          admit(room, name, token, now),
        ),
      );
      response.json({ roomId, token });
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
    if (!ready() || request.url !== "/ws" || request.headers.origin !== origin)
      return socket.destroy();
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
    if (store.client.isOpen) await store.client.quit();
  }
  return { server, store, close };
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
  void app.store.client
    .connect()
    .then(() =>
      app.server.listen(Number(PORT), () =>
        console.log(`Listening on ${PORT}`),
      ),
    )
    .catch(() => {
      console.error("Startup failed");
      process.exit(1);
    });
}
