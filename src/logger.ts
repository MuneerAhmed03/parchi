export type Logger = (event: string, details?: Record<string, unknown>) => void;

const roomEvents = new Set(["snapshot_sent", "seat_resumed", "socket_closed"]);

export function createLogger(
  instance: string,
  includeRoomEvents: boolean,
  write: (entry: string) => void = console.log,
): Logger {
  return (event, details = {}) => {
    if (!includeRoomEvents && roomEvents.has(event)) return;
    write(JSON.stringify({ ...details, instance, event }));
  };
}

// Error messages can include user input or connection URLs. Log only the class.
export function errorDetails(error: unknown) {
  return { error: error instanceof Error ? error.name : "UnknownError" };
}
