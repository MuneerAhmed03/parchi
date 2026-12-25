import { hostname } from "node:os";

// Game rules are fixed. Only deployment settings below come from the environment.
export const config = {
  game: { players: 4, cardsPerTitle: 4, cardsPerHand: 4, maxTextLength: 32 },
  connection: {
    heartbeatMs: 10_000,
    leaseMs: 35_000,
    resumeGraceMs: 60_000,
    handshakeTimeoutMs: 10_000,
  },
  computer: {
    pollMs: 200,
    batchSize: 32,
    passMinMs: 900,
    passRangeMs: 700,
    claimMinMs: 600,
    claimRangeMs: 600,
  },
  room: { ttlSeconds: 1800, receiptTtlSeconds: 60 },
  redis: { maxCommitAttempts: 24 },
  http: { maxBodyBytes: 2048 },
  websocket: {
    maxPayloadBytes: 2048,
    maxBufferBytes: 64 * 1024,
    rateLimitBurst: 12,
    creditIntervalMs: 250,
  },
  shutdownTimeoutMs: 10_000,
} as const;

export type RuntimeConfig = {
  redisUrl: string;
  origin: string;
  port: number;
  instanceId: string;
  logRoomEvents: boolean;
};

export function validateOrigin(origin: string) {
  if (new URL(origin).origin !== origin || !/^https?:/.test(origin))
    throw new Error("Invalid APP_ORIGIN");
  return origin;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
): RuntimeConfig {
  const { REDIS_URL, APP_ORIGIN, NODE_ENV, PORT = "8082" } = env;
  if (NODE_ENV === "production" && (!REDIS_URL || !APP_ORIGIN))
    throw new Error("Set REDIS_URL and APP_ORIGIN");
  if (!/^\d+$/.test(PORT) || Number(PORT) < 1 || Number(PORT) > 65535)
    throw new Error("Invalid PORT");
  const redisUrl = REDIS_URL || "redis://127.0.0.1:6379";
  if (!["redis:", "rediss:"].includes(new URL(redisUrl).protocol))
    throw new Error("Invalid REDIS_URL");
  return {
    redisUrl,
    origin: validateOrigin(APP_ORIGIN || "http://localhost:3000"),
    port: Number(PORT),
    instanceId: env.INSTANCE_ID || hostname(),
    logRoomEvents: env.LOG_ROOM_EVENTS === "1",
  };
}
