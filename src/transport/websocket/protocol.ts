import { GameError } from "../../domain/errors";
import { Action, Command } from "../../domain/round";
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

export type Frame = ReturnType<typeof parseFrame>;

type Payload = Record<string, unknown>;
const commandKeys = ["type", "version", "round"];
const isVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const actions = {
  submit_title(value) {
    fields(value, [...commandKeys, "title"]);
    return { type: "submit_title", title: text(value.title, "Title") };
  },
  play_card(value) {
    fields(value, [...commandKeys, "cardId"]);
    const { cardId } = value;
    if (typeof cardId !== "string" || !cardId || cardId.length > 40)
      throw new GameError("INVALID_CARD", "Invalid card");
    return { type: "play_card", cardId };
  },
  rematch(value) {
    fields(value, [...commandKeys, "ready"]);
    if (typeof value.ready !== "boolean")
      throw new GameError("INVALID_VOTE", "Invalid vote");
    return { type: "rematch", ready: value.ready };
  },
  start_round(value) {
    fields(value, commandKeys);
    return { type: "start_round" };
  },
  claim_win(value) {
    fields(value, commandKeys);
    return { type: "claim_win" };
  },
} satisfies {
  [K in Action["type"]]: (value: Payload) => Extract<Action, { type: K }>;
};

const knownAction = (type: unknown): type is Action["type"] =>
  typeof type === "string" && Object.hasOwn(actions, type);

function parseCommand(value: Payload): Command {
  const { type, round, version } = value ?? {};
  if (!isVersion(round) || !isVersion(version))
    throw new GameError("INVALID_VERSION", "Invalid game version");
  if (!knownAction(type)) {
    fields(value, commandKeys);
    throw new GameError("UNKNOWN_COMMAND", "Unknown command");
  }
  return { ...actions[type](value), round, version };
}
