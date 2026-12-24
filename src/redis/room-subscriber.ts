import { createClient } from "redis";
import { Logger, errorDetails } from "../logger";
import { roomUpdates } from "./scripts";

export class RoomSubscriber {
  private client;
  private running = false;
  private subscribed = false;
  private pending = new Set<Promise<void>>();

  constructor(
    url: string,
    instanceId: string,
    private onUpdate: (roomId: string) => Promise<void>,
    private log: Logger,
  ) {
    this.client = createClient({
      url,
      name: `parchi:subscriber:${instanceId}`,
      disableOfflineQueue: true,
    });
    this.client.on("error", (error) =>
      log("room_subscriber_error", errorDetails(error)),
    );
    this.client.on("ready", () => log("room_subscriber_ready"));
    this.client.on("reconnecting", () => log("room_subscriber_reconnecting"));
  }

  // Redis restores subscriptions before reporting ready after a reconnect.
  get isReady() {
    return this.running && this.subscribed && this.client.isReady;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    try {
      await this.client.connect();
      await this.client.subscribe(roomUpdates, (roomId) => {
        if (!this.running || !/^[A-Z0-9]{5}$/.test(roomId)) return;
        const task = this.onUpdate(roomId).catch((error) =>
          this.log("room_refresh_failed", { roomId, ...errorDetails(error) }),
        );
        this.pending.add(task);
        void task.then(() => this.pending.delete(task));
      });
      this.subscribed = true;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async close() {
    this.running = false;
    this.subscribed = false;
    if (this.client.isOpen) await this.client.disconnect();
    await Promise.allSettled(this.pending);
  }
}
