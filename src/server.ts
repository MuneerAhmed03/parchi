import express from "express";
import { createServer } from "node:http";
import { ComputerScheduler } from "./application/computer-scheduler";
import { RoomService } from "./application/room-service";
import { RuntimeConfig, validateOrigin } from "./config";
import { Logger, createLogger } from "./logger";
import { RoomStore } from "./redis/room-store";
import { RoomSubscriber } from "./redis/room-subscriber";
import { HealthReport, registerRoutes } from "./transport/http/routes";
import { Connections } from "./transport/websocket/connections";
import { Gateway } from "./transport/websocket/gateway";
import { Heartbeat } from "./transport/websocket/heartbeat";

export function healthStatus(signals: {
  draining: boolean;
  acceptingWork: boolean;
  synchronized: boolean;
}): HealthReport["status"] {
  const rules = [
    { matches: signals.draining, status: "draining" },
    { matches: !signals.acceptingWork, status: "unavailable" },
    { matches: !signals.synchronized, status: "degraded" },
  ] as const;
  return rules.find(({ matches }) => matches)?.status ?? "ready";
}

export function service(settings: RuntimeConfig, logger?: Logger) {
  validateOrigin(settings.origin);
  const log =
    logger ?? createLogger(settings.instanceId, settings.logRoomEvents);
  const store = new RoomStore(settings.redisUrl, log);
  const rooms = new RoomService(store);
  const computers = new ComputerScheduler(store, rooms, log);
  const connections = new Connections(log);
  const gateway = new Gateway(rooms, connections, log);
  const heartbeat = new Heartbeat(rooms, connections, log);
  const subscriber = new RoomSubscriber(
    settings.redisUrl,
    settings.instanceId,
    (roomId) => gateway.refresh(roomId),
    log,
  );
  const app = express();
  const server = createServer(app);
  let draining = false;
  let started = false;
  let closing: Promise<void> | undefined;
  const ready = () => started && !draining && store.isReady;
  const health = (): HealthReport => ({
    status: healthStatus({
      draining,
      acceptingWork: ready(),
      synchronized: subscriber.isReady,
    }),
    instance: settings.instanceId,
    redis: store.isReady ? "connected" : "disconnected",
    subscriber: subscriber.isReady ? "connected" : "disconnected",
  });

  registerRoutes(app, {
    rooms,
    origin: settings.origin,
    ready,
    health,
    onRoomChanged: (room) => connections.broadcast(room),
    log,
  });
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/ws" || request.headers.origin !== settings.origin)
      return socket.destroy();
    if (!ready()) {
      socket.end(
        "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return;
    }
    gateway.sockets.handleUpgrade(request, socket, head, (client) =>
      gateway.accept(client),
    );
  });

  async function start() {
    if (draining) throw new Error("Service is closing");
    const results = await Promise.allSettled([
      store.connect(),
      subscriber.start(),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") {
      await close();
      throw failure.reason;
    }
    started = true;
    heartbeat.start();
    computers.start();
  }

  async function shutdown() {
    draining = true;
    const stopped = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    await computers.stop();
    await heartbeat.stop();
    await gateway.shutdown();
    await stopped;
    await subscriber.close();
    await store.close();
  }

  function close() {
    return (closing ??= shutdown());
  }

  return { server, store, subscriber, start, close, health };
}
