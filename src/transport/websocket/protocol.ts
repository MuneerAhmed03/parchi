import { GameError } from "../../domain/errors";
import { Command } from "../../domain/round";
import { text } from "../../domain/room";

export function fields(
  input: unknown,
  keys: string[],
): asserts input is Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(input, key))
  ) {
    throw new GameError("INVALID_REQUEST", "Invalid request");
  }
}

export function code(value: unknown) {
  if (typeof value !== "string" || !/^[A-Z0-9]{5}$/.test(value))
    throw new GameError("INVALID_ROOM_ID", "Invalid room ID");
  return value;
}

export function parseFrame(raw: string) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new GameError("INVALID_JSON", "Invalid JSON");
  }
  if (value?.type === "resume") {
    fields(value, ["type", "roomId", "token"]);
    if (typeof value.token !== "string" || !/^[a-f0-9]{64}$/.test(value.token))
      throw new GameError("INVALID_SESSION", "Invalid session");
    return {
      type: "resume" as const,
      roomId: code(value.roomId),
      token: value.token,
    };
  }
  if (value?.type === "room_exit") {
    fields(value, ["type"]);
    return { type: "room_exit" as const };
  }
  return parseCommand(value);
}

function parseCommand(value: Record<string, unknown>): Command {
  const keys = ["type", "version", "round"];
  const { type, round, version } = value ?? {};
  if (
    typeof round !== "number" ||
    typeof version !== "number" ||
    !Number.isSafeInteger(round) ||
    !Number.isSafeInteger(version) ||
    round < 0 ||
    version < 0
  )
    throw new GameError("INVALID_VERSION", "Invalid game version");
  if (type === "submit_title") {
    fields(value, [...keys, "title"]);
    return { type, round, version, title: text(value.title, "Title") };
  }
  if (type === "play_card") {
    fields(value, [...keys, "cardId"]);
    if (
      typeof value.cardId !== "string" ||
      !value.cardId ||
      value.cardId.length > 40
    )
      throw new GameError("INVALID_CARD", "Invalid card");
    return { type, round, version, cardId: value.cardId };
  }
  if (type === "rematch") {
    fields(value, [...keys, "ready"]);
    if (typeof value.ready !== "boolean")
      throw new GameError("INVALID_VOTE", "Invalid vote");
    return { type, round, version, ready: value.ready };
  }
  fields(value, keys);
  if (type === "start_round") return { type, round, version };
  if (type === "claim_win") return { type, round, version };
  throw new GameError("UNKNOWN_COMMAND", "Unknown command");
}
