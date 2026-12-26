import express, { Express } from "express";
import cors from "cors";
import { Reservation, RoomService } from "../../application/room-service";
import { config } from "../../config";
import { ErrorCode, GameError } from "../../domain/errors";
import { Room, text, roomMode } from "../../domain/room";
import { Logger, errorDetails } from "../../logger";
import { code, fields } from "../websocket/protocol";

export type HealthReport = {
  status: "ready" | "degraded" | "unavailable" | "draining";
  instance: string;
  redis: "connected" | "disconnected";
  subscriber: "connected" | "disconnected";
};

const errorStatuses: Partial<Record<ErrorCode, number>> = {
  ROOM_NOT_FOUND: 404,
  ROOM_FULL: 409,
};

export const errorStatus = (code: ErrorCode) => errorStatuses[code] ?? 400;

type Dependencies = {
  rooms: RoomService;
  origin: string;
  ready: () => boolean;
  health: () => HealthReport;
  onRoomChanged: (room: Room) => void;
  log: Logger;
};

export function registerRoutes(app: Express, dependencies: Dependencies) {
  const { rooms, origin, ready, health, onRoomChanged, log } = dependencies;
  app.get("/health/live", (_, response) => {
    response.sendStatus(200);
  });
  app.get("/health/ready", (_, response) => {
    response.setHeader("X-Parchi-Instance", health().instance);
    response.sendStatus(ready() ? 200 : 503);
  });
  app.get("/health", (_, response) => {
    const report = health();
    response.setHeader("Cache-Control", "no-store");
    response.status(report.status === "ready" ? 200 : 503).json(report);
  });
  app.use(cors({ origin, methods: ["POST"] }));
  app.use(express.json({ limit: config.http.maxBodyBytes }));

  function entryRoute(
    reserve: (body: unknown, requestId?: string) => Promise<Reservation>,
  ): express.RequestHandler {
    return async (request, response, next) => {
      response.setHeader("Cache-Control", "no-store");
      if (request.headers.origin !== origin)
        return void response.sendStatus(403);
      if (!ready()) return void response.sendStatus(503);
      try {
        const { room, session } = await reserve(
          request.body,
          request.get("Idempotency-Key"),
        );
        if (room) onRoomChanged(room);
        response.json(session);
      } catch (error) {
        next(error);
      }
    };
  }

  app.post(
    "/create-room",
    entryRoute((body, requestId) => {
      const withMode = Object.hasOwn(body ?? {}, "mode");
      fields(body, withMode ? ["playerName", "mode"] : ["playerName"]);
      return rooms.join(
        text(body.playerName, "Name"),
        undefined,
        requestId,
        roomMode(body.mode),
      );
    }),
  );

  app.post(
    "/join-room",
    entryRoute((body, requestId) => {
      fields(body, ["roomId", "playerName"]);
      return rooms.join(
        text(body.playerName, "Name"),
        code(body.roomId),
        requestId,
      );
    }),
  );

  const errors: express.ErrorRequestHandler = (
    error,
    _request,
    response,
    _next,
  ) => {
    if (error instanceof GameError) {
      response.status(errorStatus(error.code)).json({ message: error.message });
    } else if (error?.status === 400 || error?.status === 413) {
      response.status(error.status).json({ message: "Invalid request body" });
    } else {
      log("room_request_failed", errorDetails(error));
      response.status(503).json({ message: "Service unavailable" });
    }
  };
  app.use(errors);
}
