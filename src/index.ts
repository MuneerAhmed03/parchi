import { config, loadConfig } from "./config";
import { createLogger, errorDetails } from "./logger";
import { service } from "./server";

const settings = loadConfig();
const log = createLogger(settings.instanceId, settings.logRoomEvents);
const app = service(settings, log);
const shutdown = () => {
  setTimeout(() => process.exit(1), config.shutdownTimeoutMs).unref();
  void app.close().then(
    () => process.exit(0),
    (error) => {
      log("shutdown_failed", errorDetails(error));
      process.exit(1);
    },
  );
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
void app
  .start()
  .then(() =>
    app.server.listen(settings.port, () =>
      log("listening", { port: settings.port }),
    ),
  )
  .catch((error) => {
    log("startup_failed", errorDetails(error));
    process.exit(1);
  });
