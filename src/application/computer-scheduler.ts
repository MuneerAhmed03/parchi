import { config } from "../config";
import { GameError } from "../domain/errors";
import { Logger, errorDetails } from "../logger";
import { RoomRepository, RoomService } from "./room-service";

type ComputerQueue = Pick<RoomRepository, "read"> & {
  dueRooms(now: number): Promise<string[]>;
  removeExpiredSchedule(id: string): Promise<unknown>;
};
export class ComputerScheduler {
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<void>;
  constructor(
    private queue: ComputerQueue,
    private rooms: RoomService,
    private log: Logger,
  ) {}

  start() {
    this.timer ??= setInterval(() => void this.tick(), config.computer.pollMs);
  }
  tick() {
    return (this.pending ??= this.run()
      .catch((error) =>
        this.log("computer_scheduler_failed", errorDetails(error)),
      )
      .finally(() => {
        this.pending = undefined;
      }));
  }
  private async run() {
    const ids = await this.queue.dueRooms(Date.now());
    await Promise.all(
      ids.map(async (id) => {
        try {
          const room = await this.queue.read(id);
          if (!room) {
            await this.queue.removeExpiredSchedule(id);
            return;
          }
          const task = room.computerTasks
            ?.filter((candidate) => candidate.dueAt <= Date.now())
            .sort((a, b) => a.dueAt - b.dueAt)[0];
          if (task) await this.rooms.executeComputer(id, task);
        } catch (error) {
          if (error instanceof GameError && error.code === "ROOM_NOT_FOUND")
            await this.queue.removeExpiredSchedule(id);
          else
            this.log("computer_action_failed", {
              roomId: id,
              ...errorDetails(error),
            });
        }
      }),
    );
  }
  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.pending;
  }
}
