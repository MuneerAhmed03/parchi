export type ErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_TEXT"
  | "INVALID_ROOM_ID"
  | "INVALID_JSON"
  | "INVALID_SESSION"
  | "INVALID_VERSION"
  | "INVALID_CARD"
  | "INVALID_VOTE"
  | "INVALID_REQUEST_ID"
  | "UNKNOWN_COMMAND"
  | "SOLO_ROOM"
  | "HOST_REQUIRED"
  | "PLAYERS_NOT_READY"
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "ROOM_BUSY"
  | "SESSION_EXPIRED"
  | "SESSION_REQUIRED"
  | "ALREADY_CONNECTED"
  | "STALE_VERSION"
  | "TITLE_SUBMITTED"
  | "TITLE_TAKEN"
  | "ROUND_IN_PROGRESS"
  | "GAME_NOT_PLAYING"
  | "INVALID_HAND"
  | "NOT_YOUR_TURN"
  | "CARD_NOT_OWNED";

export class GameError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GameError";
  }
}
